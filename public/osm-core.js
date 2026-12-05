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
    page.columns.forEach(c => {
        if (!Array.isArray(c.cards)) c.cards = [];
        c.cards.forEach(ensureCardDetails);
    });
    return page.columns;
}

/**
 * Garantit les champs détaillés d'une carte (fiche Kanban) : description,
 * priorité, échéance, assigné, étiquettes, checklist, commentaires. Migration
 * à usage unique : l'ancienne pastille de couleur (card.label, un seul
 * hexadécimal) devient une étiquette sans nom dans card.labels — même
 * principe que la migration page.notes -> page.shapes du tableau blanc.
 * Mutation en place ; renvoie la carte pour un usage en chaîne.
 */
function ensureCardDetails(card) {
    if (typeof card.label === 'string' && !Array.isArray(card.labels)) {
        // Identifiant local à la migration : osm-core.js est chargé avant app.js
        // (et importé seul par les tests Node), donc pas d'accès à uid() ici.
        const lblId = 'lbl-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
        card.labels = card.label ? [{ id: lblId, name: '', color: card.label }] : [];
        delete card.label;
    }
    if (typeof card.description !== 'string') card.description = '';
    if (typeof card.priority !== 'string') card.priority = '';
    if (typeof card.dueDate !== 'string') card.dueDate = '';
    if (typeof card.assignee !== 'string') card.assignee = '';
    if (!Array.isArray(card.labels)) card.labels = [];
    if (!Array.isArray(card.checklist)) card.checklist = [];
    if (!Array.isArray(card.comments)) card.comments = [];
    return card;
}

