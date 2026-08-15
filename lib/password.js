/**
 * Hachage de mots de passe : s'appuie sur common/auth.js (chantier 1) pour le
 * format normalisé de la suite, et ajoute la seule chose qui reste propre à
 * OSM-DASHBOARD : la tolérance à son ancien format historique
 * « scrypt$<sel>$<hash> », qu'aucun autre outil de la suite n'a jamais eu.
 * Un mot de passe à l'ancien format est réécrit au nouveau à la connexion
 * réussie (voir needsRehash + la route de login).
 */

'use strict';

const crypto = require('crypto');
const auth = require('./common/auth');

const { hashPassword, MIN_LENGTH, SCRYPT } = auth;

/** Décompose un hachage à l'ancien format « scrypt$<sel>$<hash> », ou null. */
function parseLegacy(stored) {
    const s = String(stored);
    if (!s.startsWith('scrypt$')) return null;
    const [, saltHex, hashHex] = s.split('$');
    return saltHex && hashHex ? { saltHex, hashHex } : null;
}

/** Vérifie un mot de passe : format normalisé (common/auth.js) ou ancien format. */
function verifyPassword(plain, stored) {
    if (auth.verifyPassword(plain, stored)) return true;
    try {
        const parsed = parseLegacy(stored);
        if (!parsed) return false;
        const expected = Buffer.from(parsed.hashHex, 'hex');
        const actual = crypto.scryptSync(plain, Buffer.from(parsed.saltHex, 'hex'), expected.length, SCRYPT);
        return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
    } catch {
        return false;
    }
}

/** Vrai si le hachage stocké est à l'ancien format et doit être réécrit. */
function needsRehash(stored) {
    return String(stored).startsWith('scrypt$');
}

module.exports = { hashPassword, verifyPassword, needsRehash, MIN_LENGTH };
