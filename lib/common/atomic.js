/**
 * Écritures atomiques (CONVENTIONS-SUITE-OSM §5.1) : fichier temporaire puis
 * `rename`, jamais d'écriture directe sur le fichier final — un crash ou une
 * coupure pendant l'écriture ne peut pas laisser un fichier à moitié écrit.
 * Lecture tolérante : un fichier absent ou corrompu retombe sur une valeur
 * par défaut plutôt que de faire planter le serveur.
 *
 * common/ — copie de référence, voir CLAUDE.md pour la règle de recopie.
 */

'use strict';

const fs = require('fs');

/** Lit un fichier JSON ; retourne `fallback` s'il est absent ou invalide. */
function readJSON(file, fallback) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; }
}

/** Écrit un objet en JSON de façon atomique (fichier `.tmp` puis `rename`). */
function writeJSON(file, obj) {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
    fs.renameSync(tmp, file);
}

module.exports = { readJSON, writeJSON };
