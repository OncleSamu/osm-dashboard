/* =========================================================================
 * OSM-Dashboard - logique applicative
 * ------------------------------------------------------------------------
 * Corrections principales par rapport à la version inline :
 *  - XSS stocké : tout ce qui est injecté en HTML est échappé, les URL sont
 *    filtrées (http/https uniquement).
 *  - Tempête réseau : un cache TTL évite de rappeler RSS/GitHub/météo/Docker
 *    à chaque re-rendu (cocher une tâche déclenchait ~10 requêtes).
 *  - Rendu incrémental : les mutations (todo, liste, tableau) ne redessinent
 *    que la carte concernée, le focus clavier est conservé.
 *  - Événements délégués : plus de `onclick="..."` généré dans des chaînes.
 *  - Gestion des pages (créer / renommer / supprimer) : le multi-onglets
 *    existait dans le rendu mais était inatteignable dans l'UI.
 * ===================================================================== */
'use strict';

/* Enveloppe fetch (CONVENTIONS S3) : injecte automatiquement le jeton CSRF sur
 * toute écriture same-origin. Le jeton est publié dans window.__csrf après
 * l'appel à /api/me. Transparent pour tout le reste du code. */
(() => {
    const nativeFetch = window.fetch.bind(window);
    const WRITE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
    window.fetch = (input, init = {}) => {
        const method = (init.method || (typeof input === 'object' && input.method) || 'GET').toUpperCase();
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        const sameOrigin = url.startsWith('/') || url.startsWith(location.origin);
        if (WRITE.has(method) && sameOrigin && window.__csrf) {
            init = { ...init, headers: { ...(init.headers || {}), 'X-CSRF-Token': window.__csrf } };
        }
        return nativeFetch(input, init);
    };
})();

/* ------------------------------------------------------------------ */
/* Utilitaires                                                         */
/* ------------------------------------------------------------------ */
const $ = (sel, root = document) => root.querySelector(sel);

// esc(), safeUrl() : voir osm-core.js (chargé avant ce fichier)

const uid = () => (crypto.randomUUID ? crypto.randomUUID()
    : 'b-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8));

const cardEl = (id) => $(`.card[data-id="${CSS.escape(String(id))}"]`);

let toastTimer = null;
function toast(msg, isError = false) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.toggle('error', isError);
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 4000);
}

/* ---- Boîte de dialogue réutilisable (remplace prompt() / confirm() natifs) ---- */
let dialogResolver = null;

function openDialog({ title, message = '', input = null, input2 = null, okLabel = 'Valider', danger = false }) {
    if (dialogResolver) dialogResolver(null);
    $('#dialog-title').textContent = title || 'Confirmation';
    const msgEl = $('#dialog-msg');
    msgEl.textContent = message;
    msgEl.classList.toggle('hidden', !message);

    const in1 = $('#dialog-input');
    const in2 = $('#dialog-input2');
    if (input) {
        in1.type = input.type || 'text';
        in1.placeholder = input.placeholder || '';
        in1.value = input.value || '';
        in1.classList.remove('hidden');
    } else {
        in1.classList.add('hidden');
        in1.value = '';
    }
    if (input2) {
        in2.type = input2.type || 'text';
        in2.placeholder = input2.placeholder || '';
        in2.value = input2.value || '';
        in2.classList.remove('hidden');
    } else {
        in2.classList.add('hidden');
        in2.value = '';
    }

    const okBtn = $('#dialog-ok');
    okBtn.textContent = okLabel;
    okBtn.classList.toggle('danger', !!danger);
    okBtn.classList.toggle('primary', !danger);

    $('#dialog-modal').classList.remove('hidden');
    if (input) setTimeout(() => { in1.focus(); in1.select?.(); }, 0);
    else setTimeout(() => okBtn.focus(), 0);

    return new Promise((resolve) => {
        dialogResolver = (accepted) => {
            dialogResolver = null;
            $('#dialog-modal').classList.add('hidden');
            if (!accepted) return resolve(null);
            if (input2) return resolve([in1.value, in2.value]);
            if (input) return resolve(in1.value);
            return resolve(true);
        };
    });
}

const uiConfirm = (message, { title = 'Confirmation', okLabel = 'Confirmer', danger = true } = {}) =>
    openDialog({ title, message, okLabel, danger }).then(Boolean);

const uiPrompt = (title, defaultValue = '', { placeholder = '', type = 'text', message = '' } = {}) =>
    openDialog({ title, message, input: { value: defaultValue, placeholder, type }, okLabel: 'Enregistrer' });

const uiPrompt2 = (title, input1, input2) =>
    openDialog({ title, input: input1, input2, okLabel: 'Créer' });

$('#dialog-cancel').addEventListener('click', () => dialogResolver?.(false));
$('#dialog-ok').addEventListener('click', () => dialogResolver?.(true));
$('#dialog-modal').addEventListener('click', (e) => {
    if (e.target.id === 'dialog-modal') dialogResolver?.(false);
});
['#dialog-input', '#dialog-input2'].forEach(sel => {
    $(sel).addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); dialogResolver?.(true); }
    });
});

/* Déconnexion sécurisée par POST + jeton CSRF (S3) */
$('#logout-btn').addEventListener('click', async () => {
    try {
        await fetch('/logout', { method: 'POST', headers: { Accept: 'application/json' } });
    } catch { /* redirection dans tous les cas */ }
    window.location.href = '/login.html';
});

/* ------------------------------------------------------------------ */
/* Catalogue des widgets — source unique de vérité                     */
/* (le store, les placeholders et les tailles par défaut en découlent) */
/* ------------------------------------------------------------------ */
/* Groupes du store : l'ordre ici est l'ordre d'affichage. */
const GROUPS = [
    { id: 'liens',    name: 'Liens & navigation' },
    { id: 'notes',    name: 'Notes & organisation' },
    { id: 'medias',   name: 'Médias & contenu' },
    { id: 'systeme',  name: 'Système & conteneurs' },
    { id: 'reseau',   name: 'Réseau & supervision' },
    { id: 'web',      name: 'Web & services externes' },
    { id: 'suite',    name: 'Suite OSM' }
];

/* Icônes SVG des types de widgets (remplace les emojis du catalogue).
 * Tracé fin, currentColor : suit le thème, aucun emoji. */
const WIDGET_ICONS = {
    link:        '<path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1"/><path d="M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/>',
    category:    '<path d="M4 4h5l2 3h9v11a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V4Z"/>',
    bookmarks:   '<path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>',
    toolmap:     '<path d="M9 3 3 6v15l6-3 6 3 6-3V3l-6 3-6-3Z"/><path d="M9 3v15M15 6v15"/>',
    todo:        '<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>',
    customlist:  '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
    customtable: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18M15 3v18"/>',
    postit:      '<path d="M15 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h9l6-6V5a2 2 0 0 0-2-2Z"/><path d="M14 21v-5a1 1 0 0 1 1-1h5"/>',
    deadlines:   '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
    image:       '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-5-5L5 21"/>',
    media:       '<circle cx="12" cy="12" r="10"/><path d="m10 8 6 4-6 4V8Z"/>',
    pdf:         '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/>',
    iframe:      '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>',
    sysinfo:     '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 2v2M15 2v2M9 20v2M15 20v2M2 9h2M2 15h2M20 9h2M20 15h2"/>',
    disks:       '<path d="M22 12H2M5.5 6h13l3.5 6v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-6ZM6 16h.01M10 16h.01"/>',
    docker:      '<rect x="3" y="10" width="4" height="4"/><rect x="8" y="10" width="4" height="4"/><rect x="13" y="10" width="4" height="4"/><rect x="8" y="5" width="4" height="4"/><path d="M2 16c3 3 12 3 16-1 2 0 4-1 4-3"/>',
    status:      '<path d="M2 12h4l3 8 4-16 3 8h6"/>',
    kuma:        '<path d="M12 2v4"/><circle cx="12" cy="14" r="8"/><path d="M12 10v4l3 2"/>',
    statping:    '<path d="M3 3v18h18"/><path d="m7 14 4-4 3 3 5-6"/>',
    snmp:        '<path d="M5 12a7 7 0 0 1 14 0M8.5 12a3.5 3.5 0 0 1 7 0"/><circle cx="12" cy="12" r="1.2"/>',
    publicip:    '<path d="M12 22s8-4.5 8-10a8 8 0 1 0-16 0c0 5.5 8 10 8 10Z"/><circle cx="12" cy="12" r="3"/>',
    rss:         '<path d="M4 11a9 9 0 0 1 9 9M4 4a16 16 0 0 1 16 16"/><circle cx="5" cy="19" r="1.5"/>',
    cve:         '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="M9 12l2 2 4-4"/>',
    github:      '<path d="M9 19c-5 1.5-5-2.5-7-3m14 6v-3.9a3.4 3.4 0 0 0-.9-2.6c3-.3 6.2-1.5 6.2-6.7A5.2 5.2 0 0 0 20 4.8a4.9 4.9 0 0 0-.1-3.5s-1.1-.4-3.7 1.4a12.7 12.7 0 0 0-6.6 0C7 .9 5.9 1.3 5.9 1.3A4.9 4.9 0 0 0 5.8 4.8 5.2 5.2 0 0 0 4.5 8.4c0 5.2 3.2 6.4 6.2 6.7a3.4 3.4 0 0 0-.9 2.6V22"/>',
    clock:       '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
    domain:      '<circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10Z"/>',
    osmtool:     '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>'
};

/** Ports et libellés par défaut des outils de la suite (côté client). */
const OSM_PORTS  = { itam: 3002, incident: 3001, grc: 3004, bdc: 3005, infra: 3006 };
const OSM_LABELS = { itam: 'OSM-ITAM', incident: 'OSM-INCIDENT', grc: 'OSM-GRC', bdc: 'OSM-BDC', infra: 'OSM-INFRA' };

/** Adresse d'un outil de la suite sur la machine qui sert le dashboard. */
const osmDefaultUrl = (tool) => `${location.protocol}//${location.hostname}:${OSM_PORTS[tool] || ''}`;

/** Icônes propres à chaque outil de la suite (pour le widget OSM). */
const OSM_TOOL_ICONS = {
    itam:     '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
    incident: '<path d="M12 2 2 20h20L12 2Z"/><path d="M12 9v5M12 17h.01"/>',
    grc:      '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="M9 12l2 2 4-4"/>',
    bdc:      '<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2V5Z"/><path d="M19 3v18"/>',
    infra:    '<rect x="2" y="3" width="20" height="7" rx="2"/><rect x="2" y="14" width="20" height="7" rx="2"/><path d="M6 6.5h.01M6 17.5h.01"/>'
};

/** Icône SVG d'un type de widget (chaîne SVG interne, ou vide). */
const widgetSvg = (type) => {
    // Widgets de la suite : type "osm-itam" -> icône de l'outil "itam".
    const inner = type && type.startsWith('osm-')
        ? OSM_TOOL_ICONS[type.slice(4)]
        : WIDGET_ICONS[type];
    return inner
        ? `<svg class="w-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
        : '';
};

const CATALOG = [
    /* --- Liens & navigation --- */
    { cat: 'liens', type: 'link',       name: 'Lien Simple', hint: 'Raccourci vers un site.',      url: 'URL (https://...)' },
    { cat: 'liens', type: 'category',   name: 'Catégorie',   hint: 'Dossier de liens.' },
    { cat: 'liens', type: 'bookmarks',  name: 'Signets',     hint: 'Grille avec favicons.', w: 320, h: 240 },
    { cat: 'liens', type: 'toolmap',    name: 'Cartographie', hint: 'Annuaire d\'outils par catégories.', w: 560, h: 440 },

    /* --- Notes & organisation --- */
    { cat: 'notes', type: 'todo',         name: 'To-Do List',     hint: 'Liste de tâches simple.' },
    { cat: 'notes', type: 'customlist',   name: 'Liste Custom',   hint: 'Liste à puces personnalisée.' },
    { cat: 'notes', type: 'customtable',  name: 'Tableau Custom', hint: 'Tableau à colonnes modulables.', w: 600, h: 400 },
    { cat: 'notes', type: 'postit',       name: 'Post-it',        hint: 'Notes rapides.' },
    { cat: 'notes', type: 'deadlines',    name: 'Échéances',      hint: 'Liste ou calendrier, alertes J-n.', w: 340, h: 320 },

    /* --- Médias & contenu --- */
    { cat: 'medias', type: 'image',   name: 'Image',         hint: 'Image personnalisée.',   url: "URL de l'image (jpg, png, gif)...", h: 280 },
    { cat: 'medias', type: 'media',   name: 'Lecteur Média', hint: 'YouTube / Spotify.',     url: 'URL YouTube ou Spotify...', w: 400, h: 300 },
    { cat: 'medias', type: 'pdf',     name: 'Lecteur PDF',   hint: 'Document intégré.',      url: 'URL vers le PDF...', w: 400, h: 300 },
    { cat: 'medias', type: 'iframe',  name: 'Iframe',        hint: 'Page web intégrée.',     url: 'URL de la page...', w: 400, h: 300 },

    /* --- Système & conteneurs --- */
    { cat: 'systeme', type: 'sysinfo',  name: 'SysInfo Hôte', hint: 'CPU/RAM + courbes 1 h.' },
    { cat: 'systeme', type: 'disks',    name: 'Disques',      hint: 'Espace libre par montage.', url: 'Montages (optionnel : /,/mnt/data)', optional: true, h: 240 },
    { cat: 'systeme', type: 'docker',   name: 'Docker',       hint: 'Statut des conteneurs.' },

    /* --- Réseau & supervision --- */
    { cat: 'reseau', type: 'status',    name: 'Moniteur Ping', hint: 'Disponibilité serveur.',     url: 'IP ou URL cible...' },
    { cat: 'reseau', type: 'kuma',      name: 'Uptime Kuma',   hint: 'Page de statut Kuma.',       url: 'https://kuma.local/status/mon-slug', w: 340, h: 280 },
    { cat: 'reseau', type: 'statping',  name: 'StatPing',      hint: 'Données instance StatPing.', url: 'URL de ton instance StatPing...' },
    { cat: 'reseau', type: 'snmp',      name: 'SNMP',          hint: 'Supervision réseau.',        url: 'IP du switch / routeur...' },
    { cat: 'reseau', type: 'publicip',  name: 'Public IP',     hint: 'IP publique du serveur.' },

    /* --- Web & services externes --- */
    { cat: 'web', type: 'rss',     name: 'Flux RSS',        hint: 'Dernières actualités.', url: 'Lien du flux RSS...', w: 340, h: 300 },
    { cat: 'web', type: 'cve',     name: 'Alertes CVE',     hint: 'Veille sécurité, par gravité.', url: 'Flux CVE', prefill: 'https://www.cert.ssi.gouv.fr/avis/feed/', w: 380, h: 360 },
    { cat: 'web', type: 'github',  name: 'GitHub',          hint: "Activité d'un dépôt.",  url: 'owner/repo (ex: torvalds/linux)' },
    { cat: 'web', type: 'clock',   name: 'Horloge & Météo', hint: 'Heure et climat local.', url: 'Ville (optionnel)', optional: true },

    /* --- Suite OSM : indicateurs des autres outils (live si jeton, sinon lien enrichi) --- */
    { cat: 'suite', type: 'osm-itam',     tool: 'itam',     name: 'OSM-ITAM',     hint: 'Actifs, garanties, licences.', w: 320, h: 240 },
    { cat: 'suite', type: 'osm-incident', tool: 'incident', name: 'OSM-INCIDENT', hint: 'Incidents ouverts, critiques.', w: 320, h: 240 },
    { cat: 'suite', type: 'osm-grc',      tool: 'grc',      name: 'OSM-GRC',      hint: 'Conformité, actions en retard.', w: 320, h: 240 },
    { cat: 'suite', type: 'osm-bdc',      tool: 'bdc',      name: 'OSM-BDC',      hint: 'Articles, brouillons, documents.', w: 320, h: 240 },
    { cat: 'suite', type: 'osm-infra',    tool: 'infra',    name: 'OSM-INFRA',    hint: 'Sous-réseaux, appareils, adresses.', w: 320, h: 240 },
    { cat: 'web', type: 'domain',  name: 'Domain Monitor',  hint: 'Expiration de domaine.', url: 'Nom de domaine (ex: github.com)' }
];
const SPEC = Object.fromEntries(CATALOG.map(c => [c.type, c]));

/** Types affichés sans en-tête (icône + titre) : ils occupent toute la carte. */
const NO_HEADER = new Set(['postit', 'iframe', 'media', 'clock', 'pdf', 'image']);

/* ------------------------------------------------------------------ */
/* État                                                                */
/* ------------------------------------------------------------------ */
const state = {
    config: { meta: {}, theme: {}, pages: [] },
    pageId: null,
    edit: false,
    snap: true,
    kiosk: false,
    me: null,
    newType: 'link'
};
const canEdit = () => !!state.me?.can?.editDashboard;
const SNAP_SIZE = 20;
const snapTo = (v) => state.snap ? Math.round(v / SNAP_SIZE) * SNAP_SIZE : Math.round(v);

/** Renvoie toujours une page valide (corrige le crash sur pageId périmé). */
function currentPage() {
    let page = state.config.pages.find(p => p.id === state.pageId);
    if (!page) {
        page = state.config.pages[0];
        state.pageId = page ? page.id : null;
    }
    return page;
}
const findBlock = (id) => currentPage()?.blocks.find(b => String(b.id) === String(id));

/* ------------------------------------------------------------------ */
/* Persistance (débouncée + concurrence optimiste + flush fermeture)   */
/* ------------------------------------------------------------------ */
let saveTimer = null;

function save(immediate = false) {
    if (!canEdit()) return Promise.resolve(false);
    clearTimeout(saveTimer);
    saveTimer = null;
    if (immediate) return doSave();
    saveTimer = setTimeout(() => { saveTimer = null; doSave(); }, 400);
    return Promise.resolve(true);
}

async function doSave(opts = {}) {
    const { force = false, reason = '', throwOnError = false, keepalive = false } = opts;
    const qs = new URLSearchParams();
    if (force) qs.set('force', '1');
    if (reason) qs.set('reason', reason);
    const url = '/api/config' + (qs.toString() ? `?${qs.toString()}` : '');

    try {
        const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(state.config),
            keepalive
        });
        if (res.status === 401) { window.location.href = '/login.html'; return false; }
        const body = await res.json().catch(() => ({}));
        if (res.status === 409) {
            const msg = body.error || 'Conflit de version : recharge la page.';
            toast(msg, true);
            if (throwOnError) throw new Error(msg);
            return false;
        }
        if (!res.ok) {
            throw new Error(body.error || `HTTP ${res.status}`);
        }
        if (Number.isInteger(body.rev)) state.config._rev = body.rev;
        return true;
    } catch (err) {
        toast('Sauvegarde échouée : ' + err.message, true);
        if (throwOnError) throw err;
        return false;
    }
}

// Flush silencieux si l'utilisateur ferme l'onglet dans les 400 ms du debounce.
document.addEventListener('visibilitychange', () => {
    if (document.hidden && saveTimer && canEdit()) {
        clearTimeout(saveTimer);
        saveTimer = null;
        doSave({ keepalive: true });
    }
});

/* ------------------------------------------------------------------ */
/* Cache de données (TTL) + déduplication des requêtes en vol          */
/* C'est ce qui empêche un re-rendu de relancer tous les fetchs.       */
/* ------------------------------------------------------------------ */
const TTL = {
    sysinfo: 10_000, docker: 30_000, snmp: 30_000, status: 60_000,
    statping: 60_000, rss: 300_000, cve: 300_000, github: 300_000,
    weather: 900_000, publicip: 3_600_000, domain: 3_600_000,
    disks: 60_000, kuma: 30_000
};
const cache = new Map();
const inflight = new Map();

async function getData(key, ttl, loader) {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.ts < ttl) return hit.data;
    if (inflight.has(key)) return inflight.get(key);

    const p = loader()
        .then(data => { cache.set(key, { ts: Date.now(), data }); return data; })
        .finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
}

async function json(url) {
    const res = await fetch(url);
    if (res.status === 401) { window.location.href = '/login.html'; throw new Error('Session expirée'); }
    const data = await res.json().catch(() => null);
    // Les endpoints renvoient { error: "..." } : on affiche le vrai motif, pas un code HTTP nu.
    if (!res.ok) throw new Error((data && data.error) || `HTTP ${res.status}`);
    return data;
}

/* ------------------------------------------------------------------ */
/* Widgets asynchrones : chacun renvoie du HTML déjà échappé           */
/* ------------------------------------------------------------------ */
const bar = (pct, cls = '') => `<div class="progress-bar ${cls}"><div style="width:${Math.max(0, Math.min(100, Number(pct) || 0))}%"></div></div>`;

/** Courbe SVG compacte à partir d'une série de valeurs 0-100. */
function sparkline(values, stroke = 'var(--primary-color)') {
    const pts = (values || []).filter(v => Number.isFinite(v));
    if (pts.length < 2) return '';   // une seule mesure ne fait pas une courbe

    const W = 100, H = 26;
    const step = W / (pts.length - 1);
    const y = (v) => (H - (Math.max(0, Math.min(100, v)) / 100) * (H - 2) - 1).toFixed(1);

    const line = pts.map((v, i) => `${i ? 'L' : 'M'}${(i * step).toFixed(1)},${y(v)}`).join(' ');
    const area = `${line} L${W},${H} L0,${H} Z`;

    return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
        <path d="${area}" fill="${stroke}" opacity=".16"/>
        <path d="${line}" fill="none" stroke="${stroke}" stroke-width="1.5"
              stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
    </svg>`;
}

/** Couleur d'alerte selon le taux de remplissage. */
const usageClass = (p) => p >= 90 ? 'crit' : p >= 75 ? 'warn' : '';

