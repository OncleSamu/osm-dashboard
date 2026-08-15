/**
 * Parseur RSS 2.0 / Atom / RDF, sans dépendance.
 * Remplace rss2json.com : les URL de flux ne quittent jamais le serveur.
 */

'use strict';

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(s) {
    return String(s).replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, code) => {
        if (code[0] === '#') {
            const n = code[1] && code[1].toLowerCase() === 'x'
                ? parseInt(code.slice(2), 16)
                : parseInt(code.slice(1), 10);
            return Number.isFinite(n) ? String.fromCodePoint(n) : m;
        }
        const v = ENTITIES[code.toLowerCase()];
        return v === undefined ? m : v;
    });
}

const stripTags = (s) => String(s).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const unwrapCdata = (s) => String(s).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');

/** Contenu d'une balise, quel que soit son préfixe de namespace (dc:date, atom:link…). */
function tagValue(xml, name) {
    const m = xml.match(new RegExp(`<(?:\\w+:)?${name}[^>]*>([\\s\\S]*?)</(?:\\w+:)?${name}>`, 'i'));
    return m ? decodeEntities(unwrapCdata(m[1])).trim() : '';
}

const isFeed = (xml) => /<(rss|feed|rdf:RDF)[\s>]/i.test(xml);

function parseFeed(xml) {
    const clean = String(xml).replace(/<\?xml[^>]*\?>/i, '');
    const head = clean.split(/<(?:item|entry)[\s>]/i)[0];
    const blocks = clean.match(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi) || [];

    const items = blocks.map(block => {
        // Atom : <link href="..."/>   |   RSS : <link>...</link>
        const atomLink = block.match(/<link[^>]*\shref=["']([^"']+)["']/i);
        const link = atomLink ? decodeEntities(atomLink[1]) : tagValue(block, 'link');

        const date = tagValue(block, 'pubDate') || tagValue(block, 'updated')
            || tagValue(block, 'published') || tagValue(block, 'date');
        const desc = tagValue(block, 'description') || tagValue(block, 'summary') || tagValue(block, 'content');

        let iso = null;
        if (date) { const d = new Date(date); if (!isNaN(d)) iso = d.toISOString(); }

        return {
            title: stripTags(tagValue(block, 'title')) || '(sans titre)',
            link,
            date: iso,
            summary: stripTags(desc).slice(0, 240)
        };
    });

    return { title: stripTags(tagValue(head, 'title')), items };
}

module.exports = { parseFeed, isFeed, decodeEntities, stripTags, unwrapCdata, tagValue };

/* =========================================================================
 * Enrichissement sécurité (widget Alertes CVE)
 *
 * Un flux CERT-FR ne dit jamais « ceci est critique » : la gravité est dans
 * la formulation du titre. On l'extrait ici pour pouvoir la coder visuellement,
 * au lieu d'afficher vingt liens bleus indifférenciés.
 * ===================================================================== */

/** Identifiants CVE cités, dédoublonnés et triés. */
function extractCves(text) {
    const found = String(text).toUpperCase().match(/CVE-\d{4}-\d{4,7}/g) || [];
    return [...new Set(found)].sort();
}

/** Référence CERT-FR : CERTFR-2025-ALE-001 (alerte) ou -AVI-001 (avis). */
function extractCertRef(text) {
    const m = String(text).toUpperCase().match(/CERTFR-\d{4}-(ALE|AVI|ACT)-\d+/);
    return m ? { ref: m[0], kind: m[1] } : null;
}

// Du plus grave au moins grave : le premier motif qui matche l'emporte.
const SEVERITY_RULES = [
    {
        level: 'crit', patterns: [
            /activement exploit/i, /exploit[ée]e? dans la nature/i, /exploitation active/i,
            /zero[- ]?day/i, /jour[- ]?z[ée]ro/i, /criticit[ée] (?:tr[èe]s )?[ée]lev[ée]e/i,
            /vuln[ée]rabilit[ée] critique/i, /faille critique/i
        ]
    },
    {
        level: 'high', patterns: [
            /ex[ée]cution de code (?:arbitraire )?[àa] distance/i, /\brce\b/i,
            /ex[ée]cution de code arbitraire/i, /[ée]l[ée]vation de privil[èe]ges/i,
            /contournement de (?:la politique de s[ée]curit[ée]|l'authentification)/i,
            /injection sql/i, /atteinte [àa] la confidentialit[ée] des donn[ée]es/i
        ]
    },
    {
        level: 'medium', patterns: [
            /d[ée]ni de service/i, /injection/i, /travers[ée]e de r[ée]pertoire/i,
            /cross[- ]site/i, /\bxss\b/i, /\bcsrf\b/i, /falsification/i,
            /atteinte [àa] l'int[ée]grit[ée]/i
        ]
    }
];

const SEVERITY_LABEL = { crit: 'Critique', high: 'Élevée', medium: 'Moyenne', info: 'Info' };
const SEVERITY_ORDER = { crit: 0, high: 1, medium: 2, info: 3 };

/**
 * Déduit une gravité depuis le titre et le résumé.
 *
 * Deux signaux se combinent : le vocabulaire employé, et le type de publication.
 * Une « alerte » CERT-FR (ALE) concerne par définition une faille exploitée ou
 * imminente — elle ne descend donc jamais sous « élevée », même si la
 * formulation est neutre. Un simple « avis » (AVI) suit le vocabulaire.
 */
function guessSeverity(text, certKind) {
    const s = String(text);
    let level = 'info';

    for (const rule of SEVERITY_RULES) {
        if (rule.patterns.some(p => p.test(s))) { level = rule.level; break; }
    }
    if (certKind === 'ALE' && SEVERITY_ORDER[level] > SEVERITY_ORDER.high) level = 'high';
    return level;
}

/** Produit concerné : le CERT-FR titre « Vulnérabilité dans <produit> ». */
function extractProduct(title) {
    const m = String(title).match(/\bdans\s+(?:le |la |les |l'|un |une )?(.{3,60}?)\s*$/i);
    if (!m) return null;
    return m[1].replace(/\s*\(.*\)\s*$/, '').trim() || null;
}

/** Ajoute gravité, CVE et produit à chaque article. Sans effet sur un flux non-sécu. */
function enrichSecurity(feed) {
    const items = feed.items.map(item => {
        const blob = `${item.title} ${item.summary}`;
        const cert = extractCertRef(blob);

        return Object.assign({}, item, {
            cves: extractCves(blob),
            cert: cert ? cert.ref : null,
            severity: guessSeverity(blob, cert ? cert.kind : null),
            product: extractProduct(item.title)
        });
    });

    const counts = { crit: 0, high: 0, medium: 0, info: 0 };
    items.forEach(i => counts[i.severity]++);

    return Object.assign({}, feed, { items, counts });
}

module.exports.extractCves = extractCves;
module.exports.extractCertRef = extractCertRef;
module.exports.guessSeverity = guessSeverity;
module.exports.extractProduct = extractProduct;
module.exports.enrichSecurity = enrichSecurity;
module.exports.SEVERITY_LABEL = SEVERITY_LABEL;
module.exports.SEVERITY_ORDER = SEVERITY_ORDER;

