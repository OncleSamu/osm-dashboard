/**
 * Magasin d'utilisateurs, rôles et permissions.
 *
 * Les garde-fous vivent ICI, pas dans les routes : c'est ce qui garantit
 * qu'on ne peut pas les contourner en appelant l'API autrement, et c'est
 * ce qui les rend testables sans serveur.
 *
 * Trois rôles :
 *   admin   — tout, plus la gestion des comptes
 *   editor  — modifie le dashboard, pas les comptes
 *   viewer  — consultation seule
 *
 * Une permission séparée : `canSeeSystem`. Les widgets Docker, SysInfo, SNMP
 * et Disques exposent les noms de tes conteneurs, ton nom d'hôte, ton OS.
 * Un lecteur ne devrait pas y avoir accès par défaut.
 */

'use strict';

const fs = require('fs');
const fsp = require('fs/promises');
const crypto = require('crypto');
const { hashPassword, verifyPassword, needsRehash } = require('./password');

const ROLES = ['admin', 'editor', 'viewer'];

/** Capacités par rôle. Le serveur s'y réfère : jamais à un `if (role === 'admin')` disséminé. */
const CAPABILITIES = {
    admin:  { readDashboard: true, editDashboard: true, manageUsers: true, systemByDefault: true },
    editor: { readDashboard: true, editDashboard: true, manageUsers: false, systemByDefault: true },
    viewer: { readDashboard: true, editDashboard: false, manageUsers: false, systemByDefault: false }
};

const can = (user, capability) => !!(user && CAPABILITIES[user.role]?.[capability]);

/** Accès aux widgets système : dérivé du rôle, mais surchargeable par utilisateur. */
function canSeeSystem(user) {
    if (!user) return false;
    if (typeof user.canSeeSystem === 'boolean') return user.canSeeSystem;
    return !!CAPABILITIES[user.role]?.systemByDefault;
}

/** Forme exposée au client : jamais le hash, jamais l'epoch de session. */
const publicUser = (u) => ({
    id: u.id,
    username: u.username,
    role: u.role,
    canSeeSystem: canSeeSystem(u),
    disabled: !!u.disabled,
    createdAt: u.createdAt,
    lastLogin: u.lastLogin || null,
    deleted: !!u.deleted,
    deletedAt: u.deletedAt || null
});

class UserStore {
    constructor(file) {
        this.file = file;
        this.users = [];
        this.writeQueue = Promise.resolve();
        this._load();
    }

    _load() {
        try {
            const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
            this.users = Array.isArray(raw.users) ? raw.users : [];
        } catch {
            this.users = [];   // fichier absent ou corrompu : on repart à vide
        }
    }

    _save() {
        const snapshot = { users: this.users };
        // Récupération après échec : une erreur disque transitoire ne doit jamais
        // empoisonner la file pour toutes les écritures suivantes.
        this.writeQueue = this.writeQueue.catch(() => {}).then(async () => {
            const tmp = this.file + '.tmp';
            await fsp.writeFile(tmp, JSON.stringify(snapshot, null, 2), 'utf8');
            await fsp.rename(tmp, this.file);          // écriture atomique
        });
        return this.writeQueue;
    }

    /* ---------- Lecture ---------- */

    all() { return this.users.filter(u => !u.deleted).map(publicUser); }
    trash() { return this.users.filter(u => u.deleted).map(publicUser); }
    activeNames() {
        return this.users
            .filter(u => !u.deleted && !u.disabled)
            .map(u => u.username)
            .sort((a, b) => a.localeCompare(b, 'fr'));
    }
    count() { return this.users.length; }
    byId(id) { return this.users.find(u => u.id === id) || null; }
    byUsername(name) {
        const n = String(name || '').trim().toLowerCase();
        return this.users.find(u => !u.deleted && u.username.toLowerCase() === n) || null;
    }
    admins() { return this.users.filter(u => u.role === 'admin' && !u.disabled && !u.deleted); }

    /* ---------- Création ---------- */

    /** Crée le compte admin initial. Utilisé à la première installation. */
    async seedAdmin(username, passwordHash, isDefaultPassword = false) {
        if (this.users.length) return null;
        const user = {
            id: crypto.randomUUID(),
            username,
            passwordHash,
            role: 'admin',
            disabled: false,
            sessionEpoch: 1,
            defaultPassword: !!isDefaultPassword,   // S15 : bandeau tant qu'il n'est pas changé
            createdAt: new Date().toISOString()
        };
        this.users.push(user);
        await this._save();
        return publicUser(user);
    }

    async create({ username, password, role = 'viewer', canSeeSystem: sys }) {
        const name = String(username || '').trim();

        if (!/^[\w.@-]{3,32}$/.test(name)) {
            throw new Error('Nom d\'utilisateur invalide (3 à 32 caractères, sans espace)');
        }
        if (this.byUsername(name)) throw new Error('Ce nom d\'utilisateur existe déjà');
        if (!ROLES.includes(role)) throw new Error('Rôle inconnu');

        const user = {
            id: crypto.randomUUID(),
            username: name,
            passwordHash: hashPassword(password),   // lève si trop court
            role,
            canSeeSystem: typeof sys === 'boolean' ? sys : CAPABILITIES[role].systemByDefault,
            disabled: false,
            sessionEpoch: 1,
            createdAt: new Date().toISOString()
        };
        this.users.push(user);
        await this._save();
        return publicUser(user);
    }

    /* ---------- Authentification ---------- */