const WIDGETS = {
    // Historique tenu par le serveur (1 h glissante) -> la courbe est pleine dès l'ouverture.
    async sysinfo() {
        const d = await getData('sysinfo', TTL.sysinfo, () => json('/api/sysinfo'));
        const hist = d.history || [];
        const cpuNote = d.cpuSupported === false ? ' <small class="muted">(indispo. sous Windows)</small>' : '';

        return `<div class="sysinfo-line"><span>CPU${cpuNote}</span><strong>${esc(d.cpuLoad)}%</strong></div>
                ${bar(d.cpuLoad, usageClass(d.cpuLoad))}
                ${sparkline(hist.map(h => h.cpu))}

                <div class="sysinfo-line" style="margin-top:12px"><span>RAM</span><strong>${esc(d.ramPercent)}%</strong></div>
                ${bar(d.ramPercent, usageClass(d.ramPercent))}
                ${sparkline(hist.map(h => h.ram), 'var(--success)')}

                <div class="sysinfo-sub">${esc(d.ramUsed)} / ${esc(d.ramTotal)} Go · uptime ${esc(d.uptime)} h<br>${esc(d.host)} · ${esc(d.platform)}${d.container ? ' <span class="muted">(conteneur)</span>' : ''}</div>`;
    },

    // fs.statfs : natif, aucune dépendance.
    async disks(b) {
        const q = b.url ? `?mounts=${encodeURIComponent(b.url)}` : '';
        const list = await getData(`disks:${b.url || '*'}`, TTL.disks, () => json(`/api/disks${q}`));
        return `<div class="disk-list">${list.map(d => `
            <div class="disk">
                <div class="sysinfo-line">
                    <span title="${esc(d.mount)}">${esc(d.mount)}</span>
                    <strong class="${usageClass(d.percent) === 'crit' ? 'text-red' : ''}">${esc(d.percent)}%</strong>
                </div>
                ${bar(d.percent, usageClass(d.percent))}
                <div class="muted">${esc(d.freeGb)} Go libres sur ${esc(d.totalGb)} Go</div>
            </div>`).join('')}</div>`;
    },

    /* Widgets de la suite OSM : interrogent /api/osm-summary d'un autre outil.
     * Live si un jeton est configuré (ou si l'outil répond publiquement),
     * sinon mode « lien enrichi » : un raccourci vers l'outil. */
    async osmtool(b) {
        const tool = b.tool;
        if (!tool) return '<span class="muted">Outil OSM non défini.</span>';

        const params = new URLSearchParams({ tool });
        if (b.id != null) params.set('blockId', String(b.id));
        if (b.url) params.set('url', b.url);
        // Le jeton est résolu côté serveur par blockId (ou variable d'env) : jamais dans l'URL.
        // Lien « Ouvrir » : même machine que le dashboard, vue depuis le navigateur
        // (localhost ne marchait que sur le poste qui héberge la suite).
        const link = b.url || osmDefaultUrl(tool);

        let data;
        try {
            data = await getData(`osm:${b.id}:${tool}:${b.url || ''}`, 30000,
                () => json(`/api/osm-summary?${params.toString()}`));
        } catch (e) {
            data = { ok: false, error: 'Injoignable', metrics: [], status: 'down' };
        }

        const openBtn = `<a class="osm-open" href="${esc(safeUrl(link))}" target="_blank" rel="noopener noreferrer">Ouvrir ${esc(OSM_LABELS[tool] || tool)} ↗</a>`;

        // Mode dégradé : pas de métriques (jeton absent, outil injoignable…)
        if (!data.ok || !data.metrics.length) {
            const why = data.error || 'Aucun indicateur disponible';
            return `<div class="osm-tool degraded">
                        <div class="osm-degraded-msg">
                            <span class="dot-sm ${data.status === 'down' ? 'down' : 'pending'}"></span>
                            ${esc(why)}
                        </div>
                        ${openBtn}
                        <p class="osm-hint muted">Configure l'URL et un jeton de lecture pour afficher les indicateurs en direct.</p>
                    </div>`;
        }

        // Mode live : grille de KPI colorés par niveau.
        return `<div class="osm-tool">
                    <div class="osm-kpis">${data.metrics.map(m => `
                        <div class="osm-kpi lvl-${esc(m.level)}">
                            <span class="osm-kpi-val">${esc(String(m.value))}</span>
                            <span class="osm-kpi-lbl">${esc(m.label)}</span>
                        </div>`).join('')}</div>
                    ${openBtn}
                </div>`;
    },

    // Page de statut publique : ni clé ni token à stocker.
    async kuma(b) {
        const list = await getData(`kuma:${b.url}`, TTL.kuma,
            () => json(`/api/kuma?url=${encodeURIComponent(b.url)}`));

        return `<ul class="kuma-list">${list.map(m => `
            <li>
                <div class="kuma-head">
                    <span class="dot-sm ${esc(m.status)}"></span>
                    <strong>${esc(m.name)}</strong>
                    ${m.ping != null ? `<small class="muted">${esc(m.ping)} ms</small>` : ''}
                    ${m.uptime24 != null ? `<small class="muted">${esc(m.uptime24)}%</small>` : ''}
                </div>
                <div class="beats">${(m.beats || []).map(s =>
                    `<i class="beat s${Number(s)}"></i>`).join('')}</div>
            </li>`).join('')}</ul>`;
    },

    // Vrais conteneurs via dockerode (socket Docker) : plus de données factices.
    async docker() {
        const list = await getData('docker', TTL.docker, () => json('/api/docker'));
        if (!list.length) return '<span class="muted">Aucun conteneur.</span>';
        return `<ul class="docker-list">${list.map(c => `
            <li>
                <span class="${c.state === 'running' ? 'text-green' : 'text-red'}">${c.state === 'running' ? 'En cours' : 'Arrêté'}</span>
                <strong>${esc(c.name)}</strong>
                <small>${esc(c.status)}</small>
                <small class="muted">${esc(c.image)}</small>
            </li>`).join('')}</ul>`;
    },

    // Vraie interrogation SNMP v2c ; les débits apparaissent au 2e échantillon.
    async snmp(b) {
        const d = await getData(`snmp:${b.url}`, TTL.snmp,
            () => json(`/api/snmp?host=${encodeURIComponent(b.url)}`));
        return `<p><strong>${esc(d.device)}</strong> <small class="muted">uptime ${esc(d.uptime)}</small></p>
                <ul class="snmp-list">${d.interfaces.map(i => `
                    <li>
                        <span class="${i.status === 'up' ? 'text-green' : 'text-red'}">●</span>
                        <strong>${esc(i.name)}</strong>
                        <small>↓ ${esc(i.in)} · ↑ ${esc(i.out)}</small>
                    </li>`).join('')}</ul>`;
    },

    async status(b) {
        const d = await getData(`status:${b.url}`, TTL.status,
            () => json(`/api/ping?url=${encodeURIComponent(b.url)}`));
        return d.ok
            ? `<div class="status-indicator up"><div class="dot"></div> En ligne <small class="muted">${esc(d.status)} · ${esc(d.ms)} ms</small></div>`
            : `<div class="status-indicator down"><div class="dot"></div> Hors ligne</div>`;
    },

    async statping(b) {
        const d = await getData(`statping:${b.url}`, TTL.statping,
            () => json(`/api/statping?url=${encodeURIComponent(b.url)}`));
        if (!d.length) return '<span class="muted">Aucun service.</span>';
        return `<ul class="docker-list">${d.map(s => `
            <li>
                <span class="${s.online ? 'text-green' : 'text-red'}">●</span>
                <strong>${esc(s.name)}</strong>
                <small>${esc(s.ping)} ms</small>
                ${s.uptime != null ? `<small class="muted">${esc(Number(s.uptime).toFixed(1))}% / 24 h</small>` : ''}
            </li>`).join('')}</ul>`;
    },

    // RDAP par défaut (aucune clé requise), WhoAPI si WHOAPI_KEY est définie.
    async domain(b) {
        const d = await getData(`domain:${b.url}`, TTL.domain,
            () => json(`/api/domain?domain=${encodeURIComponent(b.url)}`));
        return `<p><strong>{esc(d.domain)}</strong></p>
                <p>Statut : <span class="text-green">${esc(d.status)}</span></p>
                <p>Création : ${esc(fmtDate(d.created))}</p>
                <p>Expiration : <strong>${esc(fmtDate(d.expires))}</strong>${expiryBadge(d.expires)}</p>
                <p>Registrar : ${esc(d.registrar)}</p>
                <p class="muted">Source : ${esc(d.source)}</p>`;
    },

    async publicip() {
        const d = await getData('publicip', TTL.publicip, () => json('/api/publicip'));
        return `<div class="big-value">${esc(d.ip)}</div>`;
    },

    // Flux parsé côté serveur : l'URL du flux ne part plus chez rss2json.com.
    async rss(b) {
        const d = await getData(`rss:${b.url}`, TTL.rss,
            () => json(`/api/rss?url=${encodeURIComponent(b.url)}`));

        const sort = rssSort.get(String(b.id)) || 'date';
        const items = [...d.items];
        if (sort === 'title') items.sort((a, z) => a.title.localeCompare(z.title, 'fr'));
        else items.sort((a, z) => new Date(z.date || 0) - new Date(a.date || 0));

        return `<div class="feed-toolbar">${sortCtl(b.id, 'rss-sort', sort,
                    [['date', 'Récents'], ['title', 'A→Z']])}</div>
                <ul class="feed-list">${items.slice(0, 8).map(i => `
            <li class="feed-item ${isFresh(i.date) ? 'fresh' : ''}">
                <a href="${esc(safeUrl(i.link))}" target="_blank" rel="noopener noreferrer">
                    <strong>${esc(i.title)}</strong>
                    ${i.summary ? `<small class="feed-sum">${esc(i.summary)}</small>` : ''}
                </a>
                <div class="feed-meta">
                    ${isFresh(i.date) ? '<span class="dot-new" title="Moins de 24 h"></span>' : ''}
                    <time>${esc(timeAgo(i.date))}</time>
                </div>
            </li>`).join('')}</ul>`;
    },

    /* Veille sécurité : gravité déduite côté serveur, codée visuellement ici.
     * Une liste de liens bleus ne permet pas de distinguer une faille exploitée
     * d'un avis mineur — c'est pourtant la seule chose qui compte. */
    async cve(b) {
        const d = await getData(`rss:${b.url}`, TTL.cve,
            () => json(`/api/rss?url=${encodeURIComponent(b.url)}`));

        const counts = d.counts || {};
        const active = cveFilter.get(String(b.id)) || null;
        const sort = cveSort.get(String(b.id)) || 'date';

        let items = active ? d.items.filter(i => i.severity === active) : [...d.items];
        if (sort === 'sev') {
            // Gravité d'abord, puis fraîcheur à gravité égale.
            items.sort((a, z) => (SEV_ORDER.indexOf(a.severity) - SEV_ORDER.indexOf(z.severity))
                || (new Date(z.date || 0) - new Date(a.date || 0)));
        } else {
            items.sort((a, z) => new Date(z.date || 0) - new Date(a.date || 0));
        }

        // Bandeau de comptage, cliquable pour filtrer
        const chips = SEV_ORDER.filter(s => counts[s]).map(s => `
            <button class="sev-chip sev-${s} ${active === s ? 'on' : ''}"
                    data-action="cve-filter" data-sev="${s}">
                ${counts[s]} ${esc(SEV_LABEL[s])}
            </button>`).join('');

        return `<div class="cve-bar">
                    ${chips || '<span class="muted">Aucune publication</span>'}
                    ${active ? '<button class="sev-clear" data-action="cve-filter" data-sev="">✕</button>' : ''}
                    ${sortCtl(b.id, 'cve-sort', sort, [['date', 'Récents'], ['sev', 'Gravité']])}
                </div>

                <ul class="cve-list">${items.slice(0, 12).map(i => `
                    <li class="cve-item sev-${esc(i.severity)} ${isFresh(i.date) ? 'fresh' : ''}">
                        <span class="sev-bar" title="${esc(SEV_LABEL[i.severity])}"></span>
                        <div class="cve-body">
                            <a href="${esc(safeUrl(i.link))}" target="_blank" rel="noopener noreferrer">
                                ${i.product ? `<strong>${esc(i.product)}</strong>` : `<strong>${esc(i.title)}</strong>`}
                            </a>
                            ${i.product ? `<small class="cve-title">${esc(i.title)}</small>` : ''}
                            <div class="cve-meta">
                                ${(i.cves || []).slice(0, 3).map(c =>
                                    `<span class="cve-id">${esc(c)}</span>`).join('')}
                                ${(i.cves || []).length > 3
                                    ? `<span class="cve-id more">+${i.cves.length - 3}</span>` : ''}
                                ${i.cert ? `<span class="cert-ref">${esc(i.cert)}</span>` : ''}
                                <time>${esc(timeAgo(i.date))}</time>
                            </div>
                        </div>
                    </li>`).join('')}
                </ul>
                ${!items.length ? '<p class="muted" style="text-align:center">Rien à ce niveau de gravité.</p>' : ''}`;
    },

    async github(b) {
        const d = await getData(`gh:${b.url}`, TTL.github,
            () => json(`/api/github?repo=${encodeURIComponent(b.url)}`));

        return `<ul class="feed-list gh-list">${d.map(c => `
            <li class="feed-item">
                <a href="${esc(safeUrl(c.url))}" target="_blank" rel="noopener noreferrer">
                    <strong>${esc(c.message)}</strong>
                </a>
                <div class="feed-meta">
                    <span class="gh-author">${esc(c.author)}</span>
                    <time>${esc(timeAgo(c.date))}</time>
                </div>
            </li>`).join('')}</ul>`;
    },

    async publicip() {
        const d = await getData('publicip', TTL.publicip, () => json('/api/publicip'));
        return `<div class="ip-box">
                    <div class="big-value" id="ip-value">${esc(d.ip)}</div>
                    <button class="btn secondary small" data-action="copy-ip" data-ip="${esc(d.ip)}">Copier</button>
                    <small class="muted">IP publique du serveur</small>
                </div>`;
    },

    async clock(b) {
        if (!b.url) return '';
        const d = await getData(`weather:${b.url}`, TTL.weather,
            () => json(`/api/weather?city=${encodeURIComponent(b.url)}`));
        return `${esc(d.temp)}°C <div class="weather-city">${esc(d.label)}</div>
                <div class="weather-city">${esc(d.city)} · vent ${esc(d.wind)} km/h</div>`;
    }
};

/* Les widgets de la suite partagent le même renderer. Chaque bloc porte
 * son `tool` ; on le déduit du type (osm-itam -> itam) au cas où il manquerait. */
Object.keys(OSM_PORTS).forEach(tool => {   // les cinq outils, OSM-INFRA compris
    WIDGETS['osm-' + tool] = function (b) {
        return WIDGETS.osmtool({ ...b, tool: b.tool || tool });
    };
});

/* ---- Veille sécurité (widget CVE) ---- */
const SEV_LABEL = { crit: 'Critique', high: 'Élevée', medium: 'Moyenne', info: 'Info' };
const SEV_ORDER = ['crit', 'high', 'medium', 'info'];

/* ---- Cartographie : état transitoire par bloc ---- */
const tmOpen = new Map();      // blockId -> id de la catégorie dépliée
const tmSearch = new Map();    // blockId -> texte de recherche
const tmTags = new Map();      // blockId -> Set de tags actifs (facettes croisées)
const tmEditing = new Map();   // blockId -> {ci, ti} de la fiche en cours d'édition

// Filtre de gravité et tris par bloc (transitoires : ne partent pas dans config.json)
const cveFilter = new Map();
const cveSort = new Map();    // 'date' (défaut) | 'sev'
const rssSort = new Map();    // 'date' (défaut) | 'title'

/** Petit sélecteur de tri commun aux widgets de veille. */
function sortCtl(blockId, action, current, options) {
    return `<span class="sort-ctl" title="Trier">${options.map(([v, label]) =>
        `<button class="${current === v ? 'on' : ''}" data-action="${action}" data-sort="${v}">${label}</button>`
    ).join('')}</span>`;
}

/** « il y a 2 h » plutôt qu'une date brute : en veille, la fraîcheur est l'info. */
function timeAgo(iso) {
    if (!iso) return '';
    const s = Math.floor((Date.now() - new Date(iso)) / 1000);
    if (!Number.isFinite(s) || s < 0) return '';
    if (s < 3600) return `il y a ${Math.max(1, Math.floor(s / 60))} min`;
    if (s < 86400) return `il y a ${Math.floor(s / 3600)} h`;
    const d = Math.floor(s / 86400);
    if (d < 31) return `il y a ${d} j`;
    return fmtDate(iso);
}

/** Moins de 24 h : on le signale, c'est ce qu'on veut voir en premier. */
const isFresh = (iso) => iso && (Date.now() - new Date(iso)) < 86400000;

/** Date lisible ; « — » si absente ou invalide. */
function fmtDate(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    return isNaN(d) ? '—' : d.toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: 'numeric' });
}

/* ---- Widget Catégorie ----
 * clampCols, getSections, flatLinks, matchLink, cellsTaken, layoutCanvas
 * et SIZE_CYCLE vivent dans osm-core.js (testés dans test/core.test.js).
 */

// Filtre de recherche par bloc (transitoire : ne part pas dans config.json)
const catSearch = new Map();

const linkAt = (b, sec, idx) => getSections(b)[sec]?.links[idx];

/** Emoji imposé, sinon favicon récupéré par le serveur. */
const linkIcon = (l) => l.icon
    ? `<span class="cat-emoji">${esc(l.icon)}</span>`
    : `<img class="favicon" alt="" loading="lazy" src="/api/favicon?url=${encodeURIComponent(l.url)}">`;

function addLinkForm(sec) {
    return `<div class="add-sublink" data-sec="${sec}">
        <input type="text" class="mini-input tiny" data-field="sub-icon" placeholder="Icône" maxlength="4">
        <input type="text" class="mini-input" data-field="sub-title" placeholder="Nom">
        <input type="text" class="mini-input" data-field="sub-url" placeholder="https://...">
        <input type="text" class="mini-input" data-field="sub-desc" placeholder="Description (optionnel)">
        <button class="btn primary small" data-action="add-sub" data-sec="${sec}">+</button>
    </div>`;
}

/** Case de la grille sous le curseur, d'après la position du pointeur. */
function cellFromEvent(gridEl, e, cols) {
    const r = gridEl.getBoundingClientRect();
    const cellW = r.width / cols;
    const cellH = parseFloat(getComputedStyle(gridEl).getPropertyValue('--cat-cell')) || 74;
    return {
        x: Math.max(0, Math.min(cols - 1, Math.floor((e.clientX - r.left) / cellW))),
        y: Math.max(0, Math.floor((e.clientY - r.top) / cellH))
    };
}

// SIZE_CYCLE vient de osm-core.js : le redéclarer ici casserait tout le script
// (les deux fichiers partagent le scope global).

/* ---- Vue calendrier des échéances ---- *//* ---- Vue calendrier des échéances ---- */

// Mois affiché par bloc (transitoire : on ne pollue pas config.json avec ça).
const calMonth = new Map();     // blockId -> Date (1er du mois affiché)
const calDay = new Map();       // blockId -> 'YYYY-MM-DD' sélectionné
const calPageCursor = new Map(); // pageId -> { year, month } (page calendrier)
const calPageSel = new Map();    // pageId -> 'YYYY-MM-DD' (jour sélectionné)
const calPageView = new Map();   // pageId -> 'month' (défaut) | 'day'

const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function addDeadlineForm(prefillDate = '') {
    return `<div class="add-deadline">
        <input type="text" class="mini-input" data-field="dl-title" placeholder="Intitulé" data-refocus>
        <input type="date" class="mini-input" data-field="dl-date" value="${esc(prefillDate)}">
        <button class="btn primary small" data-action="add-event">+</button>
    </div>`;
}

function calendarHTML(b, ed) {
    const cursor = calMonth.get(String(b.id)) || new Date();
    const year = cursor.getFullYear(), month = cursor.getMonth();

    const first = new Date(year, month, 1);
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    // getDay() : 0 = dimanche. On veut une semaine qui commence le lundi.
    const offset = (first.getDay() + 6) % 7;

    // Index des événements par jour
    const byDay = new Map();
    (b.events || []).forEach((ev, idx) => {
        if (!byDay.has(ev.date)) byDay.set(ev.date, []);
        byDay.get(ev.date).push({ ...ev, idx });
    });

    const today = isoDay(new Date());
    const selected = calDay.get(String(b.id));

    let cells = '';
    for (let i = 0; i < offset; i++) cells += '<div class="cal-cell empty"></div>';

    for (let d = 1; d <= daysInMonth; d++) {
        const iso = isoDay(new Date(year, month, d));
        const evts = byDay.get(iso) || [];
        const sev = evts.length ? evts.map(e => deadlineClass(e.date)).sort()[0] : '';

        cells += `<button type="button" class="cal-cell ${iso === today ? 'today' : ''} ${iso === selected ? 'sel' : ''} ${evts.length ? 'has' : ''}"
                    data-action="cal-day" data-day="${iso}">
                    <span>${d}</span>
                    ${evts.length ? `<i class="cal-dot ${sev}"></i>` : ''}
                  </button>`;
    }

    const monthName = first.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
    const dayEvents = selected ? (byDay.get(selected) || []) : [];

    return `<div class="calendar">
        <div class="cal-head">
            <button type="button" data-action="cal-prev" aria-label="Mois précédent">‹</button>
            <strong>${esc(monthName)}</strong>
            <button type="button" data-action="cal-next" aria-label="Mois suivant">›</button>
        </div>
        <div class="cal-week">${['L', 'M', 'M', 'J', 'V', 'S', 'D'].map(d => `<span>${d}</span>`).join('')}</div>
        <div class="cal-grid">${cells}</div>

        ${selected ? `<div class="cal-day-panel">
            <div class="muted">${esc(fmtDate(selected))}</div>
            ${dayEvents.length ? `<ul class="deadline-list compact">${dayEvents.map(ev => `
                <li class="${deadlineClass(ev.date)}">
                    <div class="dl-main"><strong>${esc(ev.title)}</strong></div>
                    ${ed ? '' : `<button class="delete-todo" data-action="del-event" data-idx="${ev.idx}">✕</button>`}
                </li>`).join('')}</ul>`
            : '<div class="muted">Aucune échéance ce jour.</div>'}
            ${ed ? '' : addDeadlineForm(selected)}
        </div>` : '<div class="muted cal-hint">Clique sur un jour pour voir ou ajouter une échéance.</div>'}
    </div>`;
}

/** Pastille d'alerte si l'échéance tombe dans moins de 30 jours. */
function expiryBadge(iso) {
    if (!iso) return '';
    const days = Math.round((new Date(iso) - Date.now()) / 86400000);
    if (isNaN(days)) return '';
    if (days < 0) return ' <span class="badge danger">expiré</span>';
    if (days < 30) return ` <span class="badge warn">J-${days}</span>`;
    return '';
}

/** Remplit le slot de données d'une carte (sans réseau si le cache est frais). */
async function loadWidget(block) {
    const loader = WIDGETS[block.type];
    if (!loader) return;
    const slot = cardEl(block.id)?.querySelector('[data-slot]');
    if (!slot) return;
    try {
        const html = await loader(block);
        const fresh = cardEl(block.id)?.querySelector('[data-slot]'); // la carte a pu être supprimée
        if (fresh) fresh.innerHTML = html;
    } catch (err) {
        const fresh = cardEl(block.id)?.querySelector('[data-slot]');
        if (fresh) fresh.innerHTML = `<span class="text-red">Attention : ${esc(err.message || 'Erreur')}</span>`;
    }
}

