/**
 * Anti-bruteforce (CONVENTIONS-SUITE-OSM S6) : verrouille une clé (typiquement
 * une IP) après un nombre d'échecs, pour une durée fixe. Sans dépendance
 * (généralise le motif "Map IP -> compteur" déjà commun à tous les outils,
 * aucun n'utilisait le paquet npm `express-rate-limit`).
 *
 * common/ — copie de référence, voir CLAUDE.md pour la règle de recopie.
 */

'use strict';

class LoginLimiter {
    /**
     * @param {object} [opts]
     * @param {number} [opts.max]      Échecs avant verrouillage (défaut 5)
     * @param {number} [opts.lockMs]   Durée du verrouillage, en ms (défaut 15 min)
     * @param {number} [opts.sweepMs]  Intervalle de purge des entrées expirées
     */
    constructor(opts = {}) {
        this.max = opts.max ?? 5;
        this.lockMs = opts.lockMs ?? 15 * 60 * 1000;
        this.fails = new Map(); // clé -> { count, until }

        const sweep = setInterval(() => this.sweep(), opts.sweepMs || 60 * 1000);
        sweep.unref?.();
    }

    /** true si la clé est actuellement verrouillée. */
    isLocked(key) {
        const info = this.fails.get(key);
        return !!(info && info.until && info.until > Date.now());
    }

    /** Enregistre un échec ; verrouille la clé si le seuil est atteint. */
    registerFailure(key) {
        const cur = this.fails.get(key) || { count: 0, until: 0 };
        cur.count += 1;
        if (cur.count >= this.max) {
            cur.until = Date.now() + this.lockMs;
            cur.count = 0;
        }
        this.fails.set(key, cur);
    }

    /** À appeler sur une connexion réussie : efface l'historique d'échecs de la clé. */
    clear(key) {
        this.fails.delete(key);
    }

    /** Purge les verrouillages expirés (appelé périodiquement). */
    sweep() {
        const now = Date.now();
        for (const [key, info] of this.fails) {
            if (info.until && info.until < now) this.fails.delete(key);
        }
    }

    /**
     * Middleware Express prêt à l'emploi : renvoie 429 si la clé (IP par défaut)
     * est verrouillée, sinon laisse passer. Le renvoi 429 est délibérément posé
     * AVANT toute vérification de mot de passe (S6 : ne pas re-tenter le hachage
     * pendant le verrouillage).
     */
    middleware(keyOf = req => req.ip || req.socket.remoteAddress || 'inconnu') {
        return (req, res, next) => {
            const key = keyOf(req);
            if (this.isLocked(key)) {
                return res.status(429).json({ error: 'Trop de tentatives. Réessayez dans quelques minutes.' });
            }
            next();
        };
    }
}

module.exports = { LoginLimiter };
