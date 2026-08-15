/**
 * Magasin d'utilisateurs.
 *
 * Les tests les plus importants du projet : un garde-fou manquant ici, et
 * quelqu'un se verrouille dehors de son propre dashboard, ou s'octroie
 * des droits qu'il n'a pas.
 */
const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { UserStore, can, canSeeSystem, ROLES } = require('../lib/users');
const { hashPassword } = require('../lib/password');

const tmpFile = () => path.join(os.tmpdir(), `users-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
const PWD = 'motdepasse123';

/** Store avec un admin + les rôles demandés. */
async function makeStore(extra = []) {
    const s = new UserStore(tmpFile());
    await s.seedAdmin('admin', hashPassword(PWD));
    for (const [username, role] of extra) await s.create({ username, password: PWD, role });
    return s;
}

describe('Capacités par rôle', () => {
    test('seul l\'admin gère les comptes', () => {
        assert.equal(can({ role: 'admin' }, 'manageUsers'), true);
        assert.equal(can({ role: 'editor' }, 'manageUsers'), false);
        assert.equal(can({ role: 'viewer' }, 'manageUsers'), false);
    });

    test('le lecteur ne peut pas modifier le dashboard', () => {
        assert.equal(can({ role: 'editor' }, 'editDashboard'), true);
        assert.equal(can({ role: 'viewer' }, 'editDashboard'), false);
    });

    test('tous les rôles peuvent lire le dashboard', () => {
        ROLES.forEach(role => assert.equal(can({ role }, 'readDashboard'), true));
    });

    test('un rôle inconnu n\'a aucune capacité', () => {
        assert.equal(can({ role: 'superuser' }, 'editDashboard'), false);
        assert.equal(can(null, 'readDashboard'), false);
    });

    test('les widgets système sont fermés au lecteur par défaut', () => {
        assert.equal(canSeeSystem({ role: 'viewer' }), false);
        assert.equal(canSeeSystem({ role: 'editor' }), true);
        assert.equal(canSeeSystem({ role: 'admin' }), true);
    });

    test('mais l\'admin peut ouvrir cet accès à un lecteur précis', () => {
        assert.equal(canSeeSystem({ role: 'viewer', canSeeSystem: true }), true);
        assert.equal(canSeeSystem({ role: 'editor', canSeeSystem: false }), false);
    });
});

describe('Création', () => {
    test('le premier compte créé est admin', async () => {
        const s = new UserStore(tmpFile());
        const u = await s.seedAdmin('admin', hashPassword(PWD));
        assert.equal(u.role, 'admin');
        assert.equal(s.count(), 1);
    });

    test('seedAdmin ne fait rien si des comptes existent déjà', async () => {
        const s = await makeStore();
        assert.equal(await s.seedAdmin('autre', hashPassword(PWD)), null);
        assert.equal(s.count(), 1);
    });

    test('refuse un nom d\'utilisateur en doublon (insensible à la casse)', async () => {
        const s = await makeStore();
        await assert.rejects(() => s.create({ username: 'ADMIN', password: PWD }), /existe déjà/);
    });

    test('refuse un nom invalide', async () => {
        const s = await makeStore();
        for (const bad of ['ab', 'avec espace', '', 'x'.repeat(40)]) {
            await assert.rejects(() => s.create({ username: bad, password: PWD }), /invalide/);
        }
    });

    test('refuse un mot de passe trop court', async () => {
        const s = await makeStore();
        await assert.rejects(() => s.create({ username: 'bob', password: '123' }), /8 caractères/);
    });

    test('refuse un rôle inconnu', async () => {
        const s = await makeStore();
        await assert.rejects(() => s.create({ username: 'bob', password: PWD, role: 'root' }), /Rôle inconnu/);
    });

    test('le rôle par défaut est le plus restrictif', async () => {
        const s = await makeStore();
        const u = await s.create({ username: 'bob', password: PWD });
        assert.equal(u.role, 'viewer');
    });

    test('ne fuite jamais le hash du mot de passe', async () => {
        const s = await makeStore([['bob', 'editor']]);
        s.all().forEach(u => {
            assert.equal(u.passwordHash, undefined, 'le hash ne doit jamais sortir');
            assert.equal(u.sessionEpoch, undefined);
        });
    });
});

describe('Authentification', () => {
    test('accepte les bons identifiants', async () => {
        const s = await makeStore();
        assert.ok(s.authenticate('admin', PWD));
    });

    test('refuse un mauvais mot de passe et un compte inconnu', async () => {
        const s = await makeStore();
        assert.equal(s.authenticate('admin', 'faux'), null);
        assert.equal(s.authenticate('fantome', PWD), null);
    });

    test('un compte désactivé ne peut plus se connecter', async () => {
        const s = await makeStore([['bob', 'editor']]);
        const bob = s.byUsername('bob');
        await s.update(s.byUsername('admin').id, bob.id, { disabled: true });
        assert.equal(s.authenticate('bob', PWD), null);
    });
});

describe('Invalidation des sessions', () => {
    test('une session reste valide tant que rien ne change', async () => {
        const s = await makeStore([['bob', 'editor']]);
        const bob = s.byUsername('bob');
        assert.equal(s.isSessionValid(bob.id, bob.sessionEpoch), true);
    });

    test('changer le rôle invalide les sessions ouvertes IMMÉDIATEMENT', async () => {
        const s = await makeStore([['bob', 'editor']]);
        const bob = s.byUsername('bob');
        const epoch = bob.sessionEpoch;

        await s.update(s.byUsername('admin').id, bob.id, { role: 'viewer' });
        assert.equal(s.isSessionValid(bob.id, epoch), false,
            'sinon Bob garderait ses droits d\'éditeur jusqu\'à sa reconnexion');
    });

    test('changer le mot de passe invalide les sessions', async () => {
        const s = await makeStore([['bob', 'editor']]);
        const bob = s.byUsername('bob');
        const epoch = bob.sessionEpoch;

        await s.update(s.byUsername('admin').id, bob.id, { password: 'nouveaumotdepasse' });
        assert.equal(s.isSessionValid(bob.id, epoch), false);
    });

    test('désactiver un compte invalide ses sessions', async () => {
        const s = await makeStore([['bob', 'editor']]);
        const bob = s.byUsername('bob');
        const epoch = bob.sessionEpoch;

        await s.update(s.byUsername('admin').id, bob.id, { disabled: true });
        assert.equal(s.isSessionValid(bob.id, epoch), false);
    });
});

describe('Garde-fous anti-verrouillage', () => {
    test('on ne peut pas changer son propre rôle', async () => {
        const s = await makeStore();
        const admin = s.byUsername('admin');
        await assert.rejects(() => s.update(admin.id, admin.id, { role: 'viewer' }),
            /son propre rôle/);
    });

    test('on ne peut pas rétrograder le dernier administrateur', async () => {
        const s = await makeStore([['bob', 'admin']]);
        const bob = s.byUsername('bob');
        const admin = s.byUsername('admin');

        // Bob rétrograde l'admin : possible, il reste Bob.
        await s.update(bob.id, admin.id, { role: 'editor' });
        assert.equal(s.admins().length, 1);

        // Mais plus personne ne peut rétrograder Bob : il serait le dernier.
        await assert.rejects(() => s.update(admin.id, bob.id, { role: 'viewer' }),
            /dernier administrateur/);
    });

    test('on ne peut pas supprimer le dernier administrateur', async () => {
        const s = await makeStore([['bob', 'editor']]);
        const admin = s.byUsername('admin');
        await assert.rejects(() => s.remove(s.byUsername('bob').id, admin.id),
            /dernier administrateur/);
    });

    test('on ne peut pas désactiver le dernier administrateur', async () => {
        const s = await makeStore([['bob', 'editor']]);
        const admin = s.byUsername('admin');
        await assert.rejects(() => s.update(s.byUsername('bob').id, admin.id, { disabled: true }),
            /dernier administrateur/);
    });

    test('on ne peut ni se supprimer ni se désactiver soi-même', async () => {
        const s = await makeStore([['bob', 'admin']]);
        const admin = s.byUsername('admin');
        await assert.rejects(() => s.remove(admin.id, admin.id), /son propre compte/);
        await assert.rejects(() => s.update(admin.id, admin.id, { disabled: true }), /son propre compte/);
    });
});

describe('Mot de passe personnel', () => {
    test('exige l\'ancien mot de passe', async () => {
        const s = await makeStore();
        const admin = s.byUsername('admin');
        await assert.rejects(() => s.changeOwnPassword(admin.id, 'faux', 'nouveaumotdepasse'),
            /actuel incorrect/);
    });

    test('change bien le mot de passe et invalide les autres sessions', async () => {
        const s = await makeStore();
        const admin = s.byUsername('admin');
        const epoch = admin.sessionEpoch;

        await s.changeOwnPassword(admin.id, PWD, 'nouveaumotdepasse');
        assert.ok(s.authenticate('admin', 'nouveaumotdepasse'));
        assert.equal(s.authenticate('admin', PWD), null);
        assert.equal(s.isSessionValid(admin.id, epoch), false);
    });
});

describe('Persistance', () => {
    test('les comptes survivent à un redémarrage', async () => {
        const file = tmpFile();
        const s1 = new UserStore(file);
        await s1.seedAdmin('admin', hashPassword(PWD));
        await s1.create({ username: 'bob', password: PWD, role: 'editor' });

        const s2 = new UserStore(file);
        assert.equal(s2.count(), 2);
        assert.equal(s2.byUsername('bob').role, 'editor');
        fs.unlinkSync(file);
    });

    test('un fichier corrompu ne fait pas planter le démarrage', () => {
        const file = tmpFile();
        fs.writeFileSync(file, 'pas du json {{{');
        assert.doesNotThrow(() => new UserStore(file));
        fs.unlinkSync(file);
    });
});
