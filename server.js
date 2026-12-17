/**
 * OSM-Dashboard - serveur durci + widgets réels
 * ---------------------------------------------------------------------------
 * Dépendances requises  : express, express-session
 * Dépendances optionnelles (le serveur démarre sans) :
 *   dockerode   -> widget Docker      (npm install dockerode)
 *   net-snmp    -> widget SNMP        (npm install net-snmp)
 *
 * Tous les appels externes passent désormais par le serveur :
 *   - les URL de flux RSS ne fuient plus vers rss2json.com
 *   - GitHub passe de 60 req/h (anonyme, par IP) à 5000 req/h avec un token
 *   - un cache mémoire évite de marteler les API
 *
 * Variables d'environnement
 * -------------------------
 *   ADMIN_USER          Nom d'utilisateur initial (défaut : admin ; repli DASHBOARD_/OSM_/DASHY_)
 *   ADMIN_PASS_HASH     Hash scrypt -> node server.js --hash "monMotDePasse"
 *   ADMIN_PASS          Mot de passe en clair (DEV uniquement)
 *   SESSION_SECRET      Facultatif : sinon généré au premier démarrage et conservé
 *                       dans <données>/.session-secret
 *   TRUST_PROXY         "1" derrière un reverse proxy HTTPS
 *   ALLOW_PRIVATE_NET   "1" pour autoriser ping/statping/RSS/Suite OSM vers le réseau local
 *   OUTBOUND_ALLOWLIST  Hôtes autorisés, séparés par des virgules
 *   GITHUB_TOKEN        Token GitHub (optionnel, augmente le quota)
 *   OSM_<TOOL>_TOKEN    Jeton par défaut d'un outil Suite OSM (ex. OSM_ITAM_TOKEN)
 *   OSM_<TOOL>_URL      Adresse par défaut d'un outil Suite OSM (ex. OSM_BDC_URL)
 *   DOCKER_SOCKET       Socket Docker (défaut : /var/run/docker.sock)
 *   SNMP_COMMUNITY      Communauté SNMP v2c (défaut : public)
 *   WHOAPI_KEY          Clé WhoAPI (optionnel ; sinon RDAP, gratuit et sans clé)
 */

'use strict';

const express = require('express');
const session = require('express-session');
const path = require('path');
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const crypto = require('crypto');

// Logique pure extraite en modules : testable sans démarrer le serveur (voir test/)
// session.js, csrf.js, backup.js, audit.js et atomic.js viennent de common/ (chantier 1).
const { FileSessionStore } = require('./lib/common/session');
const { createGuard } = require('./lib/ssrf');
const { validateConfig, defaultConfig } = require('./lib/validate');
const { parseFeed, isFeed, enrichSecurity } = require('./lib/feed');
const { evaluateAlerts, mergeRules, DEFAULT_RULES } = require('./lib/alerts');
// password.js reste local : il ajoute la tolérance à l'ancien format
// "scrypt$<sel>$<hash>" propre à l'historique d'OSM-DASHBOARD (needsRehash),
// que les six autres outils n'ont jamais eue et que common/auth.js ne porte
// donc pas — un vrai composant propre à l'outil, pas une simple copie.
const { hashPassword, verifyPassword } = require('./lib/password');
const { tokenFor, csrfProtection } = require('./lib/common/csrf');
const { readJSON } = require('./lib/common/atomic');
const { buildBackupManager } = require('./lib/common/backup');
const { buildAuditLogger } = require('./lib/common/audit');
const { UserStore, ROLES, can, canSeeSystem, publicUser } = require('./lib/users');
const { OSM_TOOLS, fetchSummary } = require('./lib/osm-suite');
const { collectConfigHosts, isKnownHost } = require('./lib/config-hosts');

/* =========================================================================
 * 0. Utilitaire : génération de hash  (node server.js --hash "monMotDePasse")
 * ===================================================================== */
if (process.argv[2] === '--hash') {
    if (!process.argv[3]) { console.error('Usage : node server.js --hash "monMotDePasse"'); process.exit(1); }
    console.log('\n' + hashPassword(process.argv[3]) + '\n');
    process.exit(0);
}

/* =========================================================================
 * 1. Configuration & garde-fous
 * ===================================================================== */
const app = express();
const PORT = process.env.PORT || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
// S13 : cookie « secure » si derrière un proxy HTTPS ou si forcé explicitement.
const COOKIE_SECURE = process.env.TRUST_PROXY === '1' || process.env.COOKIE_SECURE === '1';

/* Les fichiers d'état (config, sessions, comptes) vont dans OSM_DATA_DIR s'il
 * est défini — c'est ce que monte le conteneur sur un volume, pour qu'ils
 * survivent à une recréation. Par défaut : le dossier du projet, comme avant. */
const DATA_DIR = process.env.OSM_DATA_DIR || __dirname;
// Dossier de données non inscriptible (cas typique : dossier hôte monté sans les
// droits de l'utilisateur node) : message clair et arrêt, plutôt qu'une pile
// d'erreurs EACCES à la première écriture.
try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.accessSync(DATA_DIR, fs.constants.W_OK);
} catch (e) {
    console.error(`Le dossier de données ${DATA_DIR} n'est pas accessible en écriture (${e.code}).`);
    console.error('Solution la plus simple : un volume Docker nommé (voir docker-compose.standalone.yml),');
    console.error("ou, pour un dossier de l'hôte : sudo chown -R 1000:1000 <dossier>.");
    process.exit(1);
}

const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
const BACKUPS_DIR = path.join(DATA_DIR, 'backups');
const AUDIT_FILE = path.join(DATA_DIR, 'audit.log');
if (!fs.existsSync(BACKUPS_DIR)) fs.mkdirSync(BACKUPS_DIR, { recursive: true });

const audit = buildAuditLogger({ file: AUDIT_FILE });
const backups = buildBackupManager({
    dir: BACKUPS_DIR,
    keep: 20,
    getSnapshot: () => ({ config: readJSON(CONFIG_FILE, defaultConfig()) })
});
const users = new UserStore(USERS_FILE);

/* Migration : première installation (ou montée depuis la version mono-compte).
 * On crée le compte admin à partir des variables historiques, sans rien casser. */
if (users.count() === 0) {
    const username = process.env.ADMIN_USER || process.env.DASHBOARD_USER || process.env.OSM_USER || process.env.DASHY_USER || 'admin';
    let hash = process.env.ADMIN_PASS_HASH || process.env.DASHBOARD_PASS_HASH || process.env.OSM_PASS_HASH || process.env.DASHY_PASS_HASH;
    let usedDefault = false;

    if (!hash) {
        // Installation en une commande : sans ADMIN_PASS_HASH, le compte est créé
        // avec le mot de passe livré, marqué « par défaut ». L'assistant de premier
        // lancement l'impose à la première connexion (et le bandeau S15 reste tant
        // qu'il n'est pas changé). ADMIN_PASS_HASH reste la voie pour l'imposer.
        const plain = process.env.ADMIN_PASS || process.env.DASHBOARD_PASS || process.env.OSM_PASS || process.env.DASHY_PASS;
        if (plain && IS_PROD) console.warn('ADMIN_PASS en clair est ignoré en production : utilise ADMIN_PASS_HASH.');
        const usePlain = plain && !IS_PROD;
        hash = hashPassword(usePlain ? plain : 'ChangeMoi123!');
        usedDefault = !usePlain;
        if (usedDefault) console.warn(`Compte « ${username} » / « ChangeMoi123! » créé : l'assistant de premier lancement demandera un nouveau mot de passe.`);
    }
    users.seedAdmin(username, hash, usedDefault);
    console.log(`Compte administrateur « ${username} » créé dans users.json`);
}

/* Secret de session : SESSION_SECRET s'il est défini ; sinon un secret aléatoire
 * généré au premier démarrage et conservé dans le dossier de données
 * (.session-secret, lisible par le seul propriétaire). Les sessions survivent
 * ainsi aux redémarrages et mises à jour sans rien configurer. */
function loadOrCreateSessionSecret() {
    const file = path.join(DATA_DIR, '.session-secret');
    try {
        const existing = fs.readFileSync(file, 'utf8').trim();
        if (existing.length >= 32) return existing;
    } catch { /* premier démarrage */ }
    const fresh = crypto.randomBytes(48).toString('hex');
    try {
        fs.writeFileSync(file, fresh + '\n', { mode: 0o600 });
    } catch (e) {
        console.warn(`Avertissement : secret de session impossible à conserver (${e.code}), les sessions ne survivront pas au redémarrage.`);
    }
    return fresh;
}
if (!process.env.SESSION_SECRET) {
    console.warn(`SESSION_SECRET non défini : secret généré et conservé dans ${path.join(DATA_DIR, '.session-secret')}.`);
}
const SESSION_SECRET = process.env.SESSION_SECRET || loadOrCreateSessionSecret();

