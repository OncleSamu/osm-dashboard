/**
 * Moteur d'alertes.
 *
 * Il ne fait aucune requête lui-même : les sources de données lui sont injectées.
 * C'est ce qui le rend testable sans réseau, sans Docker et sans serveur.
 *
 * Les règles sont évaluées sur les blocs déjà présents dans le dashboard :
 * pas de configuration en double, si tu n'as pas de widget Docker, il n'y a
 * pas d'alerte Docker.
 */

'use strict';

const DEFAULT_RULES = {
    disk:      { on: true,  threshold: 90 },   // % de remplissage
    cpu:       { on: false, threshold: 90 },   // % de charge
    ram:       { on: true,  threshold: 90 },   // % d'utilisation
    docker:    { on: true },                   // conteneur arrêté
    ping:      { on: true },                   // service injoignable
    kuma:      { on: true },                   // moniteur Kuma down
    statping:  { on: true },                   // service StatPing offline
    domain:    { on: true,  threshold: 30 },   // jours avant expiration
    deadlines: { on: true,  threshold: 7 },    // jours avant échéance
    osm:       { on: true },                   // outil Suite OSM en panne ou métrique critique
    kanban:    { on: true,  threshold: 3 }     // jours avant échéance d'une carte Kanban
};

const RULE_LABELS = {
    disk:      'Disque presque plein',
    cpu:       'Charge CPU élevée',
    ram:       'Mémoire saturée',
    docker:    'Conteneur Docker arrêté',
    ping:      'Service injoignable',
    kuma:      'Moniteur Uptime Kuma en échec',
    statping:  'Service StatPing hors ligne',
    domain:    'Nom de domaine proche de l\'expiration',
    deadlines: 'Échéance imminente',
    osm:       'Alerte Suite OSM',
    kanban:    'Carte Kanban proche de l\'échéance'
};

/** Fusionne les règles de l'utilisateur avec les valeurs par défaut. */
function mergeRules(userRules = {}) {
    const out = {};
    for (const [key, def] of Object.entries(DEFAULT_RULES)) {
        out[key] = Object.assign({}, def, userRules[key] || {});
    }
    return out;
}

const daysUntil = (iso, now) => Math.round((new Date(iso) - now) / 86400000);

/**
 * Évalue toutes les règles actives sur la configuration donnée.
 *
 * @param {object} cfg      La config du dashboard (pages, blocks, alerts)
 * @param {object} sources  { disks, sysinfo, docker, ping, kuma, statping, domain }
 *                          Chaque source est une fonction async. Une source qui
 *                          échoue n'interrompt pas l'évaluation des autres.
 * @param {number} [now]    Horodatage de référence (injecté dans les tests)
 * @returns {Promise<Array>} Alertes triées : critiques d'abord
 */
