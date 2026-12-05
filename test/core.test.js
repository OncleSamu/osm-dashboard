/**
 * Helpers partagés navigateur/serveur.
 * La migration des catégories est le point le plus sensible : une régression
 * ici ferait perdre des liens aux utilisateurs qui ont l'ancien format.
 */
const { test, describe } = require('node:test');
const assert = require('node:assert');
const {
    esc, safeUrl, clampCols, getSections, flatLinks, matchLink,
    cellsTaken, layoutCanvas, deadlineClass
} = require('../public/osm-core');

describe('esc — protection XSS', () => {
    test('échappe les caractères dangereux', () => {
        assert.equal(esc('<img src=x onerror=alert(1)>'),
            '&lt;img src=x onerror=alert(1)&gt;');
        assert.equal(esc(`"'&<>`), '&quot;&#39;&amp;&lt;&gt;');
    });
    test('null et undefined donnent une chaîne vide', () => {
        assert.equal(esc(null), '');
        assert.equal(esc(undefined), '');
    });
    test('échappe une fermeture de textarea (post-it)', () => {
        assert.ok(!esc('</textarea><script>x</script>').includes('<'));
    });
});

describe('safeUrl', () => {
    const base = 'http://localhost:3000';

    test('laisse passer http et https', () => {
        assert.equal(safeUrl('https://exemple.fr/a', base), 'https://exemple.fr/a');
    });
    test('neutralise javascript: et data:', () => {
        assert.equal(safeUrl('javascript:alert(1)', base), '#');
        assert.equal(safeUrl('data:text/html,<script>x</script>', base), '#');
        assert.equal(safeUrl('vbscript:x', base), '#');
    });
    test('neutralise les variantes camouflées', () => {
        assert.equal(safeUrl('JaVaScRiPt:alert(1)', base), '#');
        assert.equal(safeUrl('  javascript:alert(1)  ', base), '#');
    });
    test('valeur vide -> #', () => {
        assert.equal(safeUrl('', base), '#');
        assert.equal(safeUrl(null, base), '#');
    });
});

describe('getSections — migration de l\'ancien format', () => {
    test('convertit children en une section', () => {
        const b = { type: 'category', children: [{ title: 'NAS', url: 'https://nas.fr' }] };
        const secs = getSections(b);

        assert.equal(secs.length, 1);
        assert.equal(secs[0].links.length, 1);
        assert.equal(secs[0].links[0].title, 'NAS');
        assert.equal(b.children, undefined, 'children doit être supprimé après migration');
    });

    test('ne perd aucun lien', () => {
        const b = { children: Array.from({ length: 12 }, (_, i) => ({ title: `L${i}`, url: `https://x/${i}` })) };
        assert.equal(getSections(b)[0].links.length, 12);
    });

    test('catégorie vide -> une section vide, pas de crash', () => {
        assert.deepEqual(getSections({}), [{ name: '', links: [] }]);
    });

    test('ne retouche pas une config déjà migrée', () => {
        const b = { sections: [{ name: 'Prod', links: [{ title: 'A', url: 'https://a' }] }] };
        assert.equal(getSections(b)[0].name, 'Prod');
    });

    test('est idempotent (deux appels = même résultat)', () => {
        const b = { children: [{ title: 'A', url: 'https://a' }] };
        getSections(b);
        assert.equal(getSections(b)[0].links.length, 1, 'la 2e migration ne doit pas vider les liens');
    });

    test('répare une section sans tableau links', () => {
        const b = { sections: [{ name: 'X' }] };
        assert.deepEqual(getSections(b)[0].links, []);
    });
});

describe('flatLinks / matchLink', () => {
    const b = {
        sections: [
            { name: 'Prod', links: [{ title: 'NAS', url: 'https://nas.fr', desc: 'stockage' }] },
            { name: 'Test', links: [{ title: 'Git', url: 'https://git.fr' }] }
        ]
    };

    test('aplatit en conservant section et index', () => {
        const links = flatLinks(b);
        assert.equal(links.length, 2);
        assert.deepEqual([links[1].sec, links[1].li], [1, 0]);
    });

    test('cherche dans le titre, la description et l\'URL', () => {
        const [nas] = flatLinks(b);
        assert.ok(matchLink(nas, 'nas'));
        assert.ok(matchLink(nas, 'stockage'));
        assert.ok(matchLink(nas, 'nas.fr'));
        assert.ok(!matchLink(nas, 'introuvable'));
    });
});