/* ------------------------------------------------------------------ */
/* Rendu                                                               */
/* ------------------------------------------------------------------ */
function bodyHTML(b) {
    const t = b.type || 'link';
    const ed = state.edit;
    const writable = canEdit();

    switch (t) {
        case 'postit':
            return `<textarea class="postit-area" placeholder="Notes..." data-action="postit" ${ed ? 'disabled' : (!writable ? 'readonly' : '')}>${esc(b.text)}</textarea>`;

        case 'iframe':
            if (!b.url) return `<div class="embed-msg">Renseigne une URL de page à intégrer.</div>`;
            // Pas de sandbox « allow-same-origin + allow-scripts » : cette combinaison
            // sur un site tiers est contradictoire et casse plus qu'elle ne protège.
            // On garde le référent masqué et on ouvre les popups.
            return `<iframe src="${esc(safeUrl(b.url))}" loading="lazy" referrerpolicy="no-referrer"
                        sandbox="allow-scripts allow-popups allow-forms allow-same-origin allow-presentation"></iframe>
                    <a class="embed-fallback" href="${esc(safeUrl(b.url))}" target="_blank" rel="noopener noreferrer"
                       title="Si la page reste blanche, elle interdit son intégration">↗ Ouvrir dans un onglet</a>`;

        case 'pdf': {
            const r = pdfSource(b.url);
            if (r.error) return `<div class="embed-msg">${esc(r.error)}<small>Lien direct .pdf, Google Drive ou Dropbox</small></div>`;
            // PDF en http:// sur un dashboard en https:// : le navigateur bloque
            // silencieusement (mixed content). On le dit au lieu d'une page blanche.
            if (typeof window !== 'undefined' && window.location.protocol === 'https:'
                && r.src.startsWith('http://')) {
                return `<div class="embed-msg">Ce PDF est servi en HTTP non sécurisé et ne peut pas s'afficher sur un dashboard en HTTPS.
                    <a class="btn secondary small" href="${esc(safeUrl(r.src))}" target="_blank" rel="noopener noreferrer">↗ Ouvrir le PDF</a></div>`;
            }
            return `<iframe src="${esc(safeUrl(r.src))}" loading="lazy" referrerpolicy="no-referrer"></iframe>
                    <a class="embed-fallback" href="${esc(safeUrl(r.src))}" target="_blank" rel="noopener noreferrer"
                       title="Si le PDF reste blanc, son hébergeur en interdit l'intégration">↗ Ouvrir</a>`;
        }

        case 'image':
            if (!b.url) return `<div class="embed-msg">Renseigne l'URL directe d'une image.</div>`;
            return `<img src="${esc(safeUrl(b.url))}" alt="${esc(b.title)}" loading="lazy" class="block-image">`;

        case 'media': {
            const r = mediaEmbed(b.url);
            if (r.error) return `<div class="embed-msg">${esc(r.error)}<small>YouTube, Spotify, Vimeo…</small></div>`;
            return `<iframe src="${esc(safeUrl(r.src))}" loading="lazy" allowfullscreen
                        referrerpolicy="strict-origin-when-cross-origin"
                        allow="autoplay; encrypted-media; picture-in-picture; clipboard-write"></iframe>`;
        }

        case 'clock':
            return `<div class="clock-display">--:--</div><div class="weather-display" data-slot></div>`;

        case 'todo': {
            const tasks = b.tasks || [];
            return `<ul class="todo-list">${tasks.map((task, i) => `
                <li class="${task.done ? 'done' : ''}">
                    <label><input type="checkbox" ${task.done ? 'checked' : ''} ${writable ? '' : 'disabled'} data-action="toggle-todo" data-idx="${i}"><span>${esc(task.text)}</span></label>
                    ${writable ? `<button class="delete-todo" data-action="del-todo" data-idx="${i}" aria-label="Supprimer">✕</button>` : ''}
                </li>`).join('')}</ul>
                ${(ed || !writable) ? '' : `<div class="add-todo"><input type="text" placeholder="Tâche..." data-enter="add-todo" data-refocus><button data-action="add-todo">+</button></div>`}`;
        }

        case 'customlist': {
            const items = b.items || [];
            return `<ul class="custom-list">${items.map((it, i) => `
                <li><span>${esc(it)}</span>${(ed || !writable) ? '' : `<button class="btn danger small" data-action="del-item" data-idx="${i}">X</button>`}</li>`).join('')}</ul>
                ${(ed || !writable) ? '' : `<input type="text" placeholder="+ Élément" data-enter="add-item" data-refocus>`}`;
        }

        case 'customtable': {
            const cols = b.columns || [];
            return `<div class="custom-table">${cols.map((col, ci) => `
                <div class="table-col">
                    <div class="table-col-head">
                        <h4 contenteditable="${ed && writable}" data-action="rename-col" data-col="${ci}">${esc(col.name)}</h4>
                        ${ed ? `<button class="btn danger small" data-action="del-col" data-col="${ci}">X</button>` : ''}
                    </div>
                    <div class="table-items">${(col.items || []).map((it, ii) => `
                        <div class="table-item"><span>${esc(it)}</span>${(ed || !writable) ? '' : `<button class="btn danger small" data-action="del-cell" data-col="${ci}" data-idx="${ii}">X</button>`}</div>`).join('')}
                    </div>
                    ${(ed || !writable) ? '' : `<input type="text" placeholder="+ Ligne" data-enter="add-cell" data-col="${ci}" data-refocus>`}
                </div>`).join('')}
                ${ed ? `<button class="btn secondary add-col-btn" data-action="add-col">+ Colonne</button>` : ''}
            </div>`;
        }

        case 'deadlines': {
            const events = b.events || [];
            const view = b.view === 'calendar' ? 'calendar' : 'list';

            const switcher = `<div class="view-switch">
                <button class="${view === 'list' ? 'on' : ''}" data-action="dl-view" data-view="list">Liste</button>
                <button class="${view === 'calendar' ? 'on' : ''}" data-action="dl-view" data-view="calendar">Calendrier</button>
            </div>`;

            if (view === 'list') {
                // Tri par date croissante ; la pastille J-n vient du Domain Monitor.
                const sorted = events
                    .map((ev, idx) => ({ ...ev, idx }))
                    .sort((x, y) => String(x.date).localeCompare(String(y.date)));

                return switcher + `<ul class="deadline-list">${sorted.map(ev => `
                    <li class="${deadlineClass(ev.date)}">
                        <div class="dl-main">
                            <strong>${esc(ev.title)}</strong>
                            <small class="muted">${esc(fmtDate(ev.date))}</small>
                        </div>
                        ${expiryBadge(ev.date) || '<span class="badge ok">OK</span>'}
                        ${(ed || !writable) ? '' : `<button class="delete-todo" data-action="del-event" data-idx="${ev.idx}" aria-label="Supprimer">✕</button>`}
                    </li>`).join('')}</ul>
                    ${(ed || !writable) ? '' : addDeadlineForm()}`;
            }
            return switcher + calendarHTML(b, ed || !writable);
        }

        case 'bookmarks': {
            const links = b.links || [];
            return `<div class="bookmark-grid">${links.map((l, i) => `
                <div class="bookmark">
                    <a href="${esc(safeUrl(l.url))}" target="_blank" rel="noopener noreferrer" title="${esc(l.url)}">
                        <img class="favicon" alt="" loading="lazy"
                             src="/api/favicon?url=${encodeURIComponent(l.url)}">
                        <span>${esc(l.title)}</span>
                    </a>
                    ${ed ? `<button class="bm-del" data-action="del-bookmark" data-idx="${i}">✕</button>` : ''}
                </div>`).join('')}
            </div>
            ${ed ? `<div class="add-sublink">
                <input type="text" class="mini-input" data-field="bm-title" placeholder="Nom">
                <input type="text" class="mini-input" data-field="bm-url" placeholder="https://...">
                <button class="btn primary small" data-action="add-bookmark">+</button>
            </div>` : ''}`;
        }

        /* Cartographie d'outils : catégories -> fiches + facettes multi-tags. */
        case 'toolmap': {
            const cats = getToolCats(b);
            const key = String(b.id);
            const q = tmSearch.get(key) || '';
            const activeTags = tmTags.get(key) || new Set();
            const openId = tmOpen.get(key) || null;
            const total = cats.reduce((n, c) => n + c.tools.length, 0);
            const allTags = collectAllTags(cats);

            const toolCard = (tool, ci, ti) => `
                <div class="tm-tool">
                    <div class="tm-tool-head">
                        <span class="tm-tool-icon">${tool.icon ? esc(tool.icon)
                            : tool.url ? `<img class="favicon" alt="" loading="lazy" src="/api/favicon?url=${encodeURIComponent(tool.url)}">` : ''}</span>
                        ${tool.url
                            ? `<a href="${esc(safeUrl(tool.url))}" target="_blank" rel="noopener noreferrer"><strong>${esc(tool.name)}</strong></a>`
                            : `<strong>${esc(tool.name)}</strong>`}
                        ${ed ? `<span class="tm-tool-tools">
                            <button data-action="tm-edit-tool" data-ci="${ci}" data-ti="${ti}" title="Modifier">✎</button>
                            <button data-action="tm-del-tool" data-ci="${ci}" data-ti="${ti}" title="Supprimer">✕</button>
                        </span>` : ''}
                    </div>
                    ${tool.desc ? `<p class="tm-tool-desc">${esc(tool.desc)}</p>` : ''}
                    ${tool.tags.length ? `<div class="tm-tags">${tool.tags.map(t =>
                        `<button type="button" class="tm-tag ${activeTags.has(String(t).toLowerCase()) ? 'on' : ''}" data-action="tm-tag-toggle" data-tag="${esc(t)}" title="Filtrer par ce tag">${esc(t)}</button>`).join('')}</div>` : ''}
                    ${tool.cmd ? `<div class="tm-cmd"><code>${esc(tool.cmd)}</code>
                        <button data-action="tm-copy" data-cmd="${esc(tool.cmd)}" title="Copier">⧉</button></div>` : ''}
                </div>`;

            let html = '';

            // Recherche à partir de 5 fiches (avant, elle encombre plus qu'elle n'aide)
            if (total >= 5 || q || activeTags.size) {
                html += `<input type="text" class="tm-search" placeholder="Chercher un outil, un tag… (${total})"
                                value="${esc(q)}" data-action="tm-search">`;
            }

            // Facettes multi-tags (ET logique) si l'annuaire comporte au moins 2 tags.
            if (allTags.length >= 2 || activeTags.size) {
                html += `<div class="tm-facets">${allTags.slice(0, 14).map(({ tag, count }) => {
                    const on = activeTags.has(tag.toLowerCase());
                    return `<button type="button" class="tm-facet ${on ? 'on' : ''}" data-action="tm-tag-toggle" data-tag="${esc(tag)}">${esc(tag)} <small>(${count})</small></button>`;
                }).join('')}${activeTags.size ? `<button type="button" class="tm-facet-clear" data-action="tm-tags-clear">Réinitialiser</button>` : ''}</div>`;
            }

            /* --- Mode recherche / facettes : résultats à plat, toutes catégories confondues --- */
            if (q || activeTags.size) {
                const hits = filterToolsMultiTag(cats, q, activeTags);
                html += hits.length
                    ? `<div class="tm-grid">${hits.map(h =>
                          `<div class="tm-hit"><small class="tm-hit-cat">${esc(h.cat)}</small>${toolCard(h.tool, h.ci, h.ti)}</div>`).join('')}</div>`
                    : '<p class="muted" style="text-align:center">Aucun outil ne correspond.</p>';
                return html;
            }

            /* --- Rangée de catégories (pastilles avec compteur) --- */
            html += `<div class="tm-cats">`;
            cats.forEach((cat, ci) => {
                html += `<button class="tm-cat ${cat.id === openId ? 'on' : ''}" data-action="tm-open" data-cat="${esc(cat.id)}">
                    <span>${cat.icon ? esc(cat.icon) + ' ' : ''} ${esc(cat.name)}</span>
                    <span class="tm-count">${cat.tools.length}</span>
                    ${ed ? `<span class="tm-cat-del" data-action="tm-del-cat" data-ci="${ci}" title="Supprimer la catégorie">✕</span>` : ''}
                </button>`;
            });
            if (ed) html += `<button class="tm-cat add" data-action="tm-add-cat">+ Catégorie</button>`;
            html += `</div>`;

            if (!cats.length && !ed) {
                html += '<p class="muted" style="text-align:center;margin-top:20px">Annuaire vide. Passe en mode édition pour le remplir.</p>';
            }

            /* --- Catégorie dépliée : la grille de fiches --- */
            const open = cats.findIndex(c => c.id === openId);
            if (open !== -1) {
                const cat = cats[open];
                html += `<div class="tm-grid">${cat.tools.map((t, ti) => toolCard(t, open, ti)).join('')}</div>`;
                if (!cat.tools.length && !ed) html += '<p class="muted" style="text-align:center">Catégorie vide.</p>';

                // Formulaire d'ajout / édition de fiche (mode édition uniquement)
                if (ed) {
                    const editing = tmEditing.get(key);
                    const t = (editing && editing.ci === open) ? cat.tools[editing.ti] : null;
                    html += `<div class="tm-form" data-ci="${open}">
                        <div class="form-group-inline">
                            <input type="text" class="mini-input tiny" data-field="tm-icon" placeholder="Icône" maxlength="4" value="${esc(t?.icon || '')}">
                            <input type="text" class="mini-input" data-field="tm-name" placeholder="Nom de l'outil *" value="${esc(t?.name || '')}">
                        </div>
                        <input type="text" class="mini-input" data-field="tm-url" placeholder="https://… (optionnel)" value="${esc(t?.url || '')}">
                        <input type="text" class="mini-input" data-field="tm-desc" placeholder="Description courte" value="${esc(t?.desc || '')}">
                        <div class="form-group-inline">
                            <input type="text" class="mini-input" data-field="tm-tags" placeholder="Tags : cache, nosql…" value="${esc((t?.tags || []).join(', '))}">
                            <input type="text" class="mini-input" data-field="tm-cmd" placeholder="Commande (redis-cli…)" value="${esc(t?.cmd || '')}">
                        </div>
                        <button class="btn primary small" data-action="tm-save-tool" data-ci="${open}">${t ? 'Enregistrer la fiche' : '+ Ajouter l\'outil'}</button>
                        ${t ? `<button class="btn secondary small" data-action="tm-cancel-edit">Annuler</button>` : ''}
                    </div>`;
                }
            }
            return html;
        }

        case 'category': {
            const sections = getSections(b);
            const view = ['list', 'grid', 'canvas'].includes(b.view) ? b.view : 'list';
            const cols = clampCols(b.cols);
            const q = (catSearch.get(String(b.id)) || '').toLowerCase();
            const total = sections.reduce((n, s) => n + s.links.length, 0);

            let html = `<div class="cat-toolbar">
                <div class="view-switch">
                    ${[['list', 'Liste'], ['grid', 'Grille'], ['canvas', 'Libre']].map(([v, lb]) =>
                        `<button class="${view === v ? 'on' : ''}" data-action="cat-view" data-view="${v}" title="Vue ${lb}">${lb}</button>`).join('')}
                </div>
                ${ed && view === 'canvas' ? `<div class="cols-ctl" title="Nombre de colonnes">
                    <button data-action="cat-cols" data-delta="-1">−</button>
                    <span>${cols} col.</span>
                    <button data-action="cat-cols" data-delta="1">+</button>
                </div>` : ''}
            </div>`;

            // Recherche interne à partir de 6 liens (inutile avant)
            if (total >= 6 && !ed) {
                html += `<input type="text" class="cat-search" placeholder="Filtrer (${total})"
                                value="${esc(catSearch.get(String(b.id)) || '')}" data-action="cat-search">`;
            }

            /* ---- Vue LIBRE : mini-dashboard, placement manuel ---- */
            if (view === 'canvas') {
                const links = flatLinks(b);
                if (layoutCanvas(b, cols)) save();   // attribue une case aux liens qui n'en ont pas

                const rows = Math.max(3, ...links.map(l => (l.gy || 0) + (l.gh || 1)), 0);

                html += `<div class="cat-canvas ${ed ? 'editing' : ''}"
                              style="grid-template-columns:repeat(${cols},1fr); grid-template-rows:repeat(${rows},var(--cat-cell));">`;

                links.forEach(l => {
                    const gw = l.gw || 1, gh = l.gh || 1;
                    const dim = q && !matchLink(l, q) ? 'dim' : '';   // on estompe au lieu de retirer : la mise en page reste stable

                    html += `<div class="cat-tile ${dim}" ${ed ? `draggable="true"` : ''}
                                  data-sec="${l.sec}" data-idx="${l.li}"
                                  style="grid-column:${(l.gx || 0) + 1}/span ${gw}; grid-row:${(l.gy || 0) + 1}/span ${gh};">
                        <a href="${esc(safeUrl(l.url))}" target="${b.openIn === '_self' ? '_self' : '_blank'}"
                           rel="noopener noreferrer" title="${esc(l.url)}">
                            ${linkIcon(l)}
                            <span class="cat-txt"><strong>${esc(l.title)}</strong>
                                ${l.desc && (gw > 1 || gh > 1) ? `<small class="muted">${esc(l.desc)}</small>` : ''}
                            </span>
                        </a>
                        ${ed ? `<span class="tile-tools">
                            <button data-action="cat-size" data-sec="${l.sec}" data-idx="${l.li}" title="Changer la taille">⤢</button>
                            <button class="cat-del" data-action="del-sub" data-sec="${l.sec}" data-idx="${l.li}">✕</button>
                        </span>` : ''}
                    </div>`;
                });
                html += `</div>`;

                if (ed) html += addLinkForm(0) + `<p class="muted cat-hint">Glisse une tuile pour la déplacer · ⤢ pour la redimensionner. Les sections sont ignorées dans cette vue.</p>`;
                return html;
            }

            /* ---- Vues LISTE et GRILLE : organisées en sections ---- */
            html += `<div class="cat-body view-${view}">`;

            sections.forEach((sec, si) => {
                const links = sec.links
                    .map((l, li) => ({ ...l, li }))
                    .filter(l => !q || matchLink(l, q));
                if (!links.length && q) return;

                if (ed || sections.length > 1 || sec.name) {
                    html += `<div class="cat-sec-head">
                        <h5 contenteditable="${ed}" data-action="rename-sec" data-sec="${si}">${esc(sec.name || 'Sans titre')}</h5>
                        ${ed && sections.length > 1 ? `<button class="btn danger small" data-action="del-sec" data-sec="${si}">X</button>` : ''}
                    </div>`;
                }

                html += `<div class="cat-links" data-sec="${si}">`;
                links.forEach(l => {
                    html += `<div class="cat-item" ${ed ? `draggable="true" data-sec="${si}" data-idx="${l.li}"` : ''}>
                        <a href="${esc(safeUrl(l.url))}" target="${b.openIn === '_self' ? '_self' : '_blank'}"
                           rel="noopener noreferrer" title="${esc(l.url)}">
                            ${linkIcon(l)}
                            <span class="cat-txt">
                                <strong>${esc(l.title)}</strong>
                                ${l.desc ? `<small class="muted">${esc(l.desc)}</small>` : ''}
                            </span>
                        </a>
                        ${ed ? `<button class="cat-del" data-action="del-sub" data-sec="${si}" data-idx="${l.li}">✕</button>` : ''}
                    </div>`;
                });
                html += `</div>`;

                if (ed) html += addLinkForm(si);
            });

            if (q && !sections.some(s => s.links.some(l => matchLink(l, q)))) {
                html += '<p class="muted" style="text-align:center">Aucun lien ne correspond.</p>';
            }
            html += `</div>`;

            if (ed) html += `<button class="btn secondary small add-sec-btn" data-action="add-sec">+ Section</button>`;
            return html;
        }

        default:
            // sysinfo, docker, snmp, status, statping, github, rss, cve, domain, publicip
            return WIDGETS[t] ? `<div class="widget-content" data-slot>Chargement…</div>` : '';
    }
}

/* Sous 900 px, le canvas absolu est inutilisable : on empile les cartes.
 * L'ordre suit la lecture naturelle du canvas (haut→bas, puis gauche→droite). */
const MOBILE_BP = 900;
const isMobile = () => window.innerWidth < MOBILE_BP;

function buildCard(b) {
    const t = b.type || 'link';
    const isLink = t === 'link' && !state.edit;
    const el = document.createElement(isLink ? 'a' : 'div');

    if (isLink) {
        el.href = safeUrl(b.url);
        el.target = '_blank';
        el.rel = 'noopener noreferrer';
    }
    el.className = `card card-type-${t}`;
    el.dataset.id = b.id;

    if (isMobile()) {
        // Position et largeur ignorées ; la hauteur devient un minimum, pour que
        // les widgets riches (Kuma, tableaux) ne soient pas écrasés.
        el.style.minHeight = `${Math.min(b.h || SPEC[t]?.h || 200, 420)}px`;
        el.style.order = (b.y ?? 0) * 100 + Math.floor((b.x ?? 0) / 100);
    } else {
        el.style.width = `${b.w || SPEC[t]?.w || 280}px`;
        el.style.height = `${b.h || SPEC[t]?.h || 200}px`;
        el.style.left = `${b.x ?? 40}px`;
        el.style.top = `${b.y ?? 40}px`;
    }

    let html = '';
    if (state.edit && !isMobile()) {   // déplacer/redimensionner n'a aucun sens en pile
        html += `<div class="card-drag-bar" data-drag>
                    <span>Déplacer</span>
                    <span class="bar-tools">
                        <button data-action="edit-block" title="Modifier (titre, URL, icône…)">✎</button>
                        <button data-action="dup-block" title="Dupliquer">⧉</button>
                        <button data-action="move-block" title="Envoyer vers une autre page">↗</button>
                        <button class="delete-btn" data-action="del-block" title="Supprimer">✕</button>
                    </span>
                 </div>
                 <div class="card-resize-handle" data-resize></div>`;
    }
    if (!NO_HEADER.has(t)) {
        html += `<div class="block-header">
                    <div class="card-icon">${b.icon ? esc(b.icon) : widgetSvg(t)}</div>
                    <div class="card-content"><h3>${esc(b.title)}</h3>${b.desc ? `<p>${esc(b.desc)}</p>` : ''}</div>
                 </div>`;
    }
    html += `<div class="card-body type-${t}">${bodyHTML(b)}</div>`;

    el.innerHTML = html;
    return el;
}

function renderBlocks() {
    const container = $('#canvas-container');
    container.innerHTML = '';
    const page = currentPage();
    if (!page) return;

    // Pages « pleine page » : un seul outil occupe tout l'espace, pas de grille.
    // 'wall' et 'osmboard' retirés (chantier widgets, demande explicite) : un
    // repli défensif les traite comme 'canvas' ci-dessous si une configuration
    // exportée plus ancienne en contient encore.
    const fullscreenKinds = ['kanban', 'calendar', 'whiteboard'];
    document.body.classList.toggle('page-fullscreen', fullscreenKinds.includes(page.kind));
    if (page.kind === 'kanban')     { renderKanban(page, container); return; }
    if (page.kind === 'calendar')   { renderCalendarPage(page, container); return; }
    if (page.kind === 'whiteboard') { renderWhiteboard(page, container); return; }

    if (!page.blocks.length && !state.edit) { container.appendChild(emptyPageHint()); return; }

    const frag = document.createDocumentFragment();
    page.blocks.forEach(b => frag.appendChild(buildCard(b)));
    container.appendChild(frag); // un seul reflow au lieu d'un par carte

    page.blocks.forEach(loadWidget); // servi par le cache : zéro requête si les données sont fraîches
    tickClocks();
}

/* ==================================================================
 * PAGE KANBAN (plein écran)
 * ================================================================== */
const KANBAN_DENSITIES = ['compact', 'normal', 'large'];
const KANBAN_DENSITY_LABELS = { compact: 'Compact', normal: 'Normal', large: 'Grand' };
const KANBAN_COL_WIDTH_DEFAULT = 288;
const KANBAN_COL_WIDTH_MIN = 200;
const KANBAN_COL_WIDTH_MAX = 480;

/* Fiche détaillée d'une carte (priorité, échéance, assigné, description,
 * étiquettes, checklist, commentaires) — voir ensureCardDetails/checklistProgress
 * dans osm-core.js pour la partie données. Clés sans accent ni majuscule
 * (convention suite §2.2), libellés accentués ici. */
const PRIORITY_ORDER = ['basse', 'normale', 'haute', 'urgente'];
const PRIORITY_LABELS = { basse: 'Basse', normale: 'Normale', haute: 'Haute', urgente: 'Urgente' };
const PRIORITY_COLORS = { basse: 'var(--text-muted)', normale: 'var(--primary-color)', haute: '#f97316', urgente: 'var(--danger)' };

let cardModalCardId = null;   // carte affichée dans #card-modal, ou null si fermée
let dashboardUsersCache = null;   // [{id, username}] — chargé une fois, pour le menu assigné

function renderKanban(page, container) {
    const cols = getKanban(page);
    const ed = state.edit;
    const writable = canEdit();
    const density = KANBAN_DENSITIES.includes(page.density) ? page.density : 'normal';

    if (ed) {
        const toolbar = document.createElement('div');
        toolbar.className = 'kanban-toolbar';
        toolbar.innerHTML = `<span class="muted">Densité :</span>
            <div class="calp-view-switch">${KANBAN_DENSITIES.map(d =>
                `<button type="button" class="${density === d ? 'on' : ''}" data-action="kb-density" data-density="${d}">${KANBAN_DENSITY_LABELS[d]}</button>`
            ).join('')}</div>`;
        container.appendChild(toolbar);
    }

    const board = document.createElement('div');
    board.className = 'kanban density-' + density;
    board.innerHTML = cols.map(col => `
        <div class="kanban-col" data-col="${esc(col.id)}" style="flex-basis:${col.width || KANBAN_COL_WIDTH_DEFAULT}px">
            <div class="kanban-col-head">
                <span class="kanban-col-title" ${ed ? 'data-action="kb-rename-col"' : ''}>${esc(col.name)}</span>
                <span class="kanban-col-count">${col.cards.length}</span>
                ${ed ? `<button class="kanban-col-del" data-action="kb-del-col" title="Supprimer la colonne">✕</button>` : ''}
            </div>
            <div class="kanban-cards" data-col-drop="${esc(col.id)}">
                ${col.cards.map(card => kanbanCardHTML(card, ed, writable)).join('')}
            </div>
            ${writable ? `<button class="kanban-add-card" data-action="kb-add-card" data-col="${esc(col.id)}">+ Carte</button>` : ''}
            ${ed ? `<div class="kanban-col-resize" data-action="kb-resize-col" data-col="${esc(col.id)}" title="Largeur de la colonne"></div>` : ''}
        </div>`).join('')
        + (ed ? `<button class="kanban-add-col" data-action="kb-add-col">+ Colonne</button>` : '');

    container.appendChild(board);
    if (writable) wireKanbanDnD(board, page);
    if (ed) wireKanbanColResize(board, page);
}

function kanbanCardHTML(card, ed, writable = true) {
    // card.labels/checklist/comments/... déjà garantis par getKanban() en amont.
    const labels = card.labels.length
        ? `<div class="kanban-card-labels">${card.labels.map(l =>
            `<span class="kanban-card-label-chip" style="background:${esc(l.color)}">${esc(l.name || '   ')}</span>`
          ).join('')}</div>`
        : '';

    const dueClass = deadlineClass(card.dueDate);
    const meta = [];
    if (card.dueDate) meta.push(`<span class="cm-due">${dueClass === 'past' ? 'En retard : ' : ''}${esc(fmtDate(card.dueDate))}</span>`);
    if (card.priority) meta.push(`<span><span class="cm-priority-dot" style="background:${PRIORITY_COLORS[card.priority]}"></span>${PRIORITY_LABELS[card.priority]}</span>`);
    if (card.assignee) meta.push(`<span title="Assigné à ${esc(card.assignee)}">@${esc(card.assignee)}</span>`);
    const prog = checklistProgress(card);
    if (prog.total) meta.push(`<span>${prog.done}/${prog.total}</span>`);
    if (card.comments.length) meta.push(`<span>${card.comments.length} commentaire${card.comments.length > 1 ? 's' : ''}</span>`);
    const metaHTML = meta.length ? `<div class="kanban-card-meta">${meta.join('')}</div>` : '';

    return `<div class="kanban-card ${dueClass === 'past' ? 'overdue' : ''}" draggable="${writable ? 'true' : 'false'}" data-card="${esc(card.id)}" data-action="kb-open-card">
                ${labels}
                <div class="kanban-card-text">${esc(card.text || '')}</div>
                ${metaHTML}
                ${writable ? `<button class="kanban-card-del" data-action="kb-del-card" data-card="${esc(card.id)}" title="Supprimer">✕</button>` : ''}
            </div>`;
}

/* Redimensionnement des colonnes par glissement (pointer events, comme le
 * tableau blanc) : la largeur suit le pointeur en direct, persistée au
 * relâchement seulement. */
function wireKanbanColResize(board, page) {
    let drag = null;

    board.addEventListener('pointerdown', (e) => {
        const handle = e.target.closest('[data-action="kb-resize-col"]');
        if (!handle) return;
        const colEl = handle.closest('.kanban-col');
        const col = getKanban(page).find(c => c.id === colEl.dataset.col);
        if (!col) return;
        drag = { col, colEl, startX: e.clientX, startWidth: col.width || KANBAN_COL_WIDTH_DEFAULT };
        handle.classList.add('resizing');
        handle.setPointerCapture(e.pointerId);
        e.preventDefault();
    });

    board.addEventListener('pointermove', (e) => {
        if (!drag) return;
        const w = Math.max(KANBAN_COL_WIDTH_MIN, Math.min(KANBAN_COL_WIDTH_MAX, drag.startWidth + (e.clientX - drag.startX)));
        drag.col.width = w;
        drag.colEl.style.flexBasis = w + 'px';
    });

    board.addEventListener('pointerup', () => {
        if (!drag) return;
        board.querySelector('.kanban-col-resize.resizing')?.classList.remove('resizing');
        drag = null;
        save();   // largeur persistée en fin de glissement seulement
    });
}

/* Glisser-déposer natif : une carte peut aller dans n'importe quelle colonne,
 * à la position où on la lâche. On calcule l'insertion selon la position Y. */
function wireKanbanDnD(board, page) {
    let dragId = null;

    board.addEventListener('dragstart', (e) => {
        const card = e.target.closest('.kanban-card');
        if (!card) return;
        dragId = card.dataset.card;
        card.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
    });

    board.addEventListener('dragend', () => {
        board.querySelector('.kanban-card.dragging')?.classList.remove('dragging');
        board.querySelectorAll('.kanban-cards.over').forEach(c => c.classList.remove('over'));
        dragId = null;
    });

    board.addEventListener('dragover', (e) => {
        const zone = e.target.closest('[data-col-drop]');
        if (!zone || !dragId) return;
        e.preventDefault();
        zone.classList.add('over');
    });

    board.addEventListener('dragleave', (e) => {
        const zone = e.target.closest('[data-col-drop]');
        if (zone && !zone.contains(e.relatedTarget)) zone.classList.remove('over');
    });

    board.addEventListener('drop', (e) => {
        const zone = e.target.closest('[data-col-drop]');
        if (!zone || !dragId) return;
        e.preventDefault();

        // Position d'insertion : avant la première carte dont le milieu est sous le curseur.
        const cards = [...zone.querySelectorAll('.kanban-card:not(.dragging)')];
        let toIndex = cards.length;
        for (let i = 0; i < cards.length; i++) {
            const r = cards[i].getBoundingClientRect();
            if (e.clientY < r.top + r.height / 2) { toIndex = i; break; }
        }

        const cols = getKanban(page);
        if (moveKanbanCard(cols, dragId, zone.dataset.colDrop, toIndex)) {
            save();
            renderBlocks();
        }
        dragId = null;
    });
}

/* Actions du tableau Kanban (colonnes et cartes). Elles portent sur la PAGE
 * courante, pas sur un bloc. */
async function handleKanbanAction(trigger) {
    const page = currentPage();
    if (!page) return;
    const cols = getKanban(page);
    const { action } = trigger.dataset;

    if (action === 'kb-open-card') {
        const found = findKanbanCard(cols, trigger.dataset.card);
        if (!found) return;
        openCardModal(found.card);
        return;
    }
    if (!canEdit()) return;

    switch (action) {
        case 'kb-add-col': {
            const name = await uiPrompt('Nouvelle colonne', 'Nouvelle colonne', { placeholder: 'Nom de la colonne' });
            if (!name || !name.trim()) return;
            cols.push({ id: 'col-' + uid(), name: name.trim(), cards: [] });
            save(); renderBlocks();
            return;
        }
        case 'kb-rename-col': {
            const colEl = trigger.closest('[data-col]');
            const col = cols.find(c => c.id === colEl.dataset.col);
            if (!col) return;
            const name = await uiPrompt('Renommer la colonne', col.name, { placeholder: 'Nom de la colonne' });
            if (name && name.trim()) { col.name = name.trim(); save(); renderBlocks(); }
            return;
        }
        case 'kb-del-col': {
            const colEl = trigger.closest('[data-col]');
            const col = cols.find(c => c.id === colEl.dataset.col);
            if (!col) return;
            if (col.cards.length && !await uiConfirm(`Supprimer « ${col.name} » et ses ${col.cards.length} carte(s) ?`, { title: 'Supprimer la colonne', okLabel: 'Supprimer' })) return;
            page.columns = cols.filter(c => c.id !== col.id);
            save(); renderBlocks();
            return;
        }
        case 'kb-add-card': {
            const col = cols.find(c => c.id === trigger.dataset.col);
            if (!col) return;
            // Carte vide créée directement, puis fiche ouverte pour la nommer —
            // plus de prompt() natif, cohérent avec le reste de la fiche.
            const card = ensureCardDetails({ id: 'card-' + uid(), text: '' });
            col.cards.push(card);
            save(); renderBlocks();
            openCardModal(card);
            return;
        }
        case 'kb-del-card': {
            const found = findKanbanCard(cols, trigger.dataset.card);
            if (!found) return;
            cols[found.ci].cards.splice(found.idx, 1);
            save(); renderBlocks();
            return;
        }
        case 'kb-density': {
            page.density = KANBAN_DENSITIES.includes(trigger.dataset.density) ? trigger.dataset.density : 'normal';
            save(); renderBlocks();
            return;
        }
    }
}

/* ------------------------------------------------------------------ */
/* Fiche détaillée d'une carte Kanban (#card-modal)                    */
/* ------------------------------------------------------------------ */

/** Comptes OSM-DASHBOARD pour le menu « Assigné à » — accessible aux éditeurs via /api/users/names. */
async function loadDashboardUsersForAssignee() {
    if (dashboardUsersCache) return dashboardUsersCache;
    try {
        const { users } = await json('/api/users/names');
        dashboardUsersCache = Array.isArray(users) ? users : [];
    } catch (e) {
        dashboardUsersCache = state.me?.username ? [state.me.username] : [];
    }
    return dashboardUsersCache;
}

/** Retrouve la carte affichée dans la modale, dans la page courante. */
function currentModalCard() {
    if (!cardModalCardId) return null;
    const page = currentPage();
    if (!page) return null;
    const found = findKanbanCard(getKanban(page), cardModalCardId);
    return found ? found.card : null;
}

async function openCardModal(card) {
    cardModalCardId = card.id;
    await renderCardModal(card);
    $('#card-modal').classList.remove('hidden');
}

function closeCardModal() {
    cardModalCardId = null;
    $('#card-modal').classList.add('hidden');
}

async function renderCardModal(card) {
    const writable = canEdit();
    $('#cm-title').value = card.text || '';
    $('#cm-priority').value = card.priority || '';
    $('#cm-duedate').value = card.dueDate || '';
    $('#cm-description').value = card.description || '';

    const users = [...(await loadDashboardUsersForAssignee())];
    if (card.assignee && !users.includes(card.assignee)) users.push(card.assignee);
    const assigneeSel = $('#cm-assignee');
    assigneeSel.innerHTML = '<option value="">Non assigné</option>'
        + users.map(u => `<option value="${esc(u)}">${esc(u)}</option>`).join('');
    assigneeSel.value = card.assignee || '';

    // Mode lecture seule pour les lecteurs (viewer).
    ['#cm-title', '#cm-priority', '#cm-duedate', '#cm-assignee', '#cm-description'].forEach(sel => {
        $(sel).disabled = !writable;
    });
    $('#card-modal').querySelectorAll('.cm-add-row').forEach(row => row.classList.toggle('hidden', !writable));

    $('#cm-labels-list').innerHTML = card.labels.length
        ? card.labels.map(l => `<span class="card-label-chip" style="background:${esc(l.color)}">${esc(l.name || '(sans nom)')}
            ${writable ? `<button type="button" data-action="cm-label-del" data-label="${esc(l.id)}" title="Retirer">✕</button>` : ''}
        </span>`).join('')
        : '<p class="muted">Aucune étiquette.</p>';

    const prog = checklistProgress(card);
    $('#cm-check-progress').textContent = prog.total ? `(${prog.done}/${prog.total})` : '';
    $('#cm-checklist-list').innerHTML = card.checklist.length
        ? card.checklist.map(i => `<div class="card-checklist-row ${i.done ? 'done' : ''}">
            <input type="checkbox" data-action="cm-check-toggle" data-check="${esc(i.id)}" ${i.done ? 'checked' : ''} ${writable ? '' : 'disabled'}>
            <span class="ck-text">${esc(i.text)}</span>
            ${writable ? `<button type="button" data-action="cm-check-del" data-check="${esc(i.id)}" title="Supprimer">✕</button>` : ''}
        </div>`).join('')
        : '<p class="muted">Checklist vide.</p>';

    $('#cm-comments-list').innerHTML = card.comments.length
        ? card.comments.map(c => `<div class="card-comment">
            <div class="card-comment-head"><strong>${esc(c.author)}</strong><span>${esc(fmtDate(c.at))}</span></div>
            <div class="card-comment-text">${esc(c.text)}</div>
        </div>`).join('')
        : '<p class="muted">Aucun commentaire.</p>';
}

