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
const { getKanban, findKanbanCard, moveKanbanCard } = require('../public/osm-core');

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

/* ==================================================================
 * Calendrier (grille de mois) et Tableau blanc
 * ================================================================== */
const { daysInMonth, monthMatrix, shiftMonth, getWhiteboard, clampNote } = require('../public/osm-core');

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

describe('getWhiteboard / clampNote', () => {
    test('crée un tableau de notes vide', () => {
        const page = { id: 'p' };
        assert.deepEqual(getWhiteboard(page), []);
        assert.ok(Array.isArray(page.notes));
    });
    test('répare une note sans coordonnées', () => {
        const page = { notes: [{ text: 'sans xy' }] };
        const n = getWhiteboard(page)[0];
        assert.equal(typeof n.x, 'number');
        assert.equal(typeof n.y, 'number');
    });
    test('borne la position dans la surface', () => {
        assert.deepEqual(clampNote(-50, -50, 1000, 800), { x: 0, y: 0 });
        const c = clampNote(5000, 5000, 1000, 800, 200, 120);
        assert.deepEqual(c, { x: 800, y: 680 });
    });
});

/* ==================================================================
 * Mur de supervision : collecte des moniteurs
 * ================================================================== */
const { MONITOR_TYPES, collectMonitors } = require('../public/osm-core');

describe('collectMonitors', () => {
    const config = {
        pages: [
            { id: 'p1', name: 'Réseau', blocks: [
                { id: 'b1', type: 'status', url: 'https://a.com', title: 'Site A' },
                { id: 'b2', type: 'kuma', url: 'https://kuma/status/x' },
                { id: 'b3', type: 'link', url: 'https://autre.com' }   // pas un moniteur
            ]},
            { id: 'p2', name: 'Système', blocks: [
                { id: 'b4', type: 'docker' },
                { id: 'b5', type: 'status', url: 'https://a.com' }      // doublon de b1
            ]},
            { id: 'wall', name: 'Mur', kind: 'wall', blocks: [], monitors: [
                { type: 'status', url: 'https://propre-au-mur.com', title: 'Cible mur' }
            ]}
        ]
    };
    const wall = config.pages[2];

    test('agrège les moniteurs des pages de widgets', () => {
        const mons = collectMonitors(config, wall);
        const urls = mons.map(m => m.type + ':' + m.url);
        assert.ok(urls.includes('status:https://a.com'));
        assert.ok(urls.includes('kuma:https://kuma/status/x'));
        assert.ok(urls.includes('docker:'));
    });

    test('ignore les widgets non-moniteurs', () => {
        const mons = collectMonitors(config, wall);
        assert.ok(!mons.some(m => m.type === 'link'));
    });

    test('dédoublonne un même service surveillé deux fois', () => {
        const mons = collectMonitors(config, wall);
        assert.equal(mons.filter(m => m.type === 'status' && m.url === 'https://a.com').length, 1);
    });

    test('inclut les cibles propres au mur', () => {
        const mons = collectMonitors(config, wall);
        assert.ok(mons.some(m => m.url === 'https://propre-au-mur.com' && m.source === null));
    });

    test('marque la provenance (nom de page ou null si propre au mur)', () => {
        const mons = collectMonitors(config, wall);
        const siteA = mons.find(m => m.url === 'https://a.com');
        assert.equal(siteA.source, 'Réseau');
    });

    test('n\'agrège pas les blocs de la page mur elle-même', () => {
        // La page mur n'a pas de blocks moniteurs ; seule sa liste monitors compte.
        const mons = collectMonitors(config, wall);
        assert.equal(mons.length, 4); // a.com, kuma, docker, cible-mur
    });
});
