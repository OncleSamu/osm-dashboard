/**
 * Hachage de mots de passe (scrypt, natif Node — aucune dépendance).
 *
 * Format de la suite OSM (CONVENTIONS-SUITE-OSM §6.1) : « <sel hex>:<hash hex> »,
 * sel de 16 octets, N=16384 r=8 p=1, clé de 64 octets, comparaison temps constant.
 *
 * Migration : l'ancien format propre à OSM-DASHBOARD, « scrypt$<sel>$<hash> »,
 * reste ACCEPTÉ en vérification. Un mot de passe à l'ancien format est réécrit au
 * nouveau à la connexion réussie (voir needsRehash + la route de login).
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

/** Décompose un hachage stocké en { salt, hash } quel que soit son format. */
function parseStored(stored) {
    const s = String(stored);
    // Nouveau format : « <sel>:<hash> »
    if (s.includes(':') && !s.startsWith('scrypt$')) {
        const [saltHex, hashHex] = s.split(':');
        return saltHex && hashHex ? { saltHex, hashHex } : null;
    }
    // Ancien format OSM-DASHBOARD : « scrypt$<sel>$<hash> »
    if (s.startsWith('scrypt$')) {
        const [, saltHex, hashHex] = s.split('$');
        return saltHex && hashHex ? { saltHex, hashHex } : null;
    }
    return null;
}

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

/** Vrai si le hachage stocké est à l'ancien format et doit être réécrit. */
function needsRehash(stored) {
    return String(stored).startsWith('scrypt$');
}

module.exports = { hashPassword, verifyPassword, needsRehash, MIN_LENGTH };
