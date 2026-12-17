/**
 * Hôtes « connus » de la configuration.
 *
 * Les routes qui contactent une adresse fournie dans la requête (ping, RSS,
 * StatPing, Kuma, favicons, Suite OSM) ne doivent pas servir de sonde réseau à
 * un compte en lecture seule : un lecteur ne peut viser que des hôtes déjà
 * présents dans la configuration, enregistrée par un administrateur ou un
 * éditeur. Le port compte : connaître nas.lan:5000 ne permet pas de viser
 * nas.lan:22. Les éditeurs gardent le libre choix (ils configurent les widgets).
 *
 * Logique pure, sans requête réseau : testable sans démarrer le serveur.
 */

'use strict';

const DOMAIN_LIKE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:\d+)?(\/.*)?$/i;

/** Hôte (nom + port s'il n'est pas celui par défaut) d'une chaîne qui ressemble à une URL (avec ou sans schéma), sinon null. */
function hostOf(value) {
    const s = String(value || '').trim();
    if (!s || s.length > 2048) return null;
    try {
        const u = new URL(s);
        if (u.protocol === 'http:' || u.protocol === 'https:') return u.host.toLowerCase();
        return null;
    } catch { /* pas une URL absolue */ }
    if (DOMAIN_LIKE.test(s)) {
        try { return new URL('http://' + s).host.toLowerCase(); } catch { /* ignore */ }
    }
    return null;
}

/** Parcourt toute la configuration et collecte les noms d'hôte des chaînes de type URL. */
function collectConfigHosts(cfg) {
    const hosts = new Set();
    const seen = new Set();
    const walk = (v, depth) => {
        if (depth > 30 || v == null) return;
        if (typeof v === 'string') {
            const h = hostOf(v);
            if (h) hosts.add(h);
            return;
        }
        if (typeof v !== 'object' || seen.has(v)) return;
        seen.add(v);
        if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
        for (const [k, x] of Object.entries(v)) {
            if (k === 'token' || k === 'webhookUrl') continue;   // secrets : jamais une cible légitime
            walk(x, depth + 1);
        }
    };
    walk(cfg, 0);
    return hosts;
}

/** Vrai si l'hôte de rawUrl figure dans la configuration. */
function isKnownHost(hosts, rawUrl) {
    const h = hostOf(rawUrl);
    return !!h && hosts.has(h);
}

module.exports = { hostOf, collectConfigHosts, isKnownHost };
