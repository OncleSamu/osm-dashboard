/**
 * Moteur d'alertes — sources injectées, donc zéro réseau et résultats déterministes.
 */
const { test, describe } = require('node:test');
const assert = require('node:assert');
const { evaluateAlerts, mergeRules, DEFAULT_RULES } = require('../lib/alerts');

const NOW = new Date('2026-01-01T00:00:00Z').getTime();
const inDays = (n) => new Date(NOW + n * 86400000).toISOString();

const cfgWith = (blocks, alerts) => ({
    pages: [{ id: 'p1', name: 'Accueil', blocks }],
    alerts
});

describe('mergeRules', () => {
    test('complète avec les valeurs par défaut', () => {
        const r = mergeRules({ disk: { threshold: 70 } });
        assert.equal(r.disk.threshold, 70);
        assert.equal(r.disk.on, true, 'le champ absent garde sa valeur par défaut');
        assert.deepEqual(r.docker, DEFAULT_RULES.docker);
    });
    test('sans argument, renvoie les défauts', () => {
        assert.deepEqual(mergeRules(), DEFAULT_RULES);
    });
});

describe('Disques', () => {
    const blocks = [{ id: 'b1', type: 'disks' }];

    test('alerte au-delà du seuil', async () => {
        const a = await evaluateAlerts(cfgWith(blocks), {
            disks: async () => [{ mount: '/', percent: 93, freeGb: 10, totalGb: 250 }]
        }, NOW);
        assert.equal(a.length, 1);
        assert.equal(a[0].severity, 'warn');
        assert.match(a[0].title, /93 %/);
    });

    test('critique au-delà de 95 %', async () => {
        const a = await evaluateAlerts(cfgWith(blocks), {
            disks: async () => [{ mount: '/', percent: 97, freeGb: 2, totalGb: 250 }]
        }, NOW);
        assert.equal(a[0].severity, 'crit');
    });

    test('silence sous le seuil', async () => {
        const a = await evaluateAlerts(cfgWith(blocks), {
            disks: async () => [{ mount: '/', percent: 42, freeGb: 150, totalGb: 250 }]
        }, NOW);
        assert.equal(a.length, 0);
    });

    test('respecte un seuil personnalisé', async () => {
        const a = await evaluateAlerts(
            cfgWith(blocks, { rules: { disk: { on: true, threshold: 40 } } }),
            { disks: async () => [{ mount: '/', percent: 42, freeGb: 150, totalGb: 250 }] }, NOW);
        assert.equal(a.length, 1);
    });

    test('règle désactivée -> aucune alerte', async () => {
        const a = await evaluateAlerts(
            cfgWith(blocks, { rules: { disk: { on: false } } }),
            { disks: async () => [{ mount: '/', percent: 99, freeGb: 1, totalGb: 250 }] }, NOW);
        assert.equal(a.length, 0);
    });
});

describe('Sans widget correspondant, pas d\'alerte', () => {
    test('un dashboard vide ne produit rien, même avec des sources en panne', async () => {
        const a = await evaluateAlerts(cfgWith([]), {
            disks: async () => [{ mount: '/', percent: 99, freeGb: 1, totalGb: 250 }],
            docker: async () => [{ name: 'x', state: 'exited', status: 'Exited (1)' }]
        }, NOW);
        assert.equal(a.length, 0, 'les alertes suivent les widgets posés');
    });
});

describe('CPU / RAM', () => {
    const blocks = [{ id: 'b1', type: 'sysinfo' }];

    test('la règle CPU est désactivée par défaut', async () => {
        const a = await evaluateAlerts(cfgWith(blocks), {
            sysinfo: async () => ({ cpuLoad: 99, ramPercent: 10, cpuSupported: true })
        }, NOW);
        assert.equal(a.length, 0);
    });

    test('activée, elle remonte la charge', async () => {
        const a = await evaluateAlerts(cfgWith(blocks, { rules: { cpu: { on: true, threshold: 90 } } }), {
            sysinfo: async () => ({ cpuLoad: 95, ramPercent: 10, cpuSupported: true })
        }, NOW);
        assert.equal(a.length, 1);
        assert.equal(a[0].rule, 'cpu');
    });

    test('aucune alerte CPU sous Windows (loadavg toujours à 0)', async () => {
        const a = await evaluateAlerts(cfgWith(blocks, { rules: { cpu: { on: true, threshold: 1 } } }), {
            sysinfo: async () => ({ cpuLoad: 0, ramPercent: 10, cpuSupported: false })
        }, NOW);
        assert.equal(a.length, 0);
    });

    test('la RAM alerte par défaut', async () => {
        const a = await evaluateAlerts(cfgWith(blocks), {
            sysinfo: async () => ({ cpuLoad: 5, ramPercent: 96, ramUsed: '15', ramTotal: '16' })
        }, NOW);
        assert.equal(a[0].rule, 'ram');
        assert.equal(a[0].severity, 'crit');
    });
});