    /** @returns {object|null} L'utilisateur brut si les identifiants sont bons ET le compte actif. */
    authenticate(username, password) {
        const user = this.byUsername(username);
        if (!user || user.disabled) return null;
        if (!verifyPassword(String(password || ''), user.passwordHash)) return null;

        // Migration transparente : si le hachage est à l'ancien format, on le
        // réécrit au format normalisé de la suite (CONVENTIONS §6.1), sans action
        // de l'utilisateur. La sauvegarde est asynchrone et non bloquante.
        if (needsRehash(user.passwordHash)) {
            user.passwordHash = hashPassword(String(password));
            this._save().catch(() => { /* réessai à la prochaine connexion */ });
        }
        return user;
    }

    async touchLogin(id) {
        const u = this.byId(id);
        if (!u) return;
        u.lastLogin = new Date().toISOString();
        await this._save();
    }

    /**
     * Une session reste valide tant que l'epoch correspond.
     * Changer un rôle, un mot de passe, ou désactiver un compte incrémente
     * l'epoch : toutes les sessions ouvertes tombent IMMÉDIATEMENT.
     * Sans ça, rétrograder quelqu'un ne prendrait effet qu'à sa reconnexion.
     */
    isSessionValid(id, epoch) {
        const u = this.byId(id);
        return !!u && !u.disabled && !u.deleted && u.sessionEpoch === epoch;
    }

    /* ---------- Modification (avec garde-fous) ---------- */

    /**
     * @param {string} actorId  Qui effectue l'action (pour empêcher l'auto-sabotage)
     * @param {string} targetId Sur qui
     */
    async update(actorId, targetId, changes) {
        const target = this.byId(targetId);
        if (!target) throw new Error('Utilisateur introuvable');

        const isSelf = actorId === targetId;
        let epochBump = false;

        /* --- Rôle --- */
        if (changes.role !== undefined && changes.role !== target.role) {
            if (!ROLES.includes(changes.role)) throw new Error('Rôle inconnu');

            // On ne se rétrograde pas soi-même : sinon un admin seul se verrouille dehors.
            if (isSelf) throw new Error('Impossible de changer son propre rôle');

            // Il doit toujours rester un admin actif.
            if (target.role === 'admin' && this.admins().length <= 1) {
                throw new Error('Impossible de rétrograder le dernier administrateur');
            }
            target.role = changes.role;
            // Le rôle par défaut décide de l'accès système, sauf surcharge explicite.
            if (changes.canSeeSystem === undefined) {
                target.canSeeSystem = CAPABILITIES[changes.role].systemByDefault;
            }
            epochBump = true;
        }

        /* --- Accès aux widgets système --- */
        if (typeof changes.canSeeSystem === 'boolean') {
            target.canSeeSystem = changes.canSeeSystem;
            epochBump = true;
        }

        /* --- Activation / désactivation --- */
        if (typeof changes.disabled === 'boolean' && changes.disabled !== target.disabled) {
            if (isSelf) throw new Error('Impossible de désactiver son propre compte');
            if (changes.disabled && target.role === 'admin' && this.admins().length <= 1) {
                throw new Error('Impossible de désactiver le dernier administrateur');
            }
            target.disabled = changes.disabled;
            epochBump = true;
        }

        /* --- Mot de passe --- */
        if (changes.password) {
            target.passwordHash = hashPassword(changes.password);
            epochBump = true;   // les autres sessions de cet utilisateur tombent
        }

        if (epochBump) target.sessionEpoch = (target.sessionEpoch || 1) + 1;
        await this._save();
        return publicUser(target);
    }

    /** Changement de mot de passe par l'utilisateur lui-même : l'ancien est exigé. */
    async changeOwnPassword(id, currentPassword, newPassword) {
        const user = this.byId(id);
        if (!user) throw new Error('Utilisateur introuvable');
        if (!verifyPassword(String(currentPassword || ''), user.passwordHash)) {
            throw new Error('Mot de passe actuel incorrect');
        }
        user.passwordHash = hashPassword(newPassword);
        user.sessionEpoch = (user.sessionEpoch || 1) + 1;
        user.defaultPassword = false;   // S15 : le bandeau disparaît
        await this._save();
        return true;
    }

    /** Suppression = corbeille (soft-delete) : convention §5.1, jamais de DELETE direct. */
    async remove(actorId, targetId) {
        const target = this.byId(targetId);
        if (!target || target.deleted) throw new Error('Utilisateur introuvable');

        if (actorId === targetId) throw new Error('Impossible de supprimer son propre compte');
        if (target.role === 'admin' && this.admins().length <= 1) {
            throw new Error('Impossible de supprimer le dernier administrateur');
        }

        target.deleted = true;
        target.deletedAt = new Date().toISOString();
        target.deletedBy = actorId;
        target.sessionEpoch = (target.sessionEpoch || 1) + 1;   // révoque ses sessions ouvertes
        await this._save();
        return true;
    }

    /** Restaure un compte mis à la corbeille. */
    async restore(targetId) {
        const target = this.byId(targetId);
        if (!target || !target.deleted) throw new Error('Compte introuvable dans la corbeille');
        if (this.byUsername(target.username)) {
            throw new Error('Ce nom d\'utilisateur est repris par un autre compte actif');
        }
        delete target.deleted;
        delete target.deletedAt;
        delete target.deletedBy;
        await this._save();
        return publicUser(target);
    }
}

module.exports = { UserStore, ROLES, CAPABILITIES, can, canSeeSystem, publicUser };
