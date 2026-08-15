# OSM-DASHBOARD — Document de contexte projet

> Ce document décrit **ce qui est propre à OSM-DASHBOARD**. Les règles communes à
> toute la suite ne sont plus recopiées ici (elles avaient divergé) :
>
> **Conventions de la suite : voir `CONVENTIONS-SUITE-OSM.md` (source de vérité).**
> **Écarts propres à cet outil : voir « Conformité au socle » ci-dessous.**
>
> **État actuel : v5.7.** OSM-DASHBOARD est l'outil d'origine de la charte graphique de
> la suite (anciennement « Mon Dashy »). Historique d'alignement : v5.2 (emojis, variables,
> Docker) ; v5.7 (socle de sécurité — CSRF, format de hachage normalisé, cookie suffixé,
> `sameSite=lax`, mot de passe livré unique — et script de conventions).

---

## 1. Position dans la suite

OSM-DASHBOARD est le **dashboard d'accueil modulaire** (port 3000 — voir le registre de
`CONVENTIONS-SUITE-OSM.md`). Son domaine : liens, widgets, supervision légère.

**Ce qu'il ne fait pas** (frontières §1.1 des conventions) : il ne réimplémente aucune
fonction métier des autres outils. Il ne gère ni incidents (OSM-INCIDENT, 3001), ni actifs
(OSM-ITAM, 3002), ni conformité (OSM-GRC, 3004), ni base de connaissance (OSM-BDC, 3005),
ni inventaire réseau (OSM-INFRA, 3006). OSM-RISQUE (3003) est **réservé, non développé**.
Le dashboard peut *pointer* vers ces outils (widget Lien, widget Cartographie) et *afficher
leurs indicateurs* (catégorie « Suite OSM », cockpit) via leur endpoint `/api/summary`,
jamais dupliquer leurs données.

Spécificité assumée : OSM-DASHBOARD est l'**origine de la charte graphique** et superpose
un système de 16 thèmes qui surcharge les variables communes ; la charte de référence est
son thème par défaut, appliqué aussi à sa page de connexion via `/api/public-theme`.

---

## 2. Conformité au socle

Vérifiée à chaque itération par `node tests/test-conventions.js` (script commun §10 +
manifeste `osm-conventions.json`).

**Conforme** : S1 (scrypt, format `<sel hex>:<hash hex>` avec migration transparente de
l'ancien format propre), S2, S3 (CSRF : `lib/csrf.js`, jeton exposé par `/api/me`, exigé
sur toute écriture, enveloppe `fetch` client), S4, S5 (store fichier `lib/session-store.js`
avec révocation par `sessionEpoch`), S6, S7, S8, S10, S12, S13 (`sameSite=lax`, 8 h,
`secure` sur `TRUST_PROXY`/`COOKIE_SECURE`), S14, S15 (drapeau `defaultPassword` + bandeau),
S17 (anti-SSRF `lib/ssrf.js` — OSM-DASHBOARD en est la **référence**). Variables `ADMIN_*`
(repli `DASHBOARD_*`/`OSM_*`/`DASHY_*`), cookie `osm.dashboard.sid`, mot de passe livré
`ChangeMoi123!`, conteneurisation §9 (montage lié `./data:/data`, non-root, `npm ci`).