/** Boutons de la fiche (étiquette/checklist/commentaire — ajout, suppression, coche). */
function handleCardModalAction(trigger) {
    if (!canEdit()) return;
    const card = currentModalCard();
    if (!card) return;
    const { action } = trigger.dataset;

    switch (action) {
        case 'cm-label-add': {
            const nameEl = $('#cm-label-name'), colorEl = $('#cm-label-color');
            const name = nameEl.value.trim();
            card.labels.push({ id: 'lbl-' + uid(), name, color: colorEl.value });
            nameEl.value = '';
            save(); renderCardModal(card); renderBlocks();
            return;
        }
        case 'cm-label-del': {
            card.labels = card.labels.filter(l => l.id !== trigger.dataset.label);
            save(); renderCardModal(card); renderBlocks();
            return;
        }
        case 'cm-check-add': {
            const textEl = $('#cm-check-text');
            const text = textEl.value.trim();
            if (!text) return;
            card.checklist.push({ id: 'chk-' + uid(), text, done: false });
            textEl.value = '';
            save(); renderCardModal(card); renderBlocks();
            return;
        }
        case 'cm-check-del': {
            card.checklist = card.checklist.filter(i => i.id !== trigger.dataset.check);
            save(); renderCardModal(card); renderBlocks();
            return;
        }
        case 'cm-comment-add': {
            const textEl = $('#cm-comment-text');
            const text = textEl.value.trim();
            if (!text) return;
            card.comments.push({ id: 'cmt-' + uid(), author: state.me?.username || '?', text, at: new Date().toISOString() });
            textEl.value = '';
            save(); renderCardModal(card); renderBlocks();
            return;
        }
    }
}

/* ==================================================================
 * PAGE CALENDRIER (plein écran)
 * Les événements sont stockés dans page.events :
 * [{id, date(iso), title, color, time, location, address, duration(min)}]
 * time/location/address/duration sont tous optionnels.
 * ================================================================== */

/** « 1 h 30 », « 45 min » ; chaîne vide si non renseignée. */
function fmtDuration(min) {
    const n = parseInt(min, 10);
    if (!n || n <= 0) return '';
    const h = Math.floor(n / 60), r = n % 60;
    if (!h) return `${r} min`;
    return r ? `${h} h ${r}` : `${h} h`;
}

/** Détails compacts d'un événement (heure, lieu, adresse, durée) sous son titre. */
function eventDetailsHTML(ev) {
    const bits = [];
    if (ev.time) bits.push(esc(ev.time));
    if (ev.duration) bits.push(fmtDuration(ev.duration));
    if (ev.location) bits.push(esc(ev.location));
    if (!bits.length && !ev.address) return '';
    return `<div class="calp-ev-details">${bits.join(' · ')}${ev.address ? `<br>${esc(ev.address)}` : ''}</div>`;
}

/** Formulaire d'ajout d'événement, partagé entre la vue mois (panneau latéral) et la vue jour. */
function calAddFormHTML() {
    return `<div class="calp-add">
        <input type="text" id="calp-new-title" placeholder="Nouvel événement" data-refocus>
        <div class="calp-add-row">
            <input type="time" id="calp-new-time" title="Heure (optionnel)">
            <input type="number" id="calp-new-duration" placeholder="Durée (min)" min="0" step="5" title="Durée en minutes (optionnel)">
        </div>
        <input type="text" id="calp-new-location" placeholder="Lieu (optionnel)">
        <input type="text" id="calp-new-address" placeholder="Adresse (optionnel)">
        <div class="calp-add-row">
            <input type="color" id="calp-new-color" value="#3b82f6" title="Couleur">
            <button class="btn primary small" data-action="calp-add">Ajouter</button>
        </div>
    </div>`;
}

function renderCalendarPage(page, container) {
    if (!Array.isArray(page.events)) page.events = [];
    const view = calPageView.get(page.id) || 'month';
    const today = isoDay(new Date());
    const writable = canEdit();

    const viewSwitch = `<div class="calp-view-switch">
        <button type="button" class="${view === 'month' ? 'on' : ''}" data-action="calp-view-month">Mois</button>
        <button type="button" class="${view === 'day' ? 'on' : ''}" data-action="calp-view-day">Jour</button>
    </div>`;

    const el = document.createElement('div');
    el.className = 'calpage';

    if (view === 'day') {
        const selected = calPageSel.get(page.id) || today;
        calPageSel.set(page.id, selected);
        const dayEvents = sortByTime(page.events.map((ev, idx) => ({ ...ev, idx })).filter(ev => ev.date === selected));
        const withTime = dayEvents.filter(ev => ev.time);
        const allDay = dayEvents.filter(ev => !ev.time);
        const hours = Array.from({ length: 24 }, (_, h) => h);

        el.innerHTML = `
            <div class="calp-main calp-main-day">
                <div class="calp-head">
                    <button type="button" data-action="calp-day-prev" aria-label="Jour précédent">‹</button>
                    <strong>${esc(fmtDate(selected))}${selected === today ? ' <span class="muted">(aujourd\'hui)</span>' : ''}</strong>
                    <button type="button" data-action="calp-day-next" aria-label="Jour suivant">›</button>
                    <button type="button" class="calp-today-btn" data-action="calp-today">Aujourd'hui</button>
                    ${viewSwitch}
                </div>
                ${allDay.length ? `<ul class="calp-list calp-allday">${allDay.map(ev => `
                    <li>
                        <span class="calp-list-dot" style="${ev.color ? `background:${esc(ev.color)}` : ''}"></span>
                        <span class="calp-list-title">${esc(ev.title)}${eventDetailsHTML(ev)}</span>
                        ${writable ? `<button class="calp-del" data-action="calp-del" data-idx="${ev.idx}" title="Supprimer">✕</button>` : ''}
                    </li>`).join('')}</ul>` : ''}
                <div class="calp-day-hours">
                    ${hours.map(h => {
                        const hh = String(h).padStart(2, '0');
                        const atHour = withTime.filter(ev => ev.time.slice(0, 2) === hh);
                        return `<div class="calp-hour-row">
                            <span class="calp-hour-label">${hh}:00</span>
                            <div class="calp-hour-events">${atHour.map(ev => `
                                <div class="calp-hour-ev" style="${ev.color ? `border-left-color:${esc(ev.color)}` : ''}">
                                    <span class="calp-list-title">${esc(ev.title)}${eventDetailsHTML(ev)}</span>
                                    ${writable ? `<button class="calp-del" data-action="calp-del" data-idx="${ev.idx}" title="Supprimer">✕</button>` : ''}
                                </div>`).join('')}</div>
                        </div>`;
                    }).join('')}
                </div>
            </div>
            ${writable ? `<aside class="calp-side">
                <h3>Ajouter un événement</h3>
                ${calAddFormHTML()}
            </aside>` : ''}`;
        container.appendChild(el);
        return;
    }

    const cur = calPageCursor.get(page.id) || (() => {
        const n = new Date(); return { year: n.getFullYear(), month: n.getMonth() };
    })();
    calPageCursor.set(page.id, cur);

    const m = monthMatrix(cur.year, cur.month);
    const selected = calPageSel.get(page.id);

    // Index des événements par jour
    const byDay = new Map();
    page.events.forEach((ev, idx) => {
        if (!byDay.has(ev.date)) byDay.set(ev.date, []);
        byDay.get(ev.date).push({ ...ev, idx });
    });

    let cells = '';
    for (let i = 0; i < m.offset; i++) cells += '<div class="calp-cell empty"></div>';
    for (let d = 1; d <= m.days; d++) {
        const iso = isoDay(new Date(cur.year, cur.month, d));
        const evts = sortByTime(byDay.get(iso) || []);
        cells += `<button type="button" class="calp-cell ${iso === today ? 'today' : ''} ${iso === selected ? 'sel' : ''}"
                    data-action="calp-day" data-day="${iso}">
                    <span class="calp-num">${d}</span>
                    <span class="calp-events">${evts.slice(0, 3).map(ev =>
                        `<span class="calp-ev" style="${ev.color ? `background:${esc(ev.color)}` : ''}">${ev.time ? esc(ev.time) + ' ' : ''}${esc(ev.title)}</span>`).join('')}
                        ${evts.length > 3 ? `<span class="calp-more">+${evts.length - 3}</span>` : ''}</span>
                  </button>`;
    }

    const monthName = new Date(cur.year, cur.month, 1)
        .toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
    const dayEvents = selected ? sortByTime(byDay.get(selected) || []) : [];

    el.innerHTML = `
        <div class="calp-main">
            <div class="calp-head">
                <button type="button" data-action="calp-prev" aria-label="Mois précédent">‹</button>
                <strong>${esc(monthName)}</strong>
                <button type="button" data-action="calp-next" aria-label="Mois suivant">›</button>
                <button type="button" class="calp-today-btn" data-action="calp-today">Aujourd'hui</button>
                ${viewSwitch}
            </div>
            <div class="calp-weekdays">${['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche']
                .map(d => `<span>${d}</span>`).join('')}</div>
            <div class="calp-grid" style="--weeks:${m.weeks}">${cells}</div>
        </div>
        <aside class="calp-side">
            ${selected
                ? `<h3>${esc(fmtDate(selected))}</h3>
                   ${dayEvents.length ? `<ul class="calp-list">${dayEvents.map(ev => `
                        <li>
                            <span class="calp-list-dot" style="${ev.color ? `background:${esc(ev.color)}` : ''}"></span>
                            <span class="calp-list-title">${esc(ev.title)}${eventDetailsHTML(ev)}</span>
                            ${writable ? `<button class="calp-del" data-action="calp-del" data-idx="${ev.idx}" title="Supprimer">✕</button>` : ''}
                        </li>`).join('')}</ul>`
                     : '<p class="muted">Aucun événement ce jour.</p>'}
                   ${writable ? calAddFormHTML() : ''}`
                : `<p class="muted calp-hint">${writable ? 'Sélectionne un jour pour voir et ajouter des événements.' : 'Sélectionne un jour pour voir les événements.'}</p>`}
        </aside>`;
    container.appendChild(el);
}

/* ==================================================================
 * PAGE TABLEAU BLANC (plein écran) — MVP diagramme
 * Formes (note, rectangle, ellipse, losange, texte, trait à main levée) et
 * connecteurs fléchés entre formes. page.shapes / page.connectors, logique
 * de géométrie pure dans osm-core.js (getShapes, getConnectors,
 * clampShapePos, shapeEdgePoint, connectorPoints, resizeShape, pathBBox).
 *
 * Structural (créer/déplacer/redimensionner/styler/supprimer/connecter) :
 * seulement en mode édition — même principe que les notes de la version
 * précédente (le mode édition désactivait déjà le texte pour laisser la
 * main aux actions structurelles). Hors édition, seul le texte des formes
 * existantes reste modifiable (textarea activée), pas de barre d'outils ni
 * de poignées.
 * ================================================================== */
// Formes géométriques regroupées derrière le bouton « Formes » (popover) ;
// select/text/note/pen/connector restent des boutons directs de la barre.
const WB_SHAPE_TYPES = ['rect', 'ellipse', 'diamond', 'triangle', 'arrow', 'parallelogram', 'star', 'hexagon'];
const WB_TOOLS = ['select', ...WB_SHAPE_TYPES, 'text', 'note', 'pen', 'connector'];
const WB_TOOL_LABELS = {
    select: 'Sélection', rect: 'Rectangle', ellipse: 'Ellipse', diamond: 'Losange',
    triangle: 'Triangle', arrow: 'Flèche bloc', parallelogram: 'Parallélogramme',
    star: 'Étoile', hexagon: 'Hexagone',
    text: 'Texte', note: 'Note', pen: 'Stylo', connector: 'Connecteur'
};
const WB_CREATE_DEFAULTS = {
    rect: { w: 160, h: 100 }, ellipse: { w: 160, h: 100 }, diamond: { w: 160, h: 100 },
    triangle: { w: 160, h: 100 }, arrow: { w: 160, h: 100 }, parallelogram: { w: 160, h: 100 },
    star: { w: 160, h: 100 }, hexagon: { w: 160, h: 100 },
    text: { w: 160, h: 40 }, note: { w: 200, h: 120 }
};
// Alignement du texte dans une forme : par défaut à gauche/en haut pour
// note et texte (comportement historique inchangé), centré pour les formes
// géométriques (règle notamment le losange, jamais centré verticalement
// jusqu'ici). Personnalisable par forme via shape.textAlign/textValign.
const WB_TEXT_ALIGN_DEFAULT = { note: 'left', text: 'left' };
const WB_TEXT_VALIGN_DEFAULT = { note: 'top', text: 'top' };
const textAlignOf = (shape) => shape.textAlign || WB_TEXT_ALIGN_DEFAULT[shape.type] || 'center';
const textValignOf = (shape) => shape.textValign || WB_TEXT_VALIGN_DEFAULT[shape.type] || 'middle';
// Choix fermé de polices (pas de saisie libre : aucune police externe à charger).
const WB_FONT_STACKS = { sans: 'Arial, Helvetica, sans-serif', serif: 'Georgia, "Times New Roman", serif', mono: '"Courier New", monospace' };
const WB_FONT_LABELS = { '': 'Défaut', sans: 'Sans-serif', serif: 'Serif', mono: 'Monospace' };

const wbTool = new Map();      // pageId -> outil actif (défaut 'select', édition seulement)
const wbSelected = new Map();  // pageId -> id de la forme sélectionnée, ou null
const wbSelectedConn = new Map();   // pageId -> id du connecteur sélectionné, ou null
                                     // (mutuellement exclusif avec wbSelected)
let wbShapePickerOpen = false;      // popover du bouton « Formes » — pas besoin
                                     // d'être persisté par page, remis à zéro à chaque rendu

function renderWhiteboard(page, container) {
    const shapes = getShapes(page);
    const connectors = getConnectors(page);
    const ed = state.edit;
    const tool = ed ? (wbTool.get(page.id) || 'select') : 'select';
    const selectedId = ed ? wbSelected.get(page.id) : null;
    const selected = selectedId ? shapes.find(s => s.id === selectedId) : null;
    const selectedConnId = ed && !selected ? wbSelectedConn.get(page.id) : null;
    const selectedConn = selectedConnId ? connectors.find(c => c.id === selectedConnId) : null;

    const wrap = document.createElement('div');
    wrap.className = 'whiteboard-page';

    const exportBtns = `<div class="wb-export-group">
        <button type="button" class="btn secondary small" data-action="wb-export-svg" title="Télécharger en SVG">SVG</button>
        <button type="button" class="btn secondary small" data-action="wb-export-png" title="Télécharger en PNG">PNG</button>
    </div>`;

    let toolbar = null;
    if (ed) {
        toolbar = document.createElement('div');
        toolbar.className = 'wb-toolbar';
        toolbar.innerHTML = `
            <div class="wb-tools">
                <button type="button" class="${tool === 'select' ? 'on' : ''}" data-action="wb-tool" data-tool="select">${WB_TOOL_LABELS.select}</button>
                <div class="wb-shapes-picker">
                    <button type="button" class="${WB_SHAPE_TYPES.includes(tool) ? 'on' : ''}" data-action="wb-shapes-toggle">Formes</button>
                    ${wbShapePickerOpen ? `<div class="wb-shapes-popover">${WB_SHAPE_TYPES.map(t =>
                        `<button type="button" class="${tool === t ? 'on' : ''}" data-action="wb-tool" data-tool="${t}">${WB_TOOL_LABELS[t]}</button>`
                    ).join('')}</div>` : ''}
                </div>
                ${['text', 'note', 'pen', 'connector'].map(t =>
                    `<button type="button" class="${tool === t ? 'on' : ''}" data-action="wb-tool" data-tool="${t}">${WB_TOOL_LABELS[t]}</button>`
                ).join('')}
            </div>
            ${selected ? `<div class="wb-style">
                <label>Fond <input type="color" data-action="wb-style-fill" value="${esc(selected.fill || '#3b82f6')}"></label>
                <label>Trait <input type="color" data-action="wb-style-stroke" value="${esc(selected.stroke || '#94a3b8')}"></label>
                <label>Épaisseur <input type="number" min="0" max="12" data-action="wb-style-width" value="${selected.strokeWidth ?? 2}"></label>
                ${selected.type !== 'path' ? `<span class="wb-style-sep"></span>
                <label>Alignement <select data-action="wb-style-halign">
                    ${['left', 'center', 'right'].map(v => `<option value="${v}" ${textAlignOf(selected) === v ? 'selected' : ''}>${v === 'left' ? 'Gauche' : v === 'center' ? 'Centre' : 'Droite'}</option>`).join('')}
                </select></label>
                <label>Vertical <select data-action="wb-style-valign">
                    ${['top', 'middle', 'bottom'].map(v => `<option value="${v}" ${textValignOf(selected) === v ? 'selected' : ''}>${v === 'top' ? 'Haut' : v === 'middle' ? 'Milieu' : 'Bas'}</option>`).join('')}
                </select></label>
                <label>Police <select data-action="wb-style-font">
                    ${Object.keys(WB_FONT_LABELS).map(v => `<option value="${v}" ${(selected.fontFamily || '') === v ? 'selected' : ''}>${WB_FONT_LABELS[v]}</option>`).join('')}
                </select></label>
                <label>Taille <input type="number" min="8" max="72" data-action="wb-style-fontsize" value="${selected.fontSize || 14}"></label>
                <label>Couleur texte <input type="color" data-action="wb-style-fontcolor" value="${esc(selected.fontColor || '#f8fafc')}"></label>
                <label><input type="checkbox" data-action="wb-style-bold" ${selected.fontBold ? 'checked' : ''}> Gras</label>` : ''}
                <button type="button" class="btn danger small" data-action="wb-delete-selected">Supprimer</button>
            </div>` : selectedConn ? `<div class="wb-style">
                <label>Couleur <input type="color" data-action="wb-conn-color" value="${esc(selectedConn.color || '#94a3b8')}"></label>
                <label>Épaisseur <input type="number" min="1" max="12" data-action="wb-conn-width" value="${selectedConn.width || 2}"></label>
                <label><input type="checkbox" data-action="wb-conn-dash" ${selectedConn.dash ? 'checked' : ''}> Pointillé</label>
                <label>Flèche <select data-action="wb-conn-arrow">
                    ${[['end', 'Fin'], ['both', 'Les deux'], ['none', 'Aucune']].map(([v, l]) => `<option value="${v}" ${(selectedConn.arrowStyle || 'end') === v ? 'selected' : ''}>${l}</option>`).join('')}
                </select></label>
                <button type="button" class="btn danger small" data-action="wb-delete-conn">Supprimer</button>
            </div>` : '<p class="muted wb-style-hint">Sélectionne une forme ou un connecteur pour le styler.</p>'}
            ${exportBtns}`;
        toolbar.addEventListener('change', (e) => {
            const a = e.target.dataset.action;
            if (selected) {
                if (a === 'wb-style-fill') selected.fill = e.target.value;
                else if (a === 'wb-style-stroke') selected.stroke = e.target.value;
                else if (a === 'wb-style-width') selected.strokeWidth = Math.max(0, parseInt(e.target.value, 10) || 0);
                else if (a === 'wb-style-halign') selected.textAlign = e.target.value;
                else if (a === 'wb-style-valign') selected.textValign = e.target.value;
                else if (a === 'wb-style-font') selected.fontFamily = e.target.value;
                else if (a === 'wb-style-fontsize') selected.fontSize = Math.max(8, parseInt(e.target.value, 10) || 14);
                else if (a === 'wb-style-fontcolor') selected.fontColor = e.target.value;
                else if (a === 'wb-style-bold') selected.fontBold = e.target.checked;
                else return;
            } else if (selectedConn) {
                if (a === 'wb-conn-color') selectedConn.color = e.target.value;
                else if (a === 'wb-conn-width') selectedConn.width = Math.max(1, parseInt(e.target.value, 10) || 2);
                else if (a === 'wb-conn-dash') selectedConn.dash = e.target.checked;
                else if (a === 'wb-conn-arrow') selectedConn.arrowStyle = e.target.value;
                else return;
            } else return;
            save(); renderBlocks();
        });
        wrap.appendChild(toolbar);
    } else if (shapes.length) {
        const viewBar = document.createElement('div');
        viewBar.className = 'wb-toolbar';
        viewBar.innerHTML = `<span class="muted">Exporter le schéma :</span>${exportBtns}`;
        wrap.appendChild(viewBar);
    }

    const svgWrap = document.createElement('div');
    svgWrap.className = 'wb-canvas-wrap';
    svgWrap.innerHTML = `<svg class="wb-canvas">
        <defs>${connectorMarkerDefs(connectors)}</defs>
        <g class="wb-connectors">${connectorMarkup(connectors, shapes, selectedConnId)}</g>
        <g class="wb-shapes">${shapes.map(s => shapeGroupHTML(s, s.id === selectedId, ed)).join('')}</g>
    </svg>`;
    // Le texte d'une forme peut être plus petit que sa boîte englobante
    // (alignement vertical milieu/bas) : cliquer à côté doit quand même y
    // mettre le focus. Actif dans les deux modes (hors édition, la textarea
    // est éditable ; en édition elle est désactivée, focus() y est un no-op).
    svgWrap.addEventListener('click', (e) => {
        const w = e.target.closest('.wb-shape-text-wrap');
        if (w && e.target.tagName !== 'TEXTAREA') w.querySelector('textarea')?.focus();
    });
    wrap.appendChild(svgWrap);

    container.appendChild(wrap);
    if (ed) wireWhiteboard(svgWrap.querySelector('svg'), page);
}

/* ---- Rendu des formes et connecteurs (chaînes HTML/SVG) ---- */

function shapeMarkup(shape) {
    const sw = shape.strokeWidth ?? 2;
    const stroke = shape.stroke || (shape.type === 'note' || shape.type === 'text' ? 'none' : '#94a3b8');
    const fill = shape.fill || (shape.type === 'note' ? 'var(--card-bg)' : 'none');
    const style = `fill:${esc(fill)};stroke:${esc(stroke)};stroke-width:${sw}px`;
    if (shape.type === 'path') {
        return `<path d="${pathD(shape.points)}" style="fill:none;stroke:${esc(shape.stroke || '#94a3b8')};stroke-width:${sw}px" stroke-linecap="round" stroke-linejoin="round"/>`;
    }
    if (shape.type === 'text') return '';
    if (shape.type === 'ellipse') {
        return `<ellipse cx="${shape.x + shape.w / 2}" cy="${shape.y + shape.h / 2}" rx="${shape.w / 2}" ry="${shape.h / 2}" style="${style}"/>`;
    }
    if (SHAPE_POINTS[shape.type]) return `<polygon points="${SHAPE_POINTS[shape.type](shape)}" style="${style}"/>`;
    return `<rect x="${shape.x}" y="${shape.y}" width="${shape.w}" height="${shape.h}" rx="${shape.type === 'note' ? 6 : 4}" style="${style}"/>`;
}

function shapeTextHTML(shape, ed) {
    if (shape.type === 'path') return '';
    const valign = textValignOf(shape);
    const alignItems = valign === 'top' ? 'flex-start' : valign === 'bottom' ? 'flex-end' : 'center';
    const textStyle = [
        `text-align:${textAlignOf(shape)}`,
        shape.fontSize ? `font-size:${shape.fontSize}px` : '',
        shape.fontColor ? `color:${shape.fontColor}` : '',
        shape.fontBold ? 'font-weight:bold' : '',
        WB_FONT_STACKS[shape.fontFamily] ? `font-family:${WB_FONT_STACKS[shape.fontFamily]}` : ''
    ].filter(Boolean).join(';');
    const ro = !ed && !canEdit() ? 'readonly' : '';
    return `<foreignObject x="${shape.x}" y="${shape.y}" width="${shape.w}" height="${shape.h}">
        <div xmlns="http://www.w3.org/1999/xhtml" class="wb-shape-text-wrap wb-shape-text-${esc(shape.type)}" style="align-items:${alignItems}">
            <textarea class="wb-shape-text" data-action="wb-edit-text" data-shape="${esc(shape.id)}" style="${esc(textStyle)}"
                placeholder="${shape.type === 'note' ? 'Note...' : 'Texte...'}" ${ed ? 'disabled' : ro}>${esc(shape.text || '')}</textarea>
        </div>
    </foreignObject>`;
}

function shapeGroupHTML(shape, selected, ed) {
    const canResize = ed && selected && shape.type !== 'path';
    const handles = canResize
        ? ['nw', 'ne', 'sw', 'se'].map(h => {
            const p = handlePos(shape, h);
            return `<rect class="wb-handle" data-wb-handle="${h}" x="${p.x - 5}" y="${p.y - 5}" width="10" height="10"/>`;
        }).join('')
        : '';
    return `<g class="wb-shape-g ${selected ? 'selected' : ''}" data-shape="${esc(shape.id)}" data-type="${esc(shape.type)}">
        ${shapeMarkup(shape)}
        ${shapeTextHTML(shape, ed)}
        ${handles}
    </g>`;
}

const connectorMarkerId = (c) => 'wb-arrow-' + c.id;

/** Un marqueur de flèche par connecteur (pas un seul partagé) : sa couleur suit
 * celle du connecteur, ce qu'un marqueur unique à couleur fixe ne permet pas. */
function connectorMarkerDefs(connectors) {
    return connectors.map(c => `<marker id="${connectorMarkerId(c)}" viewBox="0 0 10 10" refX="9" refY="5"
            markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" style="fill:${esc(c.color || 'var(--text-muted)')}"/>
        </marker>`).join('');
}

/** Trait visible stylé + second trait invisible plus large superposé, pour
 * une zone cliquable confortable (technique SVG standard pour sélectionner
 * un trait fin) — c'est ce second trait que la sélection détecte. */
function connectorMarkup(connectors, shapes, selectedConnId) {
    return connectors.map(c => {
        const from = shapes.find(s => s.id === c.from), to = shapes.find(s => s.id === c.to);
        if (!from || !to) return '';
        const p = connectorPoints(from, to);
        const width = c.width || 2;
        const style = `stroke:${esc(c.color || 'var(--text-muted)')};stroke-width:${width}px;`
            + (c.dash ? `stroke-dasharray:${width * 2.5},${width * 2}` : '');
        const arrowStyle = c.arrowStyle || 'end';
        const markerId = connectorMarkerId(c);
        const markerEnd = arrowStyle !== 'none' ? ` marker-end="url(#${markerId})"` : '';
        const markerStart = arrowStyle === 'both' ? ` marker-start="url(#${markerId})"` : '';
        const attrs = `x1="${p.x1}" y1="${p.y1}" x2="${p.x2}" y2="${p.y2}"`;
        return `<line data-connector="${esc(c.id)}" ${attrs} class="wb-connector${c.id === selectedConnId ? ' selected' : ''}" style="${style}"${markerEnd}${markerStart}/>`
             + `<line data-connector="${esc(c.id)}" ${attrs} class="wb-connector-hit"/>`;
    }).join('');
}

