/**
 * Store de sessions : il remplace le MemoryStore d'express-session, qui fuit
 * en mémoire et perd tout au redémarrage. Ces deux points sont testés ici.
 */
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { FileSessionStore } = require('../lib/common/session');

const tmp = () => path.join(os.tmpdir(), `osm-sess-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
const get = (store, sid) => new Promise(r => store.get(sid, (e, d) => r(d)));
const set = (store, sid, data) => new Promise(r => store.set(sid, data, () => r()));

const session = (maxAge = 60000) => ({ cookie: { maxAge }, loggedIn: true, user: 'admin' });

describe('FileSessionStore', () => {
    test('stocke et relit une session', async () => {
        const store = new FileSessionStore({ file: tmp(), flushMs: 0 });
        await set(store, 'abc', session());

        const s = await get(store, 'abc');
        assert.equal(s.loggedIn, true);
        assert.equal(s.user, 'admin');
    });

    test('renvoie null pour une session inconnue', async () => {
        const store = new FileSessionStore({ file: tmp() });
        assert.equal(await get(store, 'jamais-vu'), null);
    });

    test('destroy supprime la session', async () => {
        const store = new FileSessionStore({ file: tmp(), flushMs: 0 });
        await set(store, 'abc', session());
        store.destroy('abc', () => { });
        assert.equal(await get(store, 'abc'), null);
    });

    test('une session expirée n\'est pas rendue', async () => {
        const store = new FileSessionStore({ file: tmp(), flushMs: 0 });
        await set(store, 'vieille', session(-1000));   // déjà expirée
        assert.equal(await get(store, 'vieille'), null);
    });

    test('prune() purge les expirées — ce que MemoryStore ne fait jamais', async () => {
        const store = new FileSessionStore({ file: tmp(), flushMs: 0 });
        await set(store, 'vivante', session(60000));
        await set(store, 'morte1', session(-1));
        await set(store, 'morte2', session(-1));

        assert.equal(store.sessions.size, 3);
        assert.equal(store.prune(), 2, 'doit avoir purgé 2 sessions');
        assert.equal(store.sessions.size, 1);
    });

    test('touch() prolonge sans réécrire les données', async () => {
        const store = new FileSessionStore({ file: tmp(), flushMs: 0 });
        await set(store, 'abc', session(1000));
        const avant = store.sessions.get('abc').expires;

        store.touch('abc', { cookie: { maxAge: 60000 } }, () => { });
        assert.ok(store.sessions.get('abc').expires > avant);
        assert.equal((await get(store, 'abc')).user, 'admin', 'les données restent intactes');
    });

    test('les sessions survivent à un redémarrage', async () => {
        const file = tmp();
        const s1 = new FileSessionStore({ file, flushMs: 0 });
        await set(s1, 'persistante', session());
        await s1._flush();

        // Nouveau process simulé : on relit depuis le disque
        const s2 = new FileSessionStore({ file });
        assert.equal((await get(s2, 'persistante')).user, 'admin');
        fs.unlinkSync(file);
    });

    test('les sessions expirées ne sont pas rechargées au démarrage', async () => {
        const file = tmp();
        const s1 = new FileSessionStore({ file, flushMs: 0 });
        await set(s1, 'morte', session(-1));
        await set(s1, 'vivante', session(60000));
        await s1._flush();

        const s2 = new FileSessionStore({ file });
        assert.equal(s2.sessions.size, 1);
        assert.equal(await get(s2, 'morte'), null);
        fs.unlinkSync(file);
    });

    test('un fichier corrompu ne fait pas planter le démarrage', () => {
        const file = tmp();
        fs.writeFileSync(file, '{{{ pas du json');
        assert.doesNotThrow(() => new FileSessionStore({ file }));
        fs.unlinkSync(file);
    });

    test('get() renvoie une copie : muter le résultat ne corrompt pas le store', async () => {
        const store = new FileSessionStore({ file: tmp(), flushMs: 0 });
        await set(store, 'abc', session());

        const s = await get(store, 'abc');
        s.loggedIn = false;                       // un middleware pourrait faire ça
        assert.equal((await get(store, 'abc')).loggedIn, true, 'le store ne doit pas avoir bougé');
    });

    test('length() et clear()', async () => {
        const store = new FileSessionStore({ file: tmp(), flushMs: 0 });
        await set(store, 'a', session());
        await set(store, 'b', session());

        await new Promise(r => store.length((e, n) => { assert.equal(n, 2); r(); }));
        store.clear(() => { });
        assert.equal(store.sessions.size, 0);
    });
});
