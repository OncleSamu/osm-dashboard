/**
 * Journal d'audit append-only, avec rotation par taille (CONVENTIONS-SUITE-OSM
 * §5.1 — impératif sans exception). Format JSONL, une ligne par événement,
 * jamais modifiée ni supprimée. Fichier propre, hors de l'état versionné : le
 * journal ne doit pas faire relire tout l'état à chaque écriture.
 *
 * Comportement de référence : OSM-GRC (OSM-DASHBOARD et OSM-BDC, les deux
 * outils de la vague 1 du chantier 1, n'ont pas ce mécanisme — BDC a un
 * historique de versions par article, un concept différent).
 *
 * common/ — copie de référence, voir CLAUDE.md pour la règle de recopie.
 */

'use strict';

const fs = require('fs');

/**
 * @param {object} opts
 * @param {string} opts.file        Chemin du fichier de journal
 * @param {number} [opts.maxBytes]  Taille de rotation, en octets (défaut 5 Mo)
 */
function buildAuditLogger(opts) {
    const file = opts.file;
    const maxBytes = opts.maxBytes ?? 5 * 1024 * 1024;

    /** Ajoute une entrée. N'interrompt jamais l'appelant en cas d'échec disque. */
    function journaliser(auteur, action, typeObjet, reference, details) {
        try {
            if (fs.existsSync(file) && fs.statSync(file).size > maxBytes) {
                fs.renameSync(file, file + '.' + new Date().toISOString().replace(/[:.]/g, '-'));
            }
            const ligne = JSON.stringify({
                at: new Date().toISOString(),
                by: auteur || 'anonyme',
                action,                       // cle technique, sans accent
                objet: typeObjet || null,
                ref: reference == null ? null : String(reference).slice(0, 120),
                details: details == null ? null : String(details).slice(0, 300)
            });
            fs.appendFileSync(file, ligne + '\n'); // append-only
        } catch (e) { /* le journal ne doit jamais interrompre une operation metier */ }
    }

    /** Lit les entrées du journal (fichier courant uniquement, pas les archives de rotation). */
    function lireJournal() {
        try {
            return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
        } catch (e) { return []; }
    }

    return { journaliser, lireJournal };
}

module.exports = { buildAuditLogger };