function pathD(points) {
    if (!points || !points.length) return '';
    return 'M ' + points.map(p => `${p.x},${p.y}`).join(' L ');
}

function handlePos(shape, h) {
    return { x: h.includes('w') ? shape.x : shape.x + shape.w, y: h.includes('n') ? shape.y : shape.y + shape.h };
}

/* ---- Interaction (pointer events) : créer, déplacer, redimensionner, tracer, connecter ---- */

function svgPoint(svg, e) {
    const r = svg.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
}

/** Répercute la géométrie d'une forme sur le DOM déjà en place, sans tout
 * re-rendre : évite le clignotement et la perte de focus pendant un
 * glissement (même principe que le redimensionnement des colonnes Kanban). */
function applyShapeGeometry(svg, page, shape) {
    const g = svg.querySelector(`[data-shape="${shape.id}"]`);
    if (!g) return;

    if (shape.type === 'ellipse') {
        const el = g.querySelector('ellipse');
        if (el) {
            el.setAttribute('cx', shape.x + shape.w / 2);
            el.setAttribute('cy', shape.y + shape.h / 2);
            el.setAttribute('rx', shape.w / 2);
            el.setAttribute('ry', shape.h / 2);
        }
    } else if (SHAPE_POINTS[shape.type]) {
        g.querySelector('polygon')?.setAttribute('points', SHAPE_POINTS[shape.type](shape));
    } else if (shape.type === 'path') {
        g.querySelector('path')?.setAttribute('d', pathD(shape.points));
    } else {
        const el = g.querySelector('rect');
        if (el) {
            el.setAttribute('x', shape.x); el.setAttribute('y', shape.y);
            el.setAttribute('width', shape.w); el.setAttribute('height', shape.h);
        }
    }

    const fo = g.querySelector('foreignObject');
    if (fo) {
        fo.setAttribute('x', shape.x); fo.setAttribute('y', shape.y);
        fo.setAttribute('width', shape.w); fo.setAttribute('height', shape.h);
    }

    g.querySelectorAll('[data-wb-handle]').forEach(h => {
        const p = handlePos(shape, h.dataset.wbHandle);
        h.setAttribute('x', p.x - 5); h.setAttribute('y', p.y - 5);
    });

    const shapes = getShapes(page);
    getConnectors(page).forEach(c => {
        if (c.from !== shape.id && c.to !== shape.id) return;
        const a = shapes.find(s => s.id === c.from), b = shapes.find(s => s.id === c.to);
        if (!a || !b) return;
        const line = svg.querySelector(`[data-connector="${c.id}"]`);
        if (!line) return;
        const p = connectorPoints(a, b);
        line.setAttribute('x1', p.x1); line.setAttribute('y1', p.y1);
        line.setAttribute('x2', p.x2); line.setAttribute('y2', p.y2);
    });
}

function ensurePreview(svg, tag) {
    let el = svg.querySelector('.wb-preview');
    if (!el || el.tagName.toLowerCase() !== tag) {
        el?.remove();
        el = document.createElementNS('http://www.w3.org/2000/svg', tag);
        el.classList.add('wb-preview');
        svg.appendChild(el);
    }
    return el;
}

function renderCreatePreview(svg, it) {
    const el = ensurePreview(svg, 'rect');
    el.setAttribute('x', Math.min(it.x1, it.x2));
    el.setAttribute('y', Math.min(it.y1, it.y2));
    el.setAttribute('width', Math.abs(it.x2 - it.x1));
    el.setAttribute('height', Math.abs(it.y2 - it.y1));
}

function renderPenPreview(svg, it) {
    ensurePreview(svg, 'path').setAttribute('d', pathD(it.points));
}

function renderConnectPreview(svg, it) {
    const el = ensurePreview(svg, 'line');
    el.setAttribute('x1', it.x1); el.setAttribute('y1', it.y1);
    el.setAttribute('x2', it.x2); el.setAttribute('y2', it.y2);
}

function wireWhiteboard(svg, page) {
    let interaction = null;

    svg.addEventListener('pointerdown', (e) => {
        const tool = wbTool.get(page.id) || 'select';
        const pt = svgPoint(svg, e);

        const handleEl = e.target.closest('[data-wb-handle]');
        if (handleEl && tool === 'select') {
            const shape = getShapes(page).find(s => s.id === handleEl.closest('[data-shape]')?.dataset.shape);
            if (!shape) return;
            interaction = { type: 'resize', shape, handle: handleEl.dataset.wbHandle, startX: pt.x, startY: pt.y };
            svg.setPointerCapture(e.pointerId);
            e.preventDefault();
            return;
        }

        const shapeEl = e.target.closest('[data-shape]');
        // La zone de texte occupe toute la forme ; en édition elle est
        // désactivée (comme l'ancienne note), donc un clic dessus doit
        // quand même pouvoir sélectionner/déplacer — seule une zone de texte
        // ACTIVE (hors édition) doit l'empêcher. Bogue réel trouvé et corrigé
        // ici : la zone de texte porte elle-même data-action="wb-edit-text"
        // (pour sa propre sauvegarde au focusout) — un `closest('[data-action]')`
        // la détectait donc comme un « vrai bouton » même désactivée, ce qui
        // empêchait silencieusement toute sélection d'une forme existante.
        // Il n'y a rien d'autre à protéger ici : aucun autre élément du canevas
        // SVG ne porte data-action (les poignées utilisent data-wb-handle).
        const onControl = e.target.tagName === 'TEXTAREA' && !e.target.disabled;
        const connEl = e.target.closest('[data-connector]');

        if (tool === 'connector') {
            if (shapeEl) {
                interaction = { type: 'connect', fromId: shapeEl.dataset.shape, x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y };
                svg.setPointerCapture(e.pointerId);
            }
            return;
        }

        if ([...WB_SHAPE_TYPES, 'text', 'note'].includes(tool)) {
            interaction = { type: 'create', shapeType: tool, x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y };
            svg.setPointerCapture(e.pointerId);
            return;
        }

        if (tool === 'pen') {
            interaction = { type: 'pen', points: [pt] };
            svg.setPointerCapture(e.pointerId);
            return;
        }

        // Outil sélection : forme, connecteur (via son trait invisible plus
        // large, voir connectorMarkup), ou rien — sélections mutuellement
        // exclusives.
        if (connEl && !onControl) {
            wbSelected.set(page.id, null);
            wbSelectedConn.set(page.id, connEl.dataset.connector);
            renderBlocks();
            return;
        }
        if (shapeEl && !onControl) {
            wbSelectedConn.set(page.id, null);
            const id = shapeEl.dataset.shape;
            if (wbSelected.get(page.id) !== id) { wbSelected.set(page.id, id); renderBlocks(); return; }
            const shape = getShapes(page).find(s => s.id === id);
            if (!shape) return;
            interaction = {
                type: 'move', shape, startX: pt.x, startY: pt.y, origX: shape.x, origY: shape.y,
                origPoints: shape.type === 'path' ? shape.points.map(p => ({ ...p })) : null
            };
            svg.setPointerCapture(e.pointerId);
        } else if (!shapeEl && !connEl && !onControl) {
            if (wbSelected.get(page.id) || wbSelectedConn.get(page.id)) {
                wbSelected.set(page.id, null);
                wbSelectedConn.set(page.id, null);
                renderBlocks();
            }
        }
    });

    svg.addEventListener('pointermove', (e) => {
        if (!interaction) return;
        const pt = svgPoint(svg, e);

        if (interaction.type === 'move') {
            const dx = pt.x - interaction.startX, dy = pt.y - interaction.startY;
            if (interaction.shape.type === 'path') {
                const points = interaction.origPoints.map(p => ({ x: p.x + dx, y: p.y + dy }));
                interaction.shape.points = points;
                const bb = pathBBox(points);
                interaction.shape.x = bb.x; interaction.shape.y = bb.y;
                interaction.shape.w = bb.w || 1; interaction.shape.h = bb.h || 1;
            } else {
                const rect = svg.getBoundingClientRect();
                const { x, y } = clampShapePos(interaction.origX + dx, interaction.origY + dy, interaction.shape.w, interaction.shape.h, rect.width, rect.height);
                interaction.shape.x = x; interaction.shape.y = y;
            }
            applyShapeGeometry(svg, page, interaction.shape);
        } else if (interaction.type === 'resize') {
            const dx = pt.x - interaction.startX, dy = pt.y - interaction.startY;
            const geo = resizeShape(interaction.shape, interaction.handle, dx, dy);
            Object.assign(interaction.shape, geo);
            interaction.startX = pt.x; interaction.startY = pt.y;
            applyShapeGeometry(svg, page, interaction.shape);
        } else if (interaction.type === 'create') {
            interaction.x2 = pt.x; interaction.y2 = pt.y;
            renderCreatePreview(svg, interaction);
        } else if (interaction.type === 'pen') {
            interaction.points.push(pt);
            renderPenPreview(svg, interaction);
        } else if (interaction.type === 'connect') {
            interaction.x2 = pt.x; interaction.y2 = pt.y;
            renderConnectPreview(svg, interaction);
        }
    });

    svg.addEventListener('pointerup', (e) => {
        if (!interaction) return;
        const it = interaction;
        interaction = null;
        svg.querySelector('.wb-preview')?.remove();

        if (it.type === 'move' || it.type === 'resize') {
            save(); renderBlocks();
            return;
        }
        if (it.type === 'create') {
            const x = Math.min(it.x1, it.x2), y = Math.min(it.y1, it.y2);
            let w = Math.abs(it.x2 - it.x1), h = Math.abs(it.y2 - it.y1);
            const def = WB_CREATE_DEFAULTS[it.shapeType];
            if (w < 10 || h < 10) { w = def.w; h = def.h; }   // simple clic : taille par défaut
            const shape = { id: 'shape-' + uid(), type: it.shapeType, x, y, w, h, text: '', fill: '', stroke: '', strokeWidth: 2 };
            getShapes(page).push(shape);
            wbSelected.set(page.id, shape.id);
            wbTool.set(page.id, 'select');
            save(); renderBlocks();
            return;
        }
        if (it.type === 'pen') {
            if (it.points.length < 2) { renderBlocks(); return; }   // simple clic : rien à tracer
            const bb = pathBBox(it.points);
            const shape = { id: 'shape-' + uid(), type: 'path', x: bb.x, y: bb.y, w: bb.w || 1, h: bb.h || 1, points: it.points, stroke: '#94a3b8', strokeWidth: 2 };
            getShapes(page).push(shape);
            wbSelected.set(page.id, shape.id);
            wbTool.set(page.id, 'select');
            save(); renderBlocks();
            return;
        }
        if (it.type === 'connect') {
            const toEl = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-shape]');
            const toId = toEl?.dataset.shape;
            if (toId && toId !== it.fromId) {
                getConnectors(page).push({ id: 'conn-' + uid(), from: it.fromId, to: toId });
                save();
            }
            wbTool.set(page.id, 'select');
            renderBlocks();
        }
    });
}

/* Actions de la page calendrier (navigation, sélection, ajout/suppression). */
function handleCalendarAction(trigger) {
    const page = currentPage();
    if (!page || page.kind !== 'calendar') return;
    if (!Array.isArray(page.events)) page.events = [];
    const cur = calPageCursor.get(page.id);
    const { action } = trigger.dataset;

    switch (action) {
        case 'calp-prev':  calPageCursor.set(page.id, shiftMonth(cur.year, cur.month, -1)); renderBlocks(); return;
        case 'calp-next':  calPageCursor.set(page.id, shiftMonth(cur.year, cur.month, 1));  renderBlocks(); return;
        case 'calp-today': {
            const n = new Date();
            calPageCursor.set(page.id, { year: n.getFullYear(), month: n.getMonth() });
            calPageSel.set(page.id, isoDay(n));
            renderBlocks(); return;
        }
        case 'calp-day':
            calPageSel.set(page.id, trigger.dataset.day);
            renderBlocks(); return;
        case 'calp-view-month': calPageView.set(page.id, 'month'); renderBlocks(); return;
        case 'calp-view-day':   calPageView.set(page.id, 'day');   renderBlocks(); return;
        case 'calp-day-prev':
        case 'calp-day-next': {
            const sel = calPageSel.get(page.id) || isoDay(new Date());
            const d = new Date(sel);
            d.setDate(d.getDate() + (action === 'calp-day-next' ? 1 : -1));
            calPageSel.set(page.id, isoDay(d));
            calPageCursor.set(page.id, { year: d.getFullYear(), month: d.getMonth() });
            renderBlocks(); return;
        }
        case 'calp-add': {
            if (!canEdit()) return;
            const day = calPageSel.get(page.id);
            if (!day) return;
            const title = $('#calp-new-title').value.trim();
            if (!title) return toast('Donne un titre à l\'événement.', true);
            const color = $('#calp-new-color').value;
            const time = $('#calp-new-time').value || '';
            const duration = parseInt($('#calp-new-duration').value, 10) || undefined;
            const location = $('#calp-new-location').value.trim();
            const address = $('#calp-new-address').value.trim();
            page.events.push({ id: 'ev-' + uid(), date: day, title, color, time, duration, location, address });
            save(); renderBlocks(); return;
        }
        case 'calp-del':
            if (!canEdit()) return;
            page.events.splice(Number(trigger.dataset.idx), 1);
            save(); renderBlocks(); return;
    }
}

/** Déclenche le téléchargement du tableau blanc en SVG ou PNG. */
function downloadWhiteboard(page, format) {
    const theme = state.config.theme || {};
    const svgText = exportWhiteboardSvg(page, {
        bg: theme.bg || '#0f172a',
        textColor: theme.text || '#f8fafc'
    });
    const safeName = (page.name || 'tableau-blanc').toLowerCase().replace(/[^a-z0-9_-]+/gi, '-').replace(/^-|-$/g, '') || 'tableau-blanc';

    if (format === 'svg') {
        const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = `${safeName}.svg`; a.click();
        URL.revokeObjectURL(url);
        toast('Schéma exporté en SVG');
        return;
    }

    // Export PNG par rastérisation du SVG autonome sur un <canvas>.
    const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
        const c = document.createElement('canvas');
        c.width = img.width || 1200;
        c.height = img.height || 800;
        c.getContext('2d').drawImage(img, 0, 0);
        URL.revokeObjectURL(url);
        c.toBlob((png) => {
            if (!png) return toast('Export PNG impossible.', true);
            const pUrl = URL.createObjectURL(png);
            const a = document.createElement('a');
            a.href = pUrl; a.download = `${safeName}.png`; a.click();
            URL.revokeObjectURL(pUrl);
            toast('Schéma exporté en PNG');
        }, 'image/png');
    };
    img.onerror = () => { URL.revokeObjectURL(url); toast('Export PNG impossible.', true); };
    img.src = url;
}

/* Actions du tableau blanc déclenchées par un bouton (outil actif,
 * suppression de la forme sélectionnée, export SVG/PNG). */
function handleWhiteboardAction(trigger) {
    const page = currentPage();
    if (!page || page.kind !== 'whiteboard') return;
    const { action } = trigger.dataset;

    if (action === 'wb-export-svg') return downloadWhiteboard(page, 'svg');
    if (action === 'wb-export-png') return downloadWhiteboard(page, 'png');
    if (!canEdit()) return;

    switch (action) {
        case 'wb-tool':
            wbTool.set(page.id, trigger.dataset.tool);
            if (trigger.dataset.tool !== 'select') wbSelected.set(page.id, null);
            wbShapePickerOpen = false;
            renderBlocks();
            return;
        case 'wb-shapes-toggle':
            wbShapePickerOpen = !wbShapePickerOpen;
            renderBlocks();
            return;
        case 'wb-delete-selected': {
            const id = wbSelected.get(page.id);
            if (!id) return;
            const shapes = getShapes(page);
            const i = shapes.findIndex(s => s.id === id);
            if (i === -1) return;
            shapes.splice(i, 1);
            page.connectors = getConnectors(page).filter(c => c.from !== id && c.to !== id);
            wbSelected.set(page.id, null);
            save(); renderBlocks();
            return;
        }
        case 'wb-delete-conn': {
            const id = wbSelectedConn.get(page.id);
            if (!id) return;
            page.connectors = getConnectors(page).filter(c => c.id !== id);
            wbSelectedConn.set(page.id, null);
            save(); renderBlocks();
            return;
        }
    }
}

/** Redessine une seule carte (utilisé après chaque mutation locale). */
function refreshBlock(id, refocus = false) {
    const b = findBlock(id);
    const card = cardEl(id);
    if (!b || !card) return;
    const body = card.querySelector('.card-body');
    body.innerHTML = bodyHTML(b);
    loadWidget(b);
    if (refocus) body.querySelector('[data-refocus]')?.focus();
}

/* ------------------------------------------------------------------ */
/* Thème & en-tête                                                     */
/* ------------------------------------------------------------------ */
const THEME_DEFAULTS = {
    bg: '#0f172a', cardBg: '#1e293b', text: '#f8fafc', primary: '#3b82f6', muted: '#94a3b8',
    font: 'systeme', titleSize: '20', radius: '12', shadow: 'normal', canvas: 'dots'
};

/* Palettes prédéfinies : cliquer sur une vignette remplit les couleurs,
 * les réglages typo/arrondi/ombres du user sont conservés. */
const THEMES = [
    { id: 'slate',      name: 'Slate (défaut)',   bg: '#0f172a', cardBg: '#1e293b', text: '#f8fafc', primary: '#3b82f6', muted: '#94a3b8' },
    { id: 'nord',       name: 'Nord',             bg: '#2e3440', cardBg: '#3b4252', text: '#eceff4', primary: '#88c0d0', muted: '#a0aabf' },
    { id: 'dracula',    name: 'Dracula',          bg: '#282a36', cardBg: '#343746', text: '#f8f8f2', primary: '#bd93f9', muted: '#8894c4' },
    { id: 'mocha',      name: 'Catppuccin Mocha', bg: '#1e1e2e', cardBg: '#313244', text: '#cdd6f4', primary: '#89b4fa', muted: '#a6adc8' },
    { id: 'latte',      name: 'Catppuccin Latte', bg: '#eff1f5', cardBg: '#ffffff', text: '#4c4f69', primary: '#1e66f5', muted: '#8c8fa1' },
    { id: 'gruvbox',    name: 'Gruvbox',          bg: '#282828', cardBg: '#3c3836', text: '#ebdbb2', primary: '#fabd2f', muted: '#a89984' },
    { id: 'soldark',    name: 'Solarized Dark',   bg: '#002b36', cardBg: '#073642', text: '#eee8d5', primary: '#268bd2', muted: '#93a1a1' },
    { id: 'sollight',   name: 'Solarized Light',  bg: '#fdf6e3', cardBg: '#eee8d5', text: '#073642', primary: '#268bd2', muted: '#657b83' },
    { id: 'tokyo',      name: 'Tokyo Night',      bg: '#1a1b26', cardBg: '#24283b', text: '#c0caf5', primary: '#7aa2f7', muted: '#7982b4' },
    { id: 'onedark',    name: 'One Dark',         bg: '#282c34', cardBg: '#333842', text: '#abb2bf', primary: '#61afef', muted: '#7f848e' },
    { id: 'monokai',    name: 'Monokai',          bg: '#272822', cardBg: '#3e3d32', text: '#f8f8f2', primary: '#a6e22e', muted: '#90908a' },
    { id: 'rosepine',   name: 'Rosé Pine',        bg: '#191724', cardBg: '#26233a', text: '#e0def4', primary: '#ebbcba', muted: '#908caa' },
    { id: 'everforest', name: 'Everforest',       bg: '#2d353b', cardBg: '#3d484d', text: '#d3c6aa', primary: '#a7c080', muted: '#859289' },
    { id: 'oled',       name: 'OLED (noir pur)',  bg: '#000000', cardBg: '#121212', text: '#f0f0f0', primary: '#3b82f6', muted: '#7d7d7d' },
    { id: 'cyberpunk',  name: 'Néon',             bg: '#0d0221', cardBg: '#1f1237', text: '#d1f7ff', primary: '#ff2a6d', muted: '#8d7fb5' },
    { id: 'terminal',   name: 'Terminal',         bg: '#0a0f0a', cardBg: '#121c12', text: '#33ff66', primary: '#22c55e', muted: '#3f8f55' }
];

/* Piles de polices système : aucun chargement externe, donc compatible CSP.
 * Inter / JetBrains Mono seront utilisées si installées, sinon repli propre. */
const FONTS = {
    systeme: { name: 'Système',              stack: "'Segoe UI', system-ui, -apple-system, sans-serif" },
    inter:   { name: 'Inter / Sans moderne', stack: "Inter, 'Segoe UI', system-ui, sans-serif" },
    mono:    { name: 'Monospace (terminal)', stack: "'JetBrains Mono', 'Cascadia Code', Consolas, 'Courier New', monospace" },
    serif:   { name: 'Serif',                stack: "Georgia, 'Times New Roman', serif" },
    rounded: { name: 'Arrondie',             stack: "'Trebuchet MS', Verdana, sans-serif" }
};
const SHADOWS = { none: '0', subtle: '0.15', normal: '0.3', strong: '0.55' };

/** Luminance perçue d'un hex : sert à garder la grille du canvas lisible sur fond clair. */
function luminance(hex) {
    const n = parseInt(String(hex).replace('#', ''), 16);
    if (isNaN(n)) return 0;
    const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

/** Applique un objet thème aux variables CSS (utilisé aussi pour la prévisualisation live). */
function applyThemeVars(th) {
    const t = Object.assign({}, THEME_DEFAULTS, th || {});
    const root = document.documentElement;
    root.style.setProperty('--bg-color', t.bg);
    root.style.setProperty('--card-bg', t.cardBg);
    root.style.setProperty('--text-main', t.text);
    root.style.setProperty('--primary-color', t.primary);
    root.style.setProperty('--text-muted', t.muted);
    root.style.setProperty('--font-family', (FONTS[t.font] || FONTS.systeme).stack);
    root.style.setProperty('--title-size', `${t.titleSize}px`);
    root.style.setProperty('--card-radius', `${t.radius}px`);
    root.style.setProperty('--shadow-alpha', SHADOWS[t.shadow] !== undefined ? SHADOWS[t.shadow] : SHADOWS.normal);
    root.style.setProperty('--canvas-dot', luminance(t.bg) > 0.5 ? 'rgba(0,0,0,0.12)' : 'rgba(255,255,255,0.08)');
    document.body.dataset.canvas = t.canvas || 'dots';
}

function applyTheme() {
    applyThemeVars(state.config.theme);

    const meta = state.config.meta || {};
    $('#app-title').textContent = meta.title || 'Bienvenue';
    $('#app-desc').textContent = meta.desc || '';
    document.title = meta.tabTitle || 'OSM-Dashboard';

    const fav = meta.favicon || '';
    $('#dynamic-favicon').href = /^(https?:|\/)/.test(fav)
        ? safeUrl(fav)
        : `data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><text y=".9em" font-size="90">${encodeURIComponent(fav)}</text></svg>`;
}

/* ------------------------------------------------------------------ */
/* Onglets / pages (création, renommage, suppression)                  */
/* ------------------------------------------------------------------ */
function renderTabs() {
    const container = $('#tabs-container');
    container.innerHTML = '';

    state.config.pages.forEach(page => {
        const btn = document.createElement('button');
        btn.className = `tab-btn ${page.id === state.pageId ? 'active' : ''}`;
        btn.dataset.page = page.id;
        if (state.edit) btn.draggable = true;   // réordonnancement par glisser-déposer
        // Petit repère pour les pages « pleine page ».
        const kindSvg = {
            kanban: '<rect x="3" y="4" width="5" height="16" rx="1"/><rect x="10" y="4" width="5" height="10" rx="1"/><rect x="17" y="4" width="4" height="13" rx="1"/>',
            calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
            whiteboard: '<rect x="3" y="3" width="18" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>',
            wall: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
            osmboard: '<path d="M3 3v18h18"/><rect x="7" y="12" width="3" height="6"/><rect x="12" y="8" width="3" height="10"/><rect x="17" y="5" width="3" height="13"/>'
        }[page.kind];
        const kindIcon = kindSvg
            ? `<svg class="tab-kind" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">${kindSvg}</svg> `
            : '';
        btn.innerHTML = `<span data-action="switch-page">${kindIcon}${esc(page.name)}</span>` +
            (state.edit ? `<span class="tab-tools">
                <span data-action="rename-page" title="Renommer">✎</span>
                <span data-action="delete-page" title="Supprimer">✕</span>
            </span>` : '');
        container.appendChild(btn);
    });

    if (state.edit) {
        const add = document.createElement('button');
        add.className = 'tab-btn add-page';
        add.dataset.action = 'add-page';
        add.textContent = '+ Page';
        container.appendChild(add);
    }
}


/* ---- Réordonnancement des pages (mode édition) ----
 * On glisse un onglet sur un autre : la page prend sa place. */
let draggedTab = null;

$('#tabs-container').addEventListener('dragstart', (e) => {
    const tab = e.target.closest('.tab-btn[data-page]');
    if (!tab || !state.edit) return;
    draggedTab = tab.dataset.page;
    tab.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
});

$('#tabs-container').addEventListener('dragover', (e) => {
    if (!draggedTab) return;
    if (e.target.closest('.tab-btn[data-page]')) e.preventDefault();
});

$('#tabs-container').addEventListener('drop', (e) => {
    const target = e.target.closest('.tab-btn[data-page]');
    if (!draggedTab || !target || target.dataset.page === draggedTab) { draggedTab = null; return; }
    e.preventDefault();

    const pages = state.config.pages;
    const from = pages.findIndex(p => p.id === draggedTab);
    const to = pages.findIndex(p => p.id === target.dataset.page);
    if (from === -1 || to === -1) { draggedTab = null; return; }

    const [moved] = pages.splice(from, 1);
    pages.splice(to, 0, moved);
    draggedTab = null;
    save();
    renderTabs();
});

$('#tabs-container').addEventListener('dragend', () => {
    document.querySelector('.tab-btn.dragging')?.classList.remove('dragging');
    draggedTab = null;
});

$('#tabs-container').addEventListener('click', async (e) => {
    const action = e.target.closest('[data-action]')?.dataset.action;
    const pageId = e.target.closest('[data-page]')?.dataset.page;

    if (action === 'add-page') {
        openPageModal('add');
        return;
    }
    if (!pageId) return;
    const page = state.config.pages.find(p => p.id === pageId);
    if (!page) return;

    if (action === 'rename-page') {
        openPageModal('rename', page);
    } else if (action === 'delete-page') {
        if (state.config.pages.length === 1) return toast('Impossible de supprimer la dernière page.', true);
        if (!await uiConfirm(`Supprimer la page « ${page.name} » et ses ${page.blocks.length} bloc(s) ?`, { title: 'Supprimer la page', okLabel: 'Supprimer' })) return;
        state.config.pages = state.config.pages.filter(p => p.id !== pageId);
        if (state.pageId === pageId) state.pageId = state.config.pages[0].id;
        save(); renderTabs(); renderBlocks();
    } else {
        state.pageId = pageId;
        renderTabs(); renderBlocks();
    }
});

/* ------------------------------------------------------------------ */
/* Modale de page (création / renommage) — remplace prompt() du        */
/* navigateur pour ces deux flux (demande explicite, portée ciblée).   */
/* ------------------------------------------------------------------ */
const PAGE_TYPES = ['canvas', 'kanban', 'calendar', 'whiteboard'];
let pageModalMode = null;      // 'add' | 'rename' | null (fermée)
let pageModalRenameId = null;
let pageModalKind = 'canvas';

function renderPageTypeChoices() {
    $('#pm-type-grid').querySelectorAll('.page-type-option').forEach(el => {
        el.classList.toggle('active', el.dataset.kind === pageModalKind);
    });
}

function openPageModal(mode, page) {
    pageModalMode = mode;
    pageModalRenameId = mode === 'rename' ? page.id : null;
    pageModalKind = mode === 'rename' ? (PAGE_TYPES.includes(page.kind) ? page.kind : 'canvas') : 'canvas';

    $('#page-modal-title').textContent = mode === 'rename' ? 'Renommer la page' : 'Nouvelle page';
    $('#pm-name').value = mode === 'rename' ? page.name : '';
    $('#pm-save').textContent = mode === 'rename' ? 'Renommer' : 'Créer';
    // Le type d'une page existante ne change pas au renommage : seule la
    // création propose le choix (changer de type viderait/réinterpréterait
    // les données de la page, une opération distincte non demandée ici).
    $('#pm-type-grid').classList.toggle('hidden', mode === 'rename');
    renderPageTypeChoices();

    $('#page-modal').classList.remove('hidden');
    $('#pm-name').focus();
}

function closePageModal() {
    pageModalMode = null;
    pageModalRenameId = null;
    $('#page-modal').classList.add('hidden');
}

$('#pm-type-grid').addEventListener('click', (e) => {
    const opt = e.target.closest('.page-type-option');
    if (!opt) return;
    pageModalKind = opt.dataset.kind;
    renderPageTypeChoices();
});

$('#pm-cancel').addEventListener('click', closePageModal);
$('#page-modal').addEventListener('click', (e) => {
    if (e.target.id === 'page-modal') closePageModal();   // clic hors de la carte
});

$('#pm-save').addEventListener('click', () => {
    const name = $('#pm-name').value.trim();
    if (!name) return toast('Donne un nom à la page.', true);

    if (pageModalMode === 'rename') {
        const page = state.config.pages.find(p => p.id === pageModalRenameId);
        if (page) { page.name = name; save(); renderTabs(); }
    } else if (pageModalMode === 'add') {
        const id = 'page-' + uid();
        state.config.pages.push({ id, name, kind: pageModalKind, blocks: [] });
        state.pageId = id;
        save(); renderTabs(); renderBlocks();
    }
    closePageModal();
});

$('#pm-name').addEventListener('keydown', (e) => {
    // Géré ici, pas par le raccourci clavier global : celui-ci ignore
    // volontairement les champs de saisie (voir plus bas dans le fichier).
    if (e.key === 'Enter') { e.preventDefault(); $('#pm-save').click(); }
    else if (e.key === 'Escape') { e.preventDefault(); closePageModal(); }
});

/* ------------------------------------------------------------------ */
/* Fiche de carte Kanban (#card-modal) — même triplet de fermeture que  */
/* #page-modal (bouton, clic hors de la carte, Échap).                 */
/* ------------------------------------------------------------------ */
$('#cm-close').addEventListener('click', closeCardModal);
$('#card-modal').addEventListener('click', (e) => {
    if (e.target.id === 'card-modal') closeCardModal();
    const trigger = e.target.closest('[data-action]');
    if (trigger) handleCardModalAction(trigger);
});
$('#card-modal').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); closeCardModal(); }
});
$('#cm-label-name').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); $('[data-action="cm-label-add"]').click(); }
});
$('#cm-check-text').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); $('[data-action="cm-check-add"]').click(); }
});

