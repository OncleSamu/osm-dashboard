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
    osmtool:     '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>'
};

/** Ports et libellés par défaut des outils de la suite (côté client). */
const OSM_PORTS  = { itam: 3002, incident: 3001, grc: 3004, risque: 3003, bdc: 3005 };
const OSM_LABELS = { itam: 'OSM-ITAM', incident: 'OSM-INCIDENT', grc: 'OSM-GRC', risque: 'OSM-RISQUE', bdc: 'OSM-BDC' };

/** Icônes propres à chaque outil de la suite (pour le widget OSM). */
const OSM_TOOL_ICONS = {
    itam:     '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
    incident: '<path d="M12 2 2 20h20L12 2Z"/><path d="M12 9v5M12 17h.01"/>',
    grc:      '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="M9 12l2 2 4-4"/>',
    risque:   '<circle cx="12" cy="12" r="9"/><path d="M12 8v4M12 15h.01"/>',
    bdc:      '<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2V5Z"/><path d="M19 3v18"/>'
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
    { cat: 'suite', type: 'osm-risque',   tool: 'risque',   name: 'OSM-RISQUE',   hint: 'Risques élevés, à traiter.', w: 320, h: 240 },
    { cat: 'suite', type: 'osm-bdc',      tool: 'bdc',      name: 'OSM-BDC',      hint: 'Articles, brouillons, documents.', w: 320, h: 240 },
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
/* Persistance (débouncée + erreurs remontées)                         */
/* ------------------------------------------------------------------ */
let saveTimer = null;

function save(immediate = false) {
    clearTimeout(saveTimer);
    if (immediate) return doSave();
    saveTimer = setTimeout(doSave, 400);
}

async function doSave() {
    try {
        const res = await fetch('/api/config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(state.config)
        });
        if (res.status === 401) { window.location.href = '/login.html'; return; }
        if (!res.ok) {
            const body = await res.json().catch(() => ({}));
            throw new Error(body.error || `HTTP ${res.status}`);
        }
    } catch (err) {
        toast('Sauvegarde échouée : ' + err.message, true);
    }
}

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
        if (b.url) params.set('url', b.url);
        if (b.token) params.set('token', b.token);
        // Lien vers l'outil : URL configurée, ou localhost:port par défaut.
        const link = b.url || `http://localhost:${OSM_PORTS[tool] || ''}`;

        let data;
        try {
            data = await getData(`osm:${tool}:${b.url || ''}`, 30000,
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

/* Les cinq widgets de la suite partagent le même renderer. Chaque bloc porte
 * son `tool` ; on le déduit du type (osm-itam -> itam) au cas où il manquerait. */
['itam', 'incident', 'grc', 'risque', 'bdc'].forEach(tool => {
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

    switch (t) {
        case 'postit':
            return `<textarea class="postit-area" placeholder="Notes..." data-action="postit" ${ed ? 'disabled' : ''}>${esc(b.text)}</textarea>`;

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
                    <label><input type="checkbox" ${task.done ? 'checked' : ''} data-action="toggle-todo" data-idx="${i}"><span>${esc(task.text)}</span></label>
                    <button class="delete-todo" data-action="del-todo" data-idx="${i}" aria-label="Supprimer">✕</button>
                </li>`).join('')}</ul>
                ${ed ? '' : `<div class="add-todo"><input type="text" placeholder="Tâche..." data-enter="add-todo" data-refocus><button data-action="add-todo">+</button></div>`}`;
        }

        case 'customlist': {
            const items = b.items || [];
            return `<ul class="custom-list">${items.map((it, i) => `
                <li><span>${esc(it)}</span>${ed ? '' : `<button class="btn danger small" data-action="del-item" data-idx="${i}">X</button>`}</li>`).join('')}</ul>
                ${ed ? '' : `<input type="text" placeholder="+ Élément" data-enter="add-item" data-refocus>`}`;
        }

        case 'customtable': {
            const cols = b.columns || [];
            return `<div class="custom-table">${cols.map((col, ci) => `
                <div class="table-col">
                    <div class="table-col-head">
                        <h4 contenteditable="${ed}" data-action="rename-col" data-col="${ci}">${esc(col.name)}</h4>
                        ${ed ? `<button class="btn danger small" data-action="del-col" data-col="${ci}">X</button>` : ''}
                    </div>
                    <div class="table-items">${(col.items || []).map((it, ii) => `
                        <div class="table-item"><span>${esc(it)}</span>${ed ? '' : `<button class="btn danger small" data-action="del-cell" data-col="${ci}" data-idx="${ii}">X</button>`}</div>`).join('')}
                    </div>
                    ${ed ? '' : `<input type="text" placeholder="+ Ligne" data-enter="add-cell" data-col="${ci}" data-refocus>`}
                </div>`).join('')}
                ${ed ? `<button class="btn secondary add-col-btn" data-action="add-col">+ Colonne</button>` : ''}
            </div>`;
        }

        case 'deadlines': {
            const events = b.events || [];
            const view = b.view === 'calendar' ? 'calendar' : 'list';

            const switcher = `<div class="view-switch">
                <button class="${view === 'list' ? 'on' : ''}" data-action="dl-view" data-view="list">Listeiste</button>
                <button class="${view === 'calendar' ? 'on' : ''}" data-action="dl-view" data-view="calendar">Calendrieralendrier</button>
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
                        ${ed ? '' : `<button class="delete-todo" data-action="del-event" data-idx="${ev.idx}" aria-label="Supprimer">✕</button>`}
                    </li>`).join('')}</ul>
                    ${ed ? '' : addDeadlineForm()}`;
            }
            return switcher + calendarHTML(b, ed);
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

        /* Cartographie d'outils : catégories -> fiches. Cliquer une catégorie
         * l'ouvre en dessous ; la recherche balaie tout l'annuaire. */
        case 'toolmap': {
            const cats = getToolCats(b);
            const key = String(b.id);
            const q = tmSearch.get(key) || '';
            const openId = tmOpen.get(key) || null;
            const total = cats.reduce((n, c) => n + c.tools.length, 0);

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
                        `<span class="tm-tag">${esc(t)}</span>`).join('')}</div>` : ''}
                    ${tool.cmd ? `<div class="tm-cmd"><code>${esc(tool.cmd)}</code>
                        <button data-action="tm-copy" data-cmd="${esc(tool.cmd)}" title="Copier">⧉</button></div>` : ''}
                </div>`;

            let html = '';

            // Recherche à partir de 5 fiches (avant, elle encombre plus qu'elle n'aide)
            if (total >= 5 || q) {
                html += `<input type="text" class="tm-search" placeholder="Chercher un outil, un tag… (${total})"
                                value="${esc(q)}" data-action="tm-search">`;
            }

            /* --- Mode recherche : résultats à plat, toutes catégories confondues --- */
            if (q) {
                const hits = searchTools(cats, q);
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
    const fullscreenKinds = ['kanban', 'calendar', 'whiteboard', 'wall', 'osmboard'];
    document.body.classList.toggle('page-fullscreen', fullscreenKinds.includes(page.kind));
    if (page.kind === 'kanban')     { renderKanban(page, container); return; }
    if (page.kind === 'calendar')   { renderCalendarPage(page, container); return; }
    if (page.kind === 'whiteboard') { renderWhiteboard(page, container); return; }
    if (page.kind === 'wall')       { renderWall(page, container); return; }
    if (page.kind === 'osmboard')   { renderOsmBoard(page, container); return; }

    const frag = document.createDocumentFragment();
    page.blocks.forEach(b => frag.appendChild(buildCard(b)));
    container.appendChild(frag); // un seul reflow au lieu d'un par carte

    page.blocks.forEach(loadWidget); // servi par le cache : zéro requête si les données sont fraîches
    tickClocks();
}

/* ==================================================================
 * PAGE KANBAN (plein écran)
 * ================================================================== */
function renderKanban(page, container) {
    const cols = getKanban(page);
    const ed = state.edit;

    const board = document.createElement('div');
    board.className = 'kanban';
    board.innerHTML = cols.map(col => `
        <div class="kanban-col" data-col="${esc(col.id)}">
            <div class="kanban-col-head">
                <span class="kanban-col-title" ${ed ? 'data-action="kb-rename-col"' : ''}>${esc(col.name)}</span>
                <span class="kanban-col-count">${col.cards.length}</span>
                ${ed ? `<button class="kanban-col-del" data-action="kb-del-col" title="Supprimer la colonne">✕</button>` : ''}
            </div>
            <div class="kanban-cards" data-col-drop="${esc(col.id)}">
                ${col.cards.map(card => kanbanCardHTML(card)).join('')}
            </div>
            <button class="kanban-add-card" data-action="kb-add-card" data-col="${esc(col.id)}">+ Carte</button>
        </div>`).join('')
        + (ed ? `<button class="kanban-add-col" data-action="kb-add-col">+ Colonne</button>` : '');

    container.appendChild(board);
    wireKanbanDnD(board, page);
}

function kanbanCardHTML(card) {
    const label = card.label
        ? `<span class="kanban-card-label" style="background:${esc(card.label)}"></span>` : '';
    return `<div class="kanban-card" draggable="true" data-card="${esc(card.id)}">
                ${label}
                <div class="kanban-card-text">${esc(card.text || '')}</div>
                <button class="kanban-card-del" data-action="kb-del-card" data-card="${esc(card.id)}" title="Supprimer">✕</button>
            </div>`;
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
function handleKanbanAction(trigger) {
    const page = currentPage();
    if (!page) return;
    const cols = getKanban(page);
    const { action } = trigger.dataset;

    switch (action) {
        case 'kb-add-col': {
            const name = prompt('Nom de la colonne :', 'Nouvelle colonne');
            if (!name) return;
            cols.push({ id: 'col-' + uid(), name: name.trim(), cards: [] });
            save(); renderBlocks();
            return;
        }
        case 'kb-rename-col': {
            const colEl = trigger.closest('[data-col]');
            const col = cols.find(c => c.id === colEl.dataset.col);
            if (!col) return;
            const name = prompt('Nom de la colonne :', col.name);
            if (name) { col.name = name.trim(); save(); renderBlocks(); }
            return;
        }
        case 'kb-del-col': {
            const colEl = trigger.closest('[data-col]');
            const col = cols.find(c => c.id === colEl.dataset.col);
            if (!col) return;
            if (col.cards.length && !confirm(`Supprimer « ${col.name} » et ses ${col.cards.length} carte(s) ?`)) return;
            page.columns = cols.filter(c => c.id !== col.id);
            save(); renderBlocks();
            return;
        }
        case 'kb-add-card': {
            const col = cols.find(c => c.id === trigger.dataset.col);
            if (!col) return;
            const text = prompt('Texte de la carte :');
            if (!text) return;
            col.cards.push({ id: 'card-' + uid(), text: text.trim(), label: '' });
            save(); renderBlocks();
            return;
        }
        case 'kb-del-card': {
            const found = findKanbanCard(cols, trigger.dataset.card);
            if (!found) return;
            cols[found.ci].cards.splice(found.idx, 1);
            save(); renderBlocks();
            return;
        }
    }
}

/* ==================================================================
 * PAGE CALENDRIER (plein écran)
 * Les événements sont stockés dans page.events : [{id, date(iso), title, color}]
 * ================================================================== */
function renderCalendarPage(page, container) {
    if (!Array.isArray(page.events)) page.events = [];
    const cur = calPageCursor.get(page.id) || (() => {
        const n = new Date(); return { year: n.getFullYear(), month: n.getMonth() };
    })();
    calPageCursor.set(page.id, cur);

    const m = monthMatrix(cur.year, cur.month);
    const today = isoDay(new Date());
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
        const evts = byDay.get(iso) || [];
        cells += `<button type="button" class="calp-cell ${iso === today ? 'today' : ''} ${iso === selected ? 'sel' : ''}"
                    data-action="calp-day" data-day="${iso}">
                    <span class="calp-num">${d}</span>
                    <span class="calp-events">${evts.slice(0, 3).map(ev =>
                        `<span class="calp-ev" style="${ev.color ? `background:${esc(ev.color)}` : ''}">${esc(ev.title)}</span>`).join('')}
                        ${evts.length > 3 ? `<span class="calp-more">+${evts.length - 3}</span>` : ''}</span>
                  </button>`;
    }

    const monthName = new Date(cur.year, cur.month, 1)
        .toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
    const dayEvents = selected ? (byDay.get(selected) || []) : [];

    const el = document.createElement('div');
    el.className = 'calpage';
    el.innerHTML = `
        <div class="calp-main">
            <div class="calp-head">
                <button type="button" data-action="calp-prev" aria-label="Mois précédent">‹</button>
                <strong>${esc(monthName)}</strong>
                <button type="button" data-action="calp-next" aria-label="Mois suivant">›</button>
                <button type="button" class="calp-today-btn" data-action="calp-today">Aujourd'hui</button>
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
                            <span class="calp-list-title">${esc(ev.title)}</span>
                            <button class="calp-del" data-action="calp-del" data-idx="${ev.idx}" title="Supprimer">✕</button>
                        </li>`).join('')}</ul>`
                     : '<p class="muted">Aucun événement ce jour.</p>'}
                   <div class="calp-add">
                       <input type="text" id="calp-new-title" placeholder="Nouvel événement" data-refocus>
                       <div class="calp-add-row">
                           <input type="color" id="calp-new-color" value="#3b82f6" title="Couleur">
                           <button class="btn primary small" data-action="calp-add">Ajouter</button>
                       </div>
                   </div>`
                : '<p class="muted calp-hint">Sélectionne un jour pour voir et ajouter des événements.</p>'}
        </aside>`;
    container.appendChild(el);
}

