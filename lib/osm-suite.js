/**
 * Intégration de la suite OSM.
 *
 * Chaque outil de la suite (ITAM, GRC, INCIDENT, BDC, RISQUE) est une application
 * séparée sur son propre port. Ce module définit le CONTRAT que ces outils
 * doivent respecter pour que le dashboard affiche leurs indicateurs, et
 * normalise leurs réponses en une forme commune (compteurs + statut).
 *
 * Aucune requête ici : la logique est pure et testable. Le serveur injecte le
 * fetcher réel ; les tests injectent un faux.
 *
 * ---------------------------------------------------------------------------
 * CONTRAT (à implémenter côté chaque outil OSM)
 * ---------------------------------------------------------------------------
 * Endpoint     : GET  {baseUrl}/api/osm-summary
 *                (pas /api/summary : au moins un outil de la suite, OSM-BDC,
 *                a déjà sa propre route à ce chemin pour un usage local sans
 *                rapport avec ce contrat — voir CONTEXTE-PROJET_OSM-BDC.md.)
 * Auth         : facultative. Si un jeton est fourni, il est envoyé en
 *                en-tête  "X-OSM-Token: <jeton>". Sans jeton, l'outil PEUT
 *                répondre publiquement (indicateurs non sensibles) ou 401.
 * Réponse 200  : { "metrics": [ { "label": "...", "value": 12,
 *                                 "level": "ok|info|warn|crit" }, ... ],
 *                  "status": "ok|degraded|down"   (facultatif) }
 * ---------------------------------------------------------------------------
 */

'use strict';

/** Les outils de la suite, leur port par défaut et leurs métriques attendues. */
const OSM_TOOLS = {
    itam: {
        name: 'OSM-ITAM',
        label: 'Inventaire des actifs',
        port: 3002,
        // Ce que le widget met en avant si l'outil renvoie ces clés.
        highlights: ['Actifs', 'Garanties expirées', 'Licences dépassées', 'Stocks bas']
    },
    incident: {
        name: 'OSM-INCIDENT',
        label: 'Gestion des incidents',
        port: 3001,
        highlights: ['Incidents ouverts', 'Critiques', 'Non assignés']
    },
    grc: {
        name: 'OSM-GRC',
        label: 'Gouvernance / Conformité',
        port: 3004,
        highlights: ['Conformité', 'Actions en retard', 'Exigences à évaluer']
    },
    risque: {
        name: 'OSM-RISQUE',
        label: 'Registre des risques',
        port: 3003,
        highlights: ['Risques', 'Risques élevés', 'À traiter']
    },
    infra: {
        name: 'OSM-INFRA',
        label: 'Inventaire réseau (DCIM/IPAM)',
        port: 3006,
        highlights: ['Sous-réseaux quasi pleins', 'Adresses disponibles', 'Appareils DCIM']
    },
    bdc: {
        name: 'OSM-BDC',
        label: 'Base de connaissance',
        port: 3005,
        highlights: ['Articles', 'Brouillons', 'Documents']
    }
};

const LEVELS = new Set(['ok', 'info', 'warn', 'crit']);

/** Normalise une métrique renvoyée par un outil, en écartant le douteux. */
function normalizeMetric(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const label = String(raw.label || '').trim();
    if (!label) return null;

    // value peut être un nombre (compteur) ou une chaîne courte (ex. "78 %").
    let value = raw.value;
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) return null;
    } else {
        value = String(value ?? '').trim().slice(0, 12);
    }

    return {
        label: label.slice(0, 40),
        value,
        level: LEVELS.has(raw.level) ? raw.level : 'info'
    };
}

/**
 * Normalise la réponse complète d'un outil.
 * @returns {{ metrics: Array, status: string }}
 */
function normalizeSummary(payload) {
    const metrics = Array.isArray(payload?.metrics)
        ? payload.metrics.map(normalizeMetric).filter(Boolean).slice(0, 8)
        : [];
    const status = ['ok', 'degraded', 'down'].includes(payload?.status)
        ? payload.status
        : (metrics.length ? 'ok' : 'unknown');
    return { metrics, status };
}

/** Construit l'URL de synthèse d'un outil à partir de son URL de base. */
function summaryUrl(baseUrl) {
    const base = String(baseUrl || '').trim().replace(/\/+$/, '');
    if (!base) throw new Error('URL de base manquante');
    return base + '/api/osm-summary';
}

/**
 * Récupère et normalise la synthèse d'un outil OSM.
 *
 * @param {object}   opts
 * @param {string}   opts.baseUrl  URL de l'outil (ex. http://localhost:3002)
 * @param {string}   [opts.token]  Jeton de lecture (facultatif)
 * @param {Function} opts.fetcher  async (url, {headers}) => { ok, status, json() }
 * @returns {Promise<{ok, metrics, status, error?}>}
 */
async function fetchSummary({ baseUrl, token, fetcher }) {
    let url;
    try { url = summaryUrl(baseUrl); }
    catch (e) { return { ok: false, error: e.message, metrics: [], status: 'unknown' }; }

    const headers = { Accept: 'application/json' };
    if (token) headers['X-OSM-Token'] = token;

    try {
        const res = await fetcher(url, { headers });
        if (res.status === 401 || res.status === 403) {
            return { ok: false, error: 'Authentification requise (configure un jeton)', metrics: [], status: 'unknown' };
        }
        if (!res.ok) {
            return { ok: false, error: `L'outil a répondu ${res.status}`, metrics: [], status: 'unknown' };
        }
        const payload = await res.json();
        return Object.assign({ ok: true }, normalizeSummary(payload));
    } catch (e) {
        return { ok: false, error: e.message || 'Injoignable', metrics: [], status: 'down' };
    }
}

module.exports = {
    OSM_TOOLS, LEVELS,
    normalizeMetric, normalizeSummary, summaryUrl, fetchSummary
};