/* Champs simples : appliqués à la carte dès qu'on quitte le champ (ou au
 * changement pour les <select>/checkbox), pas de bouton « Enregistrer »
 * séparé — même principe que le panneau de style du tableau blanc. */
$('#card-modal').addEventListener('change', (e) => {
    if (!canEdit()) return;
    const card = currentModalCard();
    if (!card) return;
    if (e.target.id === 'cm-priority') { card.priority = e.target.value; save(); renderBlocks(); }
    else if (e.target.id === 'cm-duedate') { card.dueDate = e.target.value; save(); renderBlocks(); }
    else if (e.target.id === 'cm-assignee') { card.assignee = e.target.value; save(); renderBlocks(); }
    else if (e.target.dataset.action === 'cm-check-toggle') {
        const item = card.checklist.find(i => i.id === e.target.dataset.check);
        if (item) { item.done = e.target.checked; save(); renderCardModal(card); renderBlocks(); }
    }
});
$('#card-modal').addEventListener('blur', (e) => {
    if (!canEdit()) return;
    const card = currentModalCard();
    if (!card) return;
    if (e.target.id === 'cm-title') { card.text = e.target.value.trim(); save(); renderBlocks(); }
    else if (e.target.id === 'cm-description') { card.description = e.target.value; save(); }
}, true);   // capture : blur ne remonte pas naturellement (bulles absentes pour cet événement)

/* ------------------------------------------------------------------ */
/* Mutations des blocs — déléguées, plus aucun onclick inline          */
/* ------------------------------------------------------------------ */
const canvas = $('#canvas-container');

canvas.addEventListener('click', async (e) => {
    const trigger = e.target.closest('[data-action]');
    if (!trigger) return;

    // Les actions des pages pleine page vivent hors des .card : on les traite à part.
    const act = trigger.dataset.action;
    if (act.startsWith('kb-'))   { handleKanbanAction(trigger); return; }
    if (act.startsWith('calp-')) { handleCalendarAction(trigger); return; }
    if (act.startsWith('wb-'))   { handleWhiteboardAction(trigger); return; }

    const card = e.target.closest('.card');
    if (!card) return;

    const id = card.dataset.id;
    const b = findBlock(id);
    if (!b) return;

    const { action, idx, col } = trigger.dataset;
    const i = Number(idx), ci = Number(col);

    switch (action) {
        case 'edit-block':
            openEditBlock(id);
            return;

        case 'del-block':
            e.preventDefault(); e.stopPropagation();
            if (!await uiConfirm('Supprimer ce bloc ?', { title: 'Supprimer le bloc', okLabel: 'Supprimer' })) return;
            { const p = currentPage(); p.blocks = p.blocks.filter(x => String(x.id) !== String(id)); }
            save(); renderBlocks();
            return;

        case 'dup-block': {
            e.preventDefault(); e.stopPropagation();
            // structuredClone : copie profonde, les tâches/colonnes/signets ne sont pas partagés
            const copy = structuredClone(b);
            copy.id = uid();
            copy.x = (b.x || 0) + SNAP_SIZE;    // décalé pour ne pas se superposer
            copy.y = (b.y || 0) + SNAP_SIZE;
            currentPage().blocks.push(copy);
            save(); renderBlocks();
            toast(`« ${b.title || 'Bloc'} » dupliqué.`);
            return;
        }

        case 'move-block':
            e.preventDefault(); e.stopPropagation();
            openMovePopover(trigger, id);
            return;

        case 'toggle-todo':
            if (!canEdit()) return;
            b.tasks[i].done = !b.tasks[i].done;
            save(); refreshBlock(id);
            return;

        case 'del-todo':
            if (!canEdit()) return;
            b.tasks.splice(i, 1); save(); refreshBlock(id); return;

        case 'add-todo': {
            if (!canEdit()) return;
            const input = card.querySelector('[data-enter="add-todo"]');
            if (!input?.value.trim()) return;
            (b.tasks ||= []).push({ text: input.value.trim(), done: false });
            save(); refreshBlock(id, true);
            return;
        }

        case 'del-item':
            if (!canEdit()) return;
            b.items.splice(i, 1); save(); refreshBlock(id); return;

        case 'del-cell':
            if (!canEdit()) return;
            b.columns[ci].items.splice(i, 1); save(); refreshBlock(id); return;

        case 'add-col':
            if (!canEdit()) return;
            (b.columns ||= []).push({ name: 'Nouvelle colonne', items: [] });
            save(); refreshBlock(id); return;

        case 'del-col':
            if (!canEdit()) return;
            if (!await uiConfirm('Supprimer cette colonne ?', { title: 'Supprimer la colonne', okLabel: 'Supprimer' })) return;
            b.columns.splice(ci, 1); save(); refreshBlock(id); return;

        case 'add-sub': {
            if (!canEdit()) return;
            const row = trigger.closest('.add-sublink');
            const t = row.querySelector('[data-field="sub-title"]');
            const u = row.querySelector('[data-field="sub-url"]');
            const ic = row.querySelector('[data-field="sub-icon"]');
            const ds = row.querySelector('[data-field="sub-desc"]');
            if (!t.value.trim() || !u.value.trim()) return toast('Un nom et une URL sont requis.', true);

            const link = { title: t.value.trim(), url: u.value.trim() };
            if (ic.value.trim()) link.icon = ic.value.trim();     // sinon : favicon automatique
            if (ds.value.trim()) link.desc = ds.value.trim();

            getSections(b)[Number(row.dataset.sec)].links.push(link);
            save(); refreshBlock(id);
            return;
        }

        case 'del-sub':
            if (!canEdit()) return;
            getSections(b)[ci].links.splice(i, 1);
            save(); refreshBlock(id);
            return;

        case 'cat-view':
            b.view = trigger.dataset.view;
            if (canEdit()) save();
            refreshBlock(id);
            return;

        case 'cat-cols':
            if (!canEdit()) return;
            b.cols = clampCols(clampCols(b.cols) + Number(trigger.dataset.delta));
            save(); refreshBlock(id);
            return;

        case 'cat-size': {
            if (!canEdit()) return;
            const l = linkAt(b, Number(trigger.dataset.sec), i);
            if (!l) return;
            const cur = SIZE_CYCLE.findIndex(([w, h]) => w === (l.gw || 1) && h === (l.gh || 1));
            const [gw, gh] = SIZE_CYCLE[(cur + 1) % SIZE_CYCLE.length];

            // On refuse d'agrandir hors grille ou par-dessus une autre tuile.
            const cols = clampCols(b.cols);
            const others = getSections(b).flatMap(s => s.links);
            if ((l.gx || 0) + gw > cols || cellsTaken(others, l.gx || 0, l.gy || 0, gw, gh, l)) {
                return toast('Pas assez de place pour agrandir cette tuile.', true);
            }
            l.gw = gw; l.gh = gh;
            save(); refreshBlock(id);
            return;
        }

        case 'add-sec':
            if (!canEdit()) return;
            getSections(b).push({ name: 'Nouvelle section', links: [] });
            save(); refreshBlock(id);
            return;

        case 'del-sec': {
            if (!canEdit()) return;
            const secs = getSections(b);
            const sec = secs[Number(trigger.dataset.sec)];
            if (sec.links.length && !await uiConfirm(`Supprimer « ${sec.name} » et ses ${sec.links.length} lien(s) ?`, { title: 'Supprimer la section', okLabel: 'Supprimer' })) return;
            secs.splice(Number(trigger.dataset.sec), 1);
            save(); refreshBlock(id);
            return;
        }


        case 'add-event': {
            if (!canEdit()) return;
            const t = card.querySelector('[data-field="dl-title"]');
            const d = card.querySelector('[data-field="dl-date"]');
            if (!t.value.trim() || !d.value) return toast('Renseigne un intitulé et une date.', true);
            (b.events ||= []).push({ title: t.value.trim(), date: d.value });
            save(); refreshBlock(id, true);
            return;
        }

        case 'del-event':
            if (!canEdit()) return;
            b.events.splice(i, 1); save(); refreshBlock(id); return;

        case 'dl-view':
            b.view = trigger.dataset.view;
            if (canEdit()) save();
            refreshBlock(id);
            return;

        case 'cal-prev':
        case 'cal-next': {
            const cur = calMonth.get(String(id)) || new Date();
            const delta = action === 'cal-next' ? 1 : -1;
            calMonth.set(String(id), new Date(cur.getFullYear(), cur.getMonth() + delta, 1));
            refreshBlock(id);   // état transitoire : pas de sauvegarde
            return;
        }

        case 'cal-day': {
            const day = trigger.dataset.day;
            // Re-cliquer sur le jour sélectionné le désélectionne.
            if (calDay.get(String(id)) === day) calDay.delete(String(id));
            else calDay.set(String(id), day);
            refreshBlock(id);
            return;
        }

        case 'add-bookmark': {
            if (!canEdit()) return;
            const t = card.querySelector('[data-field="bm-title"]');
            const u = card.querySelector('[data-field="bm-url"]');
            if (!t.value.trim() || !u.value.trim()) return;
            (b.links ||= []).push({ title: t.value.trim(), url: u.value.trim() });
            save(); refreshBlock(id);
            return;
        }

        case 'del-bookmark':
            if (!canEdit()) return;
            b.links.splice(i, 1); save(); refreshBlock(id); return;

        /* Filtre de gravité du widget CVE : purement visuel, donc transitoire.
         * Recliquer sur la pastille active retire le filtre. */
        case 'cve-filter': {
            const sev = trigger.dataset.sev;
            const key = String(id);
            if (!sev || cveFilter.get(key) === sev) cveFilter.delete(key);
            else cveFilter.set(key, sev);
            refreshBlock(id);
            return;
        }

        case 'cve-sort':
            cveSort.set(String(id), trigger.dataset.sort);
            refreshBlock(id);
            return;

        case 'rss-sort':
            rssSort.set(String(id), trigger.dataset.sort);
            refreshBlock(id);
            return;

        /* ---- Cartographie d'outils ---- */
        case 'tm-open': {
            const key = String(id);
            const cat = trigger.dataset.cat;
            tmOpen.set(key, tmOpen.get(key) === cat ? null : cat);   // re-clic = replier
            tmEditing.delete(key);
            refreshBlock(id);
            return;
        }

        case 'tm-tag-toggle': {
            const key = String(id);
            const tag = String(trigger.dataset.tag || '').trim().toLowerCase();
            if (!tag) return;
            let set = tmTags.get(key);
            if (!set) { set = new Set(); tmTags.set(key, set); }
            if (set.has(tag)) set.delete(tag);
            else set.add(tag);
            refreshBlock(id);
            return;
        }

        case 'tm-tags-clear': {
            tmTags.delete(String(id));
            refreshBlock(id);
            return;
        }

        case 'tm-add-cat': {
            if (!canEdit()) return;
            const res = await uiPrompt2(
                'Nouvelle catégorie',
                { placeholder: 'Nom de la catégorie (ex : Bases de données)' },
                { placeholder: 'Icône (emoji optionnel)' }
            );
            if (!res || !res[0].trim()) return;
            const [name, icon] = res;
            const cats = getToolCats(b);
            const catId = 'cat-' + uid();
            cats.push({ id: catId, name: name.trim(), icon: (icon || '').trim(), tools: [] });
            tmOpen.set(String(id), catId);   // on l'ouvre directement pour la remplir
            save(); refreshBlock(id);
            return;
        }

        case 'tm-del-cat': {
            if (!canEdit()) return;
            const cats = getToolCats(b);
            const cat = cats[Number(trigger.dataset.ci)];
            if (!cat) return;
            if (!await uiConfirm(`Supprimer « ${cat.name} » et ses ${cat.tools.length} fiche(s) ?`, { title: 'Supprimer la catégorie', okLabel: 'Supprimer' })) return;
            cats.splice(Number(trigger.dataset.ci), 1);
            tmOpen.delete(String(id));
            save(); refreshBlock(id);
            return;
        }

        case 'tm-save-tool': {
            const form = trigger.closest('.tm-form');
            const get = (f) => form.querySelector(`[data-field="${f}"]`).value.trim();
            const name = get('tm-name');
            if (!name) return toast('Le nom de l\'outil est obligatoire.', true);

            const tool = {
                name,
                icon: get('tm-icon'),
                url: get('tm-url'),
                desc: get('tm-desc'),
                tags: parseTags(get('tm-tags')),
                cmd: get('tm-cmd')
            };
            const cats = getToolCats(b);
            const ci = Number(trigger.dataset.ci);
            const editing = tmEditing.get(String(id));

            if (editing && editing.ci === ci) cats[ci].tools[editing.ti] = tool;   // édition
            else cats[ci].tools.push(tool);                                        // ajout

            tmEditing.delete(String(id));
            save(); refreshBlock(id);
            return;
        }

        case 'tm-edit-tool':
            tmEditing.set(String(id), { ci: Number(trigger.dataset.ci), ti: Number(trigger.dataset.ti) });
            refreshBlock(id);
            return;

        case 'tm-cancel-edit':
            tmEditing.delete(String(id));
            refreshBlock(id);
            return;

        case 'tm-del-tool': {
            const cats = getToolCats(b);
            cats[Number(trigger.dataset.ci)]?.tools.splice(Number(trigger.dataset.ti), 1);
            tmEditing.delete(String(id));
            save(); refreshBlock(id);
            return;
        }

        case 'tm-copy':
            navigator.clipboard?.writeText(trigger.dataset.cmd)
                .then(() => toast('Commande copiée'))
                .catch(() => toast('Copie impossible.', true));
            return;

        case 'copy-ip':
            navigator.clipboard?.writeText(trigger.dataset.ip)
                .then(() => toast('IP copiée'))
                .catch(() => toast('Copie impossible.', true));
            return;
    }
});

// Validation à la touche Entrée (todo / liste / tableau)
canvas.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const input = e.target.closest('[data-enter]');
    if (!input) return;
    e.preventDefault();

    const card = input.closest('.card');
    const b = findBlock(card.dataset.id);
    if (!b || !input.value.trim()) return;
    const val = input.value.trim();

    if (input.dataset.enter === 'add-todo') (b.tasks ||= []).push({ text: val, done: false });
    else if (input.dataset.enter === 'add-item') (b.items ||= []).push(val);
    else if (input.dataset.enter === 'add-cell') (b.columns[Number(input.dataset.col)].items ||= []).push(val);

    save(); refreshBlock(card.dataset.id, true);
});

// Post-it et renommage de colonne : sauvegarde à la perte de focus
canvas.addEventListener('focusout', (e) => {
    const el = e.target.closest('[data-action]');
    if (!el) return;

    // Texte d'une forme du tableau blanc : pas dans une .card, on la traite d'abord.
    if (el.dataset.action === 'wb-edit-text') {
        const page = currentPage();
        const shape = page && getShapes(page).find(s => String(s.id) === el.dataset.shape);
        if (shape) { shape.text = el.value; save(); }
        return;
    }

    const b = findBlock(el.closest('.card')?.dataset.id);
    if (!b) return;

    if (el.dataset.action === 'postit') { b.text = el.value; save(); }
    else if (el.dataset.action === 'rename-col') { b.columns[Number(el.dataset.col)].name = el.innerText.trim(); save(); }
    else if (el.dataset.action === 'rename-sec') { getSections(b)[Number(el.dataset.sec)].name = el.innerText.trim(); save(); }
});

// Recherche interne d'une catégorie : filtrage local, sans toucher au serveur.
canvas.addEventListener('input', (e) => {
    // Recherche de la cartographie : même mécanique (re-render + focus rendu)
    const tmInput = e.target.closest('[data-action="tm-search"]');
    if (tmInput) {
        const id = tmInput.closest('.card').dataset.id;
        tmSearch.set(String(id), tmInput.value);
        refreshBlock(id);
        const fresh = cardEl(id)?.querySelector('[data-action="tm-search"]');
        if (fresh) { fresh.focus(); fresh.setSelectionRange(fresh.value.length, fresh.value.length); }
        return;
    }
    const input = e.target.closest('[data-action="cat-search"]');
    if (!input) return;
    const id = input.closest('.card').dataset.id;
    catSearch.set(String(id), input.value);
    refreshBlock(id);
    // refreshBlock reconstruit le DOM : on rend le focus et on replace le curseur.
    const fresh = cardEl(id)?.querySelector('[data-action="cat-search"]');
    if (fresh) { fresh.focus(); fresh.setSelectionRange(fresh.value.length, fresh.value.length); }
});

/* ---- Glisser-déposer des liens (mode édition) ----
 * Vues Liste/Grille : réordonne, y compris d'une section à l'autre.
 * Vue Libre        : repositionne la tuile sur la case visée (échange si occupée).
 */
let linkDrag = null;

canvas.addEventListener('dragstart', (e) => {
    const el = e.target.closest('.cat-item[draggable="true"], .cat-tile[draggable="true"]');
    if (!el) return;
    linkDrag = {
        blockId: el.closest('.card').dataset.id,
        sec: Number(el.dataset.sec),
        idx: Number(el.dataset.idx),
        canvas: el.classList.contains('cat-tile')
    };
    el.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
});

canvas.addEventListener('dragover', (e) => {
    if (!linkDrag) return;
    if (e.target.closest('.cat-canvas, .cat-links, .cat-item, .cat-tile')) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
    }
});

canvas.addEventListener('drop', (e) => {
    if (!linkDrag) return;
    const card = e.target.closest('.card');
    if (!card || card.dataset.id !== linkDrag.blockId) return;   // pas de transfert entre cartes
    e.preventDefault();

    const b = findBlock(linkDrag.blockId);
    const secs = getSections(b);

    /* --- Vue Libre : on déplace la tuile sur la case pointée --- */
    if (linkDrag.canvas) {
        const grid = e.target.closest('.cat-canvas') || card.querySelector('.cat-canvas');
        if (!grid) return;

        const cols = clampCols(b.cols);
        const moved = secs[linkDrag.sec].links[linkDrag.idx];
        const { x, y } = cellFromEvent(grid, e, cols);
        const gw = moved.gw || 1, gh = moved.gh || 1;
        const nx = Math.min(x, cols - gw);           // la tuile doit rester dans la grille

        const others = secs.flatMap(s => s.links);
        const blocker = others.find(l => l !== moved &&
            nx < (l.gx || 0) + (l.gw || 1) && nx + gw > (l.gx || 0) &&
            y < (l.gy || 0) + (l.gh || 1) && y + gh > (l.gy || 0));

        if (blocker) {
            // Case occupée : on échange les deux tuiles plutôt que de refuser
            const bx = blocker.gx, by = blocker.gy;
            blocker.gx = moved.gx; blocker.gy = moved.gy;
            moved.gx = bx; moved.gy = by;
        } else {
            moved.gx = nx; moved.gy = y;
        }
        linkDrag = null;
        save(); refreshBlock(b.id);
        return;
    }

    /* --- Vues Liste/Grille : réordonnancement --- */
    const target = e.target.closest('.cat-item, .cat-links');
    if (!target) return;

    const [moved] = secs[linkDrag.sec].links.splice(linkDrag.idx, 1);
    if (!moved) return;

    const onItem = target.classList.contains('cat-item');
    const destSec = Number(target.dataset.sec);
    const destIdx = onItem ? Number(target.dataset.idx) : secs[destSec].links.length;

    secs[destSec].links.splice(destIdx, 0, moved);
    linkDrag = null;
    save(); refreshBlock(b.id);
});

canvas.addEventListener('dragend', () => {
    document.querySelector('.dragging')?.classList.remove('dragging');
    linkDrag = null;
});

/* ------------------------------------------------------------------ */
/* Déplacement / redimensionnement (Pointer Events + capture)          */
/* Corrige le blocage quand la souris est relâchée hors de la fenêtre. */
/* ------------------------------------------------------------------ */
let drag = null;

canvas.addEventListener('pointerdown', (e) => {
    if (!state.edit) return;
    const handle = e.target.closest('[data-drag], [data-resize]');
    if (!handle) return;
    if (e.target.closest('[data-action]')) return; // le bouton de suppression ne doit pas démarrer un drag

    const card = handle.closest('.card');
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);

    drag = {
        card, handle, pointerId: e.pointerId,
        mode: handle.hasAttribute('data-drag') ? 'move' : 'resize',
        x: e.clientX, y: e.clientY,
        left: parseInt(card.style.left) || 0, top: parseInt(card.style.top) || 0,
        w: parseInt(card.style.width) || 280, h: parseInt(card.style.height) || 200
    };
    card.parentNode.appendChild(card); // passe au premier plan
});

canvas.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;

    if (drag.mode === 'move') {
        drag.card.style.left = `${Math.max(0, snapTo(drag.left + dx))}px`;
        drag.card.style.top = `${Math.max(0, snapTo(drag.top + dy))}px`;
    } else {
        drag.card.style.width = `${snapTo(Math.max(200, drag.w + dx))}px`;
        drag.card.style.height = `${snapTo(Math.max(100, drag.h + dy))}px`;
    }
});

function endDrag(e) {
    if (!drag || (e && e.pointerId !== drag.pointerId)) return;
    const b = findBlock(drag.card.dataset.id);
    if (b) {
        b.x = parseInt(drag.card.style.left);
        b.y = parseInt(drag.card.style.top);
        b.w = parseInt(drag.card.style.width);
        b.h = parseInt(drag.card.style.height);
        save(); // la position est persistée immédiatement (avant : perdue si on rafraîchissait en mode édition)
    }
    drag.handle.releasePointerCapture?.(drag.pointerId);
    drag = null;
}
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);

/* ------------------------------------------------------------------ */
/* Recherche globale / Command palette (clavier + tous types de pages) */
/* ------------------------------------------------------------------ */
const searchBox = $('#global-search');
const resultsBox = $('#search-results');
let searchHits = [];
let searchIdx = -1;

const SEARCH_KIND_LABELS = {
    page: 'Page', link: 'Lien', block: 'Bloc',
    'kanban-card': 'Kanban', 'calendar-event': 'Agenda', 'whiteboard-shape': 'Schéma'
};

function renderSearchResults() {
    if (!searchHits.length) {
        resultsBox.innerHTML = '<div class="search-item">Aucun résultat</div>';
        resultsBox.classList.remove('hidden');
        return;
    }
    resultsBox.innerHTML = searchHits.map((r, i) => `
        <button type="button" class="search-item ${i === searchIdx ? 'active' : ''}" data-sidx="${i}">
            <span class="search-item-main">
                <strong>${esc(r.title)}</strong>
                <span class="search-sub">${esc(r.sub ? `${r.sub} · ${r.pageName}` : r.pageName)}</span>
            </span>
            <span class="search-kind">${esc(SEARCH_KIND_LABELS[r.kind] || r.kind)}</span>
        </button>`).join('');
    resultsBox.classList.remove('hidden');
}

function activateSearchHit(hit) {
    if (!hit) return;
    resultsBox.classList.add('hidden');
    searchBox.value = '';
    searchHits = [];
    searchIdx = -1;

    if (hit.kind === 'link' && hit.url) {
        window.open(safeUrl(hit.url), '_blank', 'noopener,noreferrer');
        return;
    }
    if (hit.pageId) {
        state.pageId = hit.pageId;
        if (hit.kind === 'calendar-event' && hit.date) {
            const d = new Date(hit.date);
            if (!isNaN(d)) {
                calPageCursor.set(hit.pageId, { year: d.getFullYear(), month: d.getMonth() });
                calPageSel.set(hit.pageId, hit.date);
            }
        }
        renderTabs();
        renderBlocks();
        if (hit.kind === 'kanban-card' && hit.cardId) {
            const page = currentPage();
            const found = page ? findKanbanCard(getKanban(page), hit.cardId) : null;
            if (found) openCardModal(found.card);
        } else if (hit.blockId) {
            const el = cardEl(hit.blockId);
            if (el) {
                el.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
                el.classList.add('card-highlight');
                setTimeout(() => el.classList.remove('card-highlight'), 1800);
            }
        }
    }
}

searchBox.addEventListener('input', () => {
    const q = searchBox.value.trim();
    if (q.length < 2) {
        resultsBox.classList.add('hidden');
        searchHits = [];
        searchIdx = -1;
        return;
    }
    searchHits = globalSearchIndex(state.config.pages, q, 20);
    searchIdx = searchHits.length ? 0 : -1;
    renderSearchResults();
});

