/**
 * Installation en une commande : en production, sans SESSION_SECRET ni
 * ADMIN_PASS_HASH, le serveur doit démarrer, créer le compte admin marqué
 * « mot de passe par défaut » et conserver un secret de session stable.
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

function startServer(dataDir, port, extraEnv = {}) {
    const env = { ...process.env, NODE_ENV: 'production', OSM_DATA_DIR: dataDir, PORT: String(port) };
    for (const k of ['SESSION_SECRET', 'ADMIN_PASS_HASH', 'DASHBOARD_PASS_HASH', 'OSM_PASS_HASH', 'DASHY_PASS_HASH',
        'ADMIN_PASS', 'DASHBOARD_PASS', 'OSM_PASS', 'DASHY_PASS']) delete env[k];
    Object.assign(env, extraEnv);
    const child = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const ready = new Promise((resolve, reject) => {
        const onData = (d) => { out += d; if (out.includes('prêt sur')) resolve(); };
        child.stdout.on('data', onData);
        child.stderr.on('data', onData);
        child.on('exit', (code) => reject(new Error(`Serveur arrêté (code ${code}) :\n${out}`)));
        setTimeout(() => reject(new Error('Démarrage trop long :\n' + out)), 15000).unref();
    });
    return { child, ready, output: () => out };
}

function stop(child) {
    return new Promise((resolve) => {
        if (child.exitCode !== null) return resolve();
        child.removeAllListeners('exit');
        child.on('exit', () => resolve());
        child.kill();
    });
}

test('production sans configuration : démarre, admin par défaut, secret conservé', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'osm-dash-firstrun-'));
    const port = 3900 + Math.floor(Math.random() * 90);
    try {
        const first = startServer(dataDir, port);
        await first.ready;

        const secretFile = path.join(dataDir, '.session-secret');
        const secret = fs.readFileSync(secretFile, 'utf8').trim();
        assert.ok(secret.length >= 64, 'secret généré');
        if (process.platform !== 'win32') {
            assert.strictEqual(fs.statSync(secretFile).mode & 0o777, 0o600, 'lisible par le seul propriétaire');
        }

        // seedAdmin est asynchrone : on attend que users.json soit écrit.
        const usersFile = path.join(dataDir, 'users.json');
        for (let i = 0; i < 50 && !fs.existsSync(usersFile); i++) await new Promise(r => setTimeout(r, 50));
        const stored = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
        const list = Array.isArray(stored) ? stored : stored.users;
        assert.strictEqual(list.length, 1);
        assert.strictEqual(list[0].username, 'admin');
        assert.strictEqual(list[0].role, 'admin');
        assert.strictEqual(list[0].defaultPassword, true, 'l\'assistant de premier lancement doit s\'ouvrir');

        // La page de connexion répond.
        const res = await fetch(`http://127.0.0.1:${port}/login.html`);
        assert.strictEqual(res.status, 200);
        await stop(first.child);

        // Redémarrage : même secret (les sessions survivent).
        const second = startServer(dataDir, port);
        await second.ready;
        assert.strictEqual(fs.readFileSync(secretFile, 'utf8').trim(), secret);
        await stop(second.child);
    } finally {
        fs.rmSync(dataDir, { recursive: true, force: true });
    }
});

test('SESSION_SECRET imposé : aucun fichier de secret n\'est écrit', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'osm-dash-firstrun-'));
    const port = 3990 + Math.floor(Math.random() * 9);
    try {
        const srv = startServer(dataDir, port, { SESSION_SECRET: 'a'.repeat(64) });
        await srv.ready;
        assert.ok(!fs.existsSync(path.join(dataDir, '.session-secret')));
        await stop(srv.child);
    } finally {
        fs.rmSync(dataDir, { recursive: true, force: true });
    }
});