if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);
app.disable('x-powered-by');

if (!fs.existsSync(CONFIG_FILE)) fs.writeFileSync(CONFIG_FILE, JSON.stringify(defaultConfig(), null, 2));

/* =========================================================================
 * 2. Middlewares & en-têtes de sécurité
 * ===================================================================== */
app.use(express.urlencoded({ extended: false, limit: '100kb' }));
app.use(express.json({ limit: '2mb' }));

// Tous les appels réseau du client sont maintenant same-origin -> connect-src 'self'.
const CSP = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",   // largeur des barres de progression en style inline
    "img-src 'self' data: https:",        // widget Image : URL arbitraire
    "frame-src 'self' https:",            // widgets Iframe / Média / PDF
    "connect-src 'self'",
    "form-action 'self'",
    "base-uri 'none'",
    "object-src 'none'"
].join('; ');

app.use((req, res, next) => {
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
    if (IS_PROD) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
});

const SESSION_TTL = 8 * 60 * 60 * 1000;   // S13 : 8 heures

// Sans store explicite, express-session utilise un MemoryStore qui fuit en
// mémoire et perd les sessions à chaque redémarrage. Celui-ci persiste et purge.
const sessionStore = new FileSessionStore({
    file: SESSIONS_FILE,
    ttl: SESSION_TTL
});

app.use(session({
    name: 'osm.dashboard.sid',
    store: sessionStore,
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    rolling: true,          // chaque requête prolonge la session active
    cookie: { maxAge: SESSION_TTL, httpOnly: true, sameSite: 'lax', secure: COOKIE_SECURE }
}));

/**
 * Authentification + révocation immédiate.
 * L'epoch stocké en session doit correspondre à celui de l'utilisateur : dès
 * qu'un admin change son rôle, son mot de passe ou le désactive, l'epoch est
 * incrémenté et TOUTES ses sessions ouvertes tombent instantanément.
 */
const requireAuth = (req, res, next) => {
    const sess = req.session;
    const deny = () => {
        if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Non authentifié' });
        res.redirect('/login.html');
    };
    if (!sess || !sess.userId) return deny();

    if (!users.isSessionValid(sess.userId, sess.epoch)) {
        return sess.destroy(() => deny());   // session révoquée entre-temps
    }
    req.user = users.byId(sess.userId);
    next();
};

/** Exige une capacité (editDashboard, manageUsers…). Appliqué CÔTÉ SERVEUR :
 *  masquer un bouton dans l'interface ne protège rien. */
const requireCap = (capability) => (req, res, next) => {
    if (can(req.user, capability)) return next();
    res.status(403).json({ error: 'Droits insuffisants' });
};

/** Widgets système : ils exposent conteneurs, nom d'hôte, OS, interfaces réseau. */
const requireSystem = (req, res, next) => {
    if (canSeeSystem(req.user)) return next();
    res.status(403).json({ error: 'Accès aux widgets système non autorisé pour ton compte' });
};

/* Cibles réseau des comptes en lecture seule : uniquement les hôtes déjà présents
 * dans la configuration (lib/config-hosts.js). Sans ça, un lecteur pourrait se
 * servir de ping/RSS/Kuma/favicons pour sonder le réseau local quand
 * ALLOW_PRIVATE_NET=1. Les éditeurs configurent les widgets : choix libre. */
let knownHostsCache = { rev: null, hosts: new Set() };
async function knownHosts() {
    const cfg = await readConfig();
    const rev = Number.isInteger(cfg._rev) ? cfg._rev : 0;
    if (knownHostsCache.rev !== rev) knownHostsCache = { rev, hosts: collectConfigHosts(cfg) };
    return knownHostsCache.hosts;
}
async function targetAllowedFor(user, rawUrl) {
    if (can(user, 'editDashboard')) return true;
    return isKnownHost(await knownHosts(), rawUrl);
}
const requireKnownTarget = (param) => async (req, res, next) => {
    try {
        if (await targetAllowedFor(req.user, req.query[param])) return next();
    } catch { /* refus par défaut */ }
    res.status(403).json({ error: "Adresse absente de la configuration : seul un éditeur peut viser une nouvelle adresse" });
};

/* =========================================================================
 * 3. Rate limiting du login
 * ===================================================================== */
const attempts = new Map();
const MAX_ATTEMPTS = 5, WINDOW_MS = 15 * 60000, BLOCK_MS = 15 * 60000;

function loginLimiter(req, res, next) {
    const e = attempts.get(req.ip);
    const now = Date.now();
    if (e && e.blockedUntil > now) {
        const mins = Math.ceil((e.blockedUntil - now) / 60000);
        return res.status(429).send(`<h2 style="text-align:center">Trop de tentatives. Réessaie dans ${mins} min.</h2>`);
    }
    if (e && now - e.firstAt > WINDOW_MS) attempts.delete(req.ip);
    next();
}
function registerFailure(ip) {
    const now = Date.now();
    const e = attempts.get(ip) || { count: 0, firstAt: now };
    if (++e.count >= MAX_ATTEMPTS) e.blockedUntil = now + BLOCK_MS;
    attempts.set(ip, e);
}
setInterval(() => {
    const now = Date.now();
    for (const [ip, e] of attempts) {
        if (!(e.blockedUntil > now) && now - e.firstAt > WINDOW_MS) attempts.delete(ip);
    }
}, 10 * 60000).unref();

/* =========================================================================
 * 4. Cache mémoire (TTL) + déduplication des requêtes en vol
 * ===================================================================== */
const cache = new Map();
const inflight = new Map();

async function cached(key, ttlMs, loader) {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.ts < ttlMs) return hit.data;
    if (inflight.has(key)) return inflight.get(key);

    const p = loader()
        .then(data => { cache.set(key, { ts: Date.now(), data }); return data; })
        .finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
}
setInterval(() => {
    const now = Date.now();
    for (const [k, v] of cache) if (now - v.ts > 6 * 3600000) cache.delete(k);
}, 3600000).unref();

/* =========================================================================
 * 5. Anti-SSRF  (logique dans lib/ssrf.js)
 * ===================================================================== */
const { assertSafeUrl } = createGuard({
    allowlist: (process.env.OUTBOUND_ALLOWLIST || '').split(','),
    allowPrivate: process.env.ALLOW_PRIVATE_NET === '1'
});

/** Suit jusqu'à 3 redirections en revalidant chaque saut (une redirection peut viser un hôte interne). */
async function guardedFetch(rawUrl, options) {
    const { timeout = 6000, headers = {}, maxHops = 3, method = 'GET', body } = options || {};
    let url = await assertSafeUrl(rawUrl);
    let currentMethod = method;
    let currentBody = body;

    for (let hop = 0; hop <= maxHops; hop++) {
        const init = {
            method: currentMethod,
            redirect: 'manual',
            signal: AbortSignal.timeout(timeout),
            headers: Object.assign({ 'User-Agent': 'OSM-Dashboard/1.0' }, headers)
        };
        if (currentBody !== undefined && currentMethod !== 'GET' && currentMethod !== 'HEAD') {
            init.body = currentBody;
        }
        const res = await fetch(url, init);
        const loc = res.headers.get('location');
        if (res.status >= 300 && res.status < 400 && loc) {
            url = await assertSafeUrl(new URL(loc, url).href);
            // 303 passe en GET ; 307/308 conservent méthode et corps.
            if (res.status === 303) { currentMethod = 'GET'; currentBody = undefined; }
            continue;
        }
        return res;
    }
    throw new Error('Trop de redirections');
}

