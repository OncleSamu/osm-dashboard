/**
 * Application des rôles CÔTÉ SERVEUR.
 *
 * C'est le test le plus important du multi-utilisateur : masquer un bouton
 * dans l'interface ne protège rien. On simule ici un utilisateur qui forge
 * les requêtes à la main.
 */
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 3986;
const BASE = `http://127.0.0.1:${PORT}`;
const PWD = 'motdepasse123';
let server, workdir, adminCookie;

const cookieOf = (res) => (res.headers.get('set-cookie') || '').split(';')[0];
const CSRF = new Map();   // cookie -> jeton csrf

async function login(username, password = PWD) {
    const res = await fetch(`${BASE}/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`,
        redirect: 'manual'
    });
    const cookie = cookieOf(res);
    // Récupère le jeton CSRF pour les écritures ultérieures (comme le fait le client).
    let csrf = null;
    if (cookie) {
        try {
            const me = await fetch(`${BASE}/api/me`, { headers: { cookie } });
            if (me.ok) csrf = (await me.json()).csrf;
        } catch { /* pas connecté */ }
    }
    if (cookie && csrf) CSRF.set(cookie, csrf);
    return { status: res.status, cookie, csrf };
}

// Injecte automatiquement le jeton CSRF sur les écritures, comme l'enveloppe fetch du client.
const api = (cookie, url, opts = {}) => {
    const csrf = CSRF.get(cookie);
    const isWrite = opts.method && opts.method !== 'GET';
    return fetch(BASE + url, Object.assign({
        headers: Object.assign(
            { cookie, 'Content-Type': 'application/json' },
            isWrite && csrf ? { 'X-CSRF-Token': csrf } : {},
            opts.headers || {}
        )
    }, opts));
};

const VALID_CONFIG = JSON.stringify({ meta: {}, theme: {}, pages: [{ id: 'p', name: 'A', blocks: [] }] });

before(async () => {
    workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'osm-roles-'));
    for (const d of ['public', 'lib']) {
        fs.cpSync(path.join(__dirname, '..', d), path.join(workdir, d), { recursive: true });
    }
    fs.copyFileSync(path.join(__dirname, '..', 'server.js'), path.join(workdir, 'server.js'));
    fs.symlinkSync(path.join(__dirname, '..', 'node_modules'), path.join(workdir, 'node_modules'));

    process.env.PORT = String(PORT);
    process.env.DASHY_PASS = PWD;
    ({ server } = require(path.join(workdir, 'server.js')));
    await new Promise(r => setTimeout(r, 700));

    adminCookie = (await login('admin')).cookie;

    // Un éditeur et un lecteur, créés via l'API d'administration.
    for (const [username, role] of [['bob', 'editor'], ['lea', 'viewer']]) {
        const res = await api(adminCookie, '/api/users', {
            method: 'POST', body: JSON.stringify({ username, password: PWD, role })
        });
        assert.equal(res.status, 200, `création de ${username}`);
    }
});

after(async () => {
    await new Promise(r => server.close(r));
    fs.rmSync(workdir, { recursive: true, force: true });
    delete process.env.DASHY_PASS;
});

describe('Migration', () => {
    test('le compte admin initial est créé au premier démarrage', async () => {
        assert.ok(fs.existsSync(path.join(workdir, 'users.json')));
        const { status } = await login('admin');
        assert.equal(status, 302);
    });
});

