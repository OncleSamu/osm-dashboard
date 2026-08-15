/**
 * Parseur RSS/Atom maison : il remplace rss2json.com, il a intérêt à être correct.
 */
const { test, describe } = require('node:test');
const assert = require('node:assert');
const { parseFeed, isFeed, decodeEntities, stripTags } = require('../lib/feed');

const RSS = `<?xml version="1.0"?>
<rss version="2.0"><channel>
  <title>Mon Flux</title>
  <item>
    <title>Premier &amp; unique</title>
    <link>https://exemple.fr/a</link>
    <pubDate>Mon, 06 Jan 2025 10:00:00 GMT</pubDate>
    <description><![CDATA[<p>Du <b>HTML</b> dedans</p>]]></description>
  </item>
  <item>
    <title><![CDATA[Deuxième]]></title>
    <link>https://exemple.fr/b</link>
  </item>
</channel></rss>`;

const ATOM = `<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Flux Atom</title>
  <entry>
    <title>Article Atom</title>
    <link rel="alternate" href="https://exemple.fr/atom-1"/>
    <updated>2025-02-01T12:00:00Z</updated>
    <summary>Résumé</summary>
  </entry>
</feed>`;

describe('isFeed', () => {
    test('reconnaît RSS, Atom et RDF', () => {
        assert.ok(isFeed(RSS));
        assert.ok(isFeed(ATOM));
        assert.ok(isFeed('<rdf:RDF xmlns="x"></rdf:RDF>'));
    });
    test('rejette une page HTML ordinaire', () => {
        assert.equal(isFeed('<!DOCTYPE html><html><body>Bonjour</body></html>'), false);
    });
});

describe('parseFeed — RSS 2.0', () => {
    const feed = parseFeed(RSS);

    test('extrait le titre du flux', () => assert.equal(feed.title, 'Mon Flux'));
    test('extrait tous les articles', () => assert.equal(feed.items.length, 2));

    test('décode les entités HTML des titres', () => {
        assert.equal(feed.items[0].title, 'Premier & unique');
    });

    test('déballe le CDATA', () => {
        assert.equal(feed.items[1].title, 'Deuxième');
    });

    test('normalise la date en ISO', () => {
        assert.equal(feed.items[0].date, '2025-01-06T10:00:00.000Z');
    });

    test('date absente -> null (pas de NaN ni de crash)', () => {
        assert.equal(feed.items[1].date, null);
    });

    test('retire le HTML des descriptions', () => {
        assert.equal(feed.items[0].summary, 'Du HTML dedans');
        assert.ok(!feed.items[0].summary.includes('<'));
    });
});

describe('parseFeed — Atom', () => {
    const feed = parseFeed(ATOM);

    test('lit le lien depuis l\'attribut href', () => {
        assert.equal(feed.items[0].link, 'https://exemple.fr/atom-1');
    });
    test('lit updated comme date', () => {
        assert.equal(feed.items[0].date, '2025-02-01T12:00:00.000Z');
    });
});

describe('robustesse', () => {
    test('flux vide -> aucun article, pas d\'exception', () => {
        assert.deepEqual(parseFeed('<rss><channel><title>Vide</title></channel></rss>').items, []);
    });
    test('XML tronqué ne lève pas', () => {
        assert.doesNotThrow(() => parseFeed('<rss><channel><item><title>Cou'));
    });
    test('décode les entités numériques', () => {
        assert.equal(decodeEntities('caf&#233; &#x26; th&#233;'), 'café & thé');
    });
    test('stripTags neutralise les balises', () => {
        assert.equal(stripTags('<script>alert(1)</script>ok'), 'alert(1) ok');
    });
});

/* ==================================================================
 * Enrichissement sécurité (widget CVE)
 * ================================================================== */
const {
    extractCves, extractCertRef, guessSeverity, extractProduct, enrichSecurity
} = require('../lib/feed');

describe('extractCves', () => {
    test('extrait, dédoublonne et trie les identifiants', () => {
        assert.deepEqual(
            extractCves('Corrige CVE-2025-5678, CVE-2025-1234 et encore CVE-2025-1234'),
            ['CVE-2025-1234', 'CVE-2025-5678']);
    });
    test('insensible à la casse', () => {
        assert.deepEqual(extractCves('cve-2024-0001'), ['CVE-2024-0001']);
    });
    test('rien à extraire -> tableau vide', () => {
        assert.deepEqual(extractCves('Bulletin hebdomadaire'), []);
    });
});

