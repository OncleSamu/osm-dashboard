/**
 * Anti-SSRF — la protection la plus critique du projet.
 * Le résolveur DNS est simulé : aucun réseau, tests déterministes.
 */
const { test, describe } = require('node:test');
const assert = require('node:assert');
const { createGuard, isBlockedIp } = require('../lib/ssrf');

// Résolveur simulé : on décide nous-mêmes vers quoi chaque nom pointe.
const fakeLookup = (map) => async (host) => {
    if (!map[host]) throw new Error('NXDOMAIN');
    return map[host].map(address => ({ address }));
};

describe('isBlockedIp', () => {
    test('bloque les plages privées et loopback', () => {
        ['127.0.0.1', '10.0.0.5', '192.168.1.1', '172.16.0.1', '169.254.169.254', '0.0.0.0']
            .forEach(ip => assert.equal(isBlockedIp(ip), true, `${ip} devrait être bloquée`));
    });

    test('169.254.169.254 (métadonnées cloud) est bloquée', () => {
        assert.equal(isBlockedIp('169.254.169.254'), true);
    });

    test('laisse passer les IP publiques', () => {
        ['8.8.8.8', '1.1.1.1', '93.184.216.34']
            .forEach(ip => assert.equal(isBlockedIp(ip), false, `${ip} devrait passer`));
    });

    test('bloque le loopback et les plages privées IPv6', () => {
        ['::1', 'fe80::1', 'fc00::1', 'fd12::34']
            .forEach(ip => assert.equal(isBlockedIp(ip), true, `${ip} devrait être bloquée`));
    });

    test('bloque une IPv4 privée encapsulée en IPv6', () => {
        // Contournement classique : ::ffff:192.168.1.1
        assert.equal(isBlockedIp('::ffff:192.168.1.1'), true);
        assert.equal(isBlockedIp('::ffff:127.0.0.1'), true);
    });
});

describe('assertSafeUrl', () => {
    const guard = createGuard({ lookup: fakeLookup({ 'exemple.fr': ['93.184.216.34'] }) });

    test('accepte une URL publique', async () => {
        const u = await guard.assertSafeUrl('https://exemple.fr/feed');
        assert.equal(u.hostname, 'exemple.fr');
    });

    test('refuse les protocoles non http(s)', async () => {
        for (const url of ['file:///etc/passwd', 'gopher://x', 'javascript:alert(1)']) {
            await assert.rejects(() => guard.assertSafeUrl(url), /http/i);
        }
    });

    test('refuse une IP interne littérale (IPv4 et IPv6 avec crochets)', async () => {
        await assert.rejects(() => guard.assertSafeUrl('http://192.168.1.1/'), /interne/i);
        await assert.rejects(() => guard.assertSafeUrl('http://169.254.169.254/'), /interne/i);
        await assert.rejects(() => guard.assertSafeUrl('http://[::1]:3000/'), /interne/i);
        await assert.rejects(() => guard.assertSafeUrl('http://[::ffff:127.0.0.1]/'), /interne/i);
        await assert.rejects(() => guard.assertSafeUrl('http://[::ffff:169.254.169.254]/'), /interne/i);
        await assert.rejects(() => guard.assertSafeUrl('http://[fe80::1]/'), /interne/i);
    });

    test('refuse localhost et les TLD internes', async () => {
        for (const url of ['http://localhost:8080', 'http://nas.local', 'http://x.internal']) {
            await assert.rejects(() => guard.assertSafeUrl(url), /interne/i);
        }
    });

    test('refuse les identifiants dans l\'URL', async () => {
        await assert.rejects(() => guard.assertSafeUrl('http://user:pass@exemple.fr'), /Identifiants/i);
    });

    test('refuse un nom public qui résout vers une IP interne (DNS rebinding)', async () => {
        const g = createGuard({ lookup: fakeLookup({ 'piege.fr': ['127.0.0.1'] }) });
        await assert.rejects(() => g.assertSafeUrl('http://piege.fr'), /interne/i);
    });

    test('refuse si UNE SEULE des IP résolues est interne', async () => {
        // Une réponse DNS mixte ne doit pas passer sous prétexte que la 1re IP est publique.
        const g = createGuard({ lookup: fakeLookup({ 'mixte.fr': ['8.8.8.8', '10.0.0.1'] }) });
        await assert.rejects(() => g.assertSafeUrl('http://mixte.fr'), /interne/i);
    });

    test('ALLOW_PRIVATE_NET autorise le réseau local', async () => {
        const g = createGuard({ allowPrivate: true });
        const u = await g.assertSafeUrl('http://192.168.1.10:8080/');
        assert.equal(u.hostname, '192.168.1.10');
    });

    test('la liste blanche court-circuite tout le reste', async () => {
        const g = createGuard({ allowlist: ['nas.lan'] });
        assert.ok(await g.assertSafeUrl('http://nas.lan/'));
        assert.ok(await g.assertSafeUrl('http://sub.nas.lan/'));       // sous-domaines inclus
        await assert.rejects(() => g.assertSafeUrl('https://exemple.fr'), /non autorisé/i);
    });
});