describe('Docker', () => {
    test('un conteneur arrêté est critique, un actif est ignoré', async () => {
        const a = await evaluateAlerts(cfgWith([{ id: 'b1', type: 'docker' }]), {
            docker: async () => [
                { name: 'nginx', state: 'running', status: 'Up 2 days' },
                { name: 'db', state: 'exited', status: 'Exited (1)' }
            ]
        }, NOW);
        assert.equal(a.length, 1);
        assert.equal(a[0].severity, 'crit');
        assert.match(a[0].title, /db/);
    });
});

describe('Ping / Kuma / StatPing', () => {
    test('un ping en échec alerte', async () => {
        const a = await evaluateAlerts(
            cfgWith([{ id: 'b1', type: 'status', title: 'NAS', url: 'https://nas.fr' }]),
            { ping: async () => ({ ok: false, error: 'Injoignable' }) }, NOW);
        assert.equal(a[0].severity, 'crit');
        assert.match(a[0].title, /NAS/);
    });

    test('un ping OK ne produit rien', async () => {
        const a = await evaluateAlerts(
            cfgWith([{ id: 'b1', type: 'status', url: 'https://ok.fr' }]),
            { ping: async () => ({ ok: true, status: 200 }) }, NOW);
        assert.equal(a.length, 0);
    });

    test('un moniteur Kuma down alerte', async () => {
        const a = await evaluateAlerts(
            cfgWith([{ id: 'b1', type: 'kuma', url: 'https://k/status/s' }]),
            { kuma: async () => [{ name: 'API', status: 'down', uptime24: 88 }] }, NOW);
        assert.equal(a[0].rule, 'kuma');
    });

    test('un service StatPing offline alerte', async () => {
        const a = await evaluateAlerts(
            cfgWith([{ id: 'b1', type: 'statping', url: 'https://sp' }]),
            { statping: async () => [{ name: 'Web', online: false }] }, NOW);
        assert.equal(a[0].rule, 'statping');
    });
});

describe('Domaines et échéances', () => {
    test('un domaine qui expire bientôt alerte', async () => {
        const a = await evaluateAlerts(
            cfgWith([{ id: 'b1', type: 'domain', url: 'exemple.fr' }]),
            { domain: async () => ({ domain: 'exemple.fr', expires: inDays(5), registrar: 'OVH' }) }, NOW);
        assert.equal(a[0].severity, 'crit', 'sous 7 jours -> critique');
        assert.match(a[0].title, /5 j/);
    });

    test('un domaine lointain ne produit rien', async () => {
        const a = await evaluateAlerts(
            cfgWith([{ id: 'b1', type: 'domain', url: 'exemple.fr' }]),
            { domain: async () => ({ domain: 'exemple.fr', expires: inDays(200) }) }, NOW);
        assert.equal(a.length, 0);
    });

    test('les échéances proches alertent, sans aucune requête', async () => {
        const a = await evaluateAlerts(cfgWith([{
            id: 'b1', type: 'deadlines',
            events: [
                { title: 'Certif SSL', date: inDays(3) },
                { title: 'Loin', date: inDays(60) }
            ]
        }]), {}, NOW);
        assert.equal(a.length, 1);
        assert.match(a[0].title, /Certif SSL/);
    });

    test('une échéance dépassée est critique', async () => {
        const a = await evaluateAlerts(cfgWith([{
            id: 'b1', type: 'deadlines', events: [{ title: 'Oublié', date: inDays(-2) }]
        }]), {}, NOW);
        assert.equal(a[0].severity, 'crit');
        assert.match(a[0].title, /retard/);
    });
});

