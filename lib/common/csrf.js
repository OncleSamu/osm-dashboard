/**
 * Protection CSRF (CONVENTIONS-SUITE-OSM S3, §6.1).
 *
 * Un jeton par session, exposé par GET /api/me, exigé en en-tête X-CSRF-Token
 * sur toute écriture (POST/PUT/PATCH/DELETE). L'enveloppe fetch côté client
 * l'injecte automatiquement.
 *
 * Logique pure et sans dépendance : le jeton vit dans req.session, la
 * comparaison est à temps constant.
 *
 * common/ — copie de référence, voir CLAUDE.md pour la règle de recopie.
 */

'use strict';

const crypto = require('crypto');

/** Récupère (ou crée à la volée) le jeton CSRF de la session. */
function tokenFor(session) {
    if (!session) return null;
    if (!session.csrfToken) session.csrfToken = crypto.randomBytes(32).toString('hex');
    return session.csrfToken;
}

/** Comparaison à temps constant de deux jetons (chaînes hex). */
function safeEqual(a, b) {
    const ba = Buffer.from(String(a || ''), 'utf8');
    const bb = Buffer.from(String(b || ''), 'utf8');
    return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/**
 * Middleware Express : exige un jeton valide sur les méthodes d'écriture.
 * Les méthodes de lecture (GET/HEAD/OPTIONS) passent sans contrôle.
 */
function csrfProtection(req, res, next) {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();

    const sent = req.get('X-CSRF-Token') || (req.body && req.body._csrf);
    const expected = req.session && req.session.csrfToken;

    if (!expected || !sent || !safeEqual(sent, expected)) {
        return res.status(403).json({ error: 'Jeton CSRF invalide ou absent' });
    }
    return next();
}

module.exports = { tokenFor, csrfProtection, safeEqual };
