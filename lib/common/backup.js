/**
 * Sauvegardes automatiques avec rotation (CONVENTIONS-SUITE-OSM §5.1).
 *
 * Un fichier `backup-<horodatage>.json` par sauvegarde, rotation : ne
 * conserver que les `keep` plus récentes. Comportement de référence :
 * OSM-BDC. Les fichiers binaires (pièces jointes, documents déposés) ne
 * sont jamais inclus — ils restent sur disque, sauvegarder le répertoire de
 * données complet reste nécessaire pour eux.
 *
 * common/ — copie de référence, voir CLAUDE.md pour la règle de recopie.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { writeJSON } = require('./atomic');

/**
 * @param {object} opts
 * @param {string} opts.dir            Répertoire des sauvegardes
 * @param {number|(() => number)} [opts.keep]  Nombre de sauvegardes conservées
 *   (défaut 14) ; une fonction est acceptée pour une rétention reconfigurable
 *   à chaud (relue à chaque sauvegarde), au lieu d'une valeur figée à la
 *   construction — cas d'OSM-ITAM, dont la rétention est un réglage utilisateur.
 * @param {() => object} opts.getSnapshot  Retourne l'objet à sérialiser (l'état complet à sauvegarder)
 */
function buildBackupManager(opts) {
    const dir = opts.dir;
    const keepOpt = opts.keep ?? 14;
    const keep = () => (typeof keepOpt === 'function' ? keepOpt() : keepOpt);
    const getSnapshot = opts.getSnapshot;

    function backupList() {
        try {
            return fs.readdirSync(dir)
                .filter(f => f.startsWith('backup-') && f.endsWith('.json'))
                .sort().reverse()
                .map(f => {
                    const st = fs.statSync(path.join(dir, f));
                    return { file: f, size: st.size, at: st.mtime.toISOString() };
                });
        } catch (e) { return []; }
    }

    function makeBackup(reason) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const file = path.join(dir, 'backup-' + stamp + '.json');
        writeJSON(file, Object.assign({ createdAt: new Date().toISOString(), reason: reason || 'automatique' }, getSnapshot()));
        // rotation : ne conserver que les `keep` plus recentes
        backupList().slice(keep()).forEach(b => {
            try { fs.unlinkSync(path.join(dir, b.file)); } catch (e) { /* deja absent */ }
        });
        return path.basename(file);
    }

    function lastBackupAge() {
        const all = backupList();
        if (!all.length) return Infinity;
        return Date.now() - new Date(all[0].at).getTime();
    }

    return { backupList, makeBackup, lastBackupAge };
}

module.exports = { buildBackupManager };