describe('extractCertRef', () => {
    test('distingue une alerte d\'un avis', () => {
        assert.equal(extractCertRef('CERTFR-2025-ALE-003').kind, 'ALE');
        assert.equal(extractCertRef('CERTFR-2025-AVI-451').kind, 'AVI');
    });
    test('renvoie null si absent', () => {
        assert.equal(extractCertRef('rien ici'), null);
    });
});

describe('guessSeverity', () => {
    test('critique : exploitation active', () => {
        assert.equal(guessSeverity('Faille activement exploitée dans la nature'), 'crit');
        assert.equal(guessSeverity('Un zero-day découvert'), 'crit');
    });
    test('élevée : exécution de code à distance, élévation de privilèges', () => {
        assert.equal(guessSeverity('Permet une exécution de code arbitraire à distance'), 'high');
        assert.equal(guessSeverity('Une élévation de privilèges est possible'), 'high');
    });
    test('moyenne : déni de service, XSS', () => {
        assert.equal(guessSeverity('Provoque un déni de service'), 'medium');
        assert.equal(guessSeverity('Faille XSS détectée'), 'medium');
    });
    test('info : rien de significatif', () => {
        assert.equal(guessSeverity('Bulletin d\'actualité du mois'), 'info');
    });

    test('une ALERTE CERT-FR ne descend jamais sous « élevée »', () => {
        // Le point clé : une alerte concerne par définition une faille exploitée
        // ou imminente. Même formulée platement, elle ne peut pas être « info ».
        assert.equal(guessSeverity('Vulnérabilité dans Apache Tomcat', 'ALE'), 'high');
        assert.equal(guessSeverity('Provoque un déni de service', 'ALE'), 'high');
    });

    test('mais une alerte réellement critique reste critique', () => {
        assert.equal(guessSeverity('Faille activement exploitée', 'ALE'), 'crit');
    });

    test('un simple AVIS suit le vocabulaire, sans plancher', () => {
        assert.equal(guessSeverity('Vulnérabilité dans Grafana', 'AVI'), 'info');
    });
});

describe('extractProduct', () => {
    test('isole le produit du titre CERT-FR', () => {
        assert.equal(extractProduct('Vulnérabilité dans Fortinet FortiOS'), 'Fortinet FortiOS');
        assert.equal(extractProduct('Multiples vulnérabilités dans le noyau Linux'), 'noyau Linux');
    });
    test('retire une parenthèse finale', () => {
        assert.equal(extractProduct('Vulnérabilité dans Grafana (mise à jour)'), 'Grafana');
    });
    test('titre sans « dans » -> null', () => {
        assert.equal(extractProduct('Bulletin hebdomadaire'), null);
    });
});

describe('enrichSecurity', () => {
    const feed = parseFeed(`<rss><channel><title>CERT-FR</title>
        <item><title>Vulnérabilité dans Fortinet FortiOS</title><link>https://c/1</link>
              <description>CERTFR-2025-ALE-003 - activement exploitée. CVE-2025-9999</description></item>
        <item><title>Multiples vulnérabilités dans le noyau Linux</title><link>https://c/2</link>
              <description>CERTFR-2025-AVI-451 - déni de service. CVE-2025-1234, CVE-2025-5678</description></item>
        <item><title>Bulletin d'actualité</title><link>https://c/3</link><description>Revue</description></item>
    </channel></rss>`);

    const enriched = enrichSecurity(feed);

    test('classe correctement chaque publication', () => {
        assert.deepEqual(enriched.items.map(i => i.severity), ['crit', 'medium', 'info']);
    });
    test('compte par gravité', () => {
        assert.deepEqual(enriched.counts, { crit: 1, high: 0, medium: 1, info: 1 });
    });
    test('rattache CVE, référence et produit', () => {
        const [first, second] = enriched.items;
        assert.deepEqual(first.cves, ['CVE-2025-9999']);
        assert.equal(first.cert, 'CERTFR-2025-ALE-003');
        assert.equal(first.product, 'Fortinet FortiOS');
        assert.equal(second.cves.length, 2);
    });
    test('conserve les champs d\'origine du flux', () => {
        assert.equal(enriched.title, 'CERT-FR');
        assert.equal(enriched.items[0].link, 'https://c/1');
    });
    test('un flux non-sécurité passe sans casse', () => {
        const news = enrichSecurity(parseFeed(
            '<rss><channel><title>News</title><item><title>Article</title><link>https://n/1</link></item></channel></rss>'));
        assert.equal(news.items[0].severity, 'info');
        assert.deepEqual(news.items[0].cves, []);
        assert.equal(news.items[0].cert, null);
    });
});
