/**
 * smoke.test.js — exécute réellement osm-core.js puis app.js dans un contexte
 * navigateur simulé (vm), pour attraper les erreurs d'EXÉCUTION que ni
 * `node --check` ni l'analyse statique ne voient : accès à un `const` avant sa
 * déclaration (zone morte temporelle), collision de scope global, référence à
 * un id DOM absent d'index.html, appel qui échoue au chargement.
 *
 * C'est ce test qui reproduit la « page blanche + boutons morts » : si app.js
 * jette au chargement, l'en-tête HTML reste mais aucun handler ne s'attache.
 */

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const P = (f) => path.join(__dirname, '..', 'public', f);

test('osm-core.js puis app.js se chargent sans erreur d\'exécution', () => {
    const html = fs.readFileSync(P('index.html'), 'utf8');
    const ids = new Set([...html.matchAll(/id="([^"]+)"/g)].map(m => m[1]));

    // Élément DOM factice : tolérant, chaînable, jamais nul là où le code enchaîne.
    const el = () => ({
        classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
        addEventListener() {}, removeEventListener() {},
        querySelector() { return null; }, querySelectorAll() { return []; },
        appendChild() {}, prepend() {}, remove() {}, focus() {}, click() {},
        closest() { return null; }, setSelectionRange() {}, setAttribute() {},
        getAttribute() { return null; }, insertBefore() {},
        style: {}, dataset: {}, value: '', textContent: '', innerHTML: '',
        checked: false, hidden: false,
        getBoundingClientRect() { return { top: 0, left: 0, width: 100, height: 100, bottom: 0, right: 0 }; }
    });

    const doc = {
        // Un id interrogé via $('#x') doit exister dans index.html, sinon le code
        // ferait addEventListener sur null en vrai : on le signale ici.
        querySelector: (s) => {
            const id = s.startsWith('#') ? s.slice(1) : null;
            if (id && !ids.has(id)) throw new Error(`#${id} interrogé mais absent d'index.html`);
            return el();
        },
        querySelectorAll: () => [],
        addEventListener() {}, createElement: el, createDocumentFragment: el,
        body: { classList: { toggle() {}, add() {}, remove() {} }, prepend() {}, appendChild() {}, dataset: {}, style: {} },
        documentElement: { style: { setProperty() {} } },
        hidden: false, title: ''
    };

    const fakeFetch = () => Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    const ctx = {
        window: { innerWidth: 1400, innerHeight: 900, location: { origin: 'http://localhost:3000', protocol: 'http:', hostname: 'localhost', search: '' }, addEventListener() {}, fetch: fakeFetch },
        document: doc, console,
        navigator: { clipboard: { writeText: async () => {} } },
        fetch: fakeFetch,
        setInterval: () => 0, setTimeout: () => 0, clearTimeout() {}, clearInterval() {},
        crypto: { randomUUID: () => 'id-' + Math.random().toString(16).slice(2) },
        CSS: { escape: (s) => s }, Notification: { permission: 'default' },
        URL, URLSearchParams, Blob, DOMParser: class {}, structuredClone: (o) => JSON.parse(JSON.stringify(o)),
        Date, Math, JSON, Object, Array, Number, String, Set, Map, Promise, RegExp,
        isNaN, parseInt, parseFloat, encodeURIComponent, decodeURIComponent
    };
    ctx.location = ctx.window.location;
    ctx.globalThis = ctx;
    vm.createContext(ctx);

    // C'est l'ÉTAPE clé : exécuter réellement, dans l'ordre du navigateur.
    assert.doesNotThrow(() => {
        vm.runInContext(fs.readFileSync(P('osm-core.js'), 'utf8'), ctx, { filename: 'osm-core.js' });
        vm.runInContext(fs.readFileSync(P('app.js'), 'utf8'), ctx, { filename: 'app.js' });
    }, 'app.js ne doit pas jeter au chargement (sinon : page blanche, boutons morts)');

    // Chaque widget de la suite proposé au catalogue a son chargeur de données
    // (OSM-INFRA n'en avait pas : widget figé sur « chargement » jusqu'en v5.9).
    const missing = vm.runInContext(
        "CATALOG.filter(c => c.cat === 'suite' && typeof WIDGETS[c.type] !== 'function').map(c => c.type)", ctx);
    assert.deepEqual(Array.from(missing), [], 'widgets Suite OSM sans chargeur');

    // Page d'accueil prête : uniquement des types connus, ids uniques, grille respectée.
    const blocks = vm.runInContext("starterBlocks({ liveTools: ['bdc', 'infra'] })", ctx);
    assert.equal(blocks.length, 5);
    blocks.forEach(b => {
        assert.ok(vm.runInContext(`!!SPEC[${JSON.stringify(b.type)}]`, ctx), `type inconnu : ${b.type}`);
        assert.equal(b.x % 20, 0); assert.equal(b.y % 20, 0);
    });
    assert.equal(new Set(blocks.map(b => b.id)).size, blocks.length);
});
