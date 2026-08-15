/**
 * Hachage de mots de passe (scrypt, natif Node — aucune dépendance).
 *
 * Format de la suite OSM (CONVENTIONS-SUITE-OSM §6.1) : « <sel hex>:<hash hex> »,
 * sel de 16 octets, N=16384 r=8 p=1, clé de 64 octets, comparaison temps constant.
 *
 * common/ — copie de référence, voir CLAUDE.md pour la règle de recopie
 * (sync-common.sh, un outil ne modifie jamais sa copie locale sans la remonter ici).
 */

'use strict';

const crypto = require('crypto');

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };
const MIN_LENGTH = 8;

/** Produit un hachage au format normalisé de la suite : « <sel hex>:<hash hex> ». */
function hashPassword(plain) {
    if (typeof plain !== 'string' || plain.length < MIN_LENGTH) {
        throw new Error(`Le mot de passe doit faire au moins ${MIN_LENGTH} caractères`);
    }
    const salt = crypto.randomBytes(16);
    const key = crypto.scryptSync(plain, salt, SCRYPT.keylen, SCRYPT);
    return `${salt.toString('hex')}:${key.toString('hex')}`;
}

/** Décompose un hachage stocké en { saltHex, hashHex }, ou null si le format est invalide. */
function parseStored(stored) {
    const s = String(stored);
    const [saltHex, hashHex] = s.split(':');
    return saltHex && hashHex ? { saltHex, hashHex } : null;
}

/** Vérifie un mot de passe en clair contre un hachage stocké, en temps constant. */
function verifyPassword(plain, stored) {
    try {
        const parsed = parseStored(stored);
        if (!parsed) return false;
        const expected = Buffer.from(parsed.hashHex, 'hex');
        const actual = crypto.scryptSync(plain, Buffer.from(parsed.saltHex, 'hex'), expected.length, SCRYPT);
        return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
    } catch {
        return false;
    }
}

module.exports = { hashPassword, verifyPassword, MIN_LENGTH, SCRYPT };