describe('Lecteur — la requête forgée est refusée', () => {
    let cookie;
    before(async () => { cookie = (await login('lea')).cookie; });

    test('peut LIRE le dashboard', async () => {
        assert.equal((await api(cookie, '/api/config')).status, 200);
    });

    test('ne peut PAS écrire la config (403, même en forgeant le POST)', async () => {
        const res = await api(cookie, '/api/config', { method: 'POST', body: VALID_CONFIG });
        assert.equal(res.status, 403, 'un lecteur qui poste directement doit être refusé');
    });

    test('ne peut PAS voir les widgets système', async () => {
        for (const route of ['/api/sysinfo', '/api/docker', '/api/disks', '/api/snmp?host=1.2.3.4']) {
            assert.equal((await api(cookie, route)).status, 403, `${route} doit être fermé`);
        }
    });

    test('ne peut PAS lister les utilisateurs', async () => {
        assert.equal((await api(cookie, '/api/users')).status, 403);
    });

    test('ne peut PAS créer un compte, ni s\'auto-promouvoir', async () => {
        const create = await api(cookie, '/api/users', {
            method: 'POST', body: JSON.stringify({ username: 'pirate', password: PWD, role: 'admin' })
        });
        assert.equal(create.status, 403);

        const me = await (await api(cookie, '/api/me')).json();
        const promote = await api(cookie, `/api/users/${me.id}`, {
            method: 'PATCH', body: JSON.stringify({ role: 'admin' })
        });
        assert.equal(promote.status, 403, 'auto-promotion impossible');
    });

    test('les alertes système ne fuitent pas par /api/alerts', async () => {
        // Sans ce filtre, un lecteur lirait « Conteneur nginx-proxy arrêté » :
        // ce serait contourner le blocage de /api/docker par la porte de derrière.
        const { alerts } = await (await api(cookie, '/api/alerts')).json();
        const leaked = alerts.filter(a => ['disk', 'cpu', 'ram', 'docker'].includes(a.rule));
        assert.deepEqual(leaked, [], 'aucune alerte système ne doit sortir');
    });

    test('ne peut PAS déclencher /api/alerts/test ni gérer /api/backups (403)', async () => {
        const wh = await api(cookie, '/api/alerts/test', {
            method: 'POST', body: JSON.stringify({ url: 'https://exemple.fr/hook' })
        });
        assert.equal(wh.status, 403);
        assert.equal((await api(cookie, '/api/backups')).status, 403);
        assert.equal((await api(cookie, '/api/backups', { method: 'POST', body: '{}' })).status, 403);
    });
});

describe('Éditeur', () => {
    let cookie;
    before(async () => { cookie = (await login('bob')).cookie; });

    test('peut écrire la config', async () => {
        const res = await api(cookie, '/api/config', { method: 'POST', body: VALID_CONFIG });
        assert.equal(res.status, 200);
    });

    test('voit les widgets système', async () => {
        assert.equal((await api(cookie, '/api/sysinfo')).status, 200);
    });

    test('peut lister les noms actifs pour l\'assignation Kanban (/api/users/names)', async () => {
        const res = await api(cookie, '/api/users/names');
        assert.equal(res.status, 200);
        const { users } = await res.json();
        assert.ok(users.includes('admin') && users.includes('bob') && users.includes('lea'));
    });

    test('ne peut PAS gérer les comptes', async () => {
        assert.equal((await api(cookie, '/api/users')).status, 403);
        const res = await api(cookie, '/api/users', {
            method: 'POST', body: JSON.stringify({ username: 'x', password: PWD })
        });
        assert.equal(res.status, 403);
    });
});

describe('Administrateur', () => {
    test('liste les comptes sans jamais exposer les hash', async () => {
        const { users } = await (await api(adminCookie, '/api/users')).json();
        assert.equal(users.length, 3);
        users.forEach(u => assert.equal(u.passwordHash, undefined));
    });

    test('les garde-fous s\'appliquent aussi via l\'API', async () => {
        const { users, me } = await (await api(adminCookie, '/api/users')).json();

        // Se rétrograder soi-même
        const self = await api(adminCookie, `/api/users/${me}`, {
            method: 'PATCH', body: JSON.stringify({ role: 'viewer' })
        });
        assert.equal(self.status, 400);

        // Supprimer le dernier admin (soi-même)
        const del = await api(adminCookie, `/api/users/${me}`, { method: 'DELETE' });
        assert.equal(del.status, 400);
    });
});

describe('Révocation immédiate des sessions', () => {
    test('rétrograder un éditeur coupe sa session EN COURS', async () => {
        const { cookie } = await login('bob');
        assert.equal((await api(cookie, '/api/sysinfo')).status, 200, 'Bob est éditeur');

        const { users } = await (await api(adminCookie, '/api/users')).json();
        const bob = users.find(u => u.username === 'bob');
        await api(adminCookie, `/api/users/${bob.id}`, {
            method: 'PATCH', body: JSON.stringify({ role: 'viewer' })
        });

        // Sans invalidation d'epoch, Bob garderait ses droits pendant 24 h.
        const after = await api(cookie, '/api/config', { method: 'POST', body: VALID_CONFIG });
        assert.equal(after.status, 401, 'la session de Bob doit tomber immédiatement');
    });

    test('désactiver un compte coupe sa session et bloque la reconnexion', async () => {
        const { cookie } = await login('lea');
        const { users } = await (await api(adminCookie, '/api/users')).json();
        const lea = users.find(u => u.username === 'lea');

        await api(adminCookie, `/api/users/${lea.id}`, {
            method: 'PATCH', body: JSON.stringify({ disabled: true })
        });

        assert.equal((await api(cookie, '/api/config')).status, 401, 'session coupée');
        // La reconnexion échoue : redirection vers la page de login (302), pas un 401 brut.
        assert.equal((await login('lea')).status, 302, 'reconnexion refusée');
    });
});
