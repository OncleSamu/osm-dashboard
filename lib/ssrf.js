/**
 * Protection anti-SSRF.
 *
 * Isolé du serveur pour être testable : le résolveur DNS est injectable,
 * ce qui permet de vérifier le comportement sans dépendre du réseau.
 */

'use strict';

const net = require('net');
const dns = require('dns/promises');

/** Plages IPv4 interdites : loopback, réseaux privés, link-local, CGNAT, multicast. */
const BLOCKED_V4 = [
    '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
    '172.16.0.0/12', '192.0.0.0/24', '192.168.0.0/16', '198.18.0.0/15',
    '224.0.0.0/4', '240.0.0.0/4'
];

/** Services de métadonnées cloud (AWS, GCP, Azure, OpenStack, Alibaba). */
const METADATA_HOSTS = new Set([
    '169.254.169.254', 'fd00:ec2::254', '100.100.100.200',
    'metadata.google.internal', 'metadata'
]);

function ipv4InCidr(ip, cidr) {
    const [range, bitsStr] = cidr.split('/');
    const bits = parseInt(bitsStr, 10);
    const toInt = a => a.split('.').reduce((acc, o) => (acc << 8) + parseInt(o, 10), 0) >>> 0;
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (toInt(ip) & mask) === (toInt(range) & mask);
}

function isBlockedIp(ip) {
    if (net.isIPv4(ip)) return BLOCKED_V4.some(c => ipv4InCidr(ip, c));

    if (net.isIPv6(ip)) {
        const low = ip.toLowerCase();
        // IPv4 encapsulée en IPv6 : ::ffff:192.168.1.1 ou forme hexadécimale
        // normalisée par WHATWG URL (ex. ::ffff:7f00:1 pour 127.0.0.1).
        if (low.startsWith('::ffff:')) {
            const rest = low.slice(7);
            if (net.isIPv4(rest)) return isBlockedIp(rest);
            const m = rest.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
            if (m) {
                const hi = parseInt(m[1], 16), lo = parseInt(m[2], 16);
                return isBlockedIp(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
            }
            return true;
        }
        if (low === '::1' || low === '::') return true;          // loopback / non spécifiée
        if (/^f[cd]/.test(low)) return true;                     // fc00::/7  unique local
        if (/^fe[89ab]/.test(low)) return true;                  // fe80::/10 link-local
        if (low.startsWith('ff')) return true;                   // multicast
    }
    return false;
}

/**
 * Fabrique un validateur d'URL sortante.
 *
 * @param {object}   opts
 * @param {string[]} [opts.allowlist]     Hôtes autorisés (désactive tout le reste)
 * @param {boolean}  [opts.allowPrivate]  Autorise les adresses privées
 * @param {Function} [opts.lookup]        Résolveur DNS (injectable pour les tests)
 */
function createGuard(opts = {}) {
    const allowlist = (opts.allowlist || []).map(h => h.trim().toLowerCase()).filter(Boolean);
    const allowPrivate = !!opts.allowPrivate;
    const lookup = opts.lookup || ((host) => dns.lookup(host, { all: true }));

    async function assertSafeUrl(rawUrl) {
        let url;
        try { url = new URL(String(rawUrl)); } catch { throw new Error('URL invalide'); }

        if (url.protocol !== 'http:' && url.protocol !== 'https:') {
            throw new Error('Seuls http et https sont autorisés');
        }
        if (url.username || url.password) throw new Error("Identifiants dans l'URL interdits");

        const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');

        // Même avec ALLOW_PRIVATE_NET ou une liste blanche : jamais les services de métadonnées cloud
        // (identifiants de l'hôte), qui ne sont pas une cible de widget légitime.
        if (METADATA_HOSTS.has(host)) throw new Error('Service de métadonnées interne interdit');

        // Liste blanche : mode le plus strict, elle court-circuite tout le reste.
        if (allowlist.length) {
            if (!allowlist.some(h => host === h || host.endsWith('.' + h))) {
                throw new Error('Hôte non autorisé (voir OUTBOUND_ALLOWLIST)');
            }
            return url;
        }
        if (allowPrivate) return url;

        if (net.isIP(host)) {
            if (isBlockedIp(host)) throw new Error('Adresse IP interne interdite');
            return url;
        }
        if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
            throw new Error('Hôte interne interdit');
        }

        // Le nom doit résoudre vers des adresses publiques — toutes, pas seulement la première.
        let records;
        try { records = await lookup(host); } catch { throw new Error('Résolution DNS impossible'); }
        if (!records || !records.length) throw new Error('Résolution DNS impossible');

        for (const r of records) {
            if (isBlockedIp(r.address)) throw new Error("L'hôte pointe vers une adresse interne");
        }
        return url;
    }

    return { assertSafeUrl };
}

module.exports = { createGuard, isBlockedIp, ipv4InCidr, BLOCKED_V4, METADATA_HOSTS };
