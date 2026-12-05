/**
 * Validation de la configuration reçue du client.
 * Isolé pour être testé sans démarrer le serveur.
 */

'use strict';

const LIMITS = {
    pages: 100, blocksPerPage: 500, columnsPerPage: 30, eventsPerPage: 2000,
    notesPerPage: 500, monitorsPerPage: 100, shapesPerPage: 500, connectorsPerPage: 1000
};

/**
 * @returns {string|null} Message d'erreur, ou null si la config est valide.
 */
function validateConfig(cfg) {
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return 'Config invalide';
    if (cfg._rev !== undefined && (!Number.isInteger(cfg._rev) || cfg._rev < 0)) return 'Révision invalide';
    if (cfg.meta && typeof cfg.meta !== 'object') return 'meta invalide';
    if (cfg.theme && typeof cfg.theme !== 'object') return 'theme invalide';
    if (cfg.kiosk !== undefined && (typeof cfg.kiosk !== 'object' || cfg.kiosk === null || Array.isArray(cfg.kiosk))) return 'kiosk invalide';
    if (cfg.alerts !== undefined) {
        if (typeof cfg.alerts !== 'object' || cfg.alerts === null || Array.isArray(cfg.alerts)) return 'alerts invalide';
        if (cfg.alerts.webhookUrl !== undefined && typeof cfg.alerts.webhookUrl !== 'string') return 'webhookUrl invalide';
        if (cfg.alerts.rules !== undefined
            && (typeof cfg.alerts.rules !== 'object' || Array.isArray(cfg.alerts.rules))) return 'alerts.rules invalide';
    }
    if (!Array.isArray(cfg.pages)) return 'pages doit être un tableau';
    if (cfg.pages.length > LIMITS.pages) return 'Trop de pages';

    for (const page of cfg.pages) {
        if (!page || typeof page !== 'object' || Array.isArray(page)) return 'Page invalide';
        if (typeof page.id !== 'string' || typeof page.name !== 'string') return 'Page invalide';
        if (page.kind !== undefined && !['canvas', 'kanban', 'calendar', 'whiteboard', 'wall', 'osmboard'].includes(page.kind)) return 'Type de page inconnu';
        if (!Array.isArray(page.blocks)) return 'blocks doit être un tableau';
        if (page.blocks.length > LIMITS.blocksPerPage) return 'Trop de blocs sur une page';

        // Pages Kanban : colonnes facultatives, mais si présentes, bien formées.
        if (page.columns !== undefined) {
            if (!Array.isArray(page.columns)) return 'columns doit être un tableau';
            if (page.columns.length > LIMITS.columnsPerPage) return 'Trop de colonnes';
            for (const col of page.columns) {
                if (!col || typeof col !== 'object' || Array.isArray(col)) return 'Colonne invalide';
                if (typeof col.id !== 'string') return 'Colonne sans id';
                if (col.cards !== undefined && !Array.isArray(col.cards)) return 'cards doit être un tableau';
            }
        }
        // Page calendrier : événements facultatifs.
        if (page.events !== undefined) {
            if (!Array.isArray(page.events)) return 'events doit être un tableau';
            if (page.events.length > LIMITS.eventsPerPage) return 'Trop d\'événements';
        }
        // Page tableau blanc : ancien format (notes), toléré pour les configurations
        // exportées avant la migration vers shapes/connectors (chantier widgets) —
        // le client migre au chargement, le serveur doit encore accepter l'ancien format.
        if (page.notes !== undefined) {
            if (!Array.isArray(page.notes)) return 'notes doit être un tableau';
            if (page.notes.length > LIMITS.notesPerPage) return 'Trop de notes';
        }
        // Page tableau blanc : formes et connecteurs (format courant).
        if (page.shapes !== undefined) {
            if (!Array.isArray(page.shapes)) return 'shapes doit être un tableau';
            if (page.shapes.length > LIMITS.shapesPerPage) return 'Trop de formes';
        }
        if (page.connectors !== undefined) {
            if (!Array.isArray(page.connectors)) return 'connectors doit être un tableau';
            if (page.connectors.length > LIMITS.connectorsPerPage) return 'Trop de connecteurs';
        }
        // Page mur : cibles propres facultatives.
        if (page.monitors !== undefined) {
            if (!Array.isArray(page.monitors)) return 'monitors doit être un tableau';
            if (page.monitors.length > LIMITS.monitorsPerPage) return 'Trop de moniteurs';
        }
        // Page tableau de bord suite : config par outil (objet).
        if (page.tools !== undefined
            && (typeof page.tools !== 'object' || Array.isArray(page.tools))) return 'tools invalide';

        for (const b of page.blocks) {
            if (!b || typeof b !== 'object' || Array.isArray(b)) return 'Bloc invalide';
            if (b.id === undefined || b.id === null) return 'Bloc sans id';
        }
    }
    return null;
}

const defaultConfig = () => ({
    meta: {}, theme: {},
    pages: [{ id: 'page-1', name: 'Accueil', blocks: [] }]
});

module.exports = { validateConfig, defaultConfig, LIMITS };
