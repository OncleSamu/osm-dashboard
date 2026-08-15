/**
 * Tests d'intégration : le vrai serveur, sur un port de test.
 * Vérifie l'authentification, la persistance des sessions et l'exposition des fichiers.
 */
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 3987;
const BASE = `http://127.0.0.1:${PORT}`;
let server, workdir;

/** Extrait le cookie de session d'une réponse. */
const cookieOf = (res) => (res.headers.get('set-cookie') || '').split(';')[0];

const login = async (password = 'ChangeMoi123!') => {
    const res = await fetch(`${BASE}/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `username=admin&password=${encodeURIComponent(password)}`,
        redirect: 'manual'
    });
    const cookie = cookieOf(res);
    let csrf = null;
    if (cookie) {
        const me = await fetch(`${BASE}/api/me`, { headers: { cookie } });
        if (me.ok) csrf = (await me.json()).csrf;
    }
    return { res, cookie, csrf };
};

before(async () => {
    // On isole le serveur dans un dossier temporaire : pas de pollution du projet.
    workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'osm-test-'));
    fs.cpSync(path.join(__dirname, '..', 'public'), path.join(workdir, 'public'), { recursive: true });
    fs.cpSync(path.join(__dirname, '..', 'lib'), path.join(workdir, 'lib'), { recursive: true });
    fs.copyFileSync(path.join(__dirname, '..', 'server.js'), path.join(workdir, 'server.js'));
    fs.symlinkSync(path.join(__dirname, '..', 'node_modules'), path.join(workdir, 'node_modules'));

    process.env.PORT = String(PORT);
    process.chdir(workdir);
    ({ server } = require(path.join(workdir, 'server.js')));
    await new Promise(r => setTimeout(r, 700));
});

after(async () => {
    // Sans ça, app.listen() garde le process de test en vie indéfiniment.
    await new Promise(r => server.close(r));
    fs.rmSync(workdir, { recursive: true, force: true });
});

describe('Authentification', () => {
    test('la racine redirige vers le login si non authentifié', async () => {
        const res = await fetch(BASE + '/', { redirect: 'manual' });
        assert.equal(res.status, 302);
        assert.match(res.headers.get('location'), /login/);
    });

    test('les API renvoient 401 (pas une redirection) si non authentifié', async () => {
        const res = await fetch(`${BASE}/api/config`);
        assert.equal(res.status, 401);
    });

    test('un mauvais mot de passe est refusé', async () => {
        const { res } = await login('mauvais');
        // Redirige vers la page de connexion stylée avec un marqueur d'erreur,
        // plutôt qu'une page 401 brute.
        assert.equal(res.status, 302);
        assert.match(res.headers.get('location') || '', /login\.html\?error/);
    });

    test('/api/public-theme est accessible SANS connexion mais n\'expose que le thème', async () => {
        const res = await fetch(`${BASE}/api/public-theme`);   // aucun cookie
        assert.equal(res.status, 200, 'la page de login doit pouvoir lire le thème');

        const data = await res.json();
        // Il habille le login : uniquement thème + titre + favicon.
        assert.deepEqual(Object.keys(data).sort(), ['favicon', 'theme', 'title']);
        // Surtout PAS de pages, de widgets, de comptes.
        assert.equal(data.pages, undefined);
        assert.equal(data.users, undefined);
    });

    test('un bon mot de passe ouvre une session', async () => {
        const { res, cookie } = await login();
        assert.equal(res.status, 302);
        assert.ok(cookie.startsWith('osm.dashboard.sid='), 'cookie suffixé par outil (§8)');
    });

    test('le cookie est httpOnly et sameSite=lax (S13)', async () => {
        const { res } = await login();
        const raw = res.headers.get('set-cookie');
        assert.match(raw, /HttpOnly/i);
        assert.match(raw, /SameSite=Lax/i);
        assert.match(raw, /osm\.dashboard\.sid/, 'cookie suffixé par outil');
    });
});

describe('Sessions persistantes', () => {
    test('la session est réutilisable sur les requêtes suivantes', async () => {
        const { cookie } = await login();
        const res = await fetch(`${BASE}/api/config`, { headers: { cookie } });
        assert.equal(res.status, 200);
    });

    test('sessions.json est écrit sur le disque', async () => {
        await login();
        await new Promise(r => setTimeout(r, 1300));   // le flush est débouncé
        assert.ok(fs.existsSync(path.join(workdir, 'sessions.json')), 'sessions.json doit exister');
    });

    test('le logout invalide la session', async () => {
        const { cookie } = await login();
        await fetch(`${BASE}/logout`, { headers: { cookie }, redirect: 'manual' });

        const res = await fetch(`${BASE}/api/config`, { headers: { cookie } });
        assert.equal(res.status, 401);
    });
});

describe('Fichiers sensibles non exposés', () => {
    test('server.js, config.json et sessions.json ne sont pas servis', async () => {
        for (const f of ['/server.js', '/config.json', '/sessions.json', '/package.json']) {
            const res = await fetch(BASE + f);
            assert.equal(res.status, 404, `${f} ne doit PAS être téléchargeable`);
        }
    });

    test('les fichiers publics sont servis', async () => {
        const { cookie } = await login();
        for (const f of ['/app.js', '/osm-core.js', '/style.css', '/docs.html']) {
            const res = await fetch(BASE + f, { headers: { cookie } });
            assert.equal(res.status, 200, `${f} doit être servi`);
        }
    });
});

describe('API config', () => {
    test('refuse une config malformée (400)', async () => {
        const { cookie, csrf } = await login();
        const res = await fetch(`${BASE}/api/config`, {
            method: 'POST',
            headers: { cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
            body: JSON.stringify({ pages: 'pas-un-tableau' })
        });
        assert.equal(res.status, 400);
    });

    test('accepte une config valide et la relit à l\'identique', async () => {
        const { cookie, csrf } = await login();
        const cfg = { meta: { title: 'T' }, theme: {}, pages: [{ id: 'p1', name: 'A', blocks: [] }] };

        const post = await fetch(`${BASE}/api/config`, {
            method: 'POST',
            headers: { cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
            body: JSON.stringify(cfg)
        });
        assert.equal(post.status, 200);

        const got = await (await fetch(`${BASE}/api/config`, { headers: { cookie } })).json();
        assert.equal(got.meta.title, 'T');
    });

    test('refuse une écriture sans jeton CSRF (S3, 403)', async () => {
        const { cookie } = await login();   // session valide, mais pas de jeton envoyé
        const res = await fetch(`${BASE}/api/config`, {
            method: 'POST',
            headers: { cookie, 'Content-Type': 'application/json' },
            body: JSON.stringify({ meta: {}, theme: {}, pages: [{ id: 'p', name: 'A', blocks: [] }] })
        });
        assert.equal(res.status, 403, 'sans X-CSRF-Token, l\'écriture est refusée');
    });
});

describe('En-têtes de sécurité', () => {
    test('CSP, nosniff et Referrer-Policy sont présents', async () => {
        const res = await fetch(`${BASE}/login.html`);
        assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
        assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    });

    test('X-Powered-By est masqué', async () => {
        const res = await fetch(`${BASE}/login.html`);
        assert.equal(res.headers.get('x-powered-by'), null);
    });
});
