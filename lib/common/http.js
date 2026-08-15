/**
 * En-têtes de durcissement HTTP (CONVENTIONS-SUITE-OSM S12).
 *
 * Posés sur toutes les réponses : nosniff, Referrer-Policy, X-Frame-Options,
 * Permissions-Policy minimale, signature Express retirée (`x-powered-by`).
 * La CSP n'est posée que sur les pages HTML, jamais sur les routes /api/
 * (réponses JSON ou fichiers, et la CSP gênerait le lecteur PDF intégré du
 * navigateur sur les outils qui en ont un).
 *
 * common/ — copie de référence, voir CLAUDE.md pour la règle de recopie. La
 * CSP par défaut est celle d'OSM-BDC (comportement de référence) ; un outil
 * qui a besoin d'une directive différente (ex. `connect-src` élargi pour des
 * appels sortants contrôlés) la passe en option plutôt que de patcher sa
 * copie locale.
 */

'use strict';

const DEFAULT_CSP = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",   // l'application est en JS embarqué, sans build
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "frame-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'"
].join('; ');

/**
 * Middleware Express. `opts.csp` : chaîne CSP à utiliser à la place du défaut.
 * `opts.apiPrefix` : préfixe des routes exemptées de CSP (défaut `/api/`).
 */
function hardeningHeaders(opts = {}) {
    const csp = opts.csp || DEFAULT_CSP;
    const apiPrefix = opts.apiPrefix || '/api/';
    return (req, res, next) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('X-Frame-Options', 'SAMEORIGIN');
        res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
        if (!req.path.startsWith(apiPrefix)) {
            res.setHeader('Content-Security-Policy', csp);
        }
        next();
    };
}

module.exports = { hardeningHeaders, DEFAULT_CSP };
