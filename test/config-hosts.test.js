const { test, describe } = require('node:test');
const assert = require('node:assert');
const { hostOf, collectConfigHosts, isKnownHost } = require('../lib/config-hosts');
const { createGuard } = require('../lib/ssrf');

describe('config-hosts', () => {
    test('hostOf reconnaît les URL avec ou sans schéma', () => {
        assert.equal(hostOf('https://Exemple.fr/a?b'), 'exemple.fr');
        assert.equal(hostOf('osintframework.com'), 'osintframework.com');
        assert.equal(hostOf('http://192.168.1.2:8080'), '192.168.1.2:8080');
        assert.equal(hostOf('Paris'), null);
        assert.equal(hostOf('javascript:alert(1)'), null);
    });

    test('collecte les hôtes de toute la config, sauf les secrets', () => {
        const hosts = collectConfigHosts({
            alerts: { webhookUrl: 'https://hook.secret/x' },
            pages: [{ blocks: [{ url: 'http://nas.lan:5000', token: 'https://pas-un-hote.fr', links: [{ url: 'github.com' }] }] }]
        });
        assert.ok(hosts.has('nas.lan:5000'));
        assert.ok(hosts.has('github.com'));
        assert.ok(!hosts.has('hook.secret'));
        assert.ok(!hosts.has('pas-un-hote.fr'));
        assert.ok(isKnownHost(hosts, 'http://nas.lan:5000/autre/chemin'));
        assert.ok(!isKnownHost(hosts, 'http://nas.lan:22/'), 'le port compte');
        assert.ok(!isKnownHost(hosts, 'http://10.0.0.1/'));
    });
});

describe('anti-SSRF : métadonnées cloud', () => {
    test('toujours refusées, même avec ALLOW_PRIVATE_NET ou une liste blanche', async () => {
        for (const g of [createGuard({ allowPrivate: true }), createGuard({ allowlist: ['169.254.169.254', 'metadata.google.internal'] })]) {
            await assert.rejects(() => g.assertSafeUrl('http://169.254.169.254/latest/meta-data/'), /métadonnées/);
            await assert.rejects(() => g.assertSafeUrl('http://metadata.google.internal/'), /métadonnées/);
        }
    });
});