/** Progression d'une checklist de carte : {done, total}. */
function checklistProgress(card) {
    const list = Array.isArray(card.checklist) ? card.checklist : [];
    return { done: list.filter(i => i.done).length, total: list.length };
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

/**
 * Trie une liste d'événements par heure (HH:MM) ; sans heure = journée
 * entière, affichés en premier. Tri stable (Array#sort natif, garanti stable
 * par la spécification ECMAScript).
 */
function sortByTime(events) {
    return [...events].sort((a, b) => (a.time || '').localeCompare(b.time || ''));
}

/* ---------- Tableau blanc (page pleine page) ----------
 * Formes libres (note, rectangle, ellipse, losange, texte, trait à main
 * levée) et connecteurs entre formes. Logique pure de manipulation :
 * indépendante du DOM/SVG, donc testable. */

const SHAPE_DEFAULT_SIZE = { note: { w: 200, h: 120 }, text: { w: 160, h: 40 } };
const SHAPE_DEFAULT_FALLBACK = { w: 160, h: 100 };

/**
 * Garantit la structure d'une page tableau blanc ; renvoie ses formes.
 * Migration à usage unique : les anciennes notes (page.notes, format
 * chantier précédent) deviennent des formes de type 'note', apparence et
 * position inchangées — page.notes est alors retiré.
 */
function getShapes(page) {
    if (!Array.isArray(page.shapes)) {
        page.shapes = [];
        if (Array.isArray(page.notes)) {
            page.notes.forEach(n => {
                page.shapes.push({
                    id: n.id, type: 'note',
                    x: typeof n.x === 'number' ? n.x : 40,
                    y: typeof n.y === 'number' ? n.y : 40,
                    w: SHAPE_DEFAULT_SIZE.note.w, h: SHAPE_DEFAULT_SIZE.note.h,
                    text: n.text || '', fill: n.color || '', stroke: '', strokeWidth: 0
                });
            });
        }
        delete page.notes;
    }
    page.shapes.forEach(s => {
        if (typeof s.x !== 'number') s.x = 40;
        if (typeof s.y !== 'number') s.y = 40;
        if (typeof s.w !== 'number') s.w = (SHAPE_DEFAULT_SIZE[s.type] || SHAPE_DEFAULT_FALLBACK).w;
        if (typeof s.h !== 'number') s.h = (SHAPE_DEFAULT_SIZE[s.type] || SHAPE_DEFAULT_FALLBACK).h;
    });
    return page.shapes;
}

/** Garantit la structure d'une page tableau blanc ; renvoie ses connecteurs. */
function getConnectors(page) {
    if (!Array.isArray(page.connectors)) page.connectors = [];
    return page.connectors;
}

/** Borne la position (coin haut-gauche) d'une forme dans les limites de la surface. */
function clampShapePos(x, y, w, h, W, H) {
    return {
        x: Math.max(0, Math.min(x, Math.max(0, W - w))),
        y: Math.max(0, Math.min(y, Math.max(0, H - h)))
    };
}

/**
 * Points SVG (attribut `points` d'un <polygon>) des formes non natives, une
 * fonction par type, calculée à partir de la seule boîte englobante
 * {x,y,w,h} — rect/ellipse restent des éléments SVG natifs, hors de cette
 * table. Chantier tableau blanc, formes supplémentaires (triangle, flèche
 * bloc, parallélogramme, étoile, hexagone) : mêmes hypothèses MVP que le
 * losange déjà en place (ancrage des connecteurs par boîte englobante, pas
 * de parité draw.io).
 */
const SHAPE_POINTS = {
    diamond(shape) {
        const { x, y, w, h } = shape;
        return `${x + w / 2},${y} ${x + w},${y + h / 2} ${x + w / 2},${y + h} ${x},${y + h / 2}`;
    },
    triangle(shape) {
        const { x, y, w, h } = shape;
        return `${x + w / 2},${y} ${x + w},${y + h} ${x},${y + h}`;
    },
    parallelogram(shape) {
        const { x, y, w, h } = shape;
        const o = w * 0.25;   // décalage du parallélisme
        return `${x + o},${y} ${x + w},${y} ${x + w - o},${y + h} ${x},${y + h}`;
    },
    hexagon(shape) {
        const { x, y, w, h } = shape;
        const o = w * 0.25;
        return `${x + o},${y} ${x + w - o},${y} ${x + w},${y + h / 2} `
             + `${x + w - o},${y + h} ${x + o},${y + h} ${x},${y + h / 2}`;
    },
    star(shape) {
        const cx = shape.x + shape.w / 2, cy = shape.y + shape.h / 2;
        const rx = shape.w / 2 || 1, ry = shape.h / 2 || 1;
        const pts = [];
        for (let i = 0; i < 10; i++) {
            const angle = -Math.PI / 2 + i * Math.PI / 5;
            const r = i % 2 === 0 ? 1 : 0.42;   // alterne rayon externe/interne
            pts.push(`${cx + Math.cos(angle) * rx * r},${cy + Math.sin(angle) * ry * r}`);
        }
        return pts.join(' ');
    },
    arrow(shape) {
        // Flèche bloc pointant vers la droite : hampe (60% de la largeur) + tête triangulaire.
        const { x, y, w, h } = shape;
        const headW = w * 0.4, shaftH = h * 0.4;
        const shaftTop = y + (h - shaftH) / 2, shaftBottom = shaftTop + shaftH;
        return [
            [x, shaftTop], [x + w - headW, shaftTop], [x + w - headW, y],
            [x + w, y + h / 2], [x + w - headW, y + h], [x + w - headW, shaftBottom], [x, shaftBottom]
        ].map(p => p.join(',')).join(' ');
    }
};

/**
 * Point d'ancrage d'un connecteur sur le bord d'une forme, dans la direction
 * d'un point cible (tx, ty). Ellipse : intersection paramétrique exacte.
 * Rectangle/losange/note/texte : intersection avec le rectangle englobant
 * (simplification assumée pour le losange — MVP, pas la parité draw.io).
 */
function shapeEdgePoint(shape, tx, ty) {
    const cx = shape.x + shape.w / 2, cy = shape.y + shape.h / 2;
    const dx = tx - cx, dy = ty - cy;
    if (dx === 0 && dy === 0) return { x: cx, y: cy };

    if (shape.type === 'ellipse') {
        const rx = shape.w / 2 || 1, ry = shape.h / 2 || 1;
        const angle = Math.atan2(dy / ry, dx / rx);
        return { x: cx + rx * Math.cos(angle), y: cy + ry * Math.sin(angle) };
    }

    const hw = shape.w / 2, hh = shape.h / 2;
    const scaleX = dx !== 0 ? hw / Math.abs(dx) : Infinity;
    const scaleY = dy !== 0 ? hh / Math.abs(dy) : Infinity;
    const scale = Math.min(scaleX, scaleY);
    return { x: cx + dx * scale, y: cy + dy * scale };
}

/** Extrémités d'un connecteur entre deux formes, chacune ancrée à son bord. */
function connectorPoints(fromShape, toShape) {
    const toCenter = { x: toShape.x + toShape.w / 2, y: toShape.y + toShape.h / 2 };
    const fromCenter = { x: fromShape.x + fromShape.w / 2, y: fromShape.y + fromShape.h / 2 };
    const p1 = shapeEdgePoint(fromShape, toCenter.x, toCenter.y);
    const p2 = shapeEdgePoint(toShape, fromCenter.x, fromCenter.y);
    return { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y };
}

/**
 * Nouvelle géométrie d'une forme redimensionnée depuis une poignée de coin
 * (nw/ne/sw/se), sans mutation — l'appelant applique le résultat.
 */
function resizeShape(shape, handle, dx, dy, minSize = 30) {
    let { x, y, w, h } = shape;
    if (handle.includes('e')) w = Math.max(minSize, w + dx);
    if (handle.includes('s')) h = Math.max(minSize, h + dy);
    if (handle.includes('w')) { const nw = Math.max(minSize, w - dx); x = x + (w - nw); w = nw; }
    if (handle.includes('n')) { const nh = Math.max(minSize, h - dy); y = y + (h - nh); h = nh; }
    return { x, y, w, h };
}

/** Boîte englobante d'un tracé à main levée (liste de points {x,y}). */
function pathBBox(points) {
    const xs = points.map(p => p.x), ys = points.map(p => p.y);
    const x = Math.min(...xs), y = Math.min(...ys);
    return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/* ---------- Cartographie : facettes multi-tags ---------- */

/** Liste triée des tags uniques présents dans tout l'annuaire d'un bloc. */
function collectAllTags(categories) {
    const counts = new Map();
    (categories || []).forEach(cat => {
        (cat.tools || []).forEach(tool => {
            (tool.tags || []).forEach(t => {
                const key = String(t || '').trim();
                if (!key) return;
                const low = key.toLowerCase();
                if (!counts.has(low)) counts.set(low, { tag: key, count: 0 });
                counts.get(low).count++;
            });
        });
    });
    return [...counts.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'fr'));
}

/**
 * Filtre l'annuaire par combinaison de tags (ET logique) et recherche textuelle optionnelle.
 * @param {Array} categories
 * @param {string} query
 * @param {string[]|Set<string>} activeTags
 * @returns {Array<{cat: string, tool: object, ci: number, ti: number}>}
 */
function filterToolsMultiTag(categories, query, activeTags) {
    const q = String(query || '').trim().toLowerCase();
    const tags = [...(activeTags || [])].map(t => String(t).trim().toLowerCase()).filter(Boolean);
    if (!q && !tags.length) return [];

    const out = [];
    (categories || []).forEach((cat, ci) => {
        const catMatch = q ? (cat.name || '').toLowerCase().includes(q) : false;
        (cat.tools || []).forEach((tool, ti) => {
            const toolTags = (tool.tags || []).map(t => String(t).toLowerCase());
            if (tags.length && !tags.every(req => toolTags.includes(req))) return;
            if (q) {
                const hit = catMatch
                    || (tool.name || '').toLowerCase().includes(q)
                    || (tool.desc || '').toLowerCase().includes(q)
                    || (tool.cmd || '').toLowerCase().includes(q)
                    || toolTags.some(t => t.includes(q));
                if (!hit) return;
            }
            out.push({ cat: cat.name, tool, ci, ti });
        });
    });
    return out;
}

/* ---------- Recherche globale unifiée ---------- */

/**
 * Cherche dans toutes les pages : blocs canvas, liens de catégories (sections),
 * signets, cartographie, cartes Kanban, événements calendrier et formes tableau blanc.
 */
function globalSearchIndex(pages, query, limit = 25) {
    const q = String(query || '').trim().toLowerCase();
    if (q.length < 2) return [];
    const out = [];
    const push = (item) => { if (out.length < limit) out.push(item); };

    (pages || []).forEach(page => {
        if (out.length >= limit) return;
        const pageId = page.id, pageName = page.name || '';

        if (pageName.toLowerCase().includes(q)) {
            push({ kind: 'page', title: pageName, sub: 'Page', url: '', pageId, pageName });
        }

        // Blocs canvas (liens, catégories migrées, signets, cartographie…)
        (page.blocks || []).forEach(b => {
            if (out.length >= limit) return;
            const bTitle = b.title || '';
            const bDesc = b.desc || '';
            const bUrl = b.url || '';
            const isExtLink = b.type === 'link' || (typeof b.type === 'string' && b.type.startsWith('osm-'));

            if (bTitle.toLowerCase().includes(q) || bDesc.toLowerCase().includes(q)
                || (isExtLink && bUrl.toLowerCase().includes(q))) {
                push({
                    kind: isExtLink && bUrl ? 'link' : 'block',
                    title: bTitle || bUrl || '(bloc)',
                    sub: bDesc || '',
                    url: isExtLink ? bUrl : '',
                    pageId, pageName, blockId: b.id
                });
            }

            if (b.type === 'category') {
                const secs = Array.isArray(b.sections) ? b.sections : (Array.isArray(b.children) ? [{ name: '', links: b.children }] : []);
                secs.forEach(sec => {
                    (sec.links || []).forEach(l => {
                        if (out.length >= limit) return;
                        if ((l.title || '').toLowerCase().includes(q)
                            || (l.desc || '').toLowerCase().includes(q)
                            || (l.url || '').toLowerCase().includes(q)) {
                            push({
                                kind: 'link',
                                title: l.title || l.url,
                                sub: bTitle ? `${bTitle}${sec.name ? ' / ' + sec.name : ''}` : (sec.name || ''),
                                url: l.url || '',
                                pageId, pageName, blockId: b.id
                            });
                        }
                    });
                });
            } else if (b.type === 'bookmarks') {
                (b.links || []).forEach(l => {
                    if (out.length >= limit) return;
                    if ((l.title || '').toLowerCase().includes(q) || (l.url || '').toLowerCase().includes(q)) {
                        push({ kind: 'link', title: l.title || l.url, sub: bTitle || 'Signets', url: l.url || '', pageId, pageName, blockId: b.id });
                    }
                });
            } else if (b.type === 'toolmap') {
                (b.categories || []).forEach(cat => {
                    (cat.tools || []).forEach(tool => {
                        if (out.length >= limit) return;
                        const hit = (tool.name || '').toLowerCase().includes(q)
                            || (tool.desc || '').toLowerCase().includes(q)
                            || (tool.cmd || '').toLowerCase().includes(q)
                            || (tool.tags || []).some(t => String(t).toLowerCase().includes(q));
                        if (hit) {
                            push({
                                kind: tool.url ? 'link' : 'block',
                                title: tool.name || '(outil)',
                                sub: `${bTitle || 'Cartographie'} · ${cat.name || ''}`.trim(),
                                url: tool.url || '',
                                pageId, pageName, blockId: b.id
                            });
                        }
                    });
                });
            }
        });

        // Page Kanban : cartes
        if (page.kind === 'kanban' && Array.isArray(page.columns)) {
            page.columns.forEach(col => {
                (col.cards || []).forEach(card => {
                    if (out.length >= limit) return;
                    const hit = (card.text || '').toLowerCase().includes(q)
                        || (card.description || '').toLowerCase().includes(q)
                        || (card.assignee || '').toLowerCase().includes(q)
                        || (card.labels || []).some(l => (l.name || '').toLowerCase().includes(q));
                    if (hit) {
                        push({
                            kind: 'kanban-card',
                            title: card.text || '(carte sans titre)',
                            sub: `Kanban · ${col.name || ''}${card.assignee ? ' · @' + card.assignee : ''}`,
                            url: '', pageId, pageName, cardId: card.id
                        });
                    }
                });
            });
        }

        // Page Calendrier : événements
        if (page.kind === 'calendar' && Array.isArray(page.events)) {
            page.events.forEach(ev => {
                if (out.length >= limit) return;
                const hit = (ev.title || '').toLowerCase().includes(q)
                    || (ev.location || '').toLowerCase().includes(q)
                    || (ev.address || '').toLowerCase().includes(q);
                if (hit) {
                    push({
                        kind: 'calendar-event',
                        title: ev.title || '(événement)',
                        sub: `${ev.date || ''}${ev.time ? ' ' + ev.time : ''}${ev.location ? ' · ' + ev.location : ''}`.trim(),
                        url: '', pageId, pageName, date: ev.date
                    });
                }
            });
        }

        // Page Tableau blanc : formes textuelles
        if (page.kind === 'whiteboard' && Array.isArray(page.shapes)) {
            page.shapes.forEach(s => {
                if (out.length >= limit) return;
                if (s.text && s.text.toLowerCase().includes(q)) {
                    push({
                        kind: 'whiteboard-shape',
                        title: s.text.split('\n')[0].slice(0, 60),
                        sub: 'Tableau blanc',
                        url: '', pageId, pageName, shapeId: s.id
                    });
                }
            });
        }
    });

    return out;
}

/* ---------- Tableau blanc : export SVG autonome ---------- */

/**
 * Construit un document SVG autonome (sans <foreignObject>) exportable en .svg
 * ou rasterisable en PNG sur un <canvas>.
 */
function exportWhiteboardSvg(page, opts = {}) {
    const shapes = Array.isArray(page?.shapes) ? page.shapes : [];
    const connectors = Array.isArray(page?.connectors) ? page.connectors : [];
    const bg = opts.bg || '#0f172a';
    const textColorDefault = opts.textColor || '#f8fafc';
    const fontStacks = {
        sans: 'Arial, Helvetica, sans-serif',
        serif: 'Georgia, "Times New Roman", serif',
        mono: '"Courier New", monospace'
    };

    let maxX = 800, maxY = 500;
    shapes.forEach(s => {
        maxX = Math.max(maxX, (s.x || 0) + (s.w || 160) + 40);
        maxY = Math.max(maxY, (s.y || 0) + (s.h || 100) + 40);
    });
    const W = Math.ceil(maxX), H = Math.ceil(maxY);

    const byId = new Map(shapes.map(s => [s.id, s]));
    const defs = connectors.map(c => {
        const col = esc(c.color || '#94a3b8');
        const id = esc(c.id);
        return `<marker id="arr-end-${id}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="${col}"/></marker>`;
    }).join('');

    const connSvg = connectors.map(c => {
        const a = byId.get(c.from), b = byId.get(c.to);
        if (!a || !b) return '';
        const p = connectorPoints(a, b);
        const col = esc(c.color || '#94a3b8');
        const w = c.width || 2;
        const dash = c.dash ? ' stroke-dasharray="6 4"' : '';
        const arrow = c.arrowStyle || 'end';
        const mEnd = (arrow === 'end' || arrow === 'both') ? ` marker-end="url(#arr-end-${esc(c.id)})"` : '';
        const mStart = arrow === 'both' ? ` marker-start="url(#arr-end-${esc(c.id)})"` : '';
        return `<line x1="${p.x1}" y1="${p.y1}" x2="${p.x2}" y2="${p.y2}" stroke="${col}" stroke-width="${w}"${dash}${mStart}${mEnd}/>`;
    }).join('');

    const shapesSvg = shapes.map(s => {
        const sw = s.strokeWidth ?? 2;
        const fill = esc(s.fill || (s.type === 'text' ? 'none' : s.type === 'note' ? '#fef08a' : '#1e293b'));
        const stroke = esc(s.stroke || (s.type === 'text' || s.type === 'note' ? 'none' : '#94a3b8'));
        let geom = '';
        if (s.type === 'ellipse') {
            geom = `<ellipse cx="${s.x + s.w / 2}" cy="${s.y + s.h / 2}" rx="${s.w / 2}" ry="${s.h / 2}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
        } else if (SHAPE_POINTS[s.type]) {
            geom = `<polygon points="${SHAPE_POINTS[s.type](s)}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
        } else if (s.type === 'path' && Array.isArray(s.points) && s.points.length) {
            const d = s.points.map((pt, i) => `${i ? 'L' : 'M'}${pt.x} ${pt.y}`).join(' ');
            geom = `<path d="${d}" fill="none" stroke="${esc(s.stroke || '#3b82f6')}" stroke-width="${sw || 2}" stroke-linecap="round" stroke-linejoin="round"/>`;
        } else if (s.type !== 'text') {
            geom = `<rect x="${s.x}" y="${s.y}" width="${s.w}" height="${s.h}" rx="${s.type === 'note' ? 6 : 8}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
        }

        let txt = '';
        if (s.type !== 'path' && s.text) {
            const halign = s.textAlign || ((s.type === 'note' || s.type === 'text') ? 'left' : 'center');
            const valign = s.textValign || ((s.type === 'note' || s.type === 'text') ? 'top' : 'middle');
            const anchor = halign === 'left' ? 'start' : halign === 'right' ? 'end' : 'middle';
            const tx = halign === 'left' ? s.x + 10 : halign === 'right' ? s.x + s.w - 10 : s.x + s.w / 2;
            const fs = s.fontSize || 14;
            const lh = Math.round(fs * 1.3);
            const lines = String(s.text).split('\n');
            const totalH = lines.length * lh;
            let startY = s.y + 10 + fs;
            if (valign === 'middle') startY = s.y + (s.h - totalH) / 2 + fs;
            else if (valign === 'bottom') startY = s.y + s.h - 10 - totalH + fs;
            const fCol = esc(s.fontColor || (s.type === 'note' ? '#1e293b' : textColorDefault));
            const fFam = esc(fontStacks[s.fontFamily] || 'system-ui, sans-serif');
            const fWeight = s.fontBold ? 'bold' : 'normal';
            txt = `<text x="${tx}" y="${startY}" text-anchor="${anchor}" fill="${fCol}" font-family="${fFam}" font-size="${fs}" font-weight="${fWeight}">`
                + lines.map((line, i) => `<tspan x="${tx}" dy="${i === 0 ? 0 : lh}">${esc(line)}</tspan>`).join('')
                + `</text>`;
        }
        return geom + txt;
    }).join('');

    return `<?xml version="1.0" encoding="UTF-8"?>\n`
        + `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`
        + `<defs>${defs}</defs>`
        + `<rect width="${W}" height="${H}" fill="${esc(bg)}"/>`
        + `<g>${connSvg}</g><g>${shapesSvg}</g>`
        + `</svg>`;
}

// Export Node (tests) — inerte dans le navigateur.
if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        esc, safeUrl, clampCols, getSections, flatLinks, matchLink,
        cellsTaken, layoutCanvas, deadlineClass, SIZE_CYCLE,
        CAT_COLS_MIN, CAT_COLS_MAX, youtubeId, mediaEmbed, pdfSource,
        getToolCats, searchTools, parseTags, collectAllTags, filterToolsMultiTag,
        getKanban, findKanbanCard, moveKanbanCard, ensureCardDetails, checklistProgress,
        daysInMonth, monthMatrix, shiftMonth, sortByTime,
        getShapes, getConnectors, clampShapePos, shapeEdgePoint, connectorPoints,
        resizeShape, pathBBox, SHAPE_POINTS,
        globalSearchIndex, exportWhiteboardSvg
    };
}