describe('cellsTaken — collisions de la grille libre', () => {
    const tiles = [{ gx: 0, gy: 0, gw: 2, gh: 2 }];

    test('détecte un chevauchement', () => {
        assert.ok(cellsTaken(tiles, 1, 1, 1, 1));
        assert.ok(cellsTaken(tiles, 0, 0, 1, 1));
    });
    test('laisse passer une case adjacente libre', () => {
        assert.equal(cellsTaken(tiles, 2, 0, 1, 1), false);
        assert.equal(cellsTaken(tiles, 0, 2, 1, 1), false);
    });
    test('la tuile exclue ne se bloque pas elle-même', () => {
        assert.equal(cellsTaken(tiles, 0, 0, 2, 2, tiles[0]), false);
    });
});

describe('layoutCanvas — placement automatique', () => {
    test('place les liens sans coordonnées, de gauche à droite', () => {
        const b = { sections: [{ links: [{ title: 'A', url: 'x' }, { title: 'B', url: 'y' }] }] };
        assert.ok(layoutCanvas(b, 4), 'doit signaler un changement');

        const [a, bb] = b.sections[0].links;
        assert.deepEqual([a.gx, a.gy], [0, 0]);
        assert.deepEqual([bb.gx, bb.gy], [1, 0]);
    });

    test('ne réécrit jamais un placement existant', () => {
        const b = { sections: [{ links: [{ title: 'A', url: 'x', gx: 3, gy: 5 }] }] };
        assert.equal(layoutCanvas(b, 4), false, 'rien à placer -> aucun changement');
        assert.deepEqual([b.sections[0].links[0].gx, b.sections[0].links[0].gy], [3, 5]);
    });

    test('contourne les tuiles déjà posées', () => {
        const b = {
            sections: [{
                links: [
                    { title: 'Gros', url: 'x', gx: 0, gy: 0, gw: 2, gh: 2 },
                    { title: 'Neuf', url: 'y' }
                ]
            }]
        };
        layoutCanvas(b, 4);
        const neuf = b.sections[0].links[1];
        assert.deepEqual([neuf.gx, neuf.gy], [2, 0], 'doit se poser à droite du bloc 2x2');
    });

    test('passe à la ligne quand la rangée est pleine', () => {
        const b = { sections: [{ links: Array.from({ length: 3 }, (_, i) => ({ title: `L${i}`, url: 'x' })) }] };
        layoutCanvas(b, 2);
        assert.deepEqual(b.sections[0].links.map(l => [l.gx, l.gy]), [[0, 0], [1, 0], [0, 1]]);
    });
});

describe('clampCols', () => {
    test('borne entre 2 et 8', () => {
        assert.equal(clampCols(0), 2);
        assert.equal(clampCols(99), 8);
        assert.equal(clampCols(5), 5);
    });
    test('valeur absente -> 4 par défaut', () => {
        assert.equal(clampCols(undefined), 4);
        assert.equal(clampCols('abc'), 4);
    });
});

describe('deadlineClass', () => {
    const now = new Date('2026-01-01T00:00:00Z').getTime();
    const inDays = (n) => new Date(now + n * 86400000).toISOString();

    test('classe selon l\'urgence', () => {
        assert.equal(deadlineClass(inDays(-5), now), 'past');
        assert.equal(deadlineClass(inDays(3), now), 'soon');
        assert.equal(deadlineClass(inDays(20), now), 'near');
        assert.equal(deadlineClass(inDays(90), now), '');
    });
    test('date invalide -> chaîne vide, pas de NaN affiché', () => {
        assert.equal(deadlineClass('pas-une-date', now), '');
    });
});

/* ==================================================================
 * Widget Média : conversion des URL de partage en URL d'embed
 * Régression « Erreur 153 » : les paramètres collés à l'ID vidéo.
 * ================================================================== */
const { youtubeId, mediaEmbed } = require('../public/osm-core');