searchBox.addEventListener('keydown', (e) => {
    if (resultsBox.classList.contains('hidden') || !searchHits.length) {
        if (e.key === 'Escape') searchBox.blur();
        return;
    }
    if (e.key === 'ArrowDown') {
        e.preventDefault();
        searchIdx = (searchIdx + 1) % searchHits.length;
        renderSearchResults();
    } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        searchIdx = (searchIdx - 1 + searchHits.length) % searchHits.length;
        renderSearchResults();
    } else if (e.key === 'Enter' && searchIdx >= 0) {
        e.preventDefault();
        activateSearchHit(searchHits[searchIdx]);
    } else if (e.key === 'Escape') {
        resultsBox.classList.add('hidden');
        searchBox.blur();
    }
});

resultsBox.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-sidx]');
    if (!btn) return;
    activateSearchHit(searchHits[Number(btn.dataset.sidx)]);
});

document.addEventListener('click', (e) => {
    if (!e.target.closest('.search-container')) resultsBox.classList.add('hidden');
});

/* ------------------------------------------------------------------ */
/* Barre d'outils                                                      */
/* ------------------------------------------------------------------ */
/* Les boutons contiennent un <svg> : un clic peut atterrir sur un <path>.
 * On vise donc currentTarget, et on n'écrit que dans le libellé — jamais
 * dans innerHTML du bouton, sinon l'icône serait détruite. */
const setLabel = (btn, text) => { btn.querySelector('.hbtn-label').textContent = text; };

const snapBtn = $('#toggle-snap-btn');
snapBtn.addEventListener('click', () => {
    state.snap = !state.snap;
    snapBtn.classList.toggle('off', !state.snap);
    snapBtn.title = state.snap ? 'Aligner sur la grille' : 'Alignement libre';
});

const editBtn = $('#toggle-edit-mode');
editBtn.addEventListener('click', () => {
    if (!canEdit()) return;
    if (isMobile() && !state.edit) {
        return toast('La mise en page se fait sur écran large. Sur mobile, le dashboard est en lecture seule.', true);
    }
    state.edit = !state.edit;

    snapBtn.classList.toggle('hidden', !state.edit);
    editBtn.classList.toggle('active', state.edit);
    setLabel(editBtn, state.edit ? 'Terminer' : 'Éditer');
    editBtn.title = state.edit ? 'Terminer et enregistrer' : 'Éditer la mise en page (E)';

    document.body.classList.toggle('editing-active', state.edit);
    if (!state.edit) save(true);
    renderTabs(); renderBlocks();
});

/* --- Store de widgets : groupé par catégorie, filtrable --- */
const store = $('#widget-store');
const storeCats = $('#store-cats');
const storeFilter = $('#widget-filter');
let activeCat = 'all';   // 'all' ou l'id d'un groupe

// Pastilles de catégorie (+ « Tous »)
storeCats.innerHTML = [{ id: 'all',  name: 'Tous' }, ...GROUPS]
    .map(g => `<button type="button" class="cat-pill ${g.id === 'all' ? 'active' : ''}" data-cat="${g.id}">
        ${esc(g.name)}
    </button>`).join('');

/** Redessine le store selon la catégorie et le texte de recherche actifs. */
function renderStore() {
    const q = storeFilter.value.trim().toLowerCase();

    const sections = GROUPS.map(g => {
        if (activeCat !== 'all' && activeCat !== g.id) return '';

        const items = CATALOG.filter(c => c.cat === g.id && (!q ||
            c.name.toLowerCase().includes(q) ||
            c.hint.toLowerCase().includes(q) ||
            c.type.includes(q)));
        if (!items.length) return '';

        return `<div class="store-group">
            <h5>${esc(g.name)} <span class="muted">${items.length}</span></h5>
            <div class="widget-selector-grid">${items.map(c => `
                <div class="widget-option ${c.type === state.newType ? 'active' : ''}" data-type="${esc(c.type)}">
                    <span class="icon">${widgetSvg(c.type)}</span>
                    <div class="info"><h4>${esc(c.name)}</h4><p>${esc(c.hint)}</p></div>
                </div>`).join('')}
            </div>
        </div>`;
    }).join('');

    store.innerHTML = sections || '<p class="muted" style="text-align:center;padding:20px">Aucun widget ne correspond.</p>';
}

storeCats.addEventListener('click', (e) => {
    const pill = e.target.closest('.cat-pill');
    if (!pill) return;
    activeCat = pill.dataset.cat;
    storeCats.querySelectorAll('.cat-pill').forEach(p => p.classList.toggle('active', p === pill));
    renderStore();
});
storeFilter.addEventListener('input', renderStore);

const urlInput = $('#new-url');

function selectWidgetType(type) {
    state.newType = type;
    store.querySelectorAll('.widget-option').forEach(el =>
        el.classList.toggle('active', el.dataset.type === type));
    $('#store-selected').textContent = (SPEC[type] || {}).name || type;

    const spec = SPEC[type] || {};
    if (!spec.url) {
        urlInput.classList.add('hidden');
        urlInput.required = false;
        urlInput.value = '';
    } else {
        urlInput.classList.remove('hidden');
        urlInput.required = !spec.optional;
        urlInput.placeholder = spec.url;
        urlInput.value = spec.prefill || ''; // corrige : l'URL du flux CVE restait collée aux autres types
    }
}
store.addEventListener('click', (e) => {
    const opt = e.target.closest('.widget-option');
    if (opt) selectWidgetType(opt.dataset.type);
});
renderStore();
selectWidgetType('link');

$('#add-block-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const type = state.newType;
    const spec = SPEC[type] || {};
    const page = currentPage();
    if (!page) return;

    // Les pages pleine page n'accueillent pas de widgets classiques.
    if (['kanban', 'calendar', 'whiteboard'].includes(page.kind)) {
        toast('Cette page est en plein écran. Crée une page de widgets pour ajouter des widgets.', true);
        return;
    }

    const block = {
        id: uid(),                                   // corrige la collision possible de Date.now()
        type,
        icon: $('#new-icon').value.trim(),
        title: $('#new-title').value.trim(),
        desc: $('#new-desc').value.trim(),
        x: snapTo(Math.max(0, window.innerWidth / 2 - 150)),
        y: snapTo(Math.max(0, window.innerHeight / 2 - 200)),
        w: spec.w || 280,
        h: spec.h || 200
    };
    if (spec.url) block.url = urlInput.value.trim();
    // Widgets de la suite OSM : mémoriser l'outil et pré-remplir le titre.
    if (spec.tool) {
        block.tool = spec.tool;
        if (!block.title) block.title = spec.name;
    }
    // Les champs children/tasks/items/columns ne sont créés qu'à l'usage :
    // avant, `children: []` était ajouté à TOUS les blocs et gonflait config.json.
    if (type === 'customtable') block.columns = [{ name: 'Colonne 1', items: [] }, { name: 'Colonne 2', items: [] }];

    page.blocks.push(block);
    save();
    renderBlocks();

    // Reset manuel : form.reset() remettait le type caché à "link" alors que la
    // vignette sélectionnée restait surlignée (désynchronisation UI / état).
    ['#new-icon', '#new-title', '#new-desc'].forEach(s => { $(s).value = ''; });
    if (spec.url) urlInput.value = spec.prefill || '';
    $('#settings-modal').classList.add('hidden');
});

/* --- Réglages : thèmes, typo, apparence --- */

// Galerie de thèmes : générée depuis THEMES, chaque vignette montre sa palette.
const gallery = $('#theme-gallery');
gallery.innerHTML = THEMES.map(t => `
    <button type="button" class="theme-swatch" data-theme="${t.id}" style="background:${t.bg}">
        <span class="swatch-dots">
            <i style="background:${t.cardBg}"></i><i style="background:${t.primary}"></i><i style="background:${t.text}"></i>
        </span>
        <span class="swatch-name" style="color:${t.text}">${esc(t.name)}</span>
    </button>`).join('');

// Sélecteur de police : généré depuis FONTS, chaque option s'affiche dans sa propre police.
$('#theme-font').innerHTML = Object.entries(FONTS)
    .map(([id, f]) => `<option value="${id}" style="font-family:${f.stack}">${esc(f.name)}</option>`).join('');

/** Lit l'état complet des contrôles d'apparence. */
function readThemeControls() {
    return {
        bg: $('#theme-bg').value,
        cardBg: $('#theme-card').value,
        text: $('#theme-text').value,
        primary: $('#theme-primary').value,
        muted: $('#theme-muted').value,
        font: $('#theme-font').value,
        titleSize: $('#theme-titlesize').value,
        radius: $('#theme-radius').value,
        shadow: $('#theme-shadow').value,
        canvas: $('#theme-canvas').value
    };
}

/** Écrit un objet thème dans les contrôles. */
function fillThemeControls(th) {
    const t = Object.assign({}, THEME_DEFAULTS, th || {});
    $('#theme-bg').value = t.bg;
    $('#theme-card').value = t.cardBg;
    $('#theme-text').value = t.text;
    $('#theme-primary').value = t.primary;
    $('#theme-muted').value = t.muted;
    $('#theme-font').value = FONTS[t.font] ? t.font : 'systeme';
    $('#theme-titlesize').value = t.titleSize;
    $('#theme-radius').value = t.radius;
    $('#theme-shadow').value = SHADOWS[t.shadow] !== undefined ? t.shadow : 'normal';
    $('#theme-canvas').value = t.canvas || 'dots';
}

/** Surligne la vignette dont la palette correspond aux couleurs courantes. */
function markActiveSwatch() {
    const c = readThemeControls();
    gallery.querySelectorAll('.theme-swatch').forEach(sw => {
        const t = THEMES.find(x => x.id === sw.dataset.theme);
        sw.classList.toggle('active',
            !!t && t.bg === c.bg && t.cardBg === c.cardBg && t.text === c.text && t.primary === c.primary);
    });
}

// Clic sur une vignette : applique la palette (les réglages typo/arrondi/ombres sont conservés).
gallery.addEventListener('click', (e) => {
    const sw = e.target.closest('.theme-swatch');
    if (!sw) return;
    const t = THEMES.find(x => x.id === sw.dataset.theme);
    if (!t) return;
    fillThemeControls(Object.assign(readThemeControls(), t));
    applyThemeVars(readThemeControls());   // prévisualisation immédiate
    markActiveSwatch();
});

// Prévisualisation live : tout changement d'un contrôle d'apparence s'applique instantanément.
// « Annuler » restaure le thème sauvegardé, « Sauvegarder » le persiste.
['#theme-bg', '#theme-card', '#theme-text', '#theme-primary', '#theme-muted',
 '#theme-font', '#theme-titlesize', '#theme-radius', '#theme-shadow', '#theme-canvas'
].forEach(sel => $(sel).addEventListener('input', () => {
    applyThemeVars(readThemeControls());
    markActiveSwatch();
}));

/* Navigation de la modale : onglets dédiés. */
const settingsNav = $('#settings-nav');
settingsNav.addEventListener('click', (e) => {
    const tab = e.target.closest('.snav');
    if (!tab) return;
    showPane(tab.dataset.pane);
});

function showPane(name) {
    if (name === 'users') loadUsers();
    if (name === 'backup') loadBackups();
    settingsNav.querySelectorAll('.snav').forEach(t =>
        t.classList.toggle('active', t.dataset.pane === name));
    document.querySelectorAll('.pane').forEach(p =>
        p.classList.toggle('active', p.dataset.pane === name));
    $('.settings-body').scrollTop = 0;   // sinon on arrive au milieu de l'onglet suivant
}

$('#open-settings-btn').addEventListener('click', () => {
    showPane(canEdit() ? 'general' : 'account');
    const m = state.config.meta || {};
    $('#config-title').value = m.title || '';
    $('#config-desc').value = m.desc || '';
    $('#config-tab-title').value = m.tabTitle || '';
    $('#config-favicon').value = m.favicon || '';
    $('#config-kiosk-rotate').value = Number(state.config.kiosk?.rotateSeconds) || 0;
    fillThemeControls(state.config.theme);
    markActiveSwatch();
    fillAlertSettings();
    $('#settings-modal').classList.remove('hidden');
});

$('#close-settings-btn').addEventListener('click', () => {
    applyTheme();   // annule la prévisualisation : retour au thème sauvegardé
    $('#settings-modal').classList.add('hidden');
});

$('#save-settings-btn').addEventListener('click', async () => {
    state.config.meta = {
        title: $('#config-title').value,
        desc: $('#config-desc').value,
        tabTitle: $('#config-tab-title').value,
        favicon: $('#config-favicon').value
    };
    const rot = Math.max(0, Math.min(3600, parseInt($('#config-kiosk-rotate').value, 10) || 0));
    state.config.kiosk = { rotateSeconds: rot };
    state.config.theme = readThemeControls();
    state.config.alerts = readAlertSettings();
    const ok = await save(true);
    applyTheme();
    refreshAlerts();
    if (ok) {
        if (state.config.alerts.webhookUrl) {
            state.config.alerts.hasWebhook = true;
            state.config.alerts.webhookUrl = '';
        }
        delete state.config.alerts.clearWebhook;
        $('#settings-modal').classList.add('hidden');
    }
});

/* --- Export / Import + Historique des versions (serveur) --- */
$('#export-btn').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state.config, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `osm-dashboard-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url); // avant : l'ancre et la data-URI n'étaient jamais libérées
});

$('#import-btn').addEventListener('click', () => $('#import-file').click());

$('#import-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const prev = state.config;
    try {
        const cfg = JSON.parse(await file.text());
        if (!cfg || !Array.isArray(cfg.pages)) throw new Error('Structure inattendue (pages manquant)');
        state.config = cfg;
        const ok = await doSave({ force: true, reason: 'import', throwOnError: true });
        if (ok) window.location.reload();
    } catch (err) {
        state.config = prev;
        toast('Import impossible : ' + err.message, true);
    } finally {
        e.target.value = '';          // permet de réimporter le même fichier
    }
});

async function loadBackups() {
    if (!canEdit()) return;
    try {
        const { backups } = await json('/api/backups');
        const list = $('#backups-list');
        if (!backups || !backups.length) {
            list.innerHTML = '<p class="muted">Aucune sauvegarde enregistrée pour le moment.</p>';
            return;
        }
        list.innerHTML = backups.map(b => {
            const kb = Math.max(1, Math.round((b.size || 0) / 1024));
            const dt = new Date(b.at).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
            return `<div class="backup-row">
                <div class="backup-meta">
                    <strong>${esc(dt)} · ${esc(b.reason || 'automatique')}</strong>
                    <small class="muted">${esc(b.file)} (${kb} Ko)</small>
                </div>
                <button type="button" class="btn secondary small" data-restore-backup="${esc(b.file)}">Restaurer</button>
            </div>`;
        }).join('');
    } catch (err) {
        $('#backups-list').innerHTML = `<p class="text-red">${esc(err.message)}</p>`;
    }
}

$('#backup-now-btn').addEventListener('click', async () => {
    try {
        const res = await fetch('/api/backups', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ reason: 'manuelle' })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Échec');
        toast('Instantané créé');
        loadBackups();
    } catch (err) {
        toast(err.message, true);
    }
});

$('#backups-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-restore-backup]');
    if (!btn) return;
    const file = btn.dataset.restoreBackup;
    if (!await uiConfirm(`Restaurer la version « ${file} » ? Une sauvegarde de l'état actuel sera créée avant.`, { title: 'Restaurer une sauvegarde', okLabel: 'Restaurer', danger: false })) return;
    try {
        const res = await fetch(`/api/backups/${encodeURIComponent(file)}/restore`, { method: 'POST' });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Échec');
        toast('Configuration restaurée');
        window.location.reload();
    } catch (err) {
        toast('Restauration impossible : ' + err.message, true);
    }
});

/* ------------------------------------------------------------------ */
/* Déplacer un bloc vers une autre page (pages widgets uniquement)     */
/* ------------------------------------------------------------------ */
let movePopover = null;

function closeMovePopover() {
    movePopover?.remove();
    movePopover = null;
}

