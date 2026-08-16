/**
 * Validation de config : c'est ce qui protège config.json d'une écriture corrompue.
 */
const { test, describe } = require('node:test');
const assert = require('node:assert');
const { validateConfig, defaultConfig, LIMITS } = require('../lib/validate');

const page = (blocks = []) => ({ id: 'p1', name: 'Accueil', blocks });

describe('validateConfig', () => {
    test('accepte la config par défaut', () => {
        assert.equal(validateConfig(defaultConfig()), null);
    });

    test('accepte une config complète', () => {
        assert.equal(validateConfig({
            meta: { title: 'X' },
            theme: { bg: '#000', font: 'mono' },
            pages: [page([{ id: 'b1', type: 'clock', title: 'Horloge' }])]
        }), null);
    });

    test('refuse ce qui n\'est pas un objet', () => {
        [null, undefined, 'texte', 42, []].forEach(v => assert.ok(validateConfig(v)));
    });

    test('exige pages sous forme de tableau', () => {
        assert.match(validateConfig({ pages: 'nope' }), /tableau/);
        assert.match(validateConfig({ pages: {} }), /tableau/);
    });

    test('exige un id et un nom de page en chaîne', () => {
        assert.ok(validateConfig({ pages: [{ id: 1, name: 'A', blocks: [] }] }));
        assert.ok(validateConfig({ pages: [{ id: 'p', blocks: [] }] }));
    });

    test('exige blocks sous forme de tableau', () => {
        assert.match(validateConfig({ pages: [{ id: 'p', name: 'A', blocks: 'x' }] }), /tableau/);
    });

    test('refuse un bloc sans id', () => {
        assert.match(validateConfig({ pages: [page([{ type: 'link' }])] }), /id/i);
        assert.match(validateConfig({ pages: [page([{ id: null }])] }), /id/i);
    });

    test('applique les plafonds', () => {
        const many = Array.from({ length: LIMITS.pages + 1 }, (_, i) => page().id = `p${i}`);
        assert.ok(validateConfig({ pages: Array.from({ length: LIMITS.pages + 1 }, (_, i) => ({ id: `p${i}`, name: 'x', blocks: [] })) }));

        const blocks = Array.from({ length: LIMITS.blocksPerPage + 1 }, (_, i) => ({ id: `b${i}` }));
        assert.match(validateConfig({ pages: [page(blocks)] }), /Trop de blocs/);
    });

    test('accepte un id de bloc numérique (anciennes configs Date.now())', () => {
        assert.equal(validateConfig({ pages: [page([{ id: 1735689600000, type: 'link' }])] }), null);
    });
});

describe('validateConfig — pages Kanban', () => {
    const { validateConfig } = require('../lib/validate');

    test('accepte une page kanban avec colonnes', () => {
        assert.equal(validateConfig({ pages: [{
            id: 'p1', name: 'B', kind: 'kanban', blocks: [],
            columns: [{ id: 'c1', name: 'A', cards: [{ id: 'x', text: 'hi' }] }]
        }] }), null);
    });
    test('rejette un kind inconnu', () => {
        assert.match(validateConfig({ pages: [{ id: 'p1', name: 'B', kind: 'xxx', blocks: [] }] }), /Type de page/);
    });
    test('rejette des colonnes mal formées', () => {
        assert.match(validateConfig({ pages: [{ id: 'p1', name: 'B', blocks: [], columns: 'nope' }] }), /columns/);
        assert.match(validateConfig({ pages: [{ id: 'p1', name: 'B', blocks: [], columns: [{ name: 'sans id' }] }] }), /id/);
    });
});

describe('validateConfig — pages calendrier et tableau blanc', () => {
    const { validateConfig } = require('../lib/validate');

    test('accepte une page calendrier avec événements', () => {
        assert.equal(validateConfig({ pages: [{
            id: 'p', name: 'Cal', kind: 'calendar', blocks: [],
            events: [{ id: 'e1', date: '2026-01-15', title: 'Audit' }]
        }] }), null);
    });
    test('accepte une page tableau blanc avec notes', () => {
        assert.equal(validateConfig({ pages: [{
            id: 'p', name: 'WB', kind: 'whiteboard', blocks: [],
            notes: [{ id: 'n1', x: 10, y: 20, text: 'idée' }]
        }] }), null);
    });
    test('rejette events/notes non-tableau', () => {
        assert.match(validateConfig({ pages: [{ id: 'p', name: 'X', blocks: [], events: 'non' }] }), /events/);
        assert.match(validateConfig({ pages: [{ id: 'p', name: 'X', blocks: [], notes: {} }] }), /notes/);
    });
    test('accepte une page tableau blanc avec formes et connecteurs (format courant)', () => {
        assert.equal(validateConfig({ pages: [{
            id: 'p', name: 'WB', kind: 'whiteboard', blocks: [],
            shapes: [{ id: 's1', type: 'rect', x: 0, y: 0, w: 100, h: 60 }],
            connectors: [{ id: 'c1', from: 's1', to: 's1' }]
        }] }), null);
    });
    test('rejette shapes/connectors non-tableau', () => {
        assert.match(validateConfig({ pages: [{ id: 'p', name: 'X', blocks: [], shapes: {} }] }), /shapes/);
        assert.match(validateConfig({ pages: [{ id: 'p', name: 'X', blocks: [], connectors: {} }] }), /connectors/);
    });
});

describe('validateConfig — pages mur et tableau de bord suite', () => {
    const { validateConfig } = require('../lib/validate');

    test('accepte une page mur avec cibles propres', () => {
        assert.equal(validateConfig({ pages: [{
            id: 'p', name: 'Mur', kind: 'wall', blocks: [],
            monitors: [{ type: 'status', url: 'https://x.com', title: 'X' }]
        }] }), null);
    });
    test('accepte une page osmboard avec config outils', () => {
        assert.equal(validateConfig({ pages: [{
            id: 'p', name: 'Board', kind: 'osmboard', blocks: [],
            tools: { itam: { url: 'http://localhost:3002', token: 'abc' } }
        }] }), null);
    });
    test('rejette monitors non-tableau et tools non-objet', () => {
        assert.match(validateConfig({ pages: [{ id: 'p', name: 'X', blocks: [], monitors: 'non' }] }), /monitors/);
        assert.match(validateConfig({ pages: [{ id: 'p', name: 'X', blocks: [], tools: [] }] }), /tools/);
    });
});