describe('Robustesse et tri', () => {
    test('une source en panne n\'empêche pas les autres alertes', async () => {
        const a = await evaluateAlerts(
            cfgWith([{ id: 'b1', type: 'disks' }, { id: 'b2', type: 'docker' }]), {
            disks: async () => { throw new Error('Docker socket HS'); },
            docker: async () => [{ name: 'db', state: 'exited', status: 'Exited' }]
        }, NOW);
        assert.equal(a.length, 1, 'l\'alerte Docker doit survivre à l\'échec des disques');
    });

    test('les critiques sont triées en premier', async () => {
        const a = await evaluateAlerts(
            cfgWith([{ id: 'b1', type: 'disks' }, { id: 'b2', type: 'docker' }]), {
            disks: async () => [{ mount: '/', percent: 91, freeGb: 20, totalGb: 250 }],   // warn
            docker: async () => [{ name: 'db', state: 'exited', status: 'x' }]            // crit
        }, NOW);
        assert.equal(a[0].severity, 'crit');
        assert.equal(a[1].severity, 'warn');
    });

    test('alertes désactivées globalement -> tableau vide', async () => {
        const a = await evaluateAlerts(
            cfgWith([{ id: 'b1', type: 'docker' }], { enabled: false }),
            { docker: async () => [{ name: 'db', state: 'exited', status: 'x' }] }, NOW);
        assert.deepEqual(a, []);
    });

    test('chaque alerte a une clé stable (pas de doublon de notification)', async () => {
        const src = { docker: async () => [{ name: 'db', state: 'exited', status: 'x' }] };
        const cfg = cfgWith([{ id: 'b1', type: 'docker' }]);

        const a1 = await evaluateAlerts(cfg, src, NOW);
        const a2 = await evaluateAlerts(cfg, src, NOW + 60000);
        assert.equal(a1[0].key, a2[0].key);
    });
});

describe('Suite OSM', () => {
    test('signale un outil Suite OSM injoignable (crit)', async () => {
        const cfg = cfgWith([{ id: 'o1', type: 'osm-incident', tool: 'incident', title: 'OSM-INCIDENT' }]);
        const a = await evaluateAlerts(cfg, {
            osm: async () => ({ ok: false, status: 'down', error: 'Connexion refusée', metrics: [] })
        }, NOW);
        assert.equal(a.length, 1);
        assert.equal(a[0].rule, 'osm');
        assert.equal(a[0].severity, 'crit');
    });

    test('signale une métrique critique remontée par un outil OSM', async () => {
        const cfg = cfgWith([{ id: 'o2', type: 'osm-itam', tool: 'itam', title: 'OSM-ITAM' }]);
        const a = await evaluateAlerts(cfg, {
            osm: async () => ({
                ok: true, status: 'ok',
                metrics: [
                    { label: 'Actifs', value: 42, level: 'info' },
                    { label: 'Garanties expirées', value: 5, level: 'crit' }
                ]
            })
        }, NOW);
        assert.equal(a.length, 1);
        assert.equal(a[0].severity, 'crit');
        assert.match(a[0].title, /Garanties expirées/);
    });
});

describe('Échéances Kanban', () => {
    test('alerte sur les cartes en retard ou proches de l\'échéance', async () => {
        const cfg = {
            pages: [{
                id: 'kb1', name: 'Sprint', kind: 'kanban', blocks: [],
                columns: [{
                    id: 'c1', name: 'En cours', cards: [
                        { id: 'k1', text: 'Patch serveur', dueDate: inDays(-1).slice(0, 10), assignee: 'bob' },
                        { id: 'k2', text: 'Audit', dueDate: inDays(2).slice(0, 10) },
                        { id: 'k3', text: 'Lointain', dueDate: inDays(20).slice(0, 10) }
                    ]
                }]
            }]
        };
        const a = await evaluateAlerts(cfg, {}, NOW);
        assert.equal(a.length, 2);
        assert.equal(a[0].rule, 'kanban');
        assert.equal(a[0].severity, 'crit');
        assert.match(a[0].detail, /@bob/);
        assert.equal(a[1].severity, 'warn');
    });
});
