/**
 * Store de sessions persistant, sans dépendance (remplace le paquet npm
 * `session-file-store`, retiré de la suite avec ce module — voir chantier 1).
 *
 * Pourquoi : express-session utilise par défaut un MemoryStore qui
 *   - fuit en mémoire (les sessions expirées ne sont jamais purgées),
 *   - perd toutes les sessions à chaque redémarrage,
 *   - affiche lui-même un avertissement en production.
 *
 * Ici : les sessions vivent en mémoire (accès instantané), sont écrites sur
 * disque de façon débouncée et atomique, et les expirées sont purgées.
 *
 * Store partagé entre plusieurs processus (chantier 4 option B, cookie de
 * session commun) : chaque processus ne charge le fichier qu'une fois, à son
 * démarrage (_load) — sans repli, un processus déjà démarré ne verrait
 * jamais une session écrite par un autre processus après ce chargement,
 * même en pointant le même fichier. get() retente donc une lecture disque
 * ciblée (un seul sid) sur un miss mémoire avant de conclure à une session
 * absente ; ce repli ne coûte une lecture disque que sur un miss, rare hors
 * partage entre processus (cookie invalide, expiré, ou jamais émis).
 *
 * common/ — copie de référence, voir CLAUDE.md pour la règle de recopie.
 */

'use strict';

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { Store } = require('express-session');

class FileSessionStore extends Store {
    /**
     * @param {object} opts
     * @param {string} opts.file      Chemin du fichier de persistance
     * @param {number} [opts.ttl]     Durée de vie par défaut, en ms
     * @param {number} [opts.pruneMs] Intervalle de purge des sessions expirées
     * @param {number} [opts.flushMs] Délai de debounce avant écriture disque
     */
    constructor(opts = {}) {
        super();
        this.file = opts.file || path.join(process.cwd(), 'sessions.json');
        this.ttl = opts.ttl || 24 * 60 * 60 * 1000;
        this.flushMs = opts.flushMs ?? 1000;

        this.sessions = new Map();   // sid -> { data, expires }
        this.flushTimer = null;
        this.writeQueue = Promise.resolve();

        this._load();

        const prune = setInterval(() => this.prune(), opts.pruneMs || 10 * 60 * 1000);
        prune.unref();               // n'empêche pas le process de se terminer
    }

    /* ---------- Persistance ---------- */

    _load() {
        try {
            const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
            const now = Date.now();
            for (const [sid, entry] of Object.entries(raw)) {
                if (entry && entry.expires > now) this.sessions.set(sid, entry);
            }
        } catch {
            // Fichier absent ou corrompu : on repart d'un store vide, sans planter.
        }
    }

    /** Écriture débouncée : 50 requêtes en 1 s ne déclenchent qu'un seul write. */
    _scheduleFlush() {
        if (this.flushTimer) return;
        this.flushTimer = setTimeout(() => {
            this.flushTimer = null;
            this._flush();
        }, this.flushMs);
        this.flushTimer.unref?.();
    }

    _flush() {
        const snapshot = Object.fromEntries(this.sessions);
        this.writeQueue = this.writeQueue.then(async () => {
            const tmp = this.file + '.tmp';
            await fsp.writeFile(tmp, JSON.stringify(snapshot), 'utf8');
            await fsp.rename(tmp, this.file);          // écriture atomique
        }).catch(err => console.error('Sessions : écriture échouée —', err.message));
        return this.writeQueue;
    }

    /** Supprime les sessions expirées. C'est ce que le MemoryStore ne fait jamais. */
    prune() {
        const now = Date.now();
        let removed = 0;
        for (const [sid, entry] of this.sessions) {
            if (entry.expires <= now) { this.sessions.delete(sid); removed++; }
        }
        if (removed) this._scheduleFlush();
        return removed;
    }

    /* ---------- Interface attendue par express-session ---------- */

    get(sid, cb) {
        let entry = this.sessions.get(sid);
        if (!entry) entry = this._readOne(sid);   // repli disque, voir en-tete
        if (!entry) return cb(null, null);
        if (entry.expires <= Date.now()) {
            this.sessions.delete(sid);
            return cb(null, null);
        }
        this.sessions.set(sid, entry);             // mise en cache pour les prochains acces
        // Copie : express-session ne doit pas muter notre exemplaire stocké.
        cb(null, JSON.parse(JSON.stringify(entry.data)));
    }

    /** Relit une seule entree depuis le fichier, sans toucher au cache memoire des autres. */
    _readOne(sid) {
        try {
            const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
            return raw[sid] || null;
        } catch {
            return null;
        }
    }

    set(sid, session, cb) {
        const maxAge = session.cookie?.maxAge ?? this.ttl;
        this.sessions.set(sid, {
            data: JSON.parse(JSON.stringify(session)),
            expires: Date.now() + maxAge
        });
        this._scheduleFlush();
        cb?.(null);
    }

    destroy(sid, cb) {
        this.sessions.delete(sid);
        this._scheduleFlush();
        cb?.(null);
    }

    /** Appelé à chaque requête d'une session active : prolonge sans réécrire les données. */
    touch(sid, session, cb) {
        const entry = this.sessions.get(sid);
        if (entry) {
            entry.expires = Date.now() + (session.cookie?.maxAge ?? this.ttl);
            this._scheduleFlush();
        }
        cb?.(null);
    }

    all(cb) {
        cb(null, Object.fromEntries([...this.sessions].map(([sid, e]) => [sid, e.data])));
    }

    length(cb) { cb(null, this.sessions.size); }

    clear(cb) {
        this.sessions.clear();
        this._scheduleFlush();
        cb?.(null);
    }
}

module.exports = { FileSessionStore };