describe('youtubeId', () => {
    test('extrait l\'ID de toutes les formes d\'URL', () => {
        assert.equal(youtubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
        assert.equal(youtubeId('https://youtu.be/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
        assert.equal(youtubeId('https://www.youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
        assert.equal(youtubeId('https://youtube.com/embed/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
    });
    test('ignore les paramètres additionnels', () => {
        assert.equal(youtubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s&list=xyz'), 'dQw4w9WgXcQ');
        assert.equal(youtubeId('https://youtu.be/dQw4w9WgXcQ?si=abcd'), 'dQw4w9WgXcQ');
    });
    test('URL non-YouTube -> null', () => {
        assert.equal(youtubeId('https://vimeo.com/123'), null);
        assert.equal(youtubeId('pas une url'), null);
    });
});

describe('mediaEmbed', () => {
    test('ne colle jamais les paramètres à l\'ID (bug Erreur 153)', () => {
        // Le cœur de la régression : « embed/ABC&t=42 » cassait le lecteur.
        const r = mediaEmbed('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s');
        assert.equal(r.src, 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=42');
        assert.ok(!r.src.includes('&t='), 'aucun paramètre ne doit rester collé à l\'ID');
    });

    test('préserve l\'horodatage de départ', () => {
        assert.match(mediaEmbed('https://youtu.be/abc?t=90').src, /\?start=90$/);
    });

    test('retire le tracking ?si=', () => {
        const r = mediaEmbed('https://youtu.be/dQw4w9WgXcQ?si=abcd1234');
        assert.equal(r.src, 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
    });

    test('Spotify : ajoute /embed si absent, sinon laisse tel quel', () => {
        assert.equal(mediaEmbed('https://open.spotify.com/track/xyz').src,
            'https://open.spotify.com/embed/track/xyz');
        assert.equal(mediaEmbed('https://open.spotify.com/embed/playlist/xyz').src,
            'https://open.spotify.com/embed/playlist/xyz');
    });

    test('Vimeo : convertit vers le lecteur', () => {
        assert.equal(mediaEmbed('https://vimeo.com/123456').src,
            'https://player.vimeo.com/video/123456');
    });

    test('messages d\'erreur clairs', () => {
        assert.match(mediaEmbed('').error, /Aucune URL/);
        assert.match(mediaEmbed('pas une url').error, /invalide/);
        assert.match(mediaEmbed('ftp://x.com/f').error, /http/);
    });
});

describe('pdfSource', () => {
    const { pdfSource } = require('../public/osm-core');

    test('laisse passer un lien .pdf direct', () => {
        assert.equal(pdfSource('https://x.com/doc.pdf').src, 'https://x.com/doc.pdf');
    });
    test('convertit un partage Google Drive en aperçu intégrable', () => {
        // Cause fréquente du « PDF qui ne marche pas » : coller le lien /view.
        assert.equal(pdfSource('https://drive.google.com/file/d/1AbC/view?usp=sharing').src,
            'https://drive.google.com/file/d/1AbC/preview');
    });
    test('force le téléchargement direct sur Dropbox', () => {
        assert.match(pdfSource('https://www.dropbox.com/s/abc/f.pdf?dl=0').src, /dl=1/);
    });
    test('messages d\'erreur clairs', () => {
        assert.match(pdfSource('').error, /URL directe/);
        assert.match(pdfSource('pas une url').error, /invalide/);
        assert.match(pdfSource('ftp://x/f.pdf').error, /http/);
    });
});

/* ==================================================================
 * Widget Cartographie d'outils
 * ================================================================== */
const { getToolCats, searchTools, parseTags } = require('../public/osm-core');

describe('getToolCats', () => {
    test('garantit la structure sur un bloc neuf', () => {
        const b = { type: 'toolmap' };
        assert.deepEqual(getToolCats(b), []);
        assert.ok(Array.isArray(b.categories));
    });

    test('répare les catégories et outils incomplets', () => {
        const b = { categories: [{ id: 'c1', name: 'DB' }, { id: 'c2', name: 'CI', tools: [{ name: 'x' }] }] };
        const cats = getToolCats(b);
        assert.deepEqual(cats[0].tools, []);
        assert.deepEqual(cats[1].tools[0].tags, [], 'tags manquants -> tableau vide');
    });
});

describe('searchTools', () => {
    const cats = [
        {
            id: 'c1', name: 'Bases de données', tools: [
                { name: 'Redis', desc: 'Base in-memory ultra-rapide', tags: ['cache', 'nosql'], url: 'https://redis.io' },
                { name: 'PostgreSQL', desc: 'SGBD relationnel', tags: ['sql'], url: '' }
            ]
        },
        { id: 'c2', name: 'CI/CD', tools: [{ name: 'Jenkins', desc: 'Serveur d\'automatisation', tags: [] }] }
    ];

    test('cherche dans le nom', () => {
        const hits = searchTools(cats, 'redis');
        assert.equal(hits.length, 1);
        assert.equal(hits[0].tool.name, 'Redis');
        assert.equal(hits[0].cat, 'Bases de données', 'la catégorie d\'origine est rappelée');
    });

    test('cherche dans la description et les tags', () => {
        assert.equal(searchTools(cats, 'relationnel')[0].tool.name, 'PostgreSQL');
        assert.equal(searchTools(cats, 'nosql')[0].tool.name, 'Redis');
    });

    test('le nom de la catégorie matche tous ses outils', () => {
        assert.equal(searchTools(cats, 'bases de données').length, 2);
    });

    test('insensible à la casse, et vide -> aucun résultat', () => {
        assert.equal(searchTools(cats, 'JENKINS').length, 1);
        assert.deepEqual(searchTools(cats, ''), []);
        assert.deepEqual(searchTools(cats, '   '), []);
    });

    test('conserve les indices (ci, ti) pour l\'édition depuis les résultats', () => {
        const [hit] = searchTools(cats, 'postgres');
        assert.deepEqual([hit.ci, hit.ti], [0, 1]);
    });
});

describe('parseTags', () => {
    test('découpe, nettoie et dédoublonne', () => {
        assert.deepEqual(parseTags(' cache, nosql , cache, '), ['cache', 'nosql']);
    });
    test('plafonne à 6 tags', () => {
        assert.equal(parseTags('a,b,c,d,e,f,g,h').length, 6);
    });
    test('entrée vide -> tableau vide', () => {
        assert.deepEqual(parseTags(''), []);
        assert.deepEqual(parseTags(null), []);
    });
});

/* ==================================================================
 * Page Kanban : structure et déplacements de cartes
 * ================================================================== */
const { getKanban, findKanbanCard, moveKanbanCard, ensureCardDetails, checklistProgress } = require('../public/osm-core');

describe('getKanban', () => {
    test('crée trois colonnes par défaut sur une page neuve', () => {
        const page = { id: 'p1', name: 'Board' };
        const cols = getKanban(page);
        assert.equal(cols.length, 3);
        assert.deepEqual(cols.map(c => c.name), ['À faire', 'En cours', 'Terminé']);
    });
    test('répare des colonnes sans tableau de cartes', () => {
        const page = { columns: [{ id: 'c1', name: 'X' }] };
        assert.deepEqual(getKanban(page)[0].cards, []);
    });
});

describe('moveKanbanCard', () => {
    const fresh = () => [
        { id: 'a', name: 'A', cards: [{ id: 'c1', text: 'un' }, { id: 'c2', text: 'deux' }] },
        { id: 'b', name: 'B', cards: [{ id: 'c3', text: 'trois' }] }
    ];

    test('déplace une carte vers une autre colonne (à la fin par défaut)', () => {
        const cols = fresh();
        assert.equal(moveKanbanCard(cols, 'c1', 'b'), true);
        assert.deepEqual(cols[0].cards.map(c => c.id), ['c2']);
        assert.deepEqual(cols[1].cards.map(c => c.id), ['c3', 'c1']);
    });

    test('déplace à une position précise', () => {
        const cols = fresh();
        moveKanbanCard(cols, 'c1', 'b', 0);
        assert.deepEqual(cols[1].cards.map(c => c.id), ['c1', 'c3']);
    });

    test('réordonne à l\'intérieur de la même colonne', () => {
        const cols = fresh();
        moveKanbanCard(cols, 'c1', 'a', 2);   // c1 vers la fin de sa propre colonne
        assert.deepEqual(cols[0].cards.map(c => c.id), ['c2', 'c1']);
    });

    test('carte ou colonne inconnue -> false, rien ne bouge', () => {
        const cols = fresh();
        assert.equal(moveKanbanCard(cols, 'xxx', 'b'), false);
        assert.equal(moveKanbanCard(cols, 'c1', 'zzz'), false);
        assert.deepEqual(cols[0].cards.map(c => c.id), ['c1', 'c2']);
    });

    test('findKanbanCard localise la carte', () => {
        const cols = fresh();
        const f = findKanbanCard(cols, 'c3');
        assert.equal(f.ci, 1); assert.equal(f.idx, 0);
        assert.equal(findKanbanCard(cols, 'nope'), null);
    });
});

describe('ensureCardDetails — fiche de carte', () => {
    test('migre l\'ancienne pastille de couleur en étiquette sans nom', () => {
        const card = { id: 'c1', text: 'un', label: '#f97316' };
        ensureCardDetails(card);
        assert.equal(card.label, undefined);
        assert.equal(card.labels.length, 1);
        assert.equal(card.labels[0].color, '#f97316');
        assert.equal(card.labels[0].name, '');
        assert.ok(card.labels[0].id);
    });

    test('ancienne pastille vide -> aucune étiquette, pas de tableau fantôme', () => {
        const card = { id: 'c1', text: 'un', label: '' };
        ensureCardDetails(card);
        assert.deepEqual(card.labels, []);
    });

    test('carte déjà migrée (labels présent) : label résiduel ignoré, pas re-migré', () => {
        const card = { id: 'c1', text: 'un', label: '#000', labels: [{ id: 'x', name: 'Urgent', color: '#ef4444' }] };
        ensureCardDetails(card);
        assert.equal(card.labels.length, 1);
        assert.equal(card.labels[0].name, 'Urgent');
    });

    test('carte neuve : tous les champs par défaut, rien ne plante', () => {
        const card = { id: 'c1', text: 'un' };
        ensureCardDetails(card);
        assert.equal(card.description, '');
        assert.equal(card.priority, '');
        assert.equal(card.dueDate, '');
        assert.equal(card.assignee, '');
        assert.deepEqual(card.labels, []);
        assert.deepEqual(card.checklist, []);
        assert.deepEqual(card.comments, []);
    });

    test('valeurs déjà présentes : conservées telles quelles', () => {
        const card = { id: 'c1', text: 'un', priority: 'haute', description: 'Détail' };
        ensureCardDetails(card);
        assert.equal(card.priority, 'haute');
        assert.equal(card.description, 'Détail');
    });

    test('getKanban appelle la migration sur chaque carte de chaque colonne', () => {
        const page = { columns: [{ id: 'a', name: 'A', cards: [{ id: 'c1', text: 'un', label: '#22c55e' }] }] };
        const cols = getKanban(page);
        assert.deepEqual(cols[0].cards[0].labels.map(l => l.color), ['#22c55e']);
    });
});

describe('checklistProgress', () => {
    test('compte les éléments cochés sur le total', () => {
        const card = { checklist: [{ done: true }, { done: false }, { done: true }] };
        assert.deepEqual(checklistProgress(card), { done: 2, total: 3 });
    });
    test('pas de checklist -> 0/0', () => {
        assert.deepEqual(checklistProgress({}), { done: 0, total: 0 });
    });
});

/* ==================================================================
 * Calendrier (grille de mois) et Tableau blanc
 * ================================================================== */
const { daysInMonth, monthMatrix, shiftMonth, sortByTime } = require('../public/osm-core');

describe('monthMatrix', () => {
    test('janvier 2024 commence un lundi (offset 0)', () => {
        const m = monthMatrix(2024, 0);
        assert.equal(m.offset, 0);
        assert.equal(m.days, 31);
    });
    test('février 2024 (bissextile) a 29 jours', () => {
        assert.equal(monthMatrix(2024, 1).days, 29);
    });
    test('février 2025 a 28 jours', () => {
        assert.equal(daysInMonth(2025, 1), 28);
    });
    test('calcule le bon offset lundi-dimanche', () => {
        // 1er septembre 2024 = dimanche -> offset 6 (lundi=0)
        assert.equal(monthMatrix(2024, 8).offset, 6);
    });
    test('nombre de semaines cohérent', () => {
        const m = monthMatrix(2024, 8); // septembre 2024, offset 6, 30 jours
        assert.equal(m.weeks, Math.ceil((6 + 30) / 7));
    });
});

describe('shiftMonth', () => {
    test('avance en changeant d\'année', () => {
        assert.deepEqual(shiftMonth(2024, 11, 1), { year: 2025, month: 0 });
    });
    test('recule en changeant d\'année', () => {
        assert.deepEqual(shiftMonth(2024, 0, -1), { year: 2023, month: 11 });
    });
    test('saut de plusieurs mois', () => {
        assert.deepEqual(shiftMonth(2024, 5, 12), { year: 2025, month: 5 });
    });
});

describe('sortByTime', () => {
    test('trie par heure croissante', () => {
        const events = [{ title: 'C', time: '14:00' }, { title: 'A', time: '09:00' }, { title: 'B', time: '10:30' }];
        assert.deepEqual(sortByTime(events).map(e => e.title), ['A', 'B', 'C']);
    });
    test('les événements sans heure passent en premier', () => {
        const events = [{ title: 'avec heure', time: '09:00' }, { title: 'journée entière' }];
        assert.deepEqual(sortByTime(events).map(e => e.title), ['journée entière', 'avec heure']);
    });
    test('ne mute pas le tableau d\'origine', () => {
        const events = [{ title: 'B', time: '10:00' }, { title: 'A', time: '09:00' }];
        const sorted = sortByTime(events);
        assert.notStrictEqual(sorted, events);
        assert.equal(events[0].title, 'B');   // ordre d'origine inchangé
    });
});

const {
    getShapes, getConnectors, clampShapePos, shapeEdgePoint, connectorPoints,
    resizeShape, pathBBox, SHAPE_POINTS
} = require('../public/osm-core');

describe('getShapes — migration et réparation', () => {
    test('crée un tableau de formes vide', () => {
        const page = { id: 'p' };
        assert.deepEqual(getShapes(page), []);
        assert.ok(Array.isArray(page.shapes));
    });
    test('migre les anciennes notes (page.notes) en formes de type note', () => {
        const page = { notes: [{ id: 'n1', x: 10, y: 20, text: 'salut', color: '#123456' }] };
        const shapes = getShapes(page);
        assert.equal(shapes.length, 1);
        assert.equal(shapes[0].type, 'note');
        assert.equal(shapes[0].x, 10);
        assert.equal(shapes[0].y, 20);
        assert.equal(shapes[0].text, 'salut');
        assert.equal(shapes[0].fill, '#123456');
        assert.equal(page.notes, undefined);   // migration à usage unique
    });
    test('répare une forme sans coordonnées ni dimensions', () => {
        const page = { shapes: [{ id: 's1', type: 'rect', text: 'sans xy' }] };
        const s = getShapes(page)[0];
        assert.equal(typeof s.x, 'number');
        assert.equal(typeof s.y, 'number');
        assert.equal(typeof s.w, 'number');
        assert.equal(typeof s.h, 'number');
    });
    test('idempotent : rappeler getShapes ne remigre pas', () => {
        const page = { notes: [{ id: 'n1', x: 0, y: 0 }] };
        getShapes(page);
        page.shapes.push({ id: 's2', type: 'text', x: 5, y: 5 });
        const shapes = getShapes(page);
        assert.equal(shapes.length, 2);   // pas de doublon, pas de perte
    });
});

describe('getConnectors', () => {
    test('crée un tableau de connecteurs vide', () => {
        const page = { id: 'p' };
        assert.deepEqual(getConnectors(page), []);
        assert.ok(Array.isArray(page.connectors));
    });
});

describe('clampShapePos', () => {
    test('borne la position dans la surface', () => {
        assert.deepEqual(clampShapePos(-50, -50, 200, 120, 1000, 800), { x: 0, y: 0 });
        assert.deepEqual(clampShapePos(5000, 5000, 200, 120, 1000, 800), { x: 800, y: 680 });
    });
});

describe('shapeEdgePoint', () => {
    test('rectangle : ancrage à droite quand la cible est à droite', () => {
        const rect = { type: 'rect', x: 0, y: 0, w: 100, h: 60 };
        const p = shapeEdgePoint(rect, 1000, 30);   // cible loin à droite, même hauteur que le centre
        assert.equal(p.x, 100);
        assert.equal(Math.round(p.y), 30);
    });
    test('ellipse : le point est sur le contour (équation de l\'ellipse ≈ 1)', () => {
        const el = { type: 'ellipse', x: 0, y: 0, w: 100, h: 60 };
        const p = shapeEdgePoint(el, 1000, 1000);
        const rx = 50, ry = 30, cx = 50, cy = 30;
        const eq = ((p.x - cx) ** 2) / (rx ** 2) + ((p.y - cy) ** 2) / (ry ** 2);
        assert.ok(Math.abs(eq - 1) < 1e-9);
    });
    test('cible confondue avec le centre : renvoie le centre sans erreur', () => {
        const rect = { type: 'rect', x: 0, y: 0, w: 100, h: 60 };
        assert.deepEqual(shapeEdgePoint(rect, 50, 30), { x: 50, y: 30 });
    });
});

describe('connectorPoints', () => {
    test('relie deux rectangles côte à côte par leurs bords en regard', () => {
        const a = { type: 'rect', x: 0, y: 0, w: 100, h: 100 };
        const b = { type: 'rect', x: 300, y: 0, w: 100, h: 100 };
        const pts = connectorPoints(a, b);
        assert.equal(pts.x1, 100);   // bord droit de a
        assert.equal(pts.x2, 300);   // bord gauche de b
    });
});

describe('resizeShape', () => {
    test('poignée se (bas-droite) : largeur/hauteur augmentent, position fixe', () => {
        const s = { x: 10, y: 10, w: 100, h: 60 };
        assert.deepEqual(resizeShape(s, 'se', 20, 30), { x: 10, y: 10, w: 120, h: 90 });
    });
    test('poignée nw (haut-gauche) : position ET taille bougent ensemble', () => {
        const s = { x: 10, y: 10, w: 100, h: 60 };
        assert.deepEqual(resizeShape(s, 'nw', 20, 10), { x: 30, y: 20, w: 80, h: 50 });
    });
    test('ne descend jamais sous la taille minimale', () => {
        const s = { x: 10, y: 10, w: 40, h: 40 };
        const r = resizeShape(s, 'se', -1000, -1000, 30);
        assert.equal(r.w, 30);
        assert.equal(r.h, 30);
    });
});

describe('pathBBox', () => {
    test('boîte englobante d\'un tracé', () => {
        const pts = [{ x: 10, y: 50 }, { x: 80, y: 5 }, { x: 40, y: 90 }];
        assert.deepEqual(pathBBox(pts), { x: 10, y: 5, w: 70, h: 85 });
    });
});

describe('SHAPE_POINTS — formes à polygone du tableau blanc', () => {
    const box = { x: 100, y: 200, w: 80, h: 40 };

    // Un point "x,y" -> [x, y] nombres, pour vérifier des coordonnées sans
    // dépendre du formatage exact de la chaîne.
    const parse = (pointsStr) => pointsStr.trim().split(/\s+/).map(p => p.split(',').map(Number));

    test('diamond : quatre sommets aux milieux des côtés', () => {
        const pts = parse(SHAPE_POINTS.diamond(box));
        assert.equal(pts.length, 4);
        assert.deepEqual(pts[0], [140, 200]);   // haut
        assert.deepEqual(pts[1], [180, 220]);   // droite
        assert.deepEqual(pts[2], [140, 240]);   // bas
        assert.deepEqual(pts[3], [100, 220]);   // gauche
    });

    test('triangle : apex centré en haut, base sur les deux coins bas', () => {
        const pts = parse(SHAPE_POINTS.triangle(box));
        assert.equal(pts.length, 3);
        assert.deepEqual(pts[0], [140, 200]);
        assert.deepEqual(pts[1], [180, 240]);
        assert.deepEqual(pts[2], [100, 240]);
    });

    test('parallelogram : quatre sommets, décalage symétrique haut/bas', () => {
        const pts = parse(SHAPE_POINTS.parallelogram(box));
        assert.equal(pts.length, 4);
        const o = box.w * 0.25;
        assert.deepEqual(pts[0], [box.x + o, box.y]);
        assert.deepEqual(pts[2], [box.x + box.w - o, box.y + box.h]);
    });

    test('hexagon : six sommets, largeur pleine au milieu de la hauteur', () => {
        const pts = parse(SHAPE_POINTS.hexagon(box));
        assert.equal(pts.length, 6);
        assert.deepEqual(pts[2], [box.x + box.w, box.y + box.h / 2]);
        assert.deepEqual(pts[5], [box.x, box.y + box.h / 2]);
    });

    test('star : dix sommets, alterne rayon externe (pair) et interne (impair)', () => {
        const pts = parse(SHAPE_POINTS.star(box));
        assert.equal(pts.length, 10);
        // Premier sommet (i=0, angle -90deg) : pointe du haut, centrée en x.
        const cx = box.x + box.w / 2;
        assert.ok(Math.abs(pts[0][0] - cx) < 0.001);
        assert.ok(pts[0][1] < box.y + box.h / 2);   // au-dessus du centre
    });

    test('arrow : sept sommets, la pointe touche le bord droit au milieu', () => {
        const pts = parse(SHAPE_POINTS.arrow(box));
        assert.equal(pts.length, 7);
        assert.deepEqual(pts[3], [box.x + box.w, box.y + box.h / 2]);
    });

    test('toutes les formes suivent la boîte englobante (translation)', () => {
        const shifted = { x: box.x + 1000, y: box.y - 500, w: box.w, h: box.h };
        for (const name of Object.keys(SHAPE_POINTS)) {
            const base = parse(SHAPE_POINTS[name](box));
            const moved = parse(SHAPE_POINTS[name](shifted));
            assert.deepEqual(moved[0], [base[0][0] + 1000, base[0][1] - 500], name);
        }
    });
});

const {
    collectAllTags, filterToolsMultiTag, globalSearchIndex, exportWhiteboardSvg
} = require('../public/osm-core');

describe('Cartographie — facettes multi-tags', () => {
    const cats = [
        {
            name: 'Bases', tools: [
                { name: 'Redis', desc: 'Cache mémoire', tags: ['cache', 'nosql', 'docker'] },
                { name: 'PostgreSQL', desc: 'Relationnel', tags: ['sql', 'docker'] }
            ]
        },
        {
            name: 'Réseau', tools: [
                { name: 'Traefik', desc: 'Reverse proxy', tags: ['proxy', 'docker'] }
            ]
        }
    ];

    test('collectAllTags compte et trie les tags uniques', () => {
        const all = collectAllTags(cats);
        assert.equal(all[0].tag, 'docker');
        assert.equal(all[0].count, 3);
        assert.equal(all.length, 5);
    });

    test('filterToolsMultiTag applique un ET logique sur plusieurs tags', () => {
        const hits = filterToolsMultiTag(cats, '', ['docker', 'cache']);
        assert.equal(hits.length, 1);
        assert.equal(hits[0].tool.name, 'Redis');

        const none = filterToolsMultiTag(cats, '', ['sql', 'cache']);
        assert.equal(none.length, 0);
    });

    test('filterToolsMultiTag combine texte et tags', () => {
        const hits = filterToolsMultiTag(cats, 'proxy', ['docker']);
        assert.equal(hits.length, 1);
        assert.equal(hits[0].tool.name, 'Traefik');
    });
});

describe('globalSearchIndex — recherche globale unifiée', () => {
    const pages = [
        {
            id: 'p1', name: 'Outils', blocks: [
                {
                    id: 'c1', type: 'category', title: 'Sécurité',
                    sections: [{ name: 'Analyse', links: [{ title: 'CyberChef', url: 'https://gchq.github.io/CyberChef/' }] }]
                },
                {
                    id: 'bm1', type: 'bookmarks', title: 'Favoris',
                    links: [{ title: 'GitLab Interne', url: 'https://gitlab.exemple.fr' }]
                },
                {
                    id: 'tm1', type: 'toolmap', title: 'Annuaire',
                    categories: [{ name: 'BDD', tools: [{ name: 'PgAdmin', desc: 'Client SQL', tags: ['sql'], url: 'https://pg.exemple.fr' }] }]
                }
            ]
        },
        {
            id: 'p2', name: 'Sprint', kind: 'kanban', blocks: [],
            columns: [{ id: 'col1', name: 'En cours', cards: [{ id: 'card1', text: 'Migrer CyberChef', assignee: 'bob', labels: [] }] }]
        },
        {
            id: 'p3', name: 'Agenda', kind: 'calendar', blocks: [],
            events: [{ id: 'e1', date: '2026-06-15', title: 'Revue sécurité', location: 'Salle B' }]
        },
        {
            id: 'p4', name: 'Architecture', kind: 'whiteboard', blocks: [],
            shapes: [{ id: 's1', type: 'rect', x: 10, y: 10, w: 120, h: 60, text: 'Passerelle CyberChef' }]
        }
    ];

    test('retrouve les liens des catégories migrées (sections), Kanban et tableau blanc', () => {
        const hits = globalSearchIndex(pages, 'cyberchef');
        const kinds = hits.map(h => h.kind);
        assert.ok(kinds.includes('link'), 'lien dans category.sections');
        assert.ok(kinds.includes('kanban-card'), 'carte Kanban');
        assert.ok(kinds.includes('whiteboard-shape'), 'forme tableau blanc');
    });

    test('retrouve les signets, la cartographie et le calendrier', () => {
        assert.equal(globalSearchIndex(pages, 'gitlab')[0].kind, 'link');
        assert.equal(globalSearchIndex(pages, 'pgadmin')[0].title, 'PgAdmin');
        assert.equal(globalSearchIndex(pages, 'salle b')[0].kind, 'calendar-event');
    });

    test('ignore une requête de moins de 2 caractères', () => {
        assert.deepEqual(globalSearchIndex(pages, 'a'), []);
    });
});

describe('exportWhiteboardSvg', () => {
    test('produit un SVG autonome valide avec formes, connecteurs et échappement XSS', () => {
        const page = {
            shapes: [
                { id: 's1', type: 'rect', x: 20, y: 20, w: 140, h: 80, text: '<Serveur & Web>' },
                { id: 's2', type: 'ellipse', x: 260, y: 20, w: 120, h: 80, text: 'BDD' }
            ],
            connectors: [{ id: 'c1', from: 's1', to: 's2', color: '#3b82f6', arrowStyle: 'end' }]
        };
        const svg = exportWhiteboardSvg(page, { bg: '#0f172a', textColor: '#f8fafc' });
        assert.ok(svg.startsWith('<?xml version="1.0"'));
        assert.ok(svg.includes('<svg xmlns="http://www.w3.org/2000/svg"'));
        assert.ok(svg.includes('<ellipse '));
        assert.ok(svg.includes('<line '));
        assert.ok(svg.includes('&lt;Serveur &amp; Web&gt;'), 'le texte doit être échappé');
        assert.ok(!svg.includes('<foreignObject'), 'pas de foreignObject pour compatibilité PNG canvas');
    });
});