function openMovePopover(anchorEl, blockId) {
    closeMovePopover();

    const targets = state.config.pages.filter(p => p.id !== state.pageId && (!p.kind || p.kind === 'canvas'));
    if (!targets.length) return toast('Crée une autre page de widgets pour pouvoir y déplacer un bloc.', true);

    const pop = document.createElement('div');
    pop.className = 'move-popover';
    pop.innerHTML = `<div class="pop-title">Envoyer vers…</div>` +
        targets.map(p => `<button data-page="${esc(p.id)}">${esc(p.name)}</button>`).join('');

    const r = anchorEl.getBoundingClientRect();
    pop.style.top = `${r.bottom + 6}px`;
    pop.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - 200))}px`;
    document.body.appendChild(pop);
    movePopover = pop;

    pop.addEventListener('click', (e) => {
        const target = e.target.closest('[data-page]');
        if (!target) return;

        const from = currentPage();
        const to = state.config.pages.find(p => p.id === target.dataset.page);
        const idx = from.blocks.findIndex(x => String(x.id) === String(blockId));
        if (idx < 0 || !to) return;

        const [block] = from.blocks.splice(idx, 1);
        to.blocks.push(block);
        closeMovePopover();
        save(); renderBlocks();
        toast(`Bloc envoyé vers « ${to.name} ».`);
    });
}
document.addEventListener('click', (e) => {
    if (movePopover && !e.target.closest('.move-popover, [data-action="move-block"]')) closeMovePopover();
});

/* ------------------------------------------------------------------ */
/* Mode kiosque : plein écran + rotation automatique optionnelle       */
/* ------------------------------------------------------------------ */
let kioskTimer = null;
let kioskPaused = false;
let kioskElapsed = 0;

function stopKioskRotation() {
    clearInterval(kioskTimer);
    kioskTimer = null;
    kioskElapsed = 0;
    kioskPaused = false;
    $('#kiosk-bar').classList.add('hidden');
}

function updateKioskBar(rotSec) {
    const pages = state.config.pages || [];
    const idx = Math.max(0, pages.findIndex(p => p.id === state.pageId));
    const page = pages[idx];
    $('#kiosk-bar-label').textContent = `${page?.name || ''} (${idx + 1}/${pages.length})`;
    $('#kiosk-pause-btn').textContent = kioskPaused ? 'Reprendre' : 'Pause';
    $('#kiosk-progress-fill').style.width = `${Math.min(100, Math.round((kioskElapsed / (rotSec * 1000)) * 100))}%`;
}

function startKioskRotation() {
    stopKioskRotation();
    const rotSec = Number(state.config.kiosk?.rotateSeconds) || 0;
    const pages = state.config.pages || [];
    if (!state.kiosk || rotSec <= 0 || pages.length < 2) return;

    $('#kiosk-bar').classList.remove('hidden');
    updateKioskBar(rotSec);
    kioskTimer = setInterval(() => {
        if (!state.kiosk) { stopKioskRotation(); return; }
        if (kioskPaused || document.hidden) return;
        kioskElapsed += 250;
        if (kioskElapsed >= rotSec * 1000) {
            kioskElapsed = 0;
            const list = state.config.pages || [];
            if (list.length > 1) {
                const next = (list.findIndex(p => p.id === state.pageId) + 1) % list.length;
                state.pageId = list[next].id;
                renderTabs();
                renderBlocks();
            }
        }
        updateKioskBar(rotSec);
    }, 250);
}

$('#kiosk-pause-btn').addEventListener('click', () => {
    kioskPaused = !kioskPaused;
    const rotSec = Number(state.config.kiosk?.rotateSeconds) || 0;
    if (rotSec > 0) updateKioskBar(rotSec);
});

function setKiosk(on) {
    state.kiosk = on;
    document.body.classList.toggle('kiosk-mode', on);

    if (on) {
        // Le mode édition n'a aucun sens en kiosque.
        if (state.edit) $('#toggle-edit-mode').click();
        startKioskRotation();
        document.documentElement.requestFullscreen?.().catch(() => { /* refusé : on reste en kiosque fenêtré */ });
    } else {
        stopKioskRotation();
        if (document.fullscreenElement) {
            document.exitFullscreen?.().catch(() => { });
        }
    }
}

$('#kiosk-btn').addEventListener('click', () => setKiosk(true));
$('#kiosk-exit').addEventListener('click', () => setKiosk(false));

// Sortie du plein écran par le navigateur (Échap, F11) -> on quitte aussi le kiosque.
document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && state.kiosk) setKiosk(false);
});

function hasOpenModal() {
    return ['#dialog-modal', '#card-modal', '#edit-block-modal', '#page-modal', '#settings-modal', '#setup-modal']
        .some(s => !$(s).classList.contains('hidden'));
}

document.addEventListener('keydown', (e) => {
    // Ctrl+K / Cmd+K : accès direct à la palette de recherche.
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        $('#global-search').focus();
        return;
    }

    // Échap : ferme d'abord la modale ou le panneau au premier plan, sinon quitte le kiosque.
    if (e.key === 'Escape') {
        if (!$('#dialog-modal').classList.contains('hidden')) { dialogResolver?.(false); return; }
        if (!$('#card-modal').classList.contains('hidden')) { closeCardModal(); return; }
        if (!$('#edit-block-modal').classList.contains('hidden')) { closeEditBlock(); return; }
        if (!$('#page-modal').classList.contains('hidden')) { closePageModal(); return; }
        if (!$('#settings-modal').classList.contains('hidden')) { $('#close-settings-btn').click(); return; }
        if (!$('#alerts-panel').classList.contains('hidden')) { $('#alerts-panel').classList.add('hidden'); return; }
        if (state.kiosk) { setKiosk(false); return; }
        return;
    }

    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.matches('input, textarea, select, [contenteditable="true"]')) return;
    if (hasOpenModal()) return;

    if (e.key === '/') { e.preventDefault(); $('#global-search').focus(); }
    else if (e.key === ' ' && state.kiosk && kioskTimer) { e.preventDefault(); $('#kiosk-pause-btn').click(); }
    else if (e.key.toLowerCase() === 'e' && !state.kiosk && canEdit()) $('#toggle-edit-mode').click();
    else if (e.key.toLowerCase() === 'k') setKiosk(!state.kiosk);
});

// Suppression de la forme sélectionnée du tableau blanc (Suppr/Retour arrière).
document.addEventListener('keydown', (e) => {
    if (e.key !== 'Delete' && e.key !== 'Backspace') return;
    if (e.target.matches('input, textarea, select, [contenteditable="true"]')) return;
    if (hasOpenModal()) return;
    const page = currentPage();
    if (!state.edit || !page || page.kind !== 'whiteboard') return;
    const id = wbSelected.get(page.id);
    if (!id) return;
    e.preventDefault();
    handleWhiteboardAction({ dataset: { action: 'wb-delete-selected' } });
});


/* ==================================================================
 * ALERTES
 * Le serveur évalue et renvoie l'état ; le client affiche et notifie.
 * ================================================================== */
/* Icônes SVG plutôt qu'emoji : certaines polices rendaient des carrés vides
 * selon la police système. Elles héritent de la couleur du thème. */
const svg = (paths) => `<svg viewBox="0 0 24 24" class="rule-ico" aria-hidden="true">${paths}</svg>`;

const RULE_META = {
    disk: {
        icon: svg('<path d="M22 12H2"/><path d="M5.5 6h13l3.5 6v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-6Z"/><path d="M6 16h.01"/><path d="M10 16h.01"/>'),
        label: 'Disque presque plein', unit: '%', hint: 'Alerte au-delà de ce taux de remplissage'
    },
    cpu: {
        icon: svg('<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 2v2M15 2v2M9 20v2M15 20v2M2 9h2M2 15h2M20 9h2M20 15h2"/>'),
        label: 'Charge CPU élevée', unit: '%', hint: 'Indisponible sous Windows'
    },
    ram: {
        icon: svg('<rect x="3" y="7" width="18" height="10" rx="2"/><path d="M7 17v3M12 17v3M17 17v3M7 4v3M12 4v3M17 4v3"/>'),
        label: 'Mémoire saturée', unit: '%', hint: ''
    },
    docker: {
        icon: svg('<rect x="3" y="10" width="4" height="4"/><rect x="8" y="10" width="4" height="4"/><rect x="13" y="10" width="4" height="4"/><rect x="8" y="5" width="4" height="4"/><path d="M2 16c3 3 12 3 16-1 2 0 4-1 4-3"/>'),
        label: 'Conteneur Docker arrêté', unit: null, hint: ''
    },
    ping: {
        icon: svg('<path d="M2 12h4l3 8 4-16 3 8h6"/>'),
        label: 'Service injoignable', unit: null, hint: 'Widgets Moniteur Ping'
    },
    kuma: {
        icon: svg('<path d="M12 2v4"/><circle cx="12" cy="14" r="8"/><path d="M12 10v4l3 2"/>'),
        label: 'Moniteur Kuma en échec', unit: null, hint: ''
    },
    statping: {
        icon: svg('<path d="M3 3v18h18"/><path d="m7 14 4-4 3 3 5-6"/>'),
        label: 'Service StatPing hors ligne', unit: null, hint: ''
    },
    domain: {
        icon: svg('<circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15 15 0 0 1 0 20 15 15 0 0 1 0-20Z"/>'),
        label: 'Domaine proche d\'expiration', unit: 'j', hint: 'Alerte à J-n avant expiration'
    },
    deadlines: {
        icon: svg('<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/><path d="M12 14v3"/>'),
        label: 'Échéance imminente', unit: 'j', hint: 'Alerte à J-n avant la date'
    },
    osm: {
        icon: svg('<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>'),
        label: 'Alerte Suite OSM', unit: null, hint: 'Outil OSM injoignable ou métrique critique'
    },
    kanban: {
        icon: svg('<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18M15 3v12"/>'),
        label: 'Échéance carte Kanban', unit: 'j', hint: 'Cartes Kanban approchant de leur échéance'
    }
};

let currentAlerts = [];
const notifiedKeys = new Set();   // pour ne pas re-notifier une alerte déjà vue

const alertSettings = () => (state.config.alerts ||= {
    enabled: true, rules: {}, notifyBanner: true, notifyBrowser: false, notifyWebhook: false, webhookUrl: ''
});

async function refreshAlerts() {
    if (alertSettings().enabled === false) { renderAlerts([]); return; }
    try {
        const data = await json('/api/alerts');
        renderAlerts(data.alerts || []);
    } catch { /* silencieux : une panne d'alertes ne doit pas polluer l'écran */ }
}

function renderAlerts(alerts) {
    currentAlerts = alerts;
    const s = alertSettings();
    const crit = alerts.filter(a => a.severity === 'crit');

    // Pastille de la cloche
    const badge = $('#alerts-count');
    badge.textContent = alerts.length;
    badge.classList.toggle('hidden', !alerts.length);
    badge.classList.toggle('crit', crit.length > 0);

    // Bannière
    const banner = $('#alert-banner');
    if (alerts.length && s.notifyBanner !== false) {
        const top = crit[0] || alerts[0];
        banner.className = `alert-banner ${top.severity}`;
        banner.innerHTML = `<span class="ab-icon sev-dot ${top.severity === 'crit' ? 'crit' : 'warn'}"></span>
            <span class="ab-text"><strong>${esc(top.title)}</strong>
                ${top.detail ? `<small>${esc(top.detail)}</small>` : ''}</span>
            ${alerts.length > 1 ? `<button class="ab-more" data-alerts-open>+${alerts.length - 1} autre(s)</button>` : ''}
            <button class="ab-close" data-alerts-dismiss aria-label="Masquer">✕</button>`;
    } else {
        banner.classList.add('hidden');
    }

    // Panneau détaillé
    $('#alerts-list').innerHTML = alerts.length
        ? alerts.map(a => `<div class="alert-item ${esc(a.severity)}">
              <span class="ai-icon">${RULE_META[a.rule]?.icon || ''}</span>
              <div class="ai-body">
                  <strong>${esc(a.title)}</strong>
                  ${a.detail ? `<small class="muted">${esc(a.detail)}</small>` : ''}
              </div>
              ${a.page ? `<small class="muted ai-page">${esc(a.page)}</small>` : ''}
          </div>`).join('')
        : '<div class="alerts-empty">Tout va bien.</div>';

    // Notifications navigateur : uniquement pour les alertes nouvelles
    if (s.notifyBrowser && 'Notification' in window && Notification.permission === 'granted') {
        alerts.filter(a => !notifiedKeys.has(a.key)).forEach(a => {
            new Notification(a.title, { body: a.detail || '', tag: a.key });
            notifiedKeys.add(a.key);
        });
    }
    // Une alerte résolue est oubliée : si elle revient, elle re-notifiera.
    const live = new Set(alerts.map(a => a.key));
    [...notifiedKeys].forEach(k => { if (!live.has(k)) notifiedKeys.delete(k); });
}

/* ---- Panneau ---- */
const alertsPanel = $('#alerts-panel');
const openAlerts = () => { alertsPanel.classList.remove('hidden'); refreshAlerts(); };

$('#alerts-btn').addEventListener('click', () => alertsPanel.classList.toggle('hidden'));
$('#alerts-close').addEventListener('click', () => alertsPanel.classList.add('hidden'));

$('#alert-banner').addEventListener('click', (e) => {
    if (e.target.closest('[data-alerts-dismiss]')) $('#alert-banner').classList.add('hidden');
    else if (e.target.closest('[data-alerts-open]')) openAlerts();
});

/* ---- Menu de configuration ---- */
function renderRulesGrid(rules) {
    $('#rules-grid').innerHTML = Object.entries(RULE_META).map(([key, meta]) => {
        const r = rules[key] || {};
        return `<div class="rule-row">
            <label class="switch-row">
                <input type="checkbox" data-rule="${key}" ${r.on ? 'checked' : ''}>
                ${meta.icon}
                <span><strong>${esc(meta.label)}</strong>
                    ${meta.hint ? `<small class="muted">${esc(meta.hint)}</small>` : ''}</span>
            </label>
            ${meta.unit ? `<div class="rule-threshold">
                <input type="number" data-threshold="${key}" value="${esc(r.threshold ?? '')}" min="1" max="99">
                <span class="muted">${meta.unit}</span>
            </div>` : '<div></div>'}
        </div>`;
    }).join('');
}

let clearWebhookRequested = false;

function readAlertSettings() {
    const rules = {};
    document.querySelectorAll('[data-rule]').forEach(cb => {
        rules[cb.dataset.rule] = { on: cb.checked };
    });
    document.querySelectorAll('[data-threshold]').forEach(inp => {
        const v = Number(inp.value);
        if (Number.isFinite(v) && v > 0) rules[inp.dataset.threshold].threshold = v;
    });

    const out = {
        enabled: $('#alerts-enabled').checked,
        rules,
        notifyBanner: $('#notify-banner').checked,
        notifyBrowser: $('#notify-browser').checked,
        notifyWebhook: $('#notify-webhook').checked,
        webhookUrl: $('#webhook-url').value.trim(),
        hasWebhook: !!alertSettings().hasWebhook
    };
    if (clearWebhookRequested && !out.webhookUrl) {
        out.clearWebhook = true;
        out.hasWebhook = false;
    }
    return out;
}

function fillAlertSettings() {
    const s = alertSettings();
    clearWebhookRequested = false;
    $('#alerts-enabled').checked = s.enabled !== false;
    $('#notify-banner').checked = s.notifyBanner !== false;
    $('#notify-browser').checked = !!s.notifyBrowser;
    $('#notify-webhook').checked = !!s.notifyWebhook;
    const whInput = $('#webhook-url');
    whInput.value = s.webhookUrl || '';
    whInput.placeholder = s.hasWebhook
        ? 'Webhook enregistré (laisser vide pour le conserver)'
        : 'https://discord.com/api/webhooks/...';
    $('#webhook-clear').classList.toggle('hidden', !s.hasWebhook);
    $('#webhook-row').classList.toggle('hidden', !s.notifyWebhook);
    $('#alerts-config').classList.toggle('off', s.enabled === false);

    // Le serveur est la source de vérité pour les valeurs par défaut des règles.
    json('/api/alerts')
        .then(d => renderRulesGrid(d.rules || {}))
        .catch(() => renderRulesGrid(s.rules || {}));
}

$('#alerts-enabled').addEventListener('change', (e) =>
    $('#alerts-config').classList.toggle('off', !e.target.checked));

$('#notify-webhook').addEventListener('change', (e) =>
    $('#webhook-row').classList.toggle('hidden', !e.target.checked));

$('#webhook-clear').addEventListener('click', () => {
    clearWebhookRequested = true;
    $('#webhook-url').value = '';
    $('#webhook-url').placeholder = 'https://discord.com/api/webhooks/...';
    $('#webhook-clear').classList.add('hidden');
    toast('Le webhook sera effacé à l\'enregistrement.');
});

// Les notifications navigateur exigent une autorisation explicite de l'utilisateur.
$('#notify-browser').addEventListener('change', async (e) => {
    if (!e.target.checked) return;
    if (!('Notification' in window)) {
        e.target.checked = false;
        return toast('Ce navigateur ne gère pas les notifications.', true);
    }
    if (Notification.permission === 'denied') {
        e.target.checked = false;
        return toast('Notifications bloquées : autorise-les dans les réglages du navigateur.', true);
    }
    if (Notification.permission !== 'granted') {
        const perm = await Notification.requestPermission();
        if (perm !== 'granted') { e.target.checked = false; toast('Autorisation refusée.', true); }
    }
});

$('#webhook-test').addEventListener('click', async () => {
    const url = $('#webhook-url').value.trim();
    if (!url && !alertSettings().hasWebhook) return toast('Renseigne d\'abord une URL de webhook.', true);

    const btn = $('#webhook-test');
    btn.disabled = true; btn.textContent = 'Envoi…';
    try {
        const res = await fetch('/api/alerts/test', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Échec');
        toast('Notification de test envoyée');
    } catch (err) {
        toast('Webhook : ' + err.message, true);
    } finally {
        btn.disabled = false; btn.textContent = 'Tester';
    }
});

/* Franchir le seuil mobile change complètement la mise en page : on redessine.
 * Débouncé, sinon un redimensionnement de fenêtre déclencherait des dizaines de rendus. */
let wasMobile = isMobile();
let resizeTimer = null;
window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
        if (isMobile() === wasMobile) return;
        wasMobile = isMobile();
        if (wasMobile && state.edit) $('#toggle-edit-mode').click();   // on sort de l'édition
        renderBlocks();
    }, 200);
});

// Vérification périodique (le serveur envoie les webhooks de son côté, même onglet fermé)
setInterval(() => { if (!document.hidden) refreshAlerts(); }, 60_000);


/* ==================================================================
 * COMPTES & RÔLES
 * L'interface s'adapte au rôle, mais c'est le SERVEUR qui décide :
 * masquer un bouton ne protège rien, il refuse aussi la requête.
 * ================================================================== */
const ROLE_LABEL = { admin: 'Administrateur', editor: 'Éditeur', viewer: 'Lecteur' };

async function loadMe() {
    try {
        state.me = await json('/api/me');
        if (state.me.csrf) window.__csrf = state.me.csrf;   // S3 : mémorisé pour l'enveloppe fetch
        showDefaultPasswordBanner(!!state.me.defaultPassword);   // S15
    } catch {
        state.me = { role: 'viewer', can: { editDashboard: false, manageUsers: false, seeSystem: false } };
    }
    applyRoleUI();
}

/* S15 : bandeau tant que le mot de passe livré n'a pas été changé. */
function showDefaultPasswordBanner(show) {
    let el = $('#default-pass-banner');
    if (!show) { el?.remove(); return; }
    if (el) return;
    el = document.createElement('div');
    el.id = 'default-pass-banner';
    el.className = 'default-pass-banner';
    el.innerHTML = 'Ce compte utilise le mot de passe par défaut. '
        + '<button type="button" data-action="open-account">Changez-le maintenant</button>';
    document.body.prepend(el);
    el.querySelector('button').addEventListener('click', () => {
        $('#open-settings-btn').click();   // ouvre la modale de réglages
        showPane('account');               // sur l'onglet Mon compte
    });
}

function applyRoleUI() {
    const me = state.me || {};
    const c = me.can || {};

    // Un lecteur ne peut pas modifier le dashboard partagé : le bouton disparaît.
    $('#toggle-edit-mode').classList.toggle('hidden', !c.editDashboard);

    // Les onglets réservés à l'admin.
    document.querySelectorAll('.admin-only').forEach(el =>
        el.classList.toggle('hidden', !c.manageUsers));

    // Les onglets qui modifient la config partagée sont hors de portée d'un lecteur.
    ['theme', 'widgets', 'alerts', 'general'].forEach(p => {
        const tab = $(`.snav[data-pane="${p}"]`);
        if (tab) tab.classList.toggle('hidden', !c.editDashboard);
    });
    $('#save-settings-btn').classList.toggle('hidden', !c.editDashboard);
    $('#import-btn').classList.toggle('hidden', !c.editDashboard);
    $('#backup-now-btn').classList.toggle('hidden', !c.editDashboard);
    $('#backups-section').classList.toggle('hidden', !c.editDashboard);

    $('#account-summary').textContent =
        `Connecté en tant que « ${me.username} » — ${ROLE_LABEL[me.role] || me.role}`
        + (c.seeSystem ? ' · accès aux widgets système' : ' · sans accès aux widgets système');
}

/* ---- Mon mot de passe ---- */
$('#pwd-submit').addEventListener('click', async () => {
    const current = $('#pwd-current').value;
    const next = $('#pwd-new').value;

    if (next.length < 8) return toast('Le nouveau mot de passe doit faire 8 caractères minimum.', true);
    if (next !== $('#pwd-confirm').value) return toast('Les deux mots de passe ne correspondent pas.', true);

    try {
        const res = await fetch('/api/me/password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ current, next })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Échec');

        ['#pwd-current', '#pwd-new', '#pwd-confirm'].forEach(s => { $(s).value = ''; });
        if (state.me) state.me.defaultPassword = false;
        showDefaultPasswordBanner(false);
        toast('Mot de passe changé');
    } catch (err) {
        toast(err.message, true);
    }
});

/* ---- Administration des comptes (+ corbeille & restauration) ---- */
async function loadUsers() {
    if (!state.me?.can?.manageUsers) return;
    try {
        const [{ users, me }, trashData] = await Promise.all([
            json('/api/users'),
            json('/api/users/trash').catch(() => ({ users: [] }))
        ]);
        renderUsers(users, me);
        renderUsersTrash(trashData.users || []);
    } catch (err) {
        $('#users-list').innerHTML = `<p class="text-red">${esc(err.message)}</p>`;
    }
}

function renderUsers(list, meId) {
    $('#users-list').innerHTML = list.map(u => {
        const self = u.id === meId;
        return `<div class="user-row ${u.disabled ? 'off' : ''}" data-uid="${esc(u.id)}">
            <div class="u-id">
                <strong>${esc(u.username)}</strong>
                ${self ? '<span class="badge ok">moi</span>' : ''}
                ${u.disabled ? '<span class="badge danger">désactivé</span>' : ''}
                <small class="muted">${u.lastLogin ? 'dernière connexion : ' + esc(fmtDate(u.lastLogin)) : 'jamais connecté'}</small>
            </div>

            <select data-act="role" ${self ? 'disabled title="On ne change pas son propre rôle"' : ''}>
                ${Object.entries(ROLE_LABEL).map(([v, l]) =>
                    `<option value="${v}" ${u.role === v ? 'selected' : ''}>${l}</option>`).join('')}
            </select>

            <label class="u-sys" title="Accès aux widgets Docker, SysInfo, SNMP, Disques">
                <input type="checkbox" data-act="system" ${u.canSeeSystem ? 'checked' : ''}>
                <span>Système</span>
            </label>

            <button class="btn secondary small" data-act="pwd">Mot de passe</button>
            <button class="btn secondary small" data-act="toggle" ${self ? 'disabled' : ''}>
                ${u.disabled ? 'Réactiver' : 'Désactiver'}
            </button>
            <button class="btn danger small" data-act="delete" ${self ? 'disabled' : ''}>Corbeille</button>
        </div>`;
    }).join('');
}

function renderUsersTrash(list) {
    const sec = $('#users-trash-section');
    sec.classList.toggle('hidden', !list.length);
    $('#users-trash-list').innerHTML = list.map(u => `
        <div class="user-row off" data-uid="${esc(u.id)}">
            <div class="u-id">
                <strong>${esc(u.username)}</strong>
                <span class="badge danger">corbeille</span>
                <small class="muted">${u.deletedAt ? 'supprimé le ' + esc(fmtDate(u.deletedAt)) : ''}</small>
            </div>
            <button type="button" class="btn secondary small" data-act="restore">Restaurer</button>
        </div>`).join('');
}

async function patchUser(id, changes) {
    const res = await fetch(`/api/users/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(changes)
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Échec');
    return data;
}

$('#users-list').addEventListener('change', async (e) => {
    const row = e.target.closest('.user-row');
    const act = e.target.dataset.act;
    if (!row || !act) return;

    try {
        if (act === 'role') await patchUser(row.dataset.uid, { role: e.target.value });
        else if (act === 'system') await patchUser(row.dataset.uid, { canSeeSystem: e.target.checked });
        dashboardUsersCache = null;
        toast('Modifié');
    } catch (err) {
        toast(err.message, true);
    }
    loadUsers();   // le serveur a pu refuser : on resynchronise sur son état
});

$('#users-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    const row = e.target.closest('.user-row');
    if (!btn || !row || btn.tagName !== 'BUTTON') return;

    const id = row.dataset.uid;
    const name = row.querySelector('strong').textContent;

    try {
        if (btn.dataset.act === 'pwd') {
            const pwd = await uiPrompt(`Nouveau mot de passe pour « ${name} »`, '', {
                type: 'password',
                placeholder: '8 caractères minimum',
                message: 'Toutes les sessions ouvertes de ce compte seront fermées.'
            });
            if (!pwd) return;
            await patchUser(id, { password: pwd });
            toast(`Mot de passe de ${name} changé — ses sessions ont été fermées.`);

        } else if (btn.dataset.act === 'toggle') {
            const disable = btn.textContent.trim() === 'Désactiver';
            await patchUser(id, { disabled: disable });
            dashboardUsersCache = null;
            toast(disable ? `${name} désactivé.` : `${name} réactivé.`);

        } else if (btn.dataset.act === 'delete') {
            if (!await uiConfirm(`Mettre le compte « ${name} » à la corbeille ? Ses sessions seront coupées et tu pourras le restaurer plus tard.`, { title: 'Mettre à la corbeille', okLabel: 'Mettre à la corbeille' })) return;
            const res = await fetch(`/api/users/${encodeURIComponent(id)}`, { method: 'DELETE' });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Échec');
            dashboardUsersCache = null;
            toast(`${name} placé dans la corbeille.`);
        }
    } catch (err) {
        toast(err.message, true);
    }
    loadUsers();
});

$('#users-trash-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act="restore"]');
    const row = e.target.closest('.user-row');
    if (!btn || !row) return;
    const id = row.dataset.uid;
    const name = row.querySelector('strong').textContent;
    try {
        const res = await fetch(`/api/users/${encodeURIComponent(id)}/restore`, { method: 'POST' });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Échec');
        dashboardUsersCache = null;
        toast(`Compte « ${name} » restauré.`);
    } catch (err) {
        toast(err.message, true);
    }
    loadUsers();
});

$('#nu-create').addEventListener('click', async () => {
    const username = $('#nu-username').value.trim();
    const password = $('#nu-password').value;

    try {
        const res = await fetch('/api/users', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password, role: $('#nu-role').value })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Échec');

        $('#nu-username').value = '';
        $('#nu-password').value = '';
        dashboardUsersCache = null;
        toast(`Compte « ${username} » créé`);
        loadUsers();
    } catch (err) {
        toast(err.message, true);
    }
});


/* ==================================================================
 * ÉDITION D'UN WIDGET EXISTANT
 * Avant : il fallait supprimer et recréer pour changer un titre ou une URL.
 * ================================================================== */
let editingBlockId = null;

// Types sans champ URL (disks autorise la saisie des points de montage).
const EDIT_NO_URL = new Set(['category', 'postit', 'sysinfo', 'customtable', 'docker',
    'todo', 'customlist', 'publicip', 'deadlines', 'bookmarks', 'toolmap']);

function openEditBlock(id) {
    const b = findBlock(id);
    if (!b) return;
    editingBlockId = id;

    $('#eb-icon').value = b.icon || '';
    $('#eb-title').value = b.title || '';
    $('#eb-desc').value = b.desc || '';
    const ebUrl = $('#eb-url');
    ebUrl.value = b.url || '';
    // Les widgets sans URL n'affichent pas le champ : le montrer sèmerait la confusion.
    ebUrl.style.display = EDIT_NO_URL.has(b.type) ? 'none' : 'block';

    // Champ jeton : uniquement pour les widgets de la suite OSM.
    const isSuite = (b.type || '').startsWith('osm-');
    ebUrl.placeholder = isSuite
        ? `URL de l'outil (défaut : ${osmDefaultUrl(b.tool)})`
        : ((SPEC[b.type] && SPEC[b.type].url) || 'URL ou paramètre');

    const tokenInput = $('#eb-token');
    tokenInput.style.display = isSuite ? 'block' : 'none';
    tokenInput.value = '';
    tokenInput.placeholder = b.hasToken
        ? 'Jeton enregistré (laisser vide pour le conserver)'
        : 'Jeton de lecture (widgets Suite OSM, optionnel)';
    $('#eb-token-clear').checked = false;
    $('#eb-token-clear-row').classList.toggle('hidden', !(isSuite && b.hasToken));

    $('#edit-block-modal').classList.remove('hidden');
    $('#eb-title').focus();
}

function closeEditBlock() {
    editingBlockId = null;
    $('#edit-block-modal').classList.add('hidden');
}

$('#eb-cancel').addEventListener('click', closeEditBlock);
$('#edit-block-modal').addEventListener('click', (e) => {
    if (e.target.id === 'edit-block-modal') closeEditBlock();   // clic hors de la carte
});

$('#eb-save').addEventListener('click', async () => {
    const b = findBlock(editingBlockId);
    if (!b) return closeEditBlock();

    const title = $('#eb-title').value.trim();
    if (!title) return toast('Le titre est obligatoire.', true);

    b.icon = $('#eb-icon').value.trim();
    b.title = title;
    b.desc = $('#eb-desc').value.trim();
    if (!EDIT_NO_URL.has(b.type)) {
        const url = $('#eb-url').value.trim();
        if (url !== b.url) {
            b.url = url;
            cache.clear();   // l'URL a changé : le cache de ce widget est périmé
        }
    }
    // Jeton des widgets suite OSM : envoyé uniquement s'il change, effacé si demandé.
    if ((b.type || '').startsWith('osm-')) {
        const token = $('#eb-token').value.trim();
        const clear = $('#eb-token-clear').checked;
        if (clear) {
            b.clearToken = true;
            delete b.token;
            b.hasToken = false;
            cache.clear();
        } else if (token) {
            b.token = token;
            b.hasToken = true;
            delete b.clearToken;
            cache.clear();
        }
    }
    const ok = await save(true);
    if (ok && (b.type || '').startsWith('osm-')) {
        delete b.token;
        delete b.clearToken;
    }
    closeEditBlock();
    refreshBlock(b.id);
    toast('Widget modifié');
});

/* ------------------------------------------------------------------ */
/* Horloges + rafraîchissement périodique                              */
/* ------------------------------------------------------------------ */
function tickClocks() {
    const now = new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    document.querySelectorAll('.clock-display').forEach(el => { el.textContent = now; });
}
setInterval(tickClocks, 1000);

// Les données se rafraîchissent seules ; le TTL décide s'il faut vraiment sortir sur le réseau.
setInterval(() => {
    if (document.hidden) return;             // rien ne tourne quand l'onglet est en arrière-plan
    currentPage()?.blocks.forEach(loadWidget);
}, 15_000);

/* ------------------------------------------------------------------ */
/* Page d'accueil prête & assistant de premier lancement               */
/* ------------------------------------------------------------------ */
const DEFAULT_PASSWORD = 'ChangeMoi123!';

/** Outils de la suite qui répondent (même sans jeton) : seuls ceux-là ont un
 *  widget d'indicateurs dans la page d'accueil prête, pour ne pas ouvrir une
 *  installation neuve sur cinq alertes « injoignable ». */
async function detectOsmTools() {
    const tools = Object.keys(OSM_PORTS);
    const res = await Promise.all(tools.map(t =>
        json(`/api/osm-summary?tool=${encodeURIComponent(t)}`).then(d => d && d.status !== 'down', () => false)));
    return tools.filter((t, i) => res[i]);
}

/** Widgets d'une page d'accueil prête à l'emploi (positions alignées sur la grille). */
function starterBlocks({ city = '', liveTools = [] } = {}) {
    const linkTools = liveTools.length ? liveTools : Object.keys(OSM_PORTS);
    const blocks = [
        { type: 'clock', title: 'Horloge', x: 40, y: 20, w: 260, h: 340, ...(city ? { url: city } : {}) },
        { type: 'postit', title: 'Notes', x: 320, y: 20, w: 520, h: 340,
          text: 'Bienvenue sur votre tableau de bord.\n\n'
              + '- Éditer (touche E) : déplacer, redimensionner, ajouter ou retirer des widgets\n'
              + '- Widgets > Suite OSM : indicateurs en direct de chaque outil\n'
              + '- Ctrl+K ou / : rechercher dans tout le tableau de bord\n'
              + '- Réglages (roue dentée) : thèmes, pages, comptes, sauvegardes\n'
              + '- Kiosque : plein écran pour un écran mural\n\n'
              + 'Ce post-it est le vôtre : effacez-le quand vous voulez.' },
        { type: 'category', title: 'Suite OSM', desc: 'Les outils de la suite', x: 860, y: 20, w: 300, h: 340,
          sections: [{ name: '', links: linkTools.map(t => ({ title: OSM_LABELS[t], url: osmDefaultUrl(t) })) }] }
    ];
    liveTools.forEach((t, i) => blocks.push({
        type: 'osm-' + t, tool: t, title: OSM_LABELS[t], x: 40 + i * 280, y: 380, w: 260, h: 240
    }));
    return blocks.map(b => ({ id: uid(), icon: '', desc: '', ...b }));
}

/** Une seule page de widgets, vide : rien à écraser. */
function isPristineConfig() {
    const pages = state.config.pages || [];
    return pages.length === 1 && (!pages[0].kind || pages[0].kind === 'canvas') && !pages[0].blocks.length;
}

/** Remplit la page courante (vide) avec la page d'accueil prête. */
async function applyStarterLayout(city = '') {
    const page = currentPage();
    if (!page || page.blocks.length || (page.kind && page.kind !== 'canvas')) return false;
    const liveTools = await detectOsmTools();
    if (page.blocks.length) return false;   // rempli entre-temps (double clic)
    page.blocks.push(...starterBlocks({ city, liveTools }));
    renderBlocks();
    await save(true);
    return true;
}

function setupError(msg) {
    const el = $('#setup-error');
    el.textContent = msg || '';
    el.classList.toggle('hidden', !msg);
}

function maybeOpenSetup() {
    const me = state.me || {};
    if (!me.defaultPassword || !me.can?.manageUsers) return;
    const pristine = isPristineConfig();
    $('#setup-start').classList.toggle('hidden', !pristine);
    $('#setup-city-row').classList.toggle('hidden', !pristine);
    const title = state.config.meta?.title || '';
    $('#setup-title').value = title;
    setupError('');
    $('#setup-modal').classList.remove('hidden');
    $('#setup-title').focus();
}

$('#setup-form').addEventListener('change', (e) => {
    if (e.target.name === 'setup-start') {
        $('#setup-city-row').classList.toggle('hidden', e.target.value !== 'starter');
    }
});

$('#setup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = $('#setup-title').value.trim();
    const pass = $('#setup-pass').value;
    if (pass.length < 8) return setupError('Le mot de passe doit faire au moins 8 caractères.');
    if (pass !== $('#setup-confirm').value) return setupError('Les deux mots de passe ne correspondent pas.');
    if (pass === DEFAULT_PASSWORD) return setupError('Choisissez un mot de passe différent de celui livré.');

    const btn = $('#setup-save');
    btn.disabled = true;
    try {
        const res = await fetch('/api/me/password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ current: DEFAULT_PASSWORD, next: pass })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Échec du changement de mot de passe');
        state.me.defaultPassword = false;
        showDefaultPasswordBanner(false);

        const starter = !$('#setup-start').classList.contains('hidden')
            && document.querySelector('input[name="setup-start"]:checked')?.value === 'starter';
        if (title) {
            state.config.meta.title = title;
            if (!state.config.meta.tabTitle) state.config.meta.tabTitle = title;
            applyTheme();
        }
        if (starter) await applyStarterLayout($('#setup-city').value.trim());
        else if (title) await save(true);

        $('#setup-modal').classList.add('hidden');
        ['#setup-pass', '#setup-confirm'].forEach(sel => { $(sel).value = ''; });
        toast('Configuration enregistrée. Bon tableau de bord !');
    } catch (err) {
        setupError(err.message);
    } finally {
        btn.disabled = false;
    }
});

/** Page de widgets vide : explique quoi faire au lieu d'un fond nu. */
function emptyPageHint() {
    const el = document.createElement('div');
    el.className = 'empty-page';
    if (!canEdit()) {
        el.innerHTML = '<h2>Cette page est vide</h2><p class="muted">Un éditeur n\'y a pas encore ajouté de widgets.</p>';
        return el;
    }
    el.innerHTML = `<h2>Cette page est vide</h2>
        <p class="muted">Ajoutez des widgets (liens, notes, supervision, flux, indicateurs de la suite OSM)
        ou partez d'une page d'accueil prête, modifiable ensuite.</p>
        <div class="empty-page-actions">
            <button type="button" class="btn primary" data-empty="add">Ajouter un widget</button>
            <button type="button" class="btn secondary" data-empty="starter">Utiliser la page d'accueil prête</button>
        </div>`;
    el.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-empty]');
        if (!btn) return;
        if (btn.dataset.empty === 'starter') {
            if (await applyStarterLayout()) toast('Page d\'accueil ajoutée. Bouton Éditer pour l\'ajuster.');
            return;
        }
        $('#open-settings-btn').click();
        showPane('widgets');
    });
    return el;
}

/* ------------------------------------------------------------------ */
/* Démarrage                                                           */
/* ------------------------------------------------------------------ */
async function init() {
    try {
        const cfg = await json('/api/config');
        state.config = cfg && typeof cfg === 'object' ? cfg : {};
    } catch (err) {
        toast('Config illisible, démarrage à vide : ' + err.message, true);
        state.config = {};
    }
    state.config.meta ||= {};
    state.config.theme ||= {};
    if (!Array.isArray(state.config.pages) || !state.config.pages.length) {
        state.config.pages = [{ id: 'page-default', name: 'Accueil', blocks: [] }];
    }
    state.config.pages.forEach(p => { if (!Array.isArray(p.blocks)) p.blocks = []; });
    state.pageId = state.config.pages[0].id;

    await loadMe();          // le rôle conditionne l'interface : on l'obtient d'abord
    applyTheme();
    renderTabs();
    renderBlocks();
    refreshAlerts();
    maybeOpenSetup();
}

init();