**Sans objet, documenté comme tel** :
- **S16** (refus en 404 quand l'existence est confidentielle) : aucun contenu à existence
  confidentielle dans le dashboard.
- **S18** (fichiers déposés jamais servis en ligne) et **S19** (pas de ressource externe
  dans le contenu utilisateur) : OSM-DASHBOARD **n'accepte aucun dépôt de fichier**. Le
  seul « contenu utilisateur » est textuel (titres, notes, cartes) et déjà échappé par
  `esc()`. Le champ `icon` accepte un emoji (exception §2.1 des conventions).

**Écart résiduel** : aucun. L'écart historique (format de hachage scrypt propre) est résolu
en v5.7 par la migration ; l'ancien format reste accepté et se réécrit à la connexion.

---

## 3. Fonctionnalités d'OSM-DASHBOARD

### Structure
- Pages (onglets) réordonnables par glisser-déposer. Deux TYPES de page (`page.kind`) :
  `canvas` (grille de widgets), `kanban` (`page.columns`), `calendar` (`page.events`),
  `whiteboard` (`page.notes`), `wall` (mur de supervision, agrège les moniteurs +
  `page.monitors`) et `osmboard` (cockpit Suite OSM, `page.tools`).
- Mode Édition / mode Kiosque. Responsive : sous 900 px les cartes s'empilent, l'édition
  est désactivée.

### 32 widgets (7 catégories)
- **Liens & navigation** : Lien Simple, Catégorie (3 vues : liste / grille / libre),
  Signets, **Cartographie** (annuaire d'outils par catégories, fiches avec tags et
  commande copiable).
- **Notes & organisation** : To-Do, Liste Custom, Tableau Custom, Post-it, Échéances
  (liste ou calendrier, alertes J-n).
- **Médias & contenu** : Image, Lecteur Média (YouTube / Spotify / Vimeo, conversion
  d'URL robuste), Lecteur PDF (Drive/Dropbox gérés), Iframe.
- **Système & conteneurs** (protégés par la permission « système ») : SysInfo (indique
  « conteneur » le cas échéant), Disques (montage `/host` en Docker), Docker.
- **Réseau & supervision** : Moniteur Ping, Uptime Kuma, StatPing, SNMP, Public IP.
- **Web & services externes** : Flux RSS (tri date/titre), Alertes CVE (gravité déduite,
  filtre + tri), GitHub, Horloge & Météo.
- **Suite OSM** : cinq widgets (ITAM, INCIDENT, GRC, RISQUE, BDC) affichant les
  indicateurs des autres outils. Live si un jeton/une URL sont configurés (appel de
  `GET /api/summary` de l'outil), sinon mode « lien enrichi » (raccourci + état).

### Mécanismes transverses
- **Édition d'un widget existant** (icône, titre, description, URL) sans le recréer.
- **Thèmes** : 16 palettes, 5 polices, réglages arrondi/ombres, prévisualisation live.
- **Alertes** : moteur basé sur les widgets déjà posés (disque, RAM, CPU, Docker, ping,
  Kuma, StatPing, domaine, échéances). 3 canaux : bannière, notifications navigateur,
  webhook (Discord/Slack/ntfy/Gotify, envoyé par le serveur). Filtrées selon la
  permission « système » du compte.
- **Rôles** : admin / éditeur / lecteur + permission « système » séparée. Garde-fous
  anti-verrouillage, révocation immédiate des sessions (voir §4).
- **Export / import** de la configuration en JSON (validée par le serveur à l'import).

---

## 4. Architecture technique

```
osm-dashboard/
├── server.js              Express : auth, rôles, sessions fichier, widgets, alertes
├── package.json           deps : express, express-session ; opt : dockerode, net-snmp
├── Dockerfile             node:22-slim, non-root, HEALTHCHECK, PORT=3000, OSM_DATA_DIR=/data
├── docker-compose.yml     publication 3000:3000, volume osm-data:/data, montages hôte optionnels
├── .dockerignore / .env.example
├── README.md / CONTEXTE-PROJET_OSM-DASHBOARD.md (ce document)
├── lib/                   logique pure, testable sans serveur
│   ├── ssrf.js            anti-SSRF (résolveur DNS injectable)
│   ├── validate.js        validation de la config
│   ├── feed.js            parseur RSS/Atom + enrichissement sécurité (CVE)
│   ├── alerts.js          moteur d'alertes (sources injectables)
│   ├── session-store.js   store de sessions persistant
│   ├── password.js        hachage scrypt « <sel>:<hash> » + migration + csrf.js
│   ├── users.js           comptes, rôles, garde-fous
│   └── osm-suite.js       contrat d'API de la suite + normalisation des indicateurs
├── test/                  208 tests, runner natif Node, zéro dépendance de test
└── public/
    ├── index.html, login.html, docs.html
    ├── osm-core.js        helpers purs partagés navigateur/Node (chargé AVANT app.js)
    ├── app.js, style.css
```

- **Pas de framework front** : HTML/CSS/JS vanilla, rendu par concaténation de chaînes +
  `esc()`. Choix assumé : rester simple, sans build. (Même philosophie que la suite.)
- Fichiers d'état dans `OSM_DATA_DIR` (défaut : dossier du projet ; `/data` en conteneur) :
  `config.json`, `users.json`, `sessions.json`. Hors du dossier servi → inaccessibles par HTTP.
- Node ≥ 18. Port `PORT` (défaut 3000).
- Compte admin initial au premier démarrage : `ADMIN_USER` / `ADMIN_PASS_HASH`
  (repli sur `DASHBOARD_*`, `OSM_*`, `DASHY_*`). Générer le hash :
  `node server.js --hash "motdepasse"`. Mot de passe livré : `ChangeMoi123!`.

### Sécurité implémentée (testée)
- **Anti-SSRF** : blocage IP privées / loopback / link-local, IPv4-en-IPv6, DNS rebinding,
  revalidation des redirections. Liste blanche `OUTBOUND_ALLOWLIST`.
- **Architecture « tout passe par le serveur »** : aucun appel externe depuis le
  navigateur → cache, confidentialité des flux, CSP stricte (`connect-src 'self'`).
- **Mots de passe** : scrypt + `timingSafeEqual`, 8 caractères minimum, jamais exposés.
- **Rôles côté serveur** sur chaque route (`requireCap`, `requireSystem`) : masquer un
  bouton ne protège rien ; un lecteur qui forge une requête reçoit 403 (testé).
- **Révocation immédiate** : compteur `sessionEpoch` par compte ; changer un rôle, un mot
  de passe ou désactiver un compte coupe instantanément ses sessions ouvertes.
- **Garde-fous anti-verrouillage** : pas de suppression / rétrogradation / désactivation
  du dernier admin ; pas d'auto-changement de rôle.
- Sessions persistantes (fichier), écritures atomiques (tmp + rename), rate-limit login
  (5 échecs / 15 min), en-têtes CSP / nosniff / HSTS, cookies httpOnly + sameSite=strict
  (+ `secure` en prod), `TRUST_PROXY` configurable.

### API (préfixe /api, JSON)
| Méthode | Route | Accès |
|---|---|---|
| POST | /login, /logout | public (rate-limité) / session |
| GET | /public-theme | public (thème + titre uniquement, pour le login) |
| GET | /me, POST /me/password | session |
| GET/POST | /config | lecture : session ; écriture : capacité editDashboard |
| GET | /users, POST/PATCH/DELETE /users/:id | capacité manageUsers |
| GET | /rss, /github, /kuma, /statping, /domain, /ping, /publicip, /favicon | session |
| GET | /sysinfo, /disks, /docker, /snmp | session + permission système |
| GET | /alerts, POST /alerts/test | session (alertes filtrées selon permission système) |
| GET | /osm-summary?tool=&url=&token= | session (indicateurs d'un autre outil OSM) |

Pages : `/` et statiques (session) ; `/login.html` (public).

---

## 5. Modèle de données (config.json)

```jsonc
{
  "meta":  { "title": "", "desc": "", "favicon": "" },
  "theme": { "bg": "", "cardBg": "", "primary": "", "font": "", "radius": 0, /* … */ },
  "alerts": {
    "enabled": true,
    "rules": { "disk": { "on": true, "threshold": 90 }, /* … */ },
    "notifyBanner": true, "notifyBrowser": false, "notifyWebhook": false, "webhookUrl": ""
  },
  "pages": [{
    "id": "page-1", "name": "Accueil",
    "blocks": [{
      "id": "…", "type": "link",       // type de widget (voir §3)
      "title": "", "desc": "", "icon": "",   // icon : emoji utilisateur OPTIONNEL
      "url": "",                        // selon le type
      "x": 40, "y": 40, "w": 280, "h": 200   // position/taille sur le canvas
      // + champs spécifiques au type : sections (category), categories (toolmap),
      //   events (deadlines), items (todo/customlist), etc.
    }]
  }]
}
```

Le client envoie la config COMPLÈTE à chaque sauvegarde (debounce) ; le serveur la valide
(`lib/validate.js`) et l'écrit atomiquement. Comptes dans `users.json`
`{id, username, passwordHash(scrypt), role, canSeeSystem, disabled, sessionEpoch}`.

---

## 6. Historique des décisions (pour ne pas régresser)

1. Origine : « Mon Dashy », dashboard homelab mono-utilisateur, revue de sécurité initiale.
2. Durcissement sécurité (anti-SSRF, scrypt, CSP, écritures atomiques) ; extraction de la
   logique pure en `lib/` et `public/osm-core.js` pour la rendre testable.
3. Store de sessions persistant (fin du MemoryStore) + première vague de tests.
4. Alertes (moteur + 3 canaux) ; responsive mobile.
5. Multi-utilisateurs : rôles admin/éditeur/lecteur, permission système, garde-fous,
   révocation immédiate. Rôles vérifiés côté serveur (tests de requêtes forgées).
6. Refontes UI : en-tête et réglages en SVG (onglets), widget CVE enrichi (gravité),
   consolidation des widgets faibles (RSS, GitHub, Public IP, Média, PDF).
7. **Renommage « Dashy » → « OSM-DASHBOARD »** ; login au thème via `/api/public-theme` ;
   **Docker + docker compose** (persistance `/data`, montages hôte optionnels).
8. Édition des widgets existants ; réordonnancement des pages ; tris CVE (date/gravité) et
   RSS (date/titre) ; widget **Cartographie** d'outils.
9. **v5.2** : retrait de TOUS les emojis d'interface (remplacés par SVG ; l'emoji reste
   possible comme donnée utilisateur) ; variables `DASHBOARD_*` (repli `OSM_*`/`DASHY_*`) ;
   ce document de contexte.
10. **v5.3 (intégration suite)** : catégorie « Suite OSM » et cinq widgets d'indicateurs
    des autres outils. Contrat d'API `GET /api/summary` défini dans `lib/osm-suite.js`
    (réponse `{metrics:[{label,value,level}], status}`, jeton facultatif en en-tête
    `X-OSM-Token`). Jeton OPTIONNEL : sans lui, mode « lien enrichi » ; avec lui, live.
    Les appels passent par l'anti-SSRF (guardedFetch) ; les cibles internes exigent
    `OUTBOUND_ALLOWLIST` ou `ALLOW_PRIVATE_NET`.
11. **v5.4 (pages pleine page)** : notion de type de page (`kind`) + `kanban` (Trello-like).
    Logique pure testée dans `osm-core.js` (`getKanban`, `moveKanbanCard`).
12. **v5.5 (calendrier + tableau blanc)** : `calendar` et `whiteboard`. Logique pure testée
    (`monthMatrix`, `shiftMonth`, `getWhiteboard`, `clampNote`).
13. **v5.6 (mur + cockpit suite)** : `wall` (mur de supervision NOC : agrège via
    `collectMonitors` tous les widgets moniteurs des pages + cibles propres, réutilise
    les renderers de widgets existants) et `osmboard` (cockpit : les 5 outils OSM en grand,
    réutilise le renderer osmtool avec URL/jeton par outil dans `page.tools`).
    Tous les types de page plein écran envisagés sont désormais implémentés.
14. **Chantier 0 bis (réconciliation `tests/test-conventions.js`)** : réception de la
    version commune, servant aussi d'épreuve de généricité (§12 des conventions) — aucune
    retouche du script n'a été nécessaire, ce qui confirme qu'il est réellement générique.
    Deux écarts réels trouvés et corrigés : deux symboles décoratifs échappés à la
    précédente passe (v5.2) — clavier (U+2328) dans README.md, carré d'arrêt (U+23F9)
    dans public/docs.html — et la
    suppression de compte (`DELETE /api/users/:id`), jusque-là directe, convertie en
    corbeille (soft-delete `deleted`/`deletedAt`/`deletedBy` dans `lib/users.js`), avec
    restauration (`GET /api/users/trash`, `POST /api/users/:id/restore`) : le §5.1 des
    conventions l'impose désormais sans exception. Les 269 tests (`npm test`) passent.
15. **Chantier 2 (`osm-theme.css`), dernier outil traité (§12.4 des conventions — sert
    aussi d'épreuve de généricité, comme pour le chantier 0 bis)** : le fichier commun
    `/osm-theme.css` est chargé avant `style.css` dans `login.html` et `index.html`. Il
    fournit les valeurs par défaut de la charte (thème « Slate ») avant que `app.js` ne
    les surcharge au chargement (`applyThemeVars`, système de 16 thèmes) — les variables
    dynamiques (`--bg-color`, `--card-bg`, `--text-main`, `--primary-color`) ne sont donc
    plus déclarées statiquement dans `style.css`. `--danger` et `--success`, identiques au
    fichier commun, en sont retirés. `--text-muted` reste **délibérément** déclaré en
    local en plus du fichier commun : un correctif documenté (v5.x) avait comblé son
    absence, le garder ici évite de faire dépendre ce correctif du bon ordre des
    `<link>`. `.btn` converge (implémentation de référence : OSM-BDC) ; `.tab-btn` ne
    reprend que sa base commune, `display:flex`/`gap`/`white-space` restant propres à
    OSM-DASHBOARD (onglets glissables avec icône et croix de fermeture). `.panel` du
    fichier commun est inerte ici : l'outil n'a pas ce concept, ses cartes de widgets
    sont un système distinct. Aucun conflit de spécificité trouvé (pas de sélecteur
    `input` générique local, contrairement à OSM-INFRA/OSM-ANNUAIRE). Les 269 tests
    (`npm test`) et les 104 contrôles de conventions passent toujours.
16. **Chantier 1 (`osm-common`), vague 1/3 — OSM-DASHBOARD porte la structure
    (conventions §11, « deux porteurs »).** `lib/session-store.js` et `lib/csrf.js`
    sont supprimés : leur contenu, déjà l'implémentation de référence, devient
    `/srv/osm_suite/common/session.js` et `common/csrf.js`, copiés dans
    `lib/common/` et requis depuis là (`server.js`, `test/csrf.test.js`,
    `test/session-store.test.js`) — **aucun changement de comportement**, la copie
    est identique à l'original. `lib/password.js` reste local, il ne devient
    qu'un fin encapsulage de `common/auth.js` : la tolérance à l'ancien format
    `scrypt$<sel>$<hash>` (`needsRehash`) est propre à l'historique
    d'OSM-DASHBOARD, aucun autre outil de la suite ne l'a jamais eue, elle
    n'appartient donc pas au commun. `public/osm-core.js` **reste local en
    entier** (il donne, ne reçoit pas — conventions §12) : `sync-common.sh`
    exempte explicitement OSM-DASHBOARD pour ce fichier, seuls `esc`/`safeUrl`
    en sont extraits vers `common/public/osm-core.js` pour les six autres
    outils. Effet de bord découvert et corrigé au passage : le script partagé
    `tests/test-conventions.js` ne scannait pas les sous-dossiers de `lib/` —
    invisible tant que `lib/` était plat, révélé par l'arrivée de `lib/common/`
    (corrigé dans `test-conventions.reference.js`, recopié dans les sept
    outils). Suites revérifiées : conventions (112/112), `npm test` (269/269).
    Vérification manuelle en plus : connexion, jeton CSRF exposé et vérifié
    (403 sans jeton, 200 avec), session persistante après redémarrage.

Décision transverse (COMMUN SUITE) : l'intégration inter-outils (widgets alertes/compteurs
tirés d'OSM-ITAM, OSM-INCIDENT, etc.) est volontairement REPORTÉE à la fin, quand tous les
outils exposeront une API de lecture à jeton.

---

## 7. Travaux restants identifiés (non faits, par ordre conseillé)

0. **Annuaire partagé (chantier 4 option A) : non retrofité, choix assumé.** Les cinq
   autres outils métier de la suite (BDC, GRC, ITAM, INFRA, et prochainement INCIDENT)
   lisent désormais leurs comptes depuis OSM-ANNUAIRE (port 3007) et ont perdu leur
   gestion locale de comptes. OSM-DASHBOARD n'a **pas** été retrofité : sa contrainte
   structurante (§7 du `CLAUDE.md` transverse — l'outil doit rester utilisable seul, hors
   suite) rend sa participation à l'annuaire **optionnelle**, et son système de comptes
   local (`lib/users.js`) est plus riche que celui des cinq autres : révocation
   **immédiate** de session par `sessionEpoch`, surcharge `canSeeSystem` par personne. Un
   retrofit correct suppose un mode hybride (comptes locaux conservés intégralement + repli
   sur l'annuaire si configuré, pour un compte qui n'existe que là), avec une perte assumée
   pour les seuls comptes venus de l'annuaire : pas de révocation immédiate, pas de
   surcharge `canSeeSystem` individuelle — dégradés au réglage par défaut du rôle. Reporté
   à une itération dédiée plutôt que traité à la hâte dans le même chantier que les cinq
   autres outils.
0 bis. **Chantier 1 (`osm-common`), vague 1/3 seulement.** OSM-DASHBOARD (structure)
   et OSM-BDC (comportement) sont migrés. OSM-ITAM, OSM-INFRA, OSM-GRC (vague 2), puis
   OSM-INCIDENT (vague 3) restent à faire — voir `PLAN-SOCLE-SUITE-OSM.md`. Ne
   concerne pas OSM-DASHBOARD lui-même au-delà de ce qui est déjà fait : il ne
   consomme pas les modules qui n'existaient pas déjà dans son propre `lib/`
   (`ratelimit.js`, `atomic.js`, `http.js`, `sanitize.js`, `backup.js`, `audit.js`,
   `exchange.js` restent hors de son périmètre, pas auditée si l'outil en a des
   équivalents locaux).
1. **Intégration suite** : côté dashboard, FAIT (v5.3) — les cinq widgets et le contrat
   d'API existent. Reste à faire CÔTÉ OUTILS SOURCES : chacun (ITAM, INCIDENT, GRC,
   RISQUE, BDC) doit exposer `GET /api/summary` conforme au contrat de `lib/osm-suite.js`,
   et un mécanisme de jeton de lecture. Tant que ce n'est pas fait, les widgets restent
   en mode « lien enrichi » — ce qui est volontaire et fonctionnel.
2. Rotation automatique des pages en mode kiosque (écran mural).
3. Historique / annulation de la configuration (garder les N dernières versions).
4. PWA installable.
5. Pages privées par utilisateur (le dashboard est aujourd'hui entièrement partagé).
6. Facettes croisées dans le widget Cartographie (filtrer par plusieurs tags à la fois).
7. (Tous les types de page plein écran envisagés sont faits : kanban, calendar,
   whiteboard v5.4–5.5 ; wall, osmboard v5.6.)
14. **v5.7 (mise en conformité socle)** : S3 CSRF (`lib/csrf.js` + enveloppe fetch),
    format de hachage `<sel hex>:<hash hex>` avec migration transparente de l'ancien
    `scrypt$…`, variables `ADMIN_*`, cookie `osm.dashboard.sid`, `sameSite=lax` / 8 h,
    mot de passe livré `ChangeMoi123!`, drapeau `defaultPassword` + bandeau (S15),
    et `tests/test-conventions.js` + `osm-conventions.json` (contrôle statique §10).

---

## 8. Comment tester

208 tests, runner natif Node (`npm test`), zéro dépendance de test. Couvrent : anti-SSRF
(y compris IPv4-en-IPv6, DNS rebinding), validation de config, parseur RSS + enrichissement
CVE, helpers partagés (migration des catégories, cartographie, embed média/PDF), store de
sessions, comptes et rôles (garde-fous, révocation), et intégration serveur (auth, en-têtes,
fichiers sensibles non exposés, rôles via requêtes forgées).

Un test de fumée charge `osm-core.js` puis `app.js` dans un même contexte (jsdom-like) pour
détecter les collisions de scope global et les références DOM manquantes — c'est ce qui a
attrapé par le passé une page blanche due à une redéclaration `const`. En cas de
modification, rejouer au minimum : `npm test` vert, et le smoke test de chargement.

**Vérification de la convention « aucun emoji »** : un balayage des fichiers (`public/*`,
`server.js`, `README.md`) ne doit retourner aucun emoji d'interface — seuls les flèches et
symboles typographiques (→ ↗ ✕ ✎ °) et le champ `icon` des données utilisateur sont tolérés.