async function evaluateAlerts(cfg, sources = {}, now = Date.now()) {
    const settings = cfg.alerts || {};
    if (settings.enabled === false) return [];

    const rules = mergeRules(settings.rules);
    const alerts = [];

    // Tous les blocs de toutes les pages, avec le nom de leur page.
    const blocks = (cfg.pages || []).flatMap(p =>
        (p.blocks || []).map(b => Object.assign({}, b, { page: p.name })));

    const add = (a) => alerts.push(a);
    const byType = (t) => blocks.filter(b => b.type === t);

    // Une source indisponible ne doit jamais faire échouer tout le bilan.
    const safe = async (fn) => { try { return await fn(); } catch { return null; } };

    /* ---- Disques ---- */
    if (rules.disk.on && sources.disks) {
        for (const b of byType('disks')) {
            const list = await safe(() => sources.disks(b.url));
            (list || []).forEach(d => {
                if (d.percent >= rules.disk.threshold) {
                    add({
                        key: `disk:${d.mount}`,
                        severity: d.percent >= 95 ? 'crit' : 'warn',
                        title: `Disque ${d.mount} à ${d.percent} %`,
                        detail: `${d.freeGb} Go libres sur ${d.totalGb} Go`,
                        rule: 'disk', page: b.page
                    });
                }
            });
        }
    }

    /* ---- CPU / RAM ---- */
    if ((rules.cpu.on || rules.ram.on) && sources.sysinfo && byType('sysinfo').length) {
        const s = await safe(() => sources.sysinfo());
        if (s) {
            // Sous Windows, os.loadavg() renvoie toujours 0 : l'alerte CPU n'aurait aucun sens.
            if (rules.cpu.on && s.cpuSupported !== false && s.cpuLoad >= rules.cpu.threshold) {
                add({
                    key: 'cpu', severity: 'warn',
                    title: `Charge CPU à ${s.cpuLoad} %`,
                    detail: `Seuil : ${rules.cpu.threshold} %`,
                    rule: 'cpu'
                });
            }
            if (rules.ram.on && s.ramPercent >= rules.ram.threshold) {
                add({
                    key: 'ram', severity: s.ramPercent >= 95 ? 'crit' : 'warn',
                    title: `Mémoire à ${s.ramPercent} %`,
                    detail: `${s.ramUsed} / ${s.ramTotal} Go`,
                    rule: 'ram'
                });
            }
        }
    }

    /* ---- Docker ---- */
    if (rules.docker.on && sources.docker && byType('docker').length) {
        const list = await safe(() => sources.docker());
        (list || []).forEach(c => {
            if (c.state !== 'running') {
                add({
                    key: `docker:${c.name}`,
                    severity: c.state === 'exited' ? 'crit' : 'warn',
                    title: `Conteneur « ${c.name} » ${c.state}`,
                    detail: c.status,
                    rule: 'docker'
                });
            }
        });
    }

    /* ---- Moniteurs de ping ---- */
    if (rules.ping.on && sources.ping) {
        for (const b of byType('status')) {
            const r = await safe(() => sources.ping(b.url));
            if (r && !r.ok) {
                add({
                    key: `ping:${b.url}`, severity: 'crit',
                    title: `« ${b.title || b.url} » injoignable`,
                    detail: r.error || `Code HTTP ${r.status}`,
                    rule: 'ping', page: b.page
                });
            }
        }
    }

    /* ---- Uptime Kuma ---- */
    if (rules.kuma.on && sources.kuma) {
        for (const b of byType('kuma')) {
            const monitors = await safe(() => sources.kuma(b.url));
            (monitors || []).forEach(m => {
                if (m.status === 'down') {
                    add({
                        key: `kuma:${m.name}`, severity: 'crit',
                        title: `Kuma : « ${m.name} » hors ligne`,
                        detail: m.uptime24 != null ? `${m.uptime24} % sur 24 h` : '',
                        rule: 'kuma', page: b.page
                    });
                }
            });
        }
    }

    /* ---- StatPing ---- */
    if (rules.statping.on && sources.statping) {
        for (const b of byType('statping')) {
            const services = await safe(() => sources.statping(b.url));
            (services || []).forEach(s => {
                if (!s.online) {
                    add({
                        key: `statping:${s.name}`, severity: 'crit',
                        title: `StatPing : « ${s.name} » hors ligne`,
                        detail: '', rule: 'statping', page: b.page
                    });
                }
            });
        }
    }

    /* ---- Expiration de domaine ---- */
    if (rules.domain.on && sources.domain) {
        for (const b of byType('domain')) {
            const d = await safe(() => sources.domain(b.url));
            if (!d || !d.expires) continue;

            const days = daysUntil(d.expires, now);
            if (!Number.isFinite(days) || days > rules.domain.threshold) continue;

            add({
                key: `domain:${d.domain}`,
                severity: days <= 7 ? 'crit' : 'warn',
                title: days < 0
                    ? `Domaine ${d.domain} EXPIRÉ`
                    : `Domaine ${d.domain} expire dans ${days} j`,
                detail: `Registrar : ${d.registrar || '—'}`,
                rule: 'domain', page: b.page
            });
        }
    }

    /* ---- Échéances (données locales, aucune requête) ---- */
    if (rules.deadlines.on) {
        for (const b of byType('deadlines')) {
            (b.events || []).forEach(ev => {
                const days = daysUntil(ev.date, now);
                if (!Number.isFinite(days) || days > rules.deadlines.threshold) return;

                add({
                    key: `deadline:${b.id}:${ev.title}:${ev.date}`,
                    severity: days <= 0 ? 'crit' : 'warn',
                    title: days < 0 ? `« ${ev.title} » en retard`
                        : days === 0 ? `« ${ev.title} » : c'est aujourd'hui`
                            : `« ${ev.title} » dans ${days} j`,
                    detail: ev.date,
                    rule: 'deadlines', page: b.page
                });
            });
        }
    }

    /* ---- Suite OSM (outils en panne ou métriques critiques) ---- */
    if (rules.osm.on && sources.osm) {
        const osmBlocks = blocks.filter(b => typeof b.type === 'string' && b.type.startsWith('osm-') && b.tool);
        for (const b of osmBlocks) {
            const res = await safe(() => sources.osm(b.tool, b.url, b.token));
            if (!res) continue;
            const label = b.title || `OSM-${String(b.tool).toUpperCase()}`;
            if (res.status === 'down') {
                add({
                    key: `osm:${b.id}:down`,
                    severity: 'crit',
                    title: `${label} injoignable`,
                    detail: res.error || '',
                    rule: 'osm', page: b.page
                });
                continue;
            }
            if (res.status === 'degraded') {
                add({
                    key: `osm:${b.id}:degraded`,
                    severity: 'warn',
                    title: `${label} en état dégradé`,
                    detail: res.error || '',
                    rule: 'osm', page: b.page
                });
            }
            (res.metrics || []).forEach(m => {
                if (m.level === 'crit') {
                    add({
                        key: `osm:${b.id}:metric:${m.label}`,
                        severity: 'crit',
                        title: `${label} : ${m.label} (${m.value})`,
                        detail: 'Indicateur critique',
                        rule: 'osm', page: b.page
                    });
                }
            });
        }
    }

    /* ---- Échéances des cartes Kanban (données locales, aucune requête) ---- */
    if (rules.kanban.on) {
        for (const p of (cfg.pages || [])) {
            if (p.kind !== 'kanban' || !Array.isArray(p.columns)) continue;
            for (const col of p.columns) {
                for (const card of (col.cards || [])) {
                    if (!card || !card.dueDate) continue;
                    const days = daysUntil(card.dueDate, now);
                    if (!Number.isFinite(days) || days > rules.kanban.threshold) continue;
                    const title = card.text || '(carte sans titre)';
                    add({
                        key: `kanban:${p.id}:${card.id}:${card.dueDate}`,
                        severity: days <= 0 ? 'crit' : 'warn',
                        title: days < 0 ? `Kanban « ${title} » en retard`
                            : days === 0 ? `Kanban « ${title} » : échéance aujourd'hui`
                                : `Kanban « ${title} » dans ${days} j`,
                        detail: `${col.name || ''}${card.assignee ? ` · @${card.assignee}` : ''}`.trim(),
                        rule: 'kanban', page: p.name
                    });
                }
            }
        }
    }

    // Critiques d'abord : c'est ce qu'on veut voir en haut de la bannière.
    return alerts.sort((a, b) => (a.severity === b.severity) ? 0 : a.severity === 'crit' ? -1 : 1);
}

module.exports = { evaluateAlerts, mergeRules, DEFAULT_RULES, RULE_LABELS };
