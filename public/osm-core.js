/**
 * OSM-Dashboard — helpers purs.
 *
 * Chargé comme script classique dans le navigateur (les fonctions deviennent
 * globales et app.js les utilise), et requérable depuis Node pour les tests.
 * Aucune dépendance au DOM ici : c'est ce qui les rend testables.
 */

/** Échappe toute valeur destinée à être injectée dans du HTML. */
function esc(v) {
    return String(v ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** N'autorise que http(s) : neutralise javascript:, data:, vbscript:… */
function safeUrl(raw, base) {
    const s = String(raw ?? '').trim();
    if (!s) return '#';
    const origin = base || (typeof window !== 'undefined' ? window.location.origin : 'http://localhost');
    try {
        const u = new URL(s, origin);
        return (u.protocol === 'http:' || u.protocol === 'https:') ? u.href : '#';
    } catch {
        return '#';
    }
}

/* ---------- Widget Catégorie ---------- */

const CAT_COLS_MIN = 2, CAT_COLS_MAX = 8;

/**
 * Borne le nombre de colonnes.
 * Attention : `Number(n) || 4` était faux — il traitait 0 comme « absent » et
 * renvoyait 4 au lieu de borner à 2. On distingue explicitement les deux cas.
 */
function clampCols(n) {
    const v = Number(n);
    if (!Number.isFinite(v)) return 4;                    // absent ou illisible -> défaut
    return Math.min(CAT_COLS_MAX, Math.max(CAT_COLS_MIN, Math.round(v)));
}

/**
 * Sections d'une catégorie, avec migration transparente de l'ancien format.
 * Avant : { children: [{title,url}] }.  Maintenant : { sections: [{name, links}] }.
 * Les configs antérieures continuent de fonctionner sans conversion manuelle.
 */
function getSections(b) {
    if (!Array.isArray(b.sections)) {
        b.sections = [{
            name: '',
            links: (b.children || []).map(c => ({ title: c.title, url: c.url }))
        }];
        delete b.children;
    }
    b.sections.forEach(s => { if (!Array.isArray(s.links)) s.links = []; });
    return b.sections;
}

/** Tous les liens d'un bloc, à plat, avec leur position d'origine (section + index). */
function flatLinks(b) {
    const out = [];
    getSections(b).forEach((sec, sec_i) => {
        sec.links.forEach((l, li) => out.push(Object.assign({}, l, { sec: sec_i, li })));
    });
    return out;
}

function matchLink(l, q) {
    return l.title.toLowerCase().includes(q)
        || (l.desc || '').toLowerCase().includes(q)
        || l.url.toLowerCase().includes(q);
}

/** Vrai si le rectangle (x,y,w,h) chevauche une tuile autre que celle exclue. */
function cellsTaken(links, x, y, w, h, skip) {
    return links.some(l => {
        if (l === skip) return false;
        const lx = l.gx || 0, ly = l.gy || 0, lw = l.gw || 1, lh = l.gh || 1;
        return x < lx + lw && x + w > lx && y < ly + lh && y + h > ly;
    });
}

/**
 * Attribue une case libre aux liens qui n'en ont pas (nouveau lien, ou catégorie
 * créée avant la vue Libre). Ne réécrit jamais un placement existant.
 * @returns {boolean} true si au moins un lien a été placé (⇒ il faut sauvegarder)
 */
function layoutCanvas(b, cols) {
    const links = getSections(b).flatMap(s => s.links);
    const placed = links.filter(l => Number.isInteger(l.gx) && Number.isInteger(l.gy));
    let changed = false;

    links.filter(l => !Number.isInteger(l.gx) || !Number.isInteger(l.gy)).forEach(l => {
        const w = l.gw || 1, h = l.gh || 1;
        outer:
        for (let y = 0; y < 100; y++) {
            for (let x = 0; x + w <= cols; x++) {
                if (!cellsTaken(placed, x, y, w, h, l)) {
                    l.gx = x; l.gy = y;
                    placed.push(l);
                    changed = true;
                    break outer;
                }
            }
        }
    });
    return changed;
}

const SIZE_CYCLE = [[1, 1], [2, 1], [2, 2], [1, 2]];

/* ---------- Échéances ---------- */

/** Classe de sévérité d'une échéance (colore la bordure gauche). */
function deadlineClass(iso, now = Date.now()) {
    const days = Math.round((new Date(iso) - now) / 86400000);
    if (isNaN(days)) return '';
    if (days < 0) return 'past';
    if (days <= 7) return 'soon';
    if (days <= 30) return 'near';
    return '';
}

/* ---------- Widget Média : URL de partage -> URL d'embed ----------
 * L'ancienne version faisait un simple replace('watch?v=', 'embed/'), ce qui
 * collait les paramètres à l'ID : « embed/ABC&t=42 » — un ID invalide, d'où
 * l'« Erreur 153 » de YouTube. On extrait proprement l'ID et on reconstruit. */

/** ID d'une vidéo YouTube, quelle que soit la forme de l'URL (ou null). */
function youtubeId(url) {
    try {
        const u = new URL(url);
        const host = u.hostname.replace(/^www\./, '');

        if (host === 'youtu.be') return u.pathname.slice(1).split('/')[0] || null;
        if (host.endsWith('youtube.com') || host.endsWith('youtube-nocookie.com')) {
            if (u.pathname === '/watch') return u.searchParams.get('v');
            const m = u.pathname.match(/^\/(?:embed|shorts|live|v)\/([^/?#]+)/);
            if (m) return m[1];
        }
    } catch { /* URL invalide */ }
    return null;
}

/**
 * Transforme une URL de partage (YouTube, Spotify) en URL intégrable.
 * @returns {{src:string}|{error:string}} l'URL d'embed, ou un message clair.
 */
function mediaEmbed(rawUrl) {
    const raw = String(rawUrl || '').trim();
    if (!raw) return { error: 'Aucune URL fournie.' };

    let u;
    try { u = new URL(raw); } catch { return { error: 'URL invalide.' }; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
        return { error: 'Seuls les liens http(s) sont acceptés.' };
    }
    const host = u.hostname.replace(/^www\./, '');

    // --- YouTube ---
    if (host === 'youtu.be' || host.endsWith('youtube.com')) {
        const id = youtubeId(raw);
        if (!id) return { error: 'Lien YouTube non reconnu.' };
        // On préserve l'horodatage de départ s'il est présent (t / start).
        const t = u.searchParams.get('t') || u.searchParams.get('start');
        const start = t ? '?start=' + parseInt(t, 10) : '';
        return { src: `https://www.youtube-nocookie.com/embed/${id}${start}` };
    }

    // --- Spotify ---
    if (host.endsWith('spotify.com')) {
        if (u.pathname.startsWith('/embed/')) return { src: u.href };
        return { src: `https://open.spotify.com/embed${u.pathname}` };
    }

    // --- Vimeo ---
    if (host === 'vimeo.com' && /^\/\d+/.test(u.pathname)) {
        return { src: `https://player.vimeo.com/video/${u.pathname.slice(1).split('/')[0]}` };
    }
    if (host === 'player.vimeo.com') return { src: u.href };

    // Autre plateforme : on tente l'URL telle quelle (PeerTube, Dailymotion embed…).
    return { src: u.href };
}

/**
 * Normalise une URL de PDF vers un lien DIRECT et intégrable.
 *
 * Les gens collent souvent une page qui contient le PDF (Google Drive « /view »,
 * page de partage Dropbox) plutôt que le fichier lui-même : ces pages ne
 * s'affichent pas dans un lecteur PDF. On convertit les cas les plus courants.
 *
 * @returns {{src:string}|{error:string}}
 */
function pdfSource(rawUrl) {
    const raw = String(rawUrl || '').trim();
    if (!raw) return { error: 'Renseigne l\'URL directe d\'un PDF.' };

    let u;
    try { u = new URL(raw); } catch { return { error: 'URL invalide.' }; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
        return { error: 'Seuls les liens http(s) sont acceptés.' };
    }
    const host = u.hostname.replace(/^www\./, '');

    // Google Drive : .../file/d/ID/view  ->  aperçu intégrable
    if (host === 'drive.google.com') {
        const m = u.pathname.match(/\/file\/d\/([^/]+)/);
        if (m) return { src: `https://drive.google.com/file/d/${m[1]}/preview` };
    }

    // Dropbox : le lien de partage doit forcer le téléchargement direct
    if (host.endsWith('dropbox.com')) {
        u.searchParams.set('dl', '1');
        return { src: u.href };
    }

    return { src: u.href };
}

/* ---------- Widget Cartographie d'outils ----------
 * Un annuaire : des catégories, chacune contenant des fiches d'outils
 * (nom, description, tags, lien, commande). Rempli à la main. */

/** Structure garantie d'un bloc cartographie. */
function getToolCats(b) {
    if (!Array.isArray(b.categories)) b.categories = [];
    b.categories.forEach(c => {
        if (!Array.isArray(c.tools)) c.tools = [];
        c.tools.forEach(t => { if (!Array.isArray(t.tags)) t.tags = []; });
    });
    return b.categories;
}

/**
 * Recherche dans tout l'annuaire : nom, description, tags et nom de catégorie.
 * @returns {Array<{cat: string, tool: object, ci: number, ti: number}>}
 */
function searchTools(categories, query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return [];
    const out = [];

    categories.forEach((cat, ci) => {
        const catMatch = (cat.name || '').toLowerCase().includes(q);
        cat.tools.forEach((tool, ti) => {
            const hit = catMatch
                || (tool.name || '').toLowerCase().includes(q)
                || (tool.desc || '').toLowerCase().includes(q)
                || tool.tags.some(t => String(t).toLowerCase().includes(q));
            if (hit) out.push({ cat: cat.name, tool, ci, ti });
        });
    });
    return out;
}

/** "redis, cache, nosql" -> ['redis', 'cache', 'nosql'] (dédoublonné, 6 max). */
function parseTags(raw) {
    return [...new Set(String(raw || '').split(',').map(t => t.trim()).filter(Boolean))].slice(0, 6);
}

/* ---------- Page Kanban (Trello-like) ----------
 * Un tableau = des colonnes ordonnées, chaque colonne contient des cartes.
 * La logique de déplacement est pure (pas de DOM) pour être testable. */

/** Garantit la structure d'une page Kanban ; renvoie ses colonnes. */
function getKanban(page) {
    if (!Array.isArray(page.columns)) {
        // Tableau neuf : trois colonnes classiques.
        page.columns = [
            { id: 'col-todo',  name: 'À faire',   cards: [] },
            { id: 'col-doing', name: 'En cours',  cards: [] },
            { id: 'col-done',  name: 'Terminé',   cards: [] }
        ];
    }
    page.columns.forEach(c => { if (!Array.isArray(c.cards)) c.cards = []; });
    return page.columns;
}

/** Retrouve une carte par son id, dans toutes les colonnes. */
function findKanbanCard(columns, cardId) {
    for (let ci = 0; ci < columns.length; ci++) {
        const idx = columns[ci].cards.findIndex(c => String(c.id) === String(cardId));
        if (idx !== -1) return { ci, idx, card: columns[ci].cards[idx] };
    }
    return null;
}

/**
 * Déplace une carte vers une colonne cible, à une position donnée.
 * Mutation en place ; renvoie true si le déplacement a eu lieu.
 * @param {number} [toIndex] position dans la colonne cible (défaut : à la fin)
 */
function moveKanbanCard(columns, cardId, toColId, toIndex) {
    const found = findKanbanCard(columns, cardId);
    const target = columns.find(c => String(c.id) === String(toColId));
    if (!found || !target) return false;

    // Retirer de la source.
    const [card] = columns[found.ci].cards.splice(found.idx, 1);

    // Insérer dans la cible (position bornée ; défaut = fin).
    let pos = Number.isInteger(toIndex) ? toIndex : target.cards.length;
    // Si on déplace dans la même colonne après le point de retrait, l'index a glissé.
    if (columns[found.ci] === target && found.idx < pos) pos -= 1;
    pos = Math.max(0, Math.min(pos, target.cards.length));

    target.cards.splice(pos, 0, card);
    return true;
}

/* ---------- Calendrier (page pleine page + widget Échéances) ----------
 * Logique de grille pure : indépendante du DOM, donc testable. */

/** Nombre de jours dans un mois (0 = janvier). */
function daysInMonth(year, month) {
    return new Date(year, month + 1, 0).getDate();
}

/**
 * Matrice d'un mois pour un affichage en grille lundi→dimanche.
 * @returns {{ year, month, offset, days, weeks }}
 *   offset = cases vides avant le 1er ; days = nombre de jours ;
 *   weeks  = nombre de lignes nécessaires (5 ou 6).
 */
function monthMatrix(year, month) {
    const first = new Date(year, month, 1);
    const offset = (first.getDay() + 6) % 7;   // lundi = 0
    const days = daysInMonth(year, month);
    const weeks = Math.ceil((offset + days) / 7);
    return { year, month, offset, days, weeks };
}

/** Décale un couple (année, mois) de delta mois, en gérant le passage d'année. */
function shiftMonth(year, month, delta) {
    const d = new Date(year, month + delta, 1);
    return { year: d.getFullYear(), month: d.getMonth() };
}

/* ---------- Tableau blanc (page pleine page) ----------
 * Des notes libres positionnées en x/y. Logique pure de manipulation. */

/** Garantit la structure d'une page tableau blanc ; renvoie ses notes. */
function getWhiteboard(page) {
    if (!Array.isArray(page.notes)) page.notes = [];
    page.notes.forEach(n => {
        if (typeof n.x !== 'number') n.x = 40;
        if (typeof n.y !== 'number') n.y = 40;
    });
    return page.notes;
}

/** Borne la position d'une note dans les limites de la surface. */
function clampNote(x, y, W, H, noteW = 200, noteH = 120) {
    return {
        x: Math.max(0, Math.min(x, Math.max(0, W - noteW))),
        y: Math.max(0, Math.min(y, Math.max(0, H - noteH)))
    };
}

/* ---------- Mur de supervision (NOC) ----------
 * Agrège les widgets de supervision existants sur toutes les pages, plus des
 * cibles propres au mur. Logique pure (pas de DOM ni de réseau). */

/** Types de widgets considérés comme des « moniteurs » agrégeables. */
const MONITOR_TYPES = new Set(['status', 'kuma', 'statping', 'snmp', 'disks', 'docker', 'publicip']);

/**
 * Rassemble les moniteurs d'une configuration : ceux disséminés sur les pages
 * de widgets, plus les cibles propres à la page mur (page.monitors).
 * @param {object} config   la configuration complète (config.pages)
 * @param {object} wallPage la page mur elle-même (pour ses cibles propres)
 * @returns {Array<{type, url, title, source, key}>}
 */
function collectMonitors(config, wallPage) {
    const out = [];
    const seen = new Set();

    const push = (m, source) => {
        // Dédoublonnage sur type+url : un même service surveillé deux fois n'apparaît qu'une.
        const key = `${m.type}|${m.url || ''}`;
        if (seen.has(key)) return;
        seen.add(key);
        out.push({ type: m.type, url: m.url || '', title: m.title || '', source, key });
    };

    // 1. Moniteurs des pages de widgets (on ignore la page mur elle-même).
    (config.pages || []).forEach(page => {
        if (page === wallPage || page.kind) return;   // seules les pages canvas ont des blocks moniteurs
        (page.blocks || []).forEach(b => {
            if (MONITOR_TYPES.has(b.type)) push(b, page.name);
        });
    });

    // 2. Cibles propres au mur.
    if (wallPage && Array.isArray(wallPage.monitors)) {
        wallPage.monitors.forEach(m => { if (MONITOR_TYPES.has(m.type)) push(m, null); });
    }

    return out;
}

// Export Node (tests) — inerte dans le navigateur.
if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        esc, safeUrl, clampCols, getSections, flatLinks, matchLink,
        cellsTaken, layoutCanvas, deadlineClass, SIZE_CYCLE,
        CAT_COLS_MIN, CAT_COLS_MAX, youtubeId, mediaEmbed, pdfSource,
        getToolCats, searchTools, parseTags,
        getKanban, findKanbanCard, moveKanbanCard,
        daysInMonth, monthMatrix, shiftMonth, getWhiteboard, clampNote,
        MONITOR_TYPES, collectMonitors
    };
}