/* ==================================================================
 * PAGE TABLEAU BLANC (plein écran)
 * Notes libres positionnées en x/y, déplaçables, éditables.
 * page.notes : [{ id, x, y, text, color }]
 * ================================================================== */
function renderWhiteboard(page, container) {
    const notes = getWhiteboard(page);
    const ed = state.edit;

    const board = document.createElement('div');
    board.className = 'whiteboard';
    board.innerHTML = notes.map(n => `
        <div class="wb-note" data-note="${esc(n.id)}"
             style="left:${n.x}px; top:${n.y}px; ${n.color ? `background:${esc(n.color)}` : ''}">
            <div class="wb-note-bar" data-wb-drag>
                <button class="wb-color" data-action="wb-color" data-note="${esc(n.id)}" title="Couleur"></button>
                <button class="wb-del" data-action="wb-del" data-note="${esc(n.id)}" title="Supprimer">✕</button>
            </div>
            <textarea class="wb-text" data-action="wb-edit" data-note="${esc(n.id)}"
                      placeholder="Note..." ${ed ? 'disabled' : ''}>${esc(n.text || '')}</textarea>
        </div>`).join('')
        + `<button class="wb-add" data-action="wb-add">+ Note</button>`;

    container.appendChild(board);
    wireWhiteboardDrag(board, page);
}

