/**
 * Export / import JSON complet (CONVENTIONS-SUITE-OSM §5.1).
 *
 * Ce module reste volontairement petit : la validation du contenu importé est
 * une décision métier propre à chaque outil (quels champs sont obligatoires,
 * quelle forme), donc PAS extraite ici — seule la convention de nommage du
 * fichier d'export est commune. La sauvegarde de sécurité avant un import
 * passe par `backup.js` (`makeBackup('avant import')`), pas par un mécanisme
 * séparé : chaque outil qui a déjà un `backup.js` construit n'a rien de plus
 * à écrire pour ce point.
 *
 * common/ — copie de référence, voir CLAUDE.md pour la règle de recopie.
 */

'use strict';

/** Pose l'en-tête de téléchargement pour un export JSON, nommage uniforme. */
function exportHeaders(res, toolSlug) {
    const date = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Disposition',
        `attachment; filename="${toolSlug}-export-${date}.json"`);
}

module.exports = { exportHeaders };
