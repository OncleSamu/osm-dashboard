/**
 * Intégration de la suite OSM : normalisation et contrat d'API.
 * Le fetcher est injecté, donc aucun réseau.
 */
const { test, describe } = require('node:test');
const assert = require('node:assert');
const { OSM_TOOLS, normalizeMetric, normalizeSummary, summaryUrl, fetchSummary } = require('../lib/osm-suite');

const fakeFetch = (status, body) => async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body
});

describe('OSM_TOOLS', () => {
    test('déclare les six outils de la suite avec leur port', () => {
        assert.deepEqual(Object.keys(OSM_TOOLS).sort(),
            ['bdc', 'grc', 'incident', 'infra', 'itam', 'risque']);
        assert.equal(OSM_TOOLS.itam.port, 3002);
        assert.equal(OSM_TOOLS.grc.port, 3004);
        assert.equal(OSM_TOOLS.infra.port, 3006);
    });
});

describe('normalizeMetric', () => {
    test('accepte un compteur numérique', () => {
        assert.deepEqual(normalizeMetric({ label: 'Incidents ouverts', value: 3, level: 'warn' }),
            { label: 'Incidents ouverts', value: 3, level: 'warn' });
    });
    test('accepte une valeur chaîne courte (ex. pourcentage)', () => {
        assert.equal(normalizeMetric({ label: 'Conformité', value: '78 %' }).value, '78 %');
    });
    test('niveau inconnu -> info par défaut', () => {
        assert.equal(normalizeMetric({ label: 'X', value: 1, level: 'wat' }).level, 'info');
    });
    test('rejette une métrique sans label', () => {
        assert.equal(normalizeMetric({ value: 5 }), null);
        assert.equal(normalizeMetric(null), null);
    });
    test('rejette une valeur numérique non finie', () => {
        assert.equal(normalizeMetric({ label: 'X', value: Infinity }), null);
        assert.equal(normalizeMetric({ label: 'X', value: NaN }), null);
    });
    test('tronque les labels et valeurs trop longs', () => {
        const m = normalizeMetric({ label: 'L'.repeat(100), value: 'V'.repeat(100) });
        assert.ok(m.label.length <= 40);
        assert.ok(m.value.length <= 12);
    });
});

describe('normalizeSummary', () => {
    test('normalise une réponse complète, plafonnée à 8 métriques', () => {
        const metrics = Array.from({ length: 12 }, (_, i) => ({ label: `M${i}`, value: i }));
        const out = normalizeSummary({ metrics, status: 'ok' });
        assert.equal(out.metrics.length, 8);
        assert.equal(out.status, 'ok');
    });
    test('écarte les métriques invalides sans planter', () => {
        const out = normalizeSummary({ metrics: [{ label: 'Bon', value: 1 }, null, { value: 2 }, 'x'] });
        assert.equal(out.metrics.length, 1);
    });
    test('payload vide -> metrics vide, status unknown', () => {
        assert.deepEqual(normalizeSummary({}), { metrics: [], status: 'unknown' });
        assert.deepEqual(normalizeSummary(null), { metrics: [], status: 'unknown' });
    });
    test('des métriques sans status explicite -> status ok', () => {
        assert.equal(normalizeSummary({ metrics: [{ label: 'A', value: 1 }] }).status, 'ok');
    });
});

describe('summaryUrl', () => {
    test('ajoute /api/osm-summary et retire les slashes de fin', () => {
        assert.equal(summaryUrl('http://localhost:3002'), 'http://localhost:3002/api/osm-summary');
        assert.equal(summaryUrl('http://localhost:3002/'), 'http://localhost:3002/api/osm-summary');
    });
    test('URL vide -> erreur', () => {
        assert.throws(() => summaryUrl(''), /manquante/);
    });
});

describe('fetchSummary', () => {
    test('succès : renvoie les métriques normalisées', async () => {
        const r = await fetchSummary({
            baseUrl: 'http://localhost:3002',
            fetcher: fakeFetch(200, { metrics: [{ label: 'Actifs', value: 142 }], status: 'ok' })
        });
        assert.equal(r.ok, true);
        assert.equal(r.metrics[0].label, 'Actifs');
        assert.equal(r.status, 'ok');
    });

    test('envoie le jeton en en-tête X-OSM-Token quand fourni', async () => {
        let seenHeaders = null;
        await fetchSummary({
            baseUrl: 'http://localhost:3002',
            token: 'secret123',
            fetcher: async (url, opts) => { seenHeaders = opts.headers; return { ok: true, status: 200, json: async () => ({ metrics: [] }) }; }
        });
        assert.equal(seenHeaders['X-OSM-Token'], 'secret123');
    });

    test('401/403 -> message explicite sur le jeton', async () => {
        const r = await fetchSummary({ baseUrl: 'http://x', fetcher: fakeFetch(401, {}) });
        assert.equal(r.ok, false);
        assert.match(r.error, /jeton/i);
    });

    test('outil injoignable -> status down, pas d\'exception', async () => {
        const r = await fetchSummary({
            baseUrl: 'http://localhost:9999',
            fetcher: async () => { throw new Error('ECONNREFUSED'); }
        });
        assert.equal(r.ok, false);
        assert.equal(r.status, 'down');
    });

    test('URL manquante -> erreur propre', async () => {
        const r = await fetchSummary({ baseUrl: '', fetcher: fakeFetch(200, {}) });
        assert.equal(r.ok, false);
        assert.match(r.error, /manquante/);
    });
});
