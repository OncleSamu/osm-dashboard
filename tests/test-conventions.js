#!/usr/bin/env node
/*
 * OSM — Vérification des conventions de la suite (CONVENTIONS-SUITE-OSM.md §10)
 * ---------------------------------------------------------------------------
 * Ce fichier est COMMUN à tous les outils de la suite : il doit être identique
 * partout, octet pour octet. Ce qui varie d'un outil à l'autre vit dans
 * `osm-conventions.json`, à la racine du projet.
 *
 * Version issue de la réconciliation du chantier 0 bis : union des six variantes
 * qui avaient divergé (40, 76, 113, 169, 58, 28 contrôles). Voir CONTEXTE-PROJET
 * de chaque outil pour l'historique. Référence rangée dans le dépôt osm-common
 * (ou à défaut le dossier de connaissance partagé), accessible à toute itération
 * future — c'est l'absence de cet exemplaire qui a produit la divergence initiale.
 *
 * Analyse statique uniquement : aucun serveur n'est démarré, aucune dépendance
 * n'est requise. Usage : node tests/test-conventions.js
 * Sortie : code 0 si tout est conforme (hors avertissements), 1 sinon.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const manifeste = JSON.parse(fs.readFileSync(path.join(ROOT, 'osm-conventions.json'), 'utf8'));

let ok = 0;
const echecs = [];
const avertissements = [];

function verifie(regle, libelle, condition, detail) {
  if (condition) { ok++; return; }
  echecs.push({ regle, libelle, detail: detail || '' });
}
function avertit(regle, libelle, condition, detail) {
  if (condition) { ok++; return; }
  avertissements.push({ regle, libelle, detail: detail || '' });
}

const NA = manifeste.exigencesNonApplicables || {};
function exigence(code, libelle, condition, detail) {
  if (NA[code]) { ok++; return; }
  verifie(code, libelle, condition, detail);
}

const lire = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch (e) { return null; } };
const contenu = (rel) => {
  const p = path.join(ROOT, rel);
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
};
const existe = (rel) => fs.existsSync(path.join(ROOT, rel));
const relatif = (p) => path.relative(ROOT, p);

// Une durée en millisecondes peut s'écrire comme un produit de facteurs dans
// n'importe quel ordre (8*60*60*1000, 1000*60*60*8...). On évalue chaque
// produit littéral trouvé dans le texte plutôt que de chercher un ordre figé.
function contientProduit(txt, valeur) {
  const produits = txt.match(/\d+(?:\s*\*\s*\d+){1,4}/g) || [];
  return produits.some(e => {
    try { return Function('"use strict";return (' + e + ')')() === valeur; } catch (err) { return false; }
  });
}

// --- Collecte des fichiers ---------------------------------------------------
const IGNORES = new Set(['node_modules', 'data', '.git', 'backups', 'sessions', 'coverage']);

function fichiers(dir, sortie) {
  sortie = sortie || [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORES.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) fichiers(p, sortie);
    else sortie.push(p);
  }
  return sortie;
}

const TEXTE = /\.(js|json|md|html|css|sh|yml|yaml|txt)$/i;
const tous = fichiers(ROOT).filter(f => TEXTE.test(f) && !f.endsWith('package-lock.json'));
const htmlFiles = tous.filter(f => f.endsWith('.html'));

function collecteDir(rel) {
  const p = path.join(ROOT, rel);
  if (!fs.existsSync(p)) return [];
  // Recursif : depuis le chantier 1 (osm-common), lib/common/ est un
  // sous-dossier legitime et permanent — un scan non recursif le rendrait
  // invisible au corpus de securite scanne plus bas (S1, S3... trouves
  // "absents" alors qu'ils vivent dans lib/common/*.js).
  return fs.readdirSync(p, { withFileTypes: true }).flatMap(e => {
    if (e.isDirectory()) return collecteDir(path.join(rel, e.name));
    if (e.isFile() && /\.js$/.test(e.name)) return [path.join(rel, e.name)];
    return [];
  });
}

const serveur = contenu('server.js');
const dockerfile = contenu('Dockerfile');
const compose = contenu('docker-compose.yml');
const readme = contenu('README.md');
const pkg = JSON.parse(contenu('package.json') || '{}');

// Corpus de sécurité élargi : la logique d'authentification/hachage vit dans
// server.js pour la plupart des outils, mais dans db.js (OSM-INCIDENT) ou
// lib/password.js, lib/csrf.js (OSM-DASHBOARD) pour d'autres. Un contrôle par
// motif doit chercher dans l'ensemble, pas dans un seul fichier nommé en dur.
const libFiles = collecteDir('lib').map(contenu).join('\n');
const corpusSecurite = [serveur, contenu('db.js'), libFiles].join('\n');
const corpusFront = htmlFiles.map(f => lire(f)).join('\n') + '\n' +
  collecteDir('public').map(contenu).join('\n');

// --- §2.1  Aucun emoji ---------------------------------------------------
// Symboles typographiques tolérés (repris caractère pour caractère du §2.1) :
// flèches, moins, degré, <=/>=, coches/croix, crayon, points de suite, puce,
// et les caractères de dessin de boîte (arborescences en documentation).
const TOLERES = new Set();
for (let c = 0x2190; c <= 0x21ff; c++) TOLERES.add(c);
for (let c = 0x2713; c <= 0x2718; c++) TOLERES.add(c);
TOLERES.add(0x270e); TOLERES.add(0x270f);
[0x2212, 0x00b0, 0x2264, 0x2265, 0x2026, 0x2022].forEach(c => TOLERES.add(c));
for (let c = 0x2500; c <= 0x257f; c++) TOLERES.add(c);

function estEmoji(cp) {
  if (TOLERES.has(cp)) return false;
  return (cp >= 0x1f000 && cp <= 0x1faff) || (cp >= 0x2600 && cp <= 0x27bf) ||
    (cp >= 0x2b00 && cp <= 0x2bff) || (cp >= 0x2300 && cp <= 0x23ff) ||
    cp === 0xfe0f || cp === 0x200d || cp === 0x20e3 ||
    (cp >= 0x1f1e6 && cp <= 0x1f1ff);
}
for (const f of tous) {
  const t = lire(f) || '';
  const trouves = new Set();
  for (const ch of t) { const cp = ch.codePointAt(0); if (estEmoji(cp)) trouves.add(ch); }
  verifie('2.1', 'aucun emoji dans ' + relatif(f), trouves.size === 0, [...trouves].join(' '));
}

// --- §2.2  Français accentué dans les chaînes visibles -----------------------
// Union des mots dont la forme SANS accent est toujours fautive, relevés dans
// les six variantes. On ne teste que ce qui est VU par l'utilisateur : texte
// HTML hors script/style, messages d'erreur d'API, logs de démarrage. Les
// commentaires de code sont dispensés par la convention.
const MOTS_SANS_ACCENT = [
  'securite', 'reference', 'controle', 'deja', 'apres', 'creation', 'creer', 'cree', 'creee',
  'supprimee', 'donnees', 'parametre', 'peripherique', 'numero', 'reseau', 'systeme',
  'operation', 'requete', 'acces', 'element', 'categorie', 'etat', 'derniere',
  'precedent', 'necessaire', 'proprietaire', 'verifie', 'telecharger',
  'evenement', 'periode', 'echeance', 'realise', 'detaille', 'validite',
  'pret', 'desactive', 'telephonie', 'reussi', 'echoue', 'authentifie',
  'repertoire', 'reessayez', 'reserve', 'preferences', 'demarre', 'caracteres',
  'retrograder'
];
const MOTIF_SANS_ACCENT = new RegExp('\\b(' + MOTS_SANS_ACCENT.join('|') + ')\\b', 'i');
const ACCENTS = /[àâäçéèêëïîôöùûüÀÂÄÇÉÈÊËÏÎÔÖÙÛÜ]/;

function chainesVisibles() {
  const out = [];
  for (const f of htmlFiles) {
    const t = (lire(f) || '').replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '');
    for (const m of t.matchAll(/>([^<>{}]{4,})</g)) out.push({ f: relatif(f), s: m[1].trim() });
  }
  for (const m of serveur.matchAll(/error:\s*'([^']{4,})'/g)) out.push({ f: 'server.js', s: m[1] });
  for (const m of serveur.matchAll(/console\.(?:log|warn|error)\(\s*`?['"`]([^'"`]{4,})['"`]/g)) {
    out.push({ f: 'server.js', s: m[1] });
  }
  return out;
}
const visibles = chainesVisibles();
const fautes = visibles.filter(x => MOTIF_SANS_ACCENT.test(x.s)).map(x => x.f + ' : « ' + x.s.slice(0, 60) + ' »');
verifie('2.2', 'français accentué dans les chaînes visibles', fautes.length === 0, fautes.slice(0, 4).join(' | '));

const nbAccentuees = visibles.filter(x => ACCENTS.test(x.s)).length;
avertit('2.2', 'les chaînes visibles sont majoritairement accentuées', nbAccentuees >= 3 || visibles.length < 3,
  nbAccentuees + ' chaine(s) accentuee(s) sur ' + visibles.length);

// Les clés techniques stockées, elles, restent SANS accent ET sans majuscule.
// Un contrôle par clé (et non un contrôle agrégé) : c'est ce niveau de détail
// qui avait fait la richesse de la variante OSM-GRC (169 contrôles).
const clesTechniques = manifeste.clesTechniques || [];
const corpusClesUtilisees = corpusSecurite + '\n' + corpusFront;
for (const k of clesTechniques) {
  verifie('2.2', 'clé technique sans accent ni majuscule : « ' + k + ' »', !ACCENTS.test(k) && !/[A-Z]/.test(k));
  const utilisee = corpusClesUtilisees.includes("'" + k + "'") || corpusClesUtilisees.includes('"' + k + '"') || corpusClesUtilisees.includes(k + ':');
  avertit('2.2', 'clé technique « ' + k + ' » réellement utilisée dans le code', utilisee);
}

// --- §1 / §8  Port, cookie, variables d'environnement, mot de passe livré ----
const port = manifeste.port;
verifie('1', 'port publié <port outil>:3000 dans docker-compose',
  new RegExp('"?' + port + ':3000"?').test(compose), 'attendu ' + port + ':3000');

// [^,\n]* (plutôt que \s*) : tolère un nom conditionnel (chantier 4 option B,
// `name: COOKIE_DOMAIN ? 'osm.sso.sid' : 'osm.bdc.sid'`) tant que le nom
// canonique de l'outil reste écrit tel quel dans le source, sur la même
// instruction.
verifie('8', 'cookie de session nommé ' + manifeste.cookie,
  new RegExp('name:[^,\\n]*[\'"]' + manifeste.cookie.replace(/\./g, '\\.') + '[\'"]').test(serveur));
verifie('8', 'cookie non suffixé « osm.sid » absent', !/name:\s*['"]osm\.sid['"]/.test(serveur));

for (const v of (manifeste.variablesAttendues || [])) {
  verifie('8', 'variable d\'environnement gérée : ' + v, new RegExp('\\b' + v + '\\b').test(corpusSecurite));
}
for (const v of (manifeste.variablesObsoletes || [])) {
  if ((manifeste.variablesTolerees || []).includes(v)) continue; // repli explicitement toléré
  const presente = new RegExp('process\\.env\\.' + v + '\\b').test(corpusSecurite);
  verifie('8', 'variable d\'environnement obsolète absente : ' + v, !presente);
}

verifie('8', 'mot de passe livré unique pour la suite : ' + manifeste.motDePasseLivre,
  serveur.includes(manifeste.motDePasseLivre));
verifie('8', 'aucun mot de passe livré concurrent (password123, changeme...)',
  !/\bpassword123\b|\bchangeme\b|\bmotdepasse123\b/i.test(serveur + compose + readme));

// --- §6  Socle de sécurité S1 à S19 -------------------------------------------
exigence('S1', 'hachage scrypt du module crypto, format <sel hex>:<hash hex>',
  /scryptSync\(|crypto\.scrypt\(/.test(corpusSecurite) &&
  !/bcrypt\.hashSync/.test(corpusSecurite));
exigence('S1', 'longueur minimale de mot de passe : 8 caractères',
  /length\s*<\s*(MIN_PASSWORD|MIN_LENGTH|8)|MIN_PASSWORD\s*=\s*8|PASSWORD_MIN\s*=\s*8|MIN_LENGTH\s*=\s*8/.test(corpusSecurite));
exigence('S2', 'comparaison en temps constant (timingSafeEqual)', /timingSafeEqual/.test(corpusSecurite));
exigence('S3', 'jeton CSRF exigé en X-CSRF-Token sur les écritures',
  /X-CSRF-Token|x-csrf-token/i.test(corpusSecurite) &&
  /checkCsrf|verifyCsrf|csrfProtection|requireCsrf|session\.csrf/.test(corpusSecurite));
exigence('S3', 'jeton CSRF exposé par GET /api/me', /\/api\/me[\s\S]{0,400}csrf/i.test(corpusSecurite));
exigence('S4', 'régénération de session au login', /session\.regenerate/.test(serveur));
exigence('S5', 'sessions persistantes sur disque',
  /FileStore|FileSessionStore|SESSION_DIR|SESSIONS_DIR|session-file-store|sessionStore/i.test(corpusSecurite));
exigence('S6', 'anti-bruteforce (verrouillage après échecs)',
  (/429/.test(corpusSecurite) || /rateLimit|express-rate-limit/i.test(corpusSecurite)) &&
  (/FAIL_MAX|loginFails|max:\s*5|limit:\s*5|>=\s*5|MAX_ATTEMPTS|LoginLimiter|registerFailure|isLocked/.test(corpusSecurite)));
exigence('S6', 'X-Forwarded-For honoré seulement si TRUST_PROXY', /TRUST_PROXY/.test(serveur));
exigence('S7', 'contrôle des droits côté serveur',
  /requireAdmin|requireRole|requireWrite|requireCap|requireAuth/.test(serveur));
exigence('S8', 'garde-fous anti-verrouillage (dernier admin)',
  /dernier admin/i.test(corpusSecurite) || /dernier administrateur/i.test(corpusSecurite) ||
  /countAdmins/.test(corpusSecurite) || /admins\(\)\.length\s*<=?\s*1/.test(corpusSecurite));
exigence('S9', 'assainissement HTML par parseur (sanitize-html), jamais par regex',
  !manifeste.htmlUtilisateur || (/sanitize-html|sanitizeHtml/.test(corpusSecurite) &&
  !/replace\(\/<\\\[\^>\]\*\??\//.test(serveur.replace(/\s/g, ''))));
exigence('S10', 'échappement systématique à l\'affichage (esc()/escapeHtml())',
  /function\s+esc\s*\(|\besc\s*=\s*[\(\w]|\bfunction\s+escapeHtml\s*\(|\bescapeHtml\s*=\s*[\(\w]/.test(corpusFront));
exigence('S11', 'lecture de fichier par path.basename (anti-traversal)',
  !manifeste.fichiersDeposes || /path\.basename/.test(serveur));
exigence('S12', 'en-têtes HTTP durcis (nosniff, Referrer-Policy, X-Frame-Options)',
  /x-powered-by/i.test(serveur) && /nosniff/i.test(corpusSecurite) &&
  /Referrer-Policy/.test(corpusSecurite) && /X-Frame-Options/.test(corpusSecurite));
exigence('S12', 'Content-Security-Policy présente', /Content-Security-Policy/.test(corpusSecurite));
exigence('S12', 'CSP sur les pages HTML uniquement, pas sur les réponses JSON',
  !/Content-Security-Policy/.test(corpusSecurite) || /startsWith\('\/api\/'\)|\/api\//.test(corpusSecurite));
exigence('S13', 'cookie httpOnly, sameSite=lax, durée 8 h',
  /httpOnly:\s*true/.test(serveur) && /sameSite:\s*['"]lax['"]/.test(serveur) &&
  contientProduit(serveur, 8 * 60 * 60 * 1000));
exigence('S13', 'cookie secure conditionnel (TRUST_PROXY / COOKIE_SECURE)',
  /COOKIE_SECURE|TRUST_PROXY/.test(serveur));
exigence('S14', 'avertissement au démarrage si SESSION_SECRET absent',
  /SESSION_SECRET/.test(serveur) && /console\.warn|Avertissement/i.test(serveur));
exigence('S15', 'drapeau defaultPassword exposé par /api/me', /defaultPassword/.test(serveur));
exigence('S16', 'refus en 404 quand l\'existence est elle-même confidentielle', /status\(404\)/.test(serveur));
exigence('S17', 'sorties réseau sortantes contrôlées (anti-SSRF)',
  !manifeste.appelsSortants || /createGuard|guardedFetch|ssrf/i.test(corpusSecurite));
exigence('S18', 'fichiers déposés jamais servis en ligne (attachment + octet-stream)',
  !manifeste.fichiersDeposes ||
  (/application\/octet-stream/.test(serveur) && /attachment/.test(serveur) && /svg/.test(serveur)) ||
  /NEVER_INLINE/.test(serveur));
exigence('S19', 'contenu utilisateur sans ressource externe',
  !manifeste.htmlUtilisateur || /INTERNAL_IMG_RE|exclusiveFilter|allowedAttributes/.test(corpusSecurite));

// --- §5.1  Persistance — points communs impératifs, SANS EXCEPTION -----------
// Tranché en août 2026 (§5.1) : corbeille et journal d'audit ne sont plus des
// écarts « assumables » outil par outil, ils s'appliquent aux six outils.
if (manifeste.persistanceSql) {
  verifie('5.1', 'écritures sérialisées par transaction (SQLite)',
    /BEGIN|\.transaction\(/i.test(corpusSecurite));
} else {
  verifie('5.1', 'écritures atomiques (fichier temporaire puis rename)',
    /\.rename\(|renameSync\(/.test(corpusSecurite));
}
verifie('5.1', 'suppression par corbeille, jamais de suppression directe',
  /deletedAt|deleted\s*=\s*true|deleted\s*=\s*1|softDelete/.test(corpusSecurite));
verifie('5.1', 'journal d\'audit append-only',
  /HISTORY_FILE|HISTORY_MAX|AUDIT_FILE|history\.json|audit\.log|CREATE TABLE[\s\S]{0,20}journal|appendHistory|appendJournal/i.test(corpusSecurite));

// --- §4  Architecture ---------------------------------------------------------
const NATIVES = ['better-sqlite3', 'bcrypt', 'sharp', 'canvas', 'node-sass', 'sqlite3', 'argon2', 'node-gyp'];
const trouvees = Object.keys(pkg.dependencies || {}).filter(d => NATIVES.includes(d));
verifie('4', 'aucune dépendance native', trouvees.length === 0, trouvees.join(', '));
const FRAMEWORKS = ['react', 'vue', 'svelte', 'angular', 'webpack', 'vite', 'rollup', 'esbuild'];
const fw = Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) }).filter(d => FRAMEWORKS.includes(d));
verifie('4', 'aucun framework front ni bundler', fw.length === 0, fw.join(', '));
verifie('4', 'aucune étape de build', !(pkg.scripts && (pkg.scripts.build || pkg.scripts.prepare)));
verifie('4', 'script de démarrage npm start présent', !!(pkg.scripts && pkg.scripts.start));

// package.json et package-lock.json synchronisés : sinon `npm ci` casse le build.
try {
  const verrou = JSON.parse(contenu('package-lock.json') || '{}');
  const paquets = Object.keys(verrou.packages || {});
  const toutes = Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) });
  const absentes = toutes.filter(d => !paquets.some(p => p === 'node_modules/' + d));
  verifie('9.1', 'package-lock.json synchronisé avec package.json',
    absentes.length === 0, 'absentes du verrou : ' + absentes.join(', '));
} catch (e) {
  verifie('9.1', 'package-lock.json lisible', false, e.message);
}

// --- §9  Conteneurisation -----------------------------------------------------
const dockerfileSansCommentaires = dockerfile.split('\n').filter(l => !/^\s*#/.test(l)).join('\n');
verifie('9', 'image épinglée sur une version majeure de Node (pas de tag flottant lts)',
  /^FROM node:\d+(\.\d+)?-(alpine|slim)/m.test(dockerfileSansCommentaires) && !/node:lts/.test(dockerfileSansCommentaires));
verifie('9', 'ENV PORT=3000 dans l\'image', /ENV PORT=3000/.test(dockerfile));
verifie('9', 'EXPOSE 3000', /EXPOSE 3000/.test(dockerfile));
verifie('9', 'ENV OSM_DATA_DIR=/data dans l\'image', /ENV OSM_DATA_DIR=\/data/.test(dockerfile));
verifie('9', 'HEALTHCHECK sur le port 3000', /HEALTHCHECK[\s\S]{0,200}3000/.test(dockerfile));
verifie('9', 'conteneur non-root (USER node)', /USER node|USER \d+/.test(dockerfile));
verifie('9', 'installation par npm ci --omit=dev', /npm ci --omit=dev/.test(dockerfile));
verifie('9', 'package.json et package-lock.json copiés avant npm ci',
  (function () {
    const idxCopy = dockerfileSansCommentaires.search(/COPY\s+package(\.json\s+package-lock\.json|\*\.json)/);
    const idxNpmCi = dockerfileSansCommentaires.indexOf('npm ci');
    return idxCopy !== -1 && idxNpmCi !== -1 && idxCopy < idxNpmCi;
  })());
verifie('9', 'aucune directive VOLUME parasite (montage lié attendu)', !/^VOLUME/m.test(dockerfile));
verifie('9', 'persistance par montage lié ./data:/data', /\.\/data:\/data/.test(compose));
verifie('9', 'redémarrage automatique (restart: unless-stopped)', /restart:\s*unless-stopped/.test(compose));

// --- Intégrité du balisage -----------------------------------------------------
// Un panneau imbriqué par erreur dans un panneau masqué est invisible sans que
// rien ne le signale : régression réelle rencontrée sur OSM-BDC v6.
for (const f of htmlFiles) {
  const t = lire(f) || '';
  const ouv = (t.match(/<div\b/g) || []).length;
  const ferm = (t.match(/<\/div>/g) || []).length;
  verifie('10', 'balises <div> équilibrées dans ' + relatif(f), ouv === ferm, ouv + ' ouvertes / ' + ferm + ' fermées');
}

// --- §10  Suite de tests présente ---------------------------------------------
verifie('10', 'script npm test défini', !!(pkg.scripts && pkg.scripts.test));

// --- §11  Documentation référencée ---------------------------------------------
const nomContexte = manifeste.contexte || (fs.readdirSync(ROOT).find(f => f.startsWith('CONTEXTE-PROJET')) || '');
const ctx = contenu(nomContexte);
verifie('11', 'un document CONTEXTE-PROJET est présent', !!ctx);
verifie('11', 'le contexte référence les conventions communes', /CONVENTIONS-SUITE-OSM\.md/.test(ctx));
verifie('11', 'le contexte ne recopie pas le registre des ports',
  !/\|\s*OSM-(DASHBOARD|INCIDENT|ITAM|BDC|INFRA|GRC)\s*\|.*\|\s*300\d/m.test(ctx),
  'renvoyer au registre au lieu de le recopier');
verifie('11', 'le contexte ne contient plus de section [COMMUN SUITE] résiduelle', !/\[COMMUN SUITE\]/.test(ctx));
verifie('11', 'le contexte est accentué', ACCENTS.test(ctx));
verifie('11', 'le README documente le mot de passe livré', readme.includes(manifeste.motDePasseLivre));

// --- Restitution ---------------------------------------------------------------
console.log('OSM — vérification des conventions de la suite');
console.log('Outil : ' + manifeste.outil + ' (port ' + manifeste.port + ')\n');
if (avertissements.length) {
  console.log(avertissements.length + ' avertissement(s) (non bloquant) :');
  for (const a of avertissements) {
    console.log('  AVERT [' + a.regle + '] ' + a.libelle + (a.detail ? '\n         -> ' + a.detail : ''));
  }
  console.log('');
}
if (echecs.length) {
  for (const e of echecs) {
    console.log('ECART [' + e.regle + '] ' + e.libelle + (e.detail ? '\n              -> ' + e.detail : ''));
  }
  console.log('');
}
console.log('Resultat : ' + ok + ' conforme(s), ' + echecs.length + ' ecart(s), ' + avertissements.length + ' avertissement(s)');
process.exit(echecs.length ? 1 : 0);
