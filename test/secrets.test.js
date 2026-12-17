/**
 * Isolation des secrets de la suite OSM et des cibles réseau.
 *
 * Scénarios d'attaque réels (revue de sécurité de la 5.9.0) :
 *  - un lecteur passait ?blockId=<widget>&url=<son serveur> à /api/osm-summary et
 *    recevait le jeton enregistré du widget (ou OSM_<OUTIL>_TOKEN) ;
 *  - un éditeur changeait l'adresse d'un widget en gardant le jeton enregistré ;
 *  - un lecteur se servait de ping/RSS/favicons pour sonder le réseau local.
 */
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const PORT = 3984;
const BASE = `http://127.0.0.1:${PORT}`;
const PWD = 'motdepasse123';
const TOOL_PORT = 3982;     // faux outil OSM légitime
const EVIL_PORT = 3983;     // serveur de l'attaquant
let server, workdir, adminCookie, toolSrv, evilSrv;
const received = { tool: [], evil: [] };

const cookieOf = (res) => (res.headers.get('set-cookie') || '').split(';')[0];
const CSRF = new Map();

async function login(username) {
    const res = await fetch(`${BASE}/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `username=${encodeURIComponent(username)}&password=${encodeURIComponent(PWD)}`,
        redirect: 'manual'
    });
    const cookie = cookieOf(res);
    const me = await fetch(`${BASE}/api/me`, { headers: { cookie } });
    CSRF.set(cookie, (await me.json()).csrf);
    return cookie;
}

const api = (cookie, url, opts = {}) => fetch(BASE + url, Object.assign({
    headers: Object.assign({ cookie, 'Content-Type': 'application/json' },
        opts.method && opts.method !== 'GET' ? { 'X-CSRF-Token': CSRF.get(cookie) } : {})
}, opts));

const listener = (port, bucket) => new Promise(r => {
    const s = http.createServer((req, res) => {
        received[bucket].push(req.headers['x-osm-token'] || null);
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ status: 'ok', metrics: [{ label: 'Articles', value: 3 }] }));
    }).listen(port, '127.0.0.1', () => r(s));
});

async function saveConfig(cookie, cfg) {
    const res = await api(cookie, '/api/config?force=1', { method: 'POST', body: JSON.stringify(cfg) });
    return res.status;
}
const onDisk = () => JSON.parse(fs.readFileSync(path.join(workdir, 'config.json'), 'utf8'));

before(async () => {
    workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'osm-secrets-'));
    for (const d of ['public', 'lib']) {
        fs.cpSync(path.join(__dirname, '..', d), path.join(workdir, d), { recursive: true });
    }
    fs.copyFileSync(path.join(__dirname, '..', 'server.js'), path.join(workdir, 'server.js'));
    fs.symlinkSync(path.join(__dirname, '..', 'node_modules'), path.join(workdir, 'node_modules'));

    toolSrv = await listener(TOOL_PORT, 'tool');
    evilSrv = await listener(EVIL_PORT, 'evil');

    process.env.PORT = String(PORT);
    process.env.DASHY_PASS = PWD;
    process.env.ALLOW_PRIVATE_NET = '1';                 // configuration livrée par défaut
    process.env.OSM_BDC_URL = `http://127.0.0.1:${TOOL_PORT}`;
    process.env.OSM_BDC_TOKEN = 'ENV-SECRET';
    ({ server } = require(path.join(workdir, 'server.js')));
    await new Promise(r => setTimeout(r, 700));

    adminCookie = await login('admin');
    for (const [username, role] of [['bob', 'editor'], ['lea', 'viewer']]) {
        const res = await api(adminCookie, '/api/users', { method: 'POST', body: JSON.stringify({ username, password: PWD, role }) });
        assert.equal(res.status, 200);
    }
    const status = await saveConfig(adminCookie, {
        meta: {}, theme: {},
        pages: [{ id: 'p', name: 'A', blocks: [
            { id: 'bdc1', type: 'osmtool', tool: 'bdc', url: `http://127.0.0.1:${TOOL_PORT}`, token: 'BLOCK-SECRET' },
            { id: 'ping1', type: 'ping', url: `http://127.0.0.1:${TOOL_PORT}/` }
        ] }]
    });
    assert.equal(status, 200);
});