/* Déplacement des notes à la souris (pointer events). */
function wireWhiteboardDrag(board, page) {
    let drag = null;

    board.addEventListener('pointerdown', (e) => {
        const bar = e.target.closest('[data-wb-drag]');
        if (!bar) return;
        const noteEl = bar.closest('.wb-note');
        const note = getWhiteboard(page).find(n => String(n.id) === noteEl.dataset.note);
        if (!note) return;
        drag = { note, noteEl, dx: e.clientX - note.x, dy: e.clientY - note.y };
        noteEl.classList.add('dragging');
        noteEl.setPointerCapture(e.pointerId);
    });

    board.addEventListener('pointermove', (e) => {
        if (!drag) return;
        const rect = board.getBoundingClientRect();
        const { x, y } = clampNote(e.clientX - drag.dx, e.clientY - drag.dy, rect.width, rect.height);
        drag.note.x = x; drag.note.y = y;
        drag.noteEl.style.left = x + 'px';
        drag.noteEl.style.top = y + 'px';
    });

    board.addEventListener('pointerup', () => {
        if (!drag) return;
        drag.noteEl.classList.remove('dragging');
        drag = null;
        save();   // position persistée en fin de déplacement seulement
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
        case 'calp-add': {
            const day = calPageSel.get(page.id);
            if (!day) return;
            const title = $('#calp-new-title').value.trim();
            if (!title) return toast('Donne un titre à l\'événement.', true);
            const color = $('#calp-new-color').value;
            page.events.push({ id: 'ev-' + uid(), date: day, title, color });
            save(); renderBlocks(); return;
        }
        case 'calp-del':
            page.events.splice(Number(trigger.dataset.idx), 1);
            save(); renderBlocks(); return;
    }
}

/* Actions du tableau blanc (ajout, suppression, couleur ; le déplacement est géré à part). */
function handleWhiteboardAction(trigger) {
    const page = currentPage();
    if (!page || page.kind !== 'whiteboard') return;
    const notes = getWhiteboard(page);
    const { action } = trigger.dataset;

    switch (action) {
        case 'wb-add':
            // Décalage léger pour ne pas empiler les nouvelles notes au même point.
            notes.push({ id: 'note-' + uid(), x: 40 + (notes.length % 6) * 24, y: 40 + (notes.length % 6) * 24, text: '', color: '' });
            save(); renderBlocks(); return;
        case 'wb-del': {
            const i = notes.findIndex(n => String(n.id) === trigger.dataset.note);
            if (i !== -1) { notes.splice(i, 1); save(); renderBlocks(); }
            return;
        }
        case 'wb-color': {
            const note = notes.find(n => String(n.id) === trigger.dataset.note);
            if (!note) return;
            // Cycle de teintes douces adaptées au thème sombre.
            const palette = ['', '#3b1f5e', '#1e3a5f', '#14432f', '#5c3a12', '#5c1f2e'];
            note.color = palette[(palette.indexOf(note.color) + 1) % palette.length];
            save(); renderBlocks(); return;
        }
    }
}

/* ==================================================================
 * PAGE MUR DE SUPERVISION (NOC)
 * Agrège les moniteurs de toutes les pages + les cibles propres au mur.
 * Réutilise les renderers de widgets existants (status, kuma, disks...).
 * ================================================================== */
const MONITOR_LABELS = {
    status: 'Ping', kuma: 'Uptime Kuma', statping: 'StatPing',
    snmp: 'SNMP', disks: 'Disques', docker: 'Docker', publicip: 'IP publique'
};

function renderWall(page, container) {
    const monitors = collectMonitors(state.config, page);
    const ed = state.edit;

    const el = document.createElement('div');
    el.className = 'wall';

    if (!monitors.length) {
        el.innerHTML = `<div class="wall-empty">
            <p>Aucun moniteur à afficher.</p>
            <p class="muted">Ce mur agrège automatiquement les widgets de supervision (Ping, Kuma, StatPing, SNMP, Disques, Docker, IP publique) de tes autres pages. Tu peux aussi en ajouter ci-dessous.</p>
            ${ed ? `<button class="btn primary small" data-action="wall-add">+ Ajouter un moniteur</button>` : ''}
        </div>`;
        container.appendChild(el);
        return;
    }

    el.innerHTML = `
        <div class="wall-grid">
            ${monitors.map((m, i) => `
                <div class="wall-tile" data-wall-idx="${i}">
                    <div class="wall-tile-head">
                        <span class="wall-tile-type">${esc(MONITOR_LABELS[m.type] || m.type)}</span>
                        ${m.source ? `<span class="wall-tile-src">${esc(m.source)}</span>`
                                   : `<span class="wall-tile-src own">mur</span>`}
                        ${ed && !m.source ? `<button class="wall-del" data-action="wall-del" data-key="${esc(m.key)}" title="Retirer">✕</button>` : ''}
                    </div>
                    <div class="wall-tile-title">${esc(m.title || m.url || MONITOR_LABELS[m.type] || m.type)}</div>
                    <div class="wall-tile-body" data-wall-slot="${i}"><span class="muted">Chargement…</span></div>
                </div>`).join('')}
        </div>
        ${ed ? `<button class="btn secondary small wall-add-btn" data-action="wall-add">+ Ajouter un moniteur</button>` : ''}`;

    container.appendChild(el);

    // Chaque tuile est rendue par le renderer du widget correspondant : on
    // réutilise la logique existante (et son cache) sans la dupliquer.
    monitors.forEach((m, i) => {
        const slot = el.querySelector(`[data-wall-slot="${i}"]`);
        const renderer = WIDGETS[m.type];
        if (!renderer) { slot.innerHTML = '<span class="muted">Type inconnu</span>'; return; }
        Promise.resolve(renderer({ id: 'wall-' + i, type: m.type, url: m.url, title: m.title }))
            .then(html => { slot.innerHTML = html; })
            .catch(() => { slot.innerHTML = '<span class="dot-sm down"></span> <span class="muted">Injoignable</span>'; });
    });
}

/* ==================================================================
 * PAGE TABLEAU DE BORD SUITE OSM
 * Les cinq outils OSM en grand, chacun avec ses métriques live.
 * Réutilise le renderer osmtool. Les URL/jetons sont ceux de la page.
 * ================================================================== */
function renderOsmBoard(page, container) {
    if (!page.tools || typeof page.tools !== 'object') page.tools = {};
    const tools = ['itam', 'incident', 'grc', 'risque', 'bdc'];

    const el = document.createElement('div');
    el.className = 'osmboard';
    el.innerHTML = `<div class="osmboard-grid">
        ${tools.map(t => `
            <div class="osmboard-card" data-osm-tool="${t}">
                <div class="osmboard-card-head">
                    <svg class="w-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${OSM_TOOL_ICONS[t]}</svg>
                    <strong>${esc(OSM_LABELS[t])}</strong>
                    ${state.edit ? `<button class="osmboard-cfg" data-action="osmb-config" data-tool="${t}" title="Configurer URL et jeton">Configurer</button>` : ''}
                </div>
                <div class="osmboard-card-body" data-osm-slot="${t}"><span class="muted">Chargement…</span></div>
            </div>`).join('')}
    </div>`;
    container.appendChild(el);

    tools.forEach(t => {
        const slot = el.querySelector(`[data-osm-slot="${t}"]`);
        const cfg = page.tools[t] || {};
        // On réutilise le renderer osmtool avec l'URL/jeton stockés dans la page.
        Promise.resolve(WIDGETS.osmtool({ id: 'osmb-' + t, tool: t, url: cfg.url, token: cfg.token }))
            .then(html => { slot.innerHTML = html; })
            .catch(() => { slot.innerHTML = '<span class="dot-sm down"></span> <span class="muted">Injoignable</span>'; });
    });
}

/* Actions du mur de supervision (ajout/retrait de cibles propres au mur). */
function handleWallAction(trigger) {
    const page = currentPage();
    if (!page || page.kind !== 'wall') return;
    if (!Array.isArray(page.monitors)) page.monitors = [];
    const { action } = trigger.dataset;

    if (action === 'wall-add') {
        const types = Object.entries(MONITOR_LABELS).map(([k, v]) => `${k} = ${v}`).join('\n');
        const type = prompt(`Type de moniteur ?\n\n${types}`, 'status');
        if (!type || !MONITOR_TYPES.has(type.trim())) {
            if (type !== null) toast('Type de moniteur inconnu.', true);
            return;
        }
        // Les types sans URL (docker, publicip) n'en demandent pas.
        let url = '';
        if (!['docker', 'publicip'].includes(type.trim())) {
            url = prompt('URL ou cible à surveiller :') || '';
            if (!url) return;
        }
        const title = prompt('Nom affiché (optionnel) :') || '';
        page.monitors.push({ type: type.trim(), url: url.trim(), title: title.trim() });
        save(); renderBlocks();
        return;
    }

    if (action === 'wall-del') {
        const key = trigger.dataset.key;   // "type|url"
        page.monitors = page.monitors.filter(m => `${m.type}|${m.url || ''}` !== key);
        save(); renderBlocks();
        return;
    }
}

/* Actions du tableau de bord Suite OSM (configurer l'URL/jeton d'un outil). */
function handleOsmBoardAction(trigger) {
    const page = currentPage();
    if (!page || page.kind !== 'osmboard') return;
    if (!page.tools || typeof page.tools !== 'object') page.tools = {};
    const { action } = trigger.dataset;

    if (action === 'osmb-config') {
        const t = trigger.dataset.tool;
        const cfg = page.tools[t] || {};
        const url = prompt(`URL de ${OSM_LABELS[t]} (défaut : http://localhost:${OSM_PORTS[t]}) :`, cfg.url || '');
        if (url === null) return;
        const token = prompt('Jeton de lecture (optionnel) :', cfg.token || '');
        if (token === null) return;
        page.tools[t] = { url: url.trim(), token: token.trim() };
        cache.clear();
        save(); renderBlocks();
        return;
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

$('#tabs-container').addEventListener('click', (e) => {
    const action = e.target.closest('[data-action]')?.dataset.action;
    const pageId = e.target.closest('[data-page]')?.dataset.page;

    if (action === 'add-page') {
        const name = prompt('Nom de la nouvelle page :', 'Nouvelle page');
        if (!name) return;
        // Type de page : widgets (défaut), kanban, calendrier ou tableau blanc.
        const choix = prompt(
            'Type de page ?\n\n'
            + '1 = Widgets (grille classique)\n'
            + '2 = Kanban (tableau plein écran)\n'
            + '3 = Calendrier\n'
            + '4 = Tableau blanc\n'
            + '5 = Mur de supervision\n'
            + '6 = Tableau de bord Suite OSM',
            '1');
        if (choix === null) return;
        const kind = { '2': 'kanban', '3': 'calendar', '4': 'whiteboard', '5': 'wall', '6': 'osmboard' }[choix.trim()] || 'canvas';
        const id = 'page-' + uid();
        state.config.pages.push({ id, name, kind, blocks: [] });
        state.pageId = id;
        save(); renderTabs(); renderBlocks();
        return;
    }
    if (!pageId) return;
    const page = state.config.pages.find(p => p.id === pageId);
    if (!page) return;

    if (action === 'rename-page') {
        const name = prompt('Nouveau nom :', page.name);
        if (name) { page.name = name; save(); renderTabs(); }
    } else if (action === 'delete-page') {
        if (state.config.pages.length === 1) return toast('Impossible de supprimer la dernière page.', true);
        if (!confirm(`Supprimer la page « ${page.name} » et ses ${page.blocks.length} bloc(s) ?`)) return;
        state.config.pages = state.config.pages.filter(p => p.id !== pageId);
        if (state.pageId === pageId) state.pageId = state.config.pages[0].id;
        save(); renderTabs(); renderBlocks();
    } else {
        state.pageId = pageId;
        renderTabs(); renderBlocks();
    }
});

/* ------------------------------------------------------------------ */
/* Mutations des blocs — déléguées, plus aucun onclick inline          */
/* ------------------------------------------------------------------ */
const canvas = $('#canvas-container');

/* Double-clic sur une carte Kanban : éditer son texte. */
canvas.addEventListener('dblclick', (e) => {
    const cardEl = e.target.closest('.kanban-card');
    if (!cardEl) return;
    const page = currentPage();
    if (!page || page.kind !== 'kanban') return;

    const found = findKanbanCard(getKanban(page), cardEl.dataset.card);
    if (!found) return;

    const text = prompt('Texte de la carte :', found.card.text || '');
    if (text === null) return;   // annulé
    found.card.text = text.trim();
    save(); renderBlocks();
});

canvas.addEventListener('click', (e) => {
    const trigger = e.target.closest('[data-action]');
    if (!trigger) return;

    // Les actions des pages pleine page vivent hors des .card : on les traite à part.
    const act = trigger.dataset.action;
    if (act.startsWith('kb-'))   { handleKanbanAction(trigger); return; }
    if (act.startsWith('calp-')) { handleCalendarAction(trigger); return; }
    if (act.startsWith('wb-'))   { handleWhiteboardAction(trigger); return; }
    if (act.startsWith('wall-')) { handleWallAction(trigger); return; }
    if (act.startsWith('osmb-')) { handleOsmBoardAction(trigger); return; }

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
            if (!confirm('Supprimer ce bloc ?')) return;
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
            b.tasks[i].done = !b.tasks[i].done;
            save(); refreshBlock(id);
            return;

        case 'del-todo':
            b.tasks.splice(i, 1); save(); refreshBlock(id); return;

        case 'add-todo': {
            const input = card.querySelector('[data-enter="add-todo"]');
            if (!input?.value.trim()) return;
            (b.tasks ||= []).push({ text: input.value.trim(), done: false });
            save(); refreshBlock(id, true);
            return;
        }

        case 'del-item':
            b.items.splice(i, 1); save(); refreshBlock(id); return;

        case 'del-cell':
            b.columns[ci].items.splice(i, 1); save(); refreshBlock(id); return;

        case 'add-col':
            (b.columns ||= []).push({ name: 'Nouvelle colonne', items: [] });
            save(); refreshBlock(id); return;

        case 'del-col':
            if (!confirm('Supprimer cette colonne ?')) return;
            b.columns.splice(ci, 1); save(); refreshBlock(id); return;

        case 'add-sub': {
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
            getSections(b)[ci].links.splice(i, 1);
            save(); refreshBlock(id);
            return;

        case 'cat-view':
            b.view = trigger.dataset.view;
            save(); refreshBlock(id);
            return;

        case 'cat-cols':
            b.cols = clampCols(clampCols(b.cols) + Number(trigger.dataset.delta));
            save(); refreshBlock(id);
            return;

        case 'cat-size': {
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
            getSections(b).push({ name: 'Nouvelle section', links: [] });
            save(); refreshBlock(id);
            return;

        case 'del-sec': {
            const secs = getSections(b);
            const sec = secs[Number(trigger.dataset.sec)];
            if (sec.links.length && !confirm(`Supprimer « ${sec.name} » et ses ${sec.links.length} lien(s) ?`)) return;
            secs.splice(Number(trigger.dataset.sec), 1);
            save(); refreshBlock(id);
            return;
        }


        case 'add-event': {
            const t = card.querySelector('[data-field="dl-title"]');
            const d = card.querySelector('[data-field="dl-date"]');
            if (!t.value.trim() || !d.value) return toast('Renseigne un intitulé et une date.', true);
            (b.events ||= []).push({ title: t.value.trim(), date: d.value });
            save(); refreshBlock(id, true);
            return;
        }

        case 'del-event':
            b.events.splice(i, 1); save(); refreshBlock(id); return;

        case 'dl-view':
            b.view = trigger.dataset.view;
            save(); refreshBlock(id);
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
            const t = card.querySelector('[data-field="bm-title"]');
            const u = card.querySelector('[data-field="bm-url"]');
            if (!t.value.trim() || !u.value.trim()) return;
            (b.links ||= []).push({ title: t.value.trim(), url: u.value.trim() });
            save(); refreshBlock(id);
            return;
        }

        case 'del-bookmark':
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

        case 'tm-add-cat': {
            const name = prompt('Nom de la catégorie (ex : Bases de données) :');
            if (!name) return;
            const icon = prompt('Icône de la catégorie (emoji optionnel) :') || '';
            const cats = getToolCats(b);
            const catId = 'cat-' + uid();
            cats.push({ id: catId, name: name.trim(), icon: icon.trim(), tools: [] });
            tmOpen.set(String(id), catId);   // on l'ouvre directement pour la remplir
            save(); refreshBlock(id);
            return;
        }

        case 'tm-del-cat': {
            const cats = getToolCats(b);
            const cat = cats[Number(trigger.dataset.ci)];
            if (!cat) return;
            if (!confirm(`Supprimer « ${cat.name} » et ses ${cat.tools.length} fiche(s) ?`)) return;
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

    // Note de tableau blanc : pas dans une .card, on la traite d'abord.
    if (el.dataset.action === 'wb-edit') {
        const page = currentPage();
        const note = page && getWhiteboard(page).find(n => String(n.id) === el.dataset.note);
        if (note) { note.text = el.value; save(); }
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
/* Recherche globale                                                   */
/* ------------------------------------------------------------------ */
const searchBox = $('#global-search');
const resultsBox = $('#search-results');

searchBox.addEventListener('input', () => {
    const q = searchBox.value.trim().toLowerCase();
    if (q.length < 2) { resultsBox.classList.add('hidden'); return; }

    const results = [];
    state.config.pages.forEach(page => {
        (page.blocks || []).forEach(b => {
            if (b.title?.toLowerCase().includes(q) || b.desc?.toLowerCase().includes(q)) {
                results.push({ name: b.title, url: b.url, page: page.name });
            }
            (b.children || []).forEach(c => {
                if (c.title?.toLowerCase().includes(q)) results.push({ name: `↳ ${c.title}`, url: c.url, page: page.name });
            });
        });
    });

    resultsBox.innerHTML = results.length
        ? results.slice(0, 20).map(r => `<a href="${esc(safeUrl(r.url))}" target="_blank" rel="noopener noreferrer" class="search-item">
              <strong>${esc(r.name)}</strong><span class="search-page">(${esc(r.page)})</span></a>`).join('')
        : '<div class="search-item">Aucun résultat</div>';
    resultsBox.classList.remove('hidden');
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
        ${g.icon} ${esc(g.name)}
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
    if (['kanban', 'calendar', 'whiteboard', 'wall', 'osmboard'].includes(page.kind)) {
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

/* Navigation de la modale : 5 onglets au lieu d'un mur de 3 écrans. */
const settingsNav = $('#settings-nav');
settingsNav.addEventListener('click', (e) => {
    const tab = e.target.closest('.snav');
    if (!tab) return;
    showPane(tab.dataset.pane);
});

function showPane(name) {
    if (name === 'users') loadUsers();
    settingsNav.querySelectorAll('.snav').forEach(t =>
        t.classList.toggle('active', t.dataset.pane === name));
    document.querySelectorAll('.pane').forEach(p =>
        p.classList.toggle('active', p.dataset.pane === name));
    $('.settings-body').scrollTop = 0;   // sinon on arrive au milieu de l'onglet suivant
}

$('#open-settings-btn').addEventListener('click', () => {
    showPane('general');
    const m = state.config.meta || {};
    $('#config-title').value = m.title || '';
    $('#config-desc').value = m.desc || '';
    $('#config-tab-title').value = m.tabTitle || '';
    $('#config-favicon').value = m.favicon || '';
    fillThemeControls(state.config.theme);
    markActiveSwatch();
    fillAlertSettings();
    $('#settings-modal').classList.remove('hidden');
});

$('#close-settings-btn').addEventListener('click', () => {
    applyTheme();   // annule la prévisualisation : retour au thème sauvegardé
    $('#settings-modal').classList.add('hidden');
});

$('#save-settings-btn').addEventListener('click', () => {
    state.config.meta = {
        title: $('#config-title').value,
        desc: $('#config-desc').value,
        tabTitle: $('#config-tab-title').value,
        favicon: $('#config-favicon').value
    };
    state.config.theme = readThemeControls();
    state.config.alerts = readAlertSettings();
    save(true);
    applyTheme();
    refreshAlerts();
    $('#settings-modal').classList.add('hidden');
});

/* --- Export / Import --- */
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
    try {
        const cfg = JSON.parse(await file.text());
        if (!cfg || !Array.isArray(cfg.pages)) throw new Error('Structure inattendue (pages manquant)');
        state.config = cfg;
        await doSave();               // le serveur valide ; on ne recharge que si l'écriture a réussi
        window.location.reload();
    } catch (err) {
        toast('Import impossible : ' + err.message, true);
    } finally {
        e.target.value = '';          // permet de réimporter le même fichier
    }
});

/* ------------------------------------------------------------------ */
/* Déplacer un bloc vers une autre page                                */
/* ------------------------------------------------------------------ */
let movePopover = null;

function closeMovePopover() {
    movePopover?.remove();
    movePopover = null;
}

function openMovePopover(anchorEl, blockId) {
    closeMovePopover();

    const targets = state.config.pages.filter(p => p.id !== state.pageId);
    if (!targets.length) return toast('Crée une autre page pour pouvoir y déplacer un bloc.', true);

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
/* Mode kiosque : plein écran, sans chrome ni contrôles d'édition      */
/* ------------------------------------------------------------------ */
function setKiosk(on) {
    state.kiosk = on;
    document.body.classList.toggle('kiosk-mode', on);

    if (on) {
        // Le mode édition n'a aucun sens en kiosque.
        if (state.edit) $('#toggle-edit-mode').click();
        document.documentElement.requestFullscreen?.().catch(() => { /* refusé : on reste en kiosque fenêtré */ });
    } else if (document.fullscreenElement) {
        document.exitFullscreen?.().catch(() => { });
    }
}

$('#kiosk-btn').addEventListener('click', () => setKiosk(true));
$('#kiosk-exit').addEventListener('click', () => setKiosk(false));

// Sortie du plein écran par le navigateur (Échap, F11) -> on quitte aussi le kiosque.
document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && state.kiosk) setKiosk(false);
});

document.addEventListener('keydown', (e) => {
    if (e.target.matches('input, textarea, [contenteditable="true"]')) return;

    if (e.key === 'Escape' && state.kiosk) setKiosk(false);
    else if (e.key === '/') { e.preventDefault(); $('#global-search').focus(); }
    else if (e.key.toLowerCase() === 'e' && !state.kiosk) $('#toggle-edit-mode').click();
    else if (e.key.toLowerCase() === 'k') setKiosk(!state.kiosk);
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

function readAlertSettings() {
    const rules = {};
    document.querySelectorAll('[data-rule]').forEach(cb => {
        rules[cb.dataset.rule] = { on: cb.checked };
    });
    document.querySelectorAll('[data-threshold]').forEach(inp => {
        const v = Number(inp.value);
        if (Number.isFinite(v) && v > 0) rules[inp.dataset.threshold].threshold = v;
    });

    return {
        enabled: $('#alerts-enabled').checked,
        rules,
        notifyBanner: $('#notify-banner').checked,
        notifyBrowser: $('#notify-browser').checked,
        notifyWebhook: $('#notify-webhook').checked,
        webhookUrl: $('#webhook-url').value.trim()
    };
}

function fillAlertSettings() {
    const s = alertSettings();
    $('#alerts-enabled').checked = s.enabled !== false;
    $('#notify-banner').checked = s.notifyBanner !== false;
    $('#notify-browser').checked = !!s.notifyBrowser;
    $('#notify-webhook').checked = !!s.notifyWebhook;
    $('#webhook-url').value = s.webhookUrl || '';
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
    if (!url) return toast('Renseigne d\'abord une URL de webhook.', true);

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
        toast('Mot de passe changé');
    } catch (err) {
        toast(err.message, true);
    }
});

/* ---- Administration des comptes ---- */
async function loadUsers() {
    if (!state.me?.can?.manageUsers) return;
    try {
        const { users, me } = await json('/api/users');
        renderUsers(users, me);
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
            <button class="btn danger small" data-act="delete" ${self ? 'disabled' : ''}>Supprimer</button>
        </div>`;
    }).join('');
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
            const pwd = prompt(`Nouveau mot de passe pour « ${name} » (8 caractères minimum) :`);
            if (!pwd) return;
            await patchUser(id, { password: pwd });
            toast(`Mot de passe de ${name} changé — ses sessions ont été fermées.`);

        } else if (btn.dataset.act === 'toggle') {
            const disable = btn.textContent.trim() === 'Désactiver';
            await patchUser(id, { disabled: disable });
            toast(disable ? `${name} désactivé.` : `${name} réactivé.`);

        } else if (btn.dataset.act === 'delete') {
            if (!confirm(`Supprimer définitivement le compte « ${name} » ?`)) return;
            const res = await fetch(`/api/users/${encodeURIComponent(id)}`, { method: 'DELETE' });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Échec');
            toast(`${name} supprimé.`);
        }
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

// Types sans champ URL (même liste que le formulaire de création).
const EDIT_NO_URL = new Set(['category', 'postit', 'sysinfo', 'customtable', 'docker',
    'todo', 'customlist', 'publicip', 'disks', 'deadlines', 'bookmarks', 'toolmap']);

function openEditBlock(id) {
    const b = findBlock(id);
    if (!b) return;
    editingBlockId = id;

    $('#eb-icon').value = b.icon || '';
    $('#eb-title').value = b.title || '';
    $('#eb-desc').value = b.desc || '';
    $('#eb-url').value = b.url || '';
    // Les widgets sans URL n'affichent pas le champ : le montrer sèmerait la confusion.
    $('#eb-url').style.display = EDIT_NO_URL.has(b.type) ? 'none' : 'block';

    // Champ jeton : uniquement pour les widgets de la suite OSM.
    const isSuite = (b.type || '').startsWith('osm-');
    const tokenInput = $('#eb-token');
    tokenInput.style.display = isSuite ? 'block' : 'none';
    tokenInput.value = b.token || '';
    if (isSuite) $('#eb-url').placeholder = `URL de l'outil (défaut : http://localhost:${OSM_PORTS[b.tool] || ''})`;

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

$('#eb-save').addEventListener('click', () => {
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
    // Jeton des widgets suite OSM.
    if ((b.type || '').startsWith('osm-')) {
        const token = $('#eb-token').value.trim();
        if (token !== (b.token || '')) {
            b.token = token;
            cache.clear();
        }
    }
    save();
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
}

init();