/** Hôtes en dur (github.com, open-meteo, rdap.org, ipify) : l'utilisateur ne contrôle pas l'hôte, pas de risque SSRF. */
async function trustedFetch(url, options) {
    const { timeout = 6000, headers = {} } = options || {};
    const res = await fetch(url, {
        redirect: 'follow',
        signal: AbortSignal.timeout(timeout),
        headers: Object.assign({ 'User-Agent': 'OSM-Dashboard/1.0', 'Accept': 'application/json' }, headers)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
}

/* =========================================================================
 * 6. Authentification
 * ===================================================================== */

/* Thème public (non authentifié) : uniquement de quoi habiller la page de
 * connexion aux couleurs du dashboard. On n'expose QUE le thème et le titre —
 * jamais les pages, les widgets ou quoi que ce soit de sensible. */
app.get('/api/public-theme', async (req, res) => {
    const cfg = await readConfig();
    res.json({
        theme: cfg.theme || {},
        title: (cfg.meta && cfg.meta.title) || 'OSM-Dashboard',
        favicon: (cfg.meta && cfg.meta.favicon) || ''
    });
});

app.post('/login', loginLimiter, async (req, res) => {
    const body = req.body || {};
    const user = users.authenticate(body.username, body.password);

    if (!user) {
        registerFailure(req.ip);
        audit.journaliser(String(body.username || 'anonyme'), 'login_echec', 'session', req.ip, null);
        // Redirection vers la page de connexion stylée (?error=1), plutôt qu'une
        // page HTML brute. Message générique : on ne révèle pas quel champ est faux.
        return res.redirect('/login.html?error=1');
    }
    attempts.delete(req.ip);
    await users.touchLogin(user.id);
    audit.journaliser(user.username, 'login', 'session', req.ip, null);

    req.session.regenerate(err => {                   // anti session fixation
        if (err) return res.status(500).send('Erreur de session');
        req.session.userId = user.id;
        req.session.epoch = user.sessionEpoch;        // sert à la révocation immédiate
        res.redirect('/');
    });
});

/* =========================================================================
 * 6 bis. Compte courant & gestion des utilisateurs
 * ===================================================================== */
app.get('/api/me', requireAuth, (req, res) => {
    res.json(Object.assign(publicUser(req.user), {
        csrf: tokenFor(req.session),                       // S3 : jeton exposé au client
        defaultPassword: !!req.user.defaultPassword,       // S15 : bandeau côté client
        can: {
            editDashboard: can(req.user, 'editDashboard'),
            manageUsers: can(req.user, 'manageUsers'),
            seeSystem: canSeeSystem(req.user)
        }
    }));
});

/** Changement de son propre mot de passe : l'ancien est exigé. */
app.post('/api/me/password', requireAuth, csrfProtection, async (req, res) => {
    const { current, next: newPwd } = req.body || {};
    try {
        await users.changeOwnPassword(req.user.id, current, newPwd);
        // Sa propre session vient d'être invalidée : on la reconstruit, sinon il
        // serait déconnecté juste après avoir changé son mot de passe.
        req.session.epoch = users.byId(req.user.id).sessionEpoch;
        audit.journaliser(req.user.username, 'mot_de_passe', 'utilisateur', req.user.id, null);
        res.json({ ok: true });
    } catch (err) {
        res.status(400).json({ error: err.message });
    }
});

/** Liste légère des noms actifs (pour l'assignation Kanban des éditeurs/lecteurs). */
app.get('/api/users/names', requireAuth, (req, res) => {
    res.json({ users: users.activeNames() });
});

app.get('/api/users', requireAuth, requireCap('manageUsers'), (req, res) => {
    res.json({ users: users.all(), roles: ROLES, me: req.user.id });
});

app.post('/api/users', requireAuth, csrfProtection, requireCap('manageUsers'), async (req, res) => {
    try {
        const created = await users.create(req.body || {});
        audit.journaliser(req.user.username, 'creer', 'utilisateur', created.id, `${created.username} (${created.role})`);
        res.json(created);
    } catch (err) {
        res.status(400).json({ error: err.message });
    }
});

app.patch('/api/users/:id', requireAuth, csrfProtection, requireCap('manageUsers'), async (req, res) => {
    try {
        const updated = await users.update(req.user.id, req.params.id, req.body || {});
        audit.journaliser(req.user.username, 'modifier', 'utilisateur', updated.id, updated.username);
        res.json(updated);
    } catch (err) {
        res.status(400).json({ error: err.message });
    }
});

app.delete('/api/users/:id', requireAuth, csrfProtection, requireCap('manageUsers'), async (req, res) => {
    try {
        await users.remove(req.user.id, req.params.id);
        audit.journaliser(req.user.username, 'corbeille', 'utilisateur', req.params.id, null);
        res.json({ ok: true });
    } catch (err) {
        res.status(400).json({ error: err.message });
    }
});

app.get('/api/users/trash', requireAuth, requireCap('manageUsers'), (req, res) => {
    res.json({ users: users.trash() });
});

app.post('/api/users/:id/restore', requireAuth, csrfProtection, requireCap('manageUsers'), async (req, res) => {
    try {
        const restored = await users.restore(req.params.id);
        audit.journaliser(req.user.username, 'restaurer', 'utilisateur', restored.id, restored.username);
        res.json(restored);
    } catch (err) {
        res.status(400).json({ error: err.message });
    }
});

// S3 : déconnexion uniquement par POST protégé par CSRF (évite le logout CSRF par GET).
app.get('/logout', (req, res) => res.status(405).json({ error: 'Méthode non autorisée' }));
app.post('/logout', requireAuth, csrfProtection, (req, res) => {
    const who = req.user ? req.user.username : 'anonyme';
    audit.journaliser(who, 'logout', 'session', req.ip, null);
    req.session.destroy(() => {
        if ((req.headers.accept || '').includes('application/json')) return res.json({ ok: true });
        res.redirect('/login.html');
    });
});

/* =========================================================================
 * 7. API configuration & historique de sauvegardes
 * ===================================================================== */

/** Masque les secrets (jetons Suite OSM, URL de webhook) avant envoi au navigateur. */
function sanitizeConfigForClient(rawCfg) {
    const cfg = JSON.parse(JSON.stringify(rawCfg || defaultConfig()));
    if (cfg.alerts && typeof cfg.alerts === 'object') {
        const hasWebhook = !!cfg.alerts.webhookUrl;
        cfg.alerts.hasWebhook = hasWebhook;
        cfg.alerts.webhookUrl = '';
    }
    if (Array.isArray(cfg.pages)) {
        for (const p of cfg.pages) {
            if (!Array.isArray(p.blocks)) continue;
            for (const b of p.blocks) {
                if (b && b.token) {
                    b.hasToken = true;
                    delete b.token;
                }
            }
        }
    }
    return cfg;
}

/**
 * Réinjecte côté serveur les secrets déjà enregistrés quand le client renvoie
 * un champ vide (non modifié), sauf effacement explicite (clearToken / clearWebhook).
 */
function mergePreservedSecrets(incoming, current) {
    const cfg = JSON.parse(JSON.stringify(incoming));
    // Le jeton n'est réinjecté que si le widget vise toujours le même outil à la
    // même adresse : sinon un éditeur pourrait rediriger un widget vers un serveur
    // à lui et y recevoir le jeton enregistré par l'administrateur.
    const existingTokens = new Map();
    const sameTarget = (a, b) => String(a.url || '').trim() === String(b.url || '').trim()
        && String(a.tool || '') === String(b.tool || '');
    for (const p of (current.pages || [])) {
        for (const b of (p.blocks || [])) {
            if (b && b.id != null && b.token) existingTokens.set(String(b.id), b);
        }
    }
    if (Array.isArray(cfg.pages)) {
        for (const p of cfg.pages) {
            if (!Array.isArray(p.blocks)) continue;
            for (const b of p.blocks) {
                if (!b) continue;
                delete b.hasToken;
                if (b.clearToken) {
                    delete b.token;
                    delete b.clearToken;
                } else if (!b.token && existingTokens.has(String(b.id))) {
                    const prev = existingTokens.get(String(b.id));
                    if (sameTarget(prev, b)) b.token = prev.token;
                }
            }
        }
    }
    if (cfg.alerts && typeof cfg.alerts === 'object') {
        delete cfg.alerts.hasWebhook;
        if (cfg.alerts.clearWebhook) {
            cfg.alerts.webhookUrl = '';
            delete cfg.alerts.clearWebhook;
        } else if (!cfg.alerts.webhookUrl && current.alerts && current.alerts.webhookUrl) {
            cfg.alerts.webhookUrl = current.alerts.webhookUrl;
        }
    }
    return cfg;
}

app.get('/api/config', requireAuth, async (req, res) => {
    try {
        const raw = JSON.parse(await fsp.readFile(CONFIG_FILE, 'utf8'));
        res.json(sanitizeConfigForClient(raw));
    } catch (err) {
        console.error('config.json illisible :', err.message);
        res.json(sanitizeConfigForClient(defaultConfig()));    // secours : ne casse pas l'interface
    }
});

let writeQueue = Promise.resolve();
function writeConfigAtomic(cfg) {
    // Récupération après échec : une erreur disque transitoire ne bloque pas la suite.
    writeQueue = writeQueue.catch(() => {}).then(async () => {
        const tmp = CONFIG_FILE + '.tmp';
        await fsp.writeFile(tmp, JSON.stringify(cfg, null, 2), 'utf8');
        await fsp.rename(tmp, CONFIG_FILE);           // écriture atomique
    });
    return writeQueue;
}

app.post('/api/config', requireAuth, csrfProtection, requireCap('editDashboard'), async (req, res) => {
    const error = validateConfig(req.body);
    if (error) return res.status(400).json({ error });
    try {
        const current = await readConfig();
        const currentRev = Number.isInteger(current._rev) ? current._rev : 0;
        const rawClientRev = req.body._rev !== undefined ? req.body._rev : req.headers['x-config-rev'];
        const force = req.query.force === '1' || req.query.reason === 'import';

        // Contrôle de concurrence optimiste : évite l'écrasement silencieux en multi-éditeurs.
        if (!force && rawClientRev !== undefined && rawClientRev !== '') {
            const clientRev = Number(rawClientRev);
            if (Number.isInteger(clientRev) && currentRev > 0 && clientRev !== currentRev) {
                return res.status(409).json({
                    error: 'Configuration modifiée entre-temps par un autre utilisateur. Recharge la page avant de réessayer.',
                    currentRev
                });
            }
        }

        // Sauvegarde automatique avant un import ou périodiquement (toutes les 15 min d'activité).
        if (req.query.reason === 'import') {
            try { backups.makeBackup('avant-import'); } catch { /* non bloquant */ }
        } else if (backups.lastBackupAge() > 15 * 60 * 1000) {
            try { backups.makeBackup('automatique'); } catch { /* non bloquant */ }
        }

        const merged = mergePreservedSecrets(req.body, current);
        merged._rev = currentRev + 1;
        await writeConfigAtomic(merged);
        if (req.query.reason === 'import') {
            audit.journaliser(req.user.username, 'importer', 'config', null, `rev ${merged._rev}`);
        }
        res.json({ success: true, rev: merged._rev });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Sauvegarde impossible' });
    }
});

/* ---- Historique & restauration de la configuration (lib/common/backup.js) ---- */
const BACKUP_NAME_RE = /^backup-[0-9TZ-]+\.json$/;

app.get('/api/backups', requireAuth, requireCap('editDashboard'), (req, res) => {
    const list = backups.backupList().map(b => {
        const parsed = readJSON(path.join(BACKUPS_DIR, b.file), {});
        return Object.assign({}, b, { reason: parsed.reason || 'automatique' });
    });
    res.json({ backups: list });
});

app.post('/api/backups', requireAuth, csrfProtection, requireCap('editDashboard'), (req, res) => {
    try {
        const reason = String((req.body && req.body.reason) || 'manuelle').slice(0, 60);
        const file = backups.makeBackup(reason);
        audit.journaliser(req.user.username, 'sauvegarder', 'config', file, reason);
        res.json({ ok: true, file });
    } catch (err) {
        res.status(500).json({ error: 'Création de sauvegarde impossible' });
    }
});

app.post('/api/backups/:file/restore', requireAuth, csrfProtection, requireCap('editDashboard'), async (req, res) => {
    const name = path.basename(String(req.params.file || ''));
    if (!BACKUP_NAME_RE.test(name)) return res.status(400).json({ error: 'Nom de sauvegarde invalide' });
    const full = path.join(BACKUPS_DIR, name);
    if (!fs.existsSync(full)) return res.status(404).json({ error: 'Sauvegarde introuvable' });

    try {
        const snap = JSON.parse(await fsp.readFile(full, 'utf8'));
        const cfg = snap && snap.config ? snap.config : snap;
        const err = validateConfig(cfg);
        if (err) return res.status(400).json({ error: `Sauvegarde invalide : ${err}` });

        try { backups.makeBackup('avant-restauration'); } catch { /* non bloquant */ }
        const current = await readConfig();
        cfg._rev = (Number.isInteger(current._rev) ? current._rev : 0) + 1;
        await writeConfigAtomic(cfg);
        audit.journaliser(req.user.username, 'restaurer', 'config', name, `rev ${cfg._rev}`);
        res.json({ ok: true, rev: cfg._rev });
    } catch (err) {
        res.status(500).json({ error: 'Restauration impossible' });
    }
});

/* =========================================================================
 * 8. Widget SysInfo (module os natif)
 * ===================================================================== */

// En conteneur, le module `os`mesure le CONTENEUR, pas la machine hôte.
// On le détecte pour le signaler honnêtement au lieu d'afficher des chiffres
// trompeurs. (Le widget Disques, lui, peut viser l'hôte via un montage /host.)
const IN_CONTAINER = fs.existsSync('/.dockerenv') || process.env.OSM_DATA_DIR === '/data';

function snapshot() {
    const total = os.totalmem(), free = os.freemem();
    return {
        ramUsed: ((total - free) / 1073741824).toFixed(2),
        ramTotal: (total / 1073741824).toFixed(2),
        ramPercent: Math.round(((total - free) / total) * 100),
        cpuLoad: Math.min(100, Math.round((os.loadavg()[0] / os.cpus().length) * 100)),
        uptime: Math.round(os.uptime() / 3600),
        host: os.hostname(),
        platform: `${os.type()} ${os.release()}`,
        container: IN_CONTAINER   // le client peut afficher « (conteneur) »
    };
}

/* Historique glissant pour les sparklines : 120 points × 30 s = 1 heure.
 * Échantillonné en continu, indépendamment des requêtes du navigateur —
 * la courbe est donc complète même si l'onglet vient d'être ouvert. */
const HISTORY = [];
const HISTORY_MAX = 120;

function sampleSystem() {
    const s = snapshot();
    HISTORY.push({ t: Date.now(), cpu: s.cpuLoad, ram: s.ramPercent });
    if (HISTORY.length > HISTORY_MAX) HISTORY.shift();
}
sampleSystem();
setInterval(sampleSystem, 30000).unref();

app.get('/api/sysinfo', requireAuth, requireSystem, (req, res) => {
    res.json(Object.assign(snapshot(), {
        history: HISTORY.map(h => ({ cpu: h.cpu, ram: h.ram })),
        // Sous Windows os.loadavg() renvoie toujours 0 : on le signale au client.
        cpuSupported: process.platform !== 'win32'
    }));
});

/* =========================================================================
 * 8 bis. Widget Disques — fs.statfs, natif, zéro dépendance
 * ===================================================================== */

/** Liste les points de montage réels (on écarte les pseudo-systèmes de fichiers). */
/* En conteneur, monter l'hôte sur /host (voir docker-compose.yml) permet au
 * widget Disques de surveiller les vrais volumes de la machine plutôt que le
 * système de fichiers du conteneur. HOST_PREFIX vaut '/host' dans ce cas. */
const HOST_PREFIX = fs.existsSync('/host/proc/mounts') ? '/host' : '';

async function listMounts() {
    if (process.platform === 'win32') {
        const drives = [];
        for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
            const p = `${letter}:\\`;
            try { await fsp.access(p); drives.push(p); } catch { /* lecteur absent */ }
        }
        return drives.length ? drives : ['C:\\'];
    }
    try {
        // Depuis /host/proc/mounts si l'hôte est monté, sinon /proc/mounts local.
        const raw = await fsp.readFile(`${HOST_PREFIX}/proc/mounts`, 'utf8');
        const netFs = new Set(['zfs', 'btrfs', 'nfs', 'nfs4', 'cifs', 'fuse.sshfs']);
        const seen = new Set();
        const mounts = [];

        for (const line of raw.split('\n')) {
            const [dev, mnt, fstype] = line.split(/\s+/);
            if (!mnt || !fstype) continue;
            // On ne garde que les vrais périphériques bloc et les FS réseau/pool.
            if (!/^\/dev\//.test(dev) && !netFs.has(fstype)) continue;
            const clean = mnt.replace(/\\040/g, ' ');
            if (seen.has(clean)) continue;
            seen.add(clean);
            mounts.push(clean);
        }
        return mounts.length ? mounts : ['/'];
    } catch {
        return ['/'];   // macOS et conteneurs minimalistes n'ont pas /proc/mounts
    }
}

/** Traduit un point de montage hôte vers son chemin réel dans le conteneur. */
const resolveMount = (m) => (HOST_PREFIX && m.startsWith('/') && m !== '/')
    ? HOST_PREFIX + m
    : (HOST_PREFIX && m === '/') ? HOST_PREFIX : m;

/** Producteur de données réutilisé par la route ET par le moteur d'alertes. */
async function getDisks(mountsParam) {
    const wanted = String(mountsParam || '').split(',').map(s => s.trim()).filter(Boolean);
    return cached(`disks:${wanted.join('|')}`, 30000, async () => {
        const mounts = wanted.length ? wanted : await listMounts();
        const out = [];

        for (const mount of mounts) {
            try {
                // En conteneur avec /host monté, on interroge le chemin réel,
                // mais on affiche le point de montage de l'hôte (« / », pas « /host »).
                const st = await fsp.statfs(resolveMount(mount));
                const total = st.blocks * st.bsize;
                const free = st.bavail * st.bsize;    // bavail = dispo pour un utilisateur non-root

                // On écarte les montages minuscules (bind-mounts, squashfs, images
                // en lecture seule) : sous 1 Go, ce n'est pas un disque à surveiller.
                if (total < 1073741824) continue;

                out.push({
                    mount,
                    totalGb: +(total / 1073741824).toFixed(1),
                    freeGb: +(free / 1073741824).toFixed(1),
                    usedGb: +((total - free) / 1073741824).toFixed(1),
                    percent: Math.round(((total - free) / total) * 100)
                });
            } catch { /* montage inaccessible : on l'ignore silencieusement */ }
        }
        if (!out.length) throw new Error('Aucun point de montage lisible');
        return out.sort((a, b) => b.percent - a.percent);   // les plus remplis en premier
    });
}

app.get('/api/disks', requireAuth, requireSystem, async (req, res) => {
    try { res.json(await getDisks(req.query.mounts)); }
    catch (err) { res.status(502).json({ error: err.message }); }
});

/* =========================================================================
 * 9. Widget Docker (dockerode — dépendance optionnelle)
 * ===================================================================== */
let dockerClient = null;
let dockerError = 'Module « dockerode » absent. Installe-le : npm install dockerode';
try {
    const Docker = require('dockerode');
    dockerClient = new Docker({ socketPath: process.env.DOCKER_SOCKET || '/var/run/docker.sock' });
    dockerError = null;
} catch { /* module absent : le widget renverra 501 */ }

async function getDocker() {
    if (!dockerClient) throw new Error(dockerError);
    const list = await cached('docker', 5000, () => dockerClient.listContainers({ all: true }));
    return list.map(c => ({
        name: (c.Names && c.Names[0] ? c.Names[0] : c.Id.slice(0, 12)).replace(/^\//, ''),
        image: c.Image,
        state: c.State,     // running | exited | paused | created | restarting
        status: c.Status    // "Up 2 days", "Exited (0) 3 hours ago"
    }));
}

app.get('/api/docker', requireAuth, requireSystem, async (req, res) => {
    if (!dockerClient) return res.status(501).json({ error: dockerError });
    try {
        res.json(await getDocker());
    } catch (err) {
        // EACCES : le process n'est pas dans le groupe docker
        const hint = err.code === 'EACCES'
            ? "Accès refusé au socket Docker. Ajoute l'utilisateur au groupe docker : sudo usermod -aG docker $USER (puis reconnexion)"
            : err.code === 'ENOENT'
                ? `Socket Docker introuvable (${process.env.DOCKER_SOCKET || '/var/run/docker.sock'})`: err.message;
        res.status(502).json({ error: hint });
    }
});

/* =========================================================================
 * 10. Widget SNMP (net-snmp — dépendance optionnelle)
 *     Le SNMP vise par nature le LAN : les adresses privées sont autorisées ici.
 *     La communauté reste côté serveur, jamais exposée au navigateur.
 * ===================================================================== */
let snmpLib = null;
try { snmpLib = require('net-snmp'); } catch { /* optionnel */ }

const OID = {
    sysName: '1.3.6.1.2.1.1.5.0',
    sysUpTime: '1.3.6.1.2.1.1.3.0',
    ifTable: '1.3.6.1.2.1.2.2',
    ifXTable: '1.3.6.1.2.1.31.1.1.1',
    cols: { descr: 2, operStatus: 8, inOctets: 10, outOctets: 16 },
    xCols: { hcIn: 6, hcOut: 10 }
};
const snmpSamples = new Map();   // "host:ifIndex" -> { ts, in, out } : sert à calculer un débit
const SNMP_SAMPLES_MAX = 2000;
setInterval(() => {
    const cutoff = Date.now() - 3600000;
    for (const [k, v] of snmpSamples) if (v.ts < cutoff) snmpSamples.delete(k);
}, 15 * 60000).unref();

const snmpGet = (session, oids) => new Promise((resolve, reject) =>
    session.get(oids, (err, vb) => err ? reject(err) : resolve(vb)));

const snmpTable = (session, oid, columns) => new Promise((resolve, reject) =>
    session.tableColumns(oid, columns, (err, table) => err ? reject(err) : resolve(table)));

function parseCounter(val) {
    if (Buffer.isBuffer(val)) {
        // Counter64 renvoyé en Buffer big-endian par net-snmp
        let n = 0n;
        for (const byte of val) n = (n << 8n) + BigInt(byte);
        return Number(n);
    }
    return Number(val || 0);
}

function formatUptime(ticks) {
    const s = Math.floor(Number(ticks) / 100);           // les TimeTicks SNMP sont en centièmes de seconde
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    return d ? `${d} j ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
}
const toMbps = (octets, ms) => ms <= 0 ? '—' : ((octets * 8) / (ms / 1000) / 1e6).toFixed(1) + ' Mbps';

app.get('/api/snmp', requireAuth, requireSystem, async (req, res) => {
    if (!snmpLib) return res.status(501).json({ error: 'Module « net-snmp » absent. Installe-le : npm install net-snmp' });

    const host = String(req.query.host || '').trim();
    if (!/^[a-z0-9.\-:]{1,255}$/i.test(host)) return res.status(400).json({ error: 'Hôte SNMP invalide' });

    const community = process.env.SNMP_COMMUNITY || 'public';
    try {
        const data = await cached(`snmp:${host}`, 15000, async () => {
            let session = null;
            try {
                session = snmpLib.createSession(host, community, { timeout: 3000, retries: 1, version: snmpLib.Version2c });

                const sys = await snmpGet(session, [OID.sysName, OID.sysUpTime]);
                const device = sys[0] && sys[0].value ? sys[0].value.toString() : host;
                const uptime = formatUptime(sys[1] && sys[1].value ? sys[1].value : 0);

                const table = await snmpTable(session, OID.ifTable, Object.values(OID.cols));
                // Compteurs 64 bits (ifXTable) : évite le débordement toutes les 34 s en gigabit ; repli 32 bits si absent.
                let xTable = null;
                try { xTable = await snmpTable(session, OID.ifXTable, Object.values(OID.xCols)); } catch { /* repli 32 bits */ }
                const now = Date.now();

                const interfaces = Object.entries(table).map(([idx, row]) => {
                    const name = row[OID.cols.descr] ? row[OID.cols.descr].toString() : `if${idx}`;
                    const xRow = xTable && xTable[idx];
                    const inO = xRow && xRow[OID.xCols.hcIn] !== undefined
                        ? parseCounter(xRow[OID.xCols.hcIn])
                        : parseCounter(row[OID.cols.inOctets]);
                    const outO = xRow && xRow[OID.xCols.hcOut] !== undefined
                        ? parseCounter(xRow[OID.xCols.hcOut])
                        : parseCounter(row[OID.cols.outOctets]);

                    const key = `${host}:${idx}`;
                    const prev = snmpSamples.get(key);
                    if (snmpSamples.size >= SNMP_SAMPLES_MAX && !snmpSamples.has(key)) {
                        snmpSamples.delete(snmpSamples.keys().next().value);
                    }
                    snmpSamples.set(key, { ts: now, in: inO, out: outO });

                    // Premier échantillon : aucun débit calculable, on attend le suivant (« … »).
                    const dt = prev ? now - prev.ts : 0;
                    return {
                        name,
                        status: Number(row[OID.cols.operStatus]) === 1 ? 'up' : 'down',
                        in: prev && inO >= prev.in ? toMbps(inO - prev.in, dt) : '…',
                        out: prev && outO >= prev.out ? toMbps(outO - prev.out, dt) : '…'
                    };
                }).filter(i => !/^(lo|null)/i.test(i.name));   // on masque loopback et pseudo-interfaces

                return { device, uptime, interfaces };
            } finally {
                try { if (session) session.close(); } catch { /* ignore */ }
            }
        });
        res.json(data);
    } catch (err) {
        res.status(502).json({ error: `SNMP injoignable (${err.message}). Vérifie l'IP, l'UDP/161 et SNMP_COMMUNITY.` });
    }
});

/* =========================================================================
 * 11. Widget Moniteur Ping
 * ===================================================================== */
async function pingUrl(url) {
    return cached(`ping:${url}`, 30000, async () => {
        const started = Date.now();
        try {
            const r = await guardedFetch(url, { timeout: 3000 });
            return { ok: r.status < 400, status: r.status, ms: Date.now() - started };
        } catch (err) {
            return { ok: false, error: err.message };
        }
    });
}

app.get('/api/ping', requireAuth, requireKnownTarget('url'), async (req, res) => {
    res.json(await pingUrl(String(req.query.url || '')));
});

/* =========================================================================
 * 12. Widget StatPing
 * ===================================================================== */
async function getStatping(rawUrl) {
    const base = String(rawUrl || '').replace(/\/+$/, '');
    return cached(`statping:${base}`, 30000, async () => {
        const target = new URL('/api/services', base).href;
        const response = await guardedFetch(target, { timeout: 5000, headers: { Accept: 'application/json' } });
        if (!response.ok) throw new Error(`StatPing a répondu ${response.status}`);

        const data = await response.json();
        const list = Array.isArray(data) ? data : (data.output || []);
        return list.map(s => ({
            name: s.name,
            online: !!s.online,
            ping: Math.round((s.latency || 0) / 1000),   // StatPing renvoie des microsecondes
            uptime: s.online_24_hours != null ? s.online_24_hours : null
        }));
    });
}

app.get('/api/statping', requireAuth, requireKnownTarget('url'), async (req, res) => {
    try { res.json(await getStatping(req.query.url)); }
    catch (err) { res.status(502).json({ error: err.message }); }
});

/* =========================================================================
 * 13. Widget Flux RSS / Alertes CVE — parseur maison, sans dépendance
 *     Remplace rss2json.com : plus de fuite d'URL, plus de quota tiers.
 * ===================================================================== */
app.get('/api/rss', requireAuth, requireKnownTarget('url'), async (req, res) => {
    const url = String(req.query.url || '');
    try {
        const feed = await cached(`rss:${url}`, 5 * 60000, async () => {
            const response = await guardedFetch(url, {
                timeout: 8000,
                headers: { Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*' }
            });
            if (!response.ok) throw new Error(`Le flux a répondu ${response.status}`);

            const xml = await response.text();
            if (!isFeed(xml)) throw new Error("Ce n'est pas un flux RSS/Atom");

            const parsed = parseFeed(xml);
            if (!parsed.items.length) throw new Error('Flux vide ou illisible');

            // Gravité, identifiants CVE et produit concerné. Sans effet sur un flux
            // non-sécurité : les champs restent vides et le widget RSS les ignore.
            return enrichSecurity(parsed);
        });
        res.json(feed);
    } catch (err) {
        res.status(502).json({ error: err.message });
    }
});

/* =========================================================================
 * 14. Widget GitHub — proxifié (60 req/h anonyme -> 5000 req/h avec GITHUB_TOKEN)
 * ===================================================================== */
app.get('/api/github', requireAuth, async (req, res) => {
    const repo = String(req.query.repo || '')
        .replace(/^https?:\/\/github\.com\//i, '')
        .replace(/\/+$/, '');

    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
        return res.status(400).json({ error: 'Format attendu : owner/repo' });
    }
    try {
        const commits = await cached(`gh:${repo}`, 5 * 60000, () => trustedFetch(
            `https://api.github.com/repos/${repo}/commits?per_page=6`,
            {
                headers: Object.assign(
                    { Accept: 'application/vnd.github+json' },
                    process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`} : {}
                )
            }
        ));
        if (!Array.isArray(commits)) throw new Error('Dépôt introuvable ou privé');

        res.json(commits.map(c => ({
            author: (c.commit && c.commit.author && c.commit.author.name) || (c.author && c.author.login) || '?',
            message: ((c.commit && c.commit.message) || '').split('\n')[0],
            date: (c.commit && c.commit.author && c.commit.author.date) || null,
            url: c.html_url
        })));
    } catch (err) {
        const msg = /404/.test(err.message) ? 'Dépôt introuvable ou privé'
            : /403/.test(err.message) ? 'Quota GitHub atteint (définis GITHUB_TOKEN)'
                : err.message;
        res.status(502).json({ error: msg });
    }
});

/* =========================================================================
 * 15. Widget Horloge & Météo (Open-Meteo, sans clé)
 * ===================================================================== */
const WMO = {
    0: 'Ciel dégagé', 1: 'Peu nuageux', 2: 'Partiellement nuageux', 3: 'Couvert',
    45: 'Brouillard', 48: 'Brouillard givrant', 51: 'Bruine légère', 53: 'Bruine',
    55: 'Bruine dense', 56: 'Bruine verglaçante', 57: 'Bruine verglaçante',
    61: 'Pluie faible', 63: 'Pluie', 65: 'Pluie forte', 66: 'Pluie verglaçante',
    67: 'Pluie verglaçante', 71: 'Neige faible', 73: 'Neige', 75: 'Neige forte',
    77: 'Grains de neige', 80: 'Averses', 81: 'Averses', 82: 'Fortes averses',
    85: 'Averses de neige', 86: 'Averses de neige', 95: 'Orage',
    96: 'Orage grêleux', 99: 'Orage violent'
};

app.get('/api/weather', requireAuth, async (req, res) => {
    const city = String(req.query.city || '').trim();
    if (!city) return res.status(400).json({ error: 'Ville manquante' });
    try {
        const data = await cached(`weather:${city.toLowerCase()}`, 15 * 60000, async () => {
            const geo = await trustedFetch(
                `https://geocoding-api.open-meteo.com/v1/search?count=1&language=fr&name=${encodeURIComponent(city)}`);
            if (!geo.results || !geo.results.length) throw new Error('Ville inconnue');

            const g = geo.results[0];
            const w = await trustedFetch(
                `https://api.open-meteo.com/v1/forecast?latitude=${g.latitude}&longitude=${g.longitude}&current_weather=true`);
            const cw = w.current_weather || {};
            return {
                city: g.name,
                country: g.country_code || '',
                temp: cw.temperature,
                wind: cw.windspeed,
                label: WMO[cw.weathercode] || '—'
            };
        });
        res.json(data);
    } catch (err) {
        res.status(502).json({ error: err.message });
    }
});

/* =========================================================================
 * 16. Widget Public IP — vue serveur : l'IP de ta box, pas celle du navigateur
 * ===================================================================== */
app.get('/api/publicip', requireAuth, async (req, res) => {
    try {
        const data = await cached('publicip', 30 * 60000, () => trustedFetch('https://api.ipify.org?format=json'));
        res.json({ ip: data.ip });
    } catch (err) {
        res.status(502).json({ error: 'IP publique indisponible' });
    }
});

/* =========================================================================
 * 17. Widget Domain Monitor — RDAP (gratuit, sans clé), ou WhoAPI si WHOAPI_KEY
 * ===================================================================== */
async function getDomain(raw) {
    const domain = String(raw || '').trim().toLowerCase()
        .replace(/^https?:\/\//, '').replace(/\/.*$/, '');

    if (!/^([a-z0-9](-?[a-z0-9])*\.)+[a-z]{2,}$/i.test(domain)) {
        throw new Error('Nom de domaine invalide');
    }

    return cached(`domain:${domain}`, 12 * 3600000, async () => {
        if (process.env.WHOAPI_KEY) {
            const w = await trustedFetch('https://api.whoapi.com/?r=whois'
                + `&domain=${encodeURIComponent(domain)}`+ `&apikey=${encodeURIComponent(process.env.WHOAPI_KEY)}`);
            if (w.status !== '0') throw new Error(w.status_desc || 'Erreur WhoAPI');
            return {
                domain,
                status: w.registered ? 'registered' : 'available',
                created: w.date_created || null,
                expires: w.date_expires || null,
                registrar: w.whois_name || w.registrar_name || '—',
                source: 'WhoAPI'
            };
        }

        // RDAP : successeur standard du WHOIS, public et sans clé
        const r = await trustedFetch(`https://rdap.org/domain/${encodeURIComponent(domain)}`, {
            headers: { Accept: 'application/rdap+json, application/json' }
        });
        const event = (type) => {
            const e = (r.events || []).find(x => x.eventAction === type);
            return e ? e.eventDate : null;
        };
        const registrar = (r.entities || []).find(e => (e.roles || []).includes('registrar'));
        const vcard = registrar && registrar.vcardArray && registrar.vcardArray[1];
        const fn = vcard && vcard.find(f => f[0] === 'fn');

        return {
            domain,
            status: (r.status || ['registered']).join(', '),
            created: event('registration'),
            expires: event('expiration'),
            registrar: fn ? fn[3] : '—',
            source: 'RDAP'
        };
    });
}

app.get('/api/domain', requireAuth, async (req, res) => {
    try {
        res.json(await getDomain(req.query.domain));
    } catch (err) {
        if (/invalide/.test(err.message)) return res.status(400).json({ error: err.message });
        const msg = /404/.test(err.message)
            ? "Domaine non enregistré, ou TLD sans serveur RDAP public (certains ccTLD comme .fr n'en exposent pas)"
            : err.message;
        res.status(502).json({ error: msg });
    }
});

/* =========================================================================
 * 17 bis. Widget Uptime Kuma
 *     Passe par l'API des pages de statut (/api/status-page/...), qui est
 *     publique : aucune clé, aucun token à stocker.
 * ===================================================================== */
const KUMA_STATUS = { 0: 'down', 1: 'up', 2: 'pending', 3: 'maintenance' };

async function getKuma(rawUrl) {
    const u = new URL(String(rawUrl).trim());
    // Accepte l'URL complète de la page de statut : https://kuma.local/status/mon-slug
    const m = u.pathname.match(/\/status\/([^/?#]+)/);
    const slug = m ? m[1] : 'default';
    const base = u.origin;

    return cached(`kuma:${base}/${slug}`, 30000, async () => {
        const [cfgRes, hbRes] = await Promise.all([
            guardedFetch(`${base}/api/status-page/${slug}`, { timeout: 6000, headers: { Accept: 'application/json' } }),
            guardedFetch(`${base}/api/status-page/heartbeat/${slug}`, { timeout: 6000, headers: { Accept: 'application/json' } })
        ]);
        if (!cfgRes.ok) throw new Error(`Page de statut introuvable (${cfgRes.status}) — vérifie le slug`);
        if (!hbRes.ok) throw new Error(`Heartbeats indisponibles (${hbRes.status})`);

        const cfg = await cfgRes.json();
        const hb = await hbRes.json();
        const beats = hb.heartbeatList || {};
        const uptimes = hb.uptimeList || {};
        const out = [];

        for (const group of (cfg.publicGroupList || [])) {
            for (const mon of (group.monitorList || [])) {
                const list = beats[mon.id] || [];
                const last = list[list.length - 1] || {};
                const up = uptimes[`${mon.id}_24`];

                out.push({
                    name: mon.name,
                    group: group.name || null,
                    status: KUMA_STATUS[last.status] || 'unknown',
                    ping: last.ping != null ? Math.round(last.ping) : null,
                    uptime24: up != null ? +(up * 100).toFixed(2) : null,
                    beats: list.slice(-20).map(b => b.status)   // barre d'historique
                });
            }
        }
        if (!out.length) throw new Error('Aucun moniteur sur cette page de statut');
        return out;
    });
}

app.get('/api/kuma', requireAuth, requireKnownTarget('url'), async (req, res) => {
    try {
        res.json(await getKuma(req.query.url));
    } catch (err) {
        const msg = err instanceof TypeError
            ? 'URL invalide — attendu : https://kuma.exemple.fr/status/mon-slug'
            : err.message;
        res.status(502).json({ error: msg });
    }
});

/* =========================================================================
 * 16 bis. Intégration de la suite OSM (widgets ITAM / GRC / INCIDENT…)
 *     Le dashboard interroge l'endpoint /api/summary d'un autre outil OSM.
 *     Ces outils tournent en INTERNE (localhost, réseau privé) — c'est la
 *     cible attendue, comme Kuma/StatPing. guardedFetch respecte donc
 *     ALLOW_PRIVATE_NET / OUTBOUND_ALLOWLIST : pour un déploiement Docker,
 *     déclarer les hôtes des outils OSM dans OUTBOUND_ALLOWLIST.
 * ===================================================================== */
async function getOsmSummary(tool, baseUrl, token) {
    const tokenHash = crypto.createHash('sha256').update(String(token || '')).digest('hex').slice(0, 12);
    const key = `osm:${tool}:${baseUrl}:${tokenHash}`;
    return cached(key, 30000, () => fetchSummary({
        baseUrl,
        token,
        // On réutilise guardedFetch : anti-SSRF + revalidation des redirections.
        fetcher: async (url, opts) => {
            const r = await guardedFetch(url, { timeout: 5000, headers: opts.headers });
            return { ok: r.ok, status: r.status, json: () => r.json() };
        }
    }));
}

/** Retrouve un bloc dans config.json par son identifiant (toutes pages confondues). */
function findConfigBlock(cfg, blockId) {
    if (!blockId) return null;
    for (const p of (cfg.pages || [])) {
        for (const b of (p.blocks || [])) {
            if (b && String(b.id) === String(blockId)) return b;
        }
    }
    return null;
}

/** Adresse par défaut d'un outil : OSM_<TOOL>_URL si défini ; sinon son port sur
 *  l'hôte (host.docker.internal depuis un conteneur, localhost sinon). */
function defaultOsmUrl(tool) {
    return (process.env[`OSM_${tool.toUpperCase()}_URL`] || '').trim()
        || `http://${IN_CONTAINER ? 'host.docker.internal' : 'localhost'}:${OSM_TOOLS[tool].port}`;
}
/** Jeton de la variable d'environnement : réservé à l'adresse par défaut de l'outil. */
function envOsmToken(tool, baseUrl) {
    const envToken = (process.env[`OSM_${tool.toUpperCase()}_TOKEN`] || '').trim();
    if (!envToken) return undefined;
    const norm = (u) => String(u || '').trim().replace(/\/+$/, '');
    return norm(baseUrl) === norm(defaultOsmUrl(tool)) ? envToken : undefined;
}

app.get('/api/osm-summary', requireAuth, async (req, res) => {
    const blockId = String(req.query.blockId || '').trim();
    let tool = String(req.query.tool || '').trim();
    let baseUrl = String(req.query.url || '').trim();
    let token = String(req.headers['x-osm-token'] || req.query.token || '').trim() || undefined;

    // Widget enregistré : outil, adresse et jeton viennent EXCLUSIVEMENT de la
    // configuration. Accepter l'adresse de la requête permettrait à n'importe quel
    // compte d'envoyer le jeton enregistré vers un serveur de son choix.
    const block = blockId ? findConfigBlock(await readConfig(), blockId) : null;
    if (block) {
        tool = String(block.tool || '').trim();
        baseUrl = String(block.url || '').trim();
        token = block.token ? String(block.token).trim() : undefined;
    } else if (baseUrl && !(await targetAllowedFor(req.user, baseUrl))) {
        return res.status(403).json({ ok: false, error: 'Adresse absente de la configuration', metrics: [], status: 'unknown' });
    }

    if (!OSM_TOOLS[tool]) {
        return res.status(400).json({ ok: false, error: 'Outil OSM inconnu' });
    }
    if (!baseUrl) baseUrl = defaultOsmUrl(tool);
    if (!token) token = envOsmToken(tool, baseUrl);

    const isBlocked = (msg) => /priv|SSRF|bloqu|autoris|interne|interdit|loopback|local/i.test(msg || '');

    try {
        const result = await getOsmSummary(tool, baseUrl, token);
        // fetchSummary attrape l'erreur SSRF et la met dans result.error :
        // on remplace par un message actionnable pour l'utilisateur.
        if (!result.ok && /fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|timeout|abort/i.test(result.error || '')) {
            result.error = 'Injoignable : outil arrêté ou adresse à configurer';
        } else if (!result.ok && isBlocked(result.error)) {
            result.error = "Adresse interne bloquée (anti-SSRF) : active ALLOW_PRIVATE_NET=1 "
                + "ou ajoute l'hôte à OUTBOUND_ALLOWLIST.";
        }
        res.json(result);
    } catch (err) {
        const blocked = isBlocked(err.message);
        res.status(blocked ? 400 : 502).json({
            ok: false,
            error: blocked
                ? "Adresse interne bloquée. Ajoute l'hôte de l'outil à OUTBOUND_ALLOWLIST, ou active ALLOW_PRIVATE_NET."
                : (err.message || 'Injoignable'),
            metrics: [], status: 'down'
        });
    }
});

/* =========================================================================
 * 17 ter. Proxy de favicons (widget Signets)
 *     Le navigateur ne contacte jamais les sites distants : c'est le serveur
 *     qui récupère l'icône, la met en cache 24 h et la ressert en same-origin.
 * ===================================================================== */

/** SVG de repli : une pastille avec l'initiale du domaine. */
function letterIcon(domain) {
    const letter = (domain || '?').replace(/^www\./, '').charAt(0).toUpperCase();
    let hash = 0;
    for (const ch of domain || '?') hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
    const hue = hash % 360;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
        <rect width="64" height="64" rx="14" fill="hsl(${hue},55%,45%)"/>
        <text x="32" y="43" font-size="34" font-family="sans-serif" font-weight="bold"
              fill="#fff" text-anchor="middle">${letter.replace(/[<>&"]/g, '')}</text>
    </svg>`;
}

// On refuse le SVG distant : servi en same-origin, un SVG malveillant deviendrait un XSS.
const ICON_TYPES = /^image\/(png|x-icon|vnd\.microsoft\.icon|jpeg|gif|webp)/i;

app.get('/api/favicon', requireAuth, async (req, res) => {
    let origin = '', host = '';
    try {
        if (!(await targetAllowedFor(req.user, req.query.url))) throw new Error('hôte inconnu');
        const u = await assertSafeUrl(req.query.url);
        origin = u.origin;
        host = u.hostname;
    } catch {
        res.setHeader('Content-Type', 'image/svg+xml');
        return res.send(letterIcon(String(req.query.url || '?')));
    }

    try {
        const icon = await cached(`fav:${origin}`, 24 * 3600000, async () => {
            const candidates = [];

            // 1. On cherche un <link rel="icon"> dans le HTML de la page d'accueil
            try {
                const page = await guardedFetch(origin, { timeout: 5000 });
                if (page.ok) {
                    const html = (await page.text()).slice(0, 60000);
                    const links = html.match(/<link[^>]+rel=["'][^"']*icon[^"']*["'][^>]*>/gi) || [];
                    for (const tag of links) {
                        const href = tag.match(/href=["']([^"']+)["']/i);
                        if (href) { try { candidates.push(new URL(href[1], origin).href); } catch { } }
                    }
                }
            } catch { /* page inaccessible : on tentera quand même /favicon.ico */ }

            // 2. Repli sur l'emplacement historique
            candidates.push(new URL('/favicon.ico', origin).href);

            for (const c of candidates) {
                try {
                    const r = await guardedFetch(c, { timeout: 5000 });
                    if (!r.ok) continue;
                    const ct = (r.headers.get('content-type') || '').split(';')[0].trim();
                    if (!ICON_TYPES.test(ct)) continue;

                    const buf = Buffer.from(await r.arrayBuffer());
                    if (!buf.length || buf.length > 262144) continue;   // 256 Ko max
                    return { ct, b64: buf.toString('base64') };
                } catch { /* candidat suivant */ }
            }
            throw new Error('aucune icône');
        });

        res.setHeader('Content-Type', icon.ct);
        res.setHeader('Cache-Control', 'private, max-age=86400');
        res.send(Buffer.from(icon.b64, 'base64'));
    } catch {
        res.setHeader('Content-Type', 'image/svg+xml');
        res.setHeader('Cache-Control', 'private, max-age=3600');
        res.send(letterIcon(host));
    }
});

/* =========================================================================
 * 17 quater. Alertes
 *     Le moteur (lib/alerts.js) ne fait aucune requête : on lui injecte les
 *     producteurs de données ci-dessus. Ils passent tous par le cache, donc
 *     évaluer les alertes ne surcharge pas les sources.
 * ===================================================================== */
const alertSources = {
    disks: (mounts) => getDisks(mounts),
    sysinfo: async () => snapshot(),
    docker: () => getDocker(),
    ping: (url) => pingUrl(url),
    kuma: (url) => getKuma(url),
    statping: (url) => getStatping(url),
    domain: (d) => getDomain(d),
    osm: (tool, url, token) => {
        if (!OSM_TOOLS[tool]) return null;
        const base = String(url || '').trim() || defaultOsmUrl(tool);
        const tok = String(token || '').trim() || envOsmToken(tool, base);
        return getOsmSummary(tool, base, tok);
    }
};

async function readConfig() {
    try {
        return JSON.parse(await fsp.readFile(CONFIG_FILE, 'utf8'));
    } catch {
        return defaultConfig();
    }
}

/** Alertes issues des widgets système : elles révèlent conteneurs, nom d'hôte, montages. */
const SYSTEM_RULES = new Set(['disk', 'cpu', 'ram', 'docker']);

app.get('/api/alerts', requireAuth, async (req, res) => {
    try {
        const cfg = await readConfig();
        let alerts = await evaluateAlerts(cfg, alertSources);

        // Sans accès système, on ne renvoie pas « Conteneur nginx-proxy arrêté » :
        // ce serait contourner requireSystem par la porte de derrière.
        if (!canSeeSystem(req.user)) {
            alerts = alerts.filter(a => !SYSTEM_RULES.has(a.rule));
        }

        res.json({
            alerts,
            rules: mergeRules((cfg.alerts || {}).rules),
            enabled: (cfg.alerts || {}).enabled !== false
        });
    } catch (err) {
        console.error('Alertes :', err);
        res.status(500).json({ error: 'Évaluation des alertes impossible' });
    }
});

/* ---- Webhooks : Discord, Slack, ou JSON générique (ntfy, Gotify…) ---- */

/** Met le message au format attendu par le service visé, deviné depuis l'URL. */
function webhookPayload(url, alerts) {
    const lines = alerts.map(a =>
        `[${a.severity === 'crit' ? 'CRITIQUE' : 'ALERTE'}] ${a.title}${a.detail ? ` — ${a.detail}` : ''}`);
    const text = `**OSM-Dashboard — ${alerts.length} nouvelle(s) alerte(s)**\n` + lines.join('\n');

    if (/discord(app)?\.com\/api\/webhooks/i.test(url)) return { content: text.slice(0, 1900) };
    if (/hooks\.slack\.com/i.test(url)) return { text: text.slice(0, 3000) };

    // Générique : compatible ntfy, Gotify, n8n, Home Assistant…
    return {
        title: `OSM-Dashboard — ${alerts.length} alerte(s)`,
        message: lines.join('\n'),
        priority: alerts.some(a => a.severity === 'crit') ? 5 : 3,
        alerts
    };
}

async function sendWebhook(url, alerts) {
    // Le webhook est une URL fournie par l'utilisateur : passe par guardedFetch
    // pour revalider chaque redirection contre le SSRF.
    const res = await guardedFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(webhookPayload(url, alerts)),
        timeout: 6000
    });
    if (!res.ok) throw new Error(`Le webhook a répondu ${res.status}`);
    return true;
}

// Test manuel depuis les réglages : réservé aux rôles autorisés à éditer le dashboard.
app.post('/api/alerts/test', requireAuth, csrfProtection, requireCap('editDashboard'), async (req, res) => {
    let url = String((req.body || {}).url || '').trim();
    if (!url) {
        const cfg = await readConfig();
        url = String((cfg.alerts && cfg.alerts.webhookUrl) || '').trim();
    }
    if (!url) return res.status(400).json({ error: 'Aucune URL de webhook renseignée' });
    try {
        await sendWebhook(url, [{
            severity: 'warn',
            title: 'Test de notification',
            detail: 'Si tu lis ceci, ton webhook fonctionne.',
            rule: 'test'
        }]);
        res.json({ ok: true });
    } catch (err) {
        res.status(502).json({ error: err.message });
    }
});

/* ---- Surveillance en tâche de fond : notifie les alertes NOUVELLES ---- */
const notifiedAlerts = new Set();   // clés déjà notifiées, pour ne pas spammer

async function alertWatchLoop() {
    try {
        const cfg = await readConfig();
        const settings = cfg.alerts || {};
        const webhook = settings.webhookUrl;

        if (settings.enabled === false || !settings.notifyWebhook || !webhook) return;

        const alerts = await evaluateAlerts(cfg, alertSources);
        const current = new Set(alerts.map(a => a.key));

        // Une alerte résolue est oubliée : si elle revient, elle re-notifiera.
        for (const key of notifiedAlerts) if (!current.has(key)) notifiedAlerts.delete(key);

        const fresh = alerts.filter(a => !notifiedAlerts.has(a.key));
        if (!fresh.length) return;

        await sendWebhook(webhook, fresh);
        fresh.forEach(a => notifiedAlerts.add(a.key));
        console.log(`${fresh.length} alerte(s) envoyée(s) au webhook`);
    } catch (err) {
        console.error('Webhook :', err.message);
    }
}
setInterval(alertWatchLoop, 60000).unref();

/* =========================================================================
 * 18. Fichiers statiques
 *     Seuls index/login/docs/style/app doivent vivre dans ./public.
 *     server.js, config.json et package.json restent à la racine.
 * ===================================================================== */
app.use(['/index.html', '/docs.html'], requireAuth);
app.use(express.static(PUBLIC_DIR, { index: false, dotfiles: 'deny' }));
app.get('/', requireAuth, (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));

app.use((req, res) => res.status(404).send('Not found'));
app.use((err, req, res, next) => {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur' });    // jamais de stack trace au client
});

const httpServer = app.listen(PORT, () => {
    console.log(`OSM-Dashboard prêt sur http://localhost:${PORT}  (${IS_PROD ? 'production' : 'développement'})`);
    console.log(`Docker : ${dockerClient ? 'activé' : 'désactivé (npm install dockerode)'}`);
    console.log(`SNMP   : ${snmpLib ? 'activé' : 'désactivé (npm install net-snmp)'}`);
    console.log(`GitHub : ${process.env.GITHUB_TOKEN ? 'authentifié (5000 req/h)' : 'anonyme (60 req/h)'}`);
});

// Exporté pour les tests d'intégration, qui doivent pouvoir fermer le serveur.
module.exports = { app, server: httpServer, sessionStore };