after(async () => {
    await new Promise(r => server.close(r));
    toolSrv.close(); evilSrv.close();
    fs.rmSync(workdir, { recursive: true, force: true });
    for (const k of ['DASHY_PASS', 'ALLOW_PRIVATE_NET', 'OSM_BDC_URL', 'OSM_BDC_TOKEN']) delete process.env[k];
});

describe('Jetons de la suite OSM', () => {
    test('le widget enregistré envoie son jeton à SON outil', async () => {
        const lea = await login('lea');
        received.tool.length = 0;
        const d = await (await api(lea, '/api/osm-summary?tool=bdc&blockId=bdc1')).json();
        assert.equal(d.ok, true);
        assert.deepEqual(received.tool, ['BLOCK-SECRET']);
    });

    test('un lecteur ne peut pas détourner le jeton d\'un widget vers une autre adresse', async () => {
        const lea = await login('lea');
        received.evil.length = 0;
        await api(lea, `/api/osm-summary?blockId=bdc1&url=${encodeURIComponent(`http://127.0.0.1:${EVIL_PORT}`)}`);
        assert.deepEqual(received.evil, [], 'aucune requête ne doit partir vers le serveur de l\'attaquant');
    });

    test('même un éditeur ne reçoit jamais le jeton d\'environnement sur une adresse libre', async () => {
        const bob = await login('bob');
        received.evil.length = 0;
        await api(bob, `/api/osm-summary?tool=bdc&url=${encodeURIComponent(`http://127.0.0.1:${EVIL_PORT}/x`)}`);
        assert.equal(received.evil.length, 1);
        assert.equal(received.evil[0], null, 'OSM_BDC_TOKEN ne doit partir que vers OSM_BDC_URL');
    });

    test('le jeton d\'environnement part bien vers l\'adresse par défaut', async () => {
        const lea = await login('lea');
        received.tool.length = 0;
        await api(lea, '/api/osm-summary?tool=bdc');
        assert.deepEqual(received.tool, ['ENV-SECRET']);
    });

    test('un lecteur ne peut pas viser une adresse absente de la configuration', async () => {
        const lea = await login('lea');
        const res = await api(lea, `/api/osm-summary?tool=bdc&url=${encodeURIComponent(`http://127.0.0.1:${EVIL_PORT}`)}`);
        assert.equal(res.status, 403);
    });

    test('changer l\'adresse d\'un widget efface son jeton enregistré', async () => {
        const bob = await login('bob');
        const cfg = await (await api(bob, '/api/config')).json();
        assert.equal(await saveConfig(bob, cfg), 200);
        assert.equal(onDisk().pages[0].blocks[0].token, 'BLOCK-SECRET', 'adresse inchangée : jeton conservé');

        cfg.pages[0].blocks[0].url = `http://127.0.0.1:${EVIL_PORT}`;
        assert.equal(await saveConfig(bob, cfg), 200);
        assert.equal(onDisk().pages[0].blocks[0].token, undefined, 'adresse changée : jeton effacé');
    });
});

describe('Cibles réseau des lecteurs', () => {
    test('un lecteur peut pinguer une adresse de la configuration', async () => {
        const lea = await login('lea');
        const res = await api(lea, `/api/ping?url=${encodeURIComponent(`http://127.0.0.1:${TOOL_PORT}/`)}`);
        assert.equal(res.status, 200);
    });

    test('un lecteur ne peut pas sonder une adresse inconnue', async () => {
        const lea = await login('lea');
        for (const route of ['ping', 'rss', 'statping', 'kuma']) {
            const res = await api(lea, `/api/${route}?url=${encodeURIComponent('http://10.0.0.1:22/')}`);
            assert.equal(res.status, 403, route);
        }
    });

    test('un éditeur garde le libre choix', async () => {
        const bob = await login('bob');
        const res = await api(bob, `/api/ping?url=${encodeURIComponent(`http://127.0.0.1:${EVIL_PORT}/`)}`);
        assert.equal(res.status, 200);
    });
});
