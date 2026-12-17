# OSM-DASHBOARD — Document de contexte projet

> Ce document décrit **ce qui est propre à OSM-DASHBOARD**. Les règles communes à
> toute la suite ne sont plus recopiées ici (elles avaient divergé) :
>
> **Conventions de la suite : voir `CONVENTIONS-SUITE-OSM.md` (source de vérité).**
> **Écarts propres à cet outil : voir « Conformité au socle » ci-dessous.**
>
> **État actuel : v5.9** (déploiement en une commande, assistant de premier lancement,
> page d'accueil prête). OSM-DASHBOARD est l'outil d'origine de la charte graphique de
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
leurs indicateurs* (catégorie « Suite OSM », cockpit) via leur endpoint `/api/osm-summary`,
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
- Pages (onglets) réordonnables par glisser-déposer, créées/renommées via une modale
  dédiée (nom + type). Quatre TYPES de page (`page.kind`) : `canvas` (grille de
  widgets), `kanban` (`page.columns`, couleur/densité/largeur de colonne réglables),
  `calendar` (`page.events`, vues mois et jour, heure/lieu/adresse/durée), `whiteboard`
  (`page.shapes`/`page.connectors` — formes, trait à main levée, connecteurs fléchés).
  `wall` et `osmboard` retirés (redondants avec la grille de widgets classique) ;
  repli défensif conservé pour ne pas casser une configuration exportée avant leur
  retrait (§6, point 17).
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
  `GET /api/osm-summary` de l'outil), sinon mode « lien enrichi » (raccourci + état).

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
    des autres outils. Contrat d'API `GET /api/osm-summary` défini dans `lib/osm-suite.js`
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
17. **Retour d'usage du propriétaire sur les pages plein écran, quatre vagues** :
    - **Corrections** : les pastilles de catégorie du magasin de widgets affichaient
      « undefined » (`${g.icon}` référençait un champ que `GROUPS` n'a jamais eu —
      correctif d'une ligne). Suppression d'une note du tableau blanc silencieusement
      inopérante : les boutons couleur/suppression vivaient dans la même zone que la
      capture de pointeur du glissement, qui empêchait leur `click` d'atteindre le
      délégué — corrigé en excluant `[data-action]` du déclenchement du glissement,
      même principe repris dans la réécriture du tableau blanc (vague 4).
    - **`wall` (mur de supervision) et `osmboard` (tableau de bord Suite OSM) retirés**
      (point 13 ci-dessus, désormais obsolète) : redondants avec la grille de widgets
      classique, demande explicite. `collectMonitors`/`MONITOR_TYPES` retirés
      d'`osm-core.js` (plus aucun appelant). Repli défensif conservé côté serveur
      (`lib/validate.js` accepte toujours `kind: 'wall'/'osmboard'` et `page.notes`,
      pour ne pas rejeter une configuration exportée avant ce chantier) et côté client
      (un `kind` non reconnu est rendu comme une page `canvas` ordinaire).
    - **Modale de page** (créer avec nom + type, renommer) : remplace les trois
      `prompt()`/`prompt()` enchaînés du navigateur, portée volontairement limitée à
      ce flux (demande explicite). Premier composant modal générique du genre dans
      l'outil, sur le patron `.modal`/`.mini-modal` déjà utilisé par l'édition de
      widget.
    - **Calendrier** : vue jour (bascule mois/jour), heure/lieu/adresse/durée sur les
      événements. `sortByTime` (logique pure, testée) trie les événements sans heure
      en premier — utilisé par les deux vues.
    - **Kanban** : couleur de carte (le champ `card.label` existait déjà dans les
      données mais n'était jamais exposé côté interface), densité d'affichage
      (compact/normal/grand, par tableau), largeur de colonne réglable par glissement
      (`col.width`, remplace la valeur fixe 288px). Palette de couleurs partagée avec
      le tableau blanc (`SOFT_PALETTE`), plus dupliquée deux fois.
    - **Tableau blanc, réécriture complète (MVP diagramme, pas la parité draw.io)** :
      passage d'un système de notes en `<div>` positionnés en absolu à un rendu SVG —
      formes (note, rectangle, ellipse, losange, texte), trait à main levée, et
      connecteurs fléchés entre formes, ancrés à leur bord et recalculés en direct
      quand une forme bouge. `page.notes` migré une fois vers `page.shapes` (type
      `note`, apparence inchangée) via `getShapes`. Nouvelle géométrie pure et testée
      dans `osm-core.js` : `getShapes`, `getConnectors`, `clampShapePos`,
      `shapeEdgePoint` (ancrage réel pour l'ellipse, approximation par le rectangle
      englobant pour le losange — simplification MVP assumée), `connectorPoints`,
      `resizeShape`, `pathBBox`. `getWhiteboard`/`clampNote` retirés (plus aucun
      appelant, remplacés). Formes/connecteurs/déplacement/redimensionnement/style
      réservés au mode édition (même principe que les notes de la version
      précédente : la zone de texte est désactivée en édition pour laisser la main
      aux actions structurelles) ; `lib/validate.js` étendu (`shapesPerPage`,
      `connectorsPerPage`).
    - Non fait, hors périmètre assumé de cette itération : calques, groupes, export
      SVG/PNG, pages multiples pour le tableau blanc.
    - Suites revérifiées : conventions (113/113, un contrôle de plus qu'en v16),
      `npm test` (279/279, dont les nouvelles suites `sortByTime`/`getShapes`/
      `getConnectors`/`clampShapePos`/`shapeEdgePoint`/`connectorPoints`/
      `resizeShape`/`pathBBox` et les tests `validateConfig` shapes/connectors).
    - **Vérification visuelle en conditions réelles, finalement possible** : Chrome
      est disponible sur l'hôte (`/usr/bin/google-chrome`), piloté en headless via
      `puppeteer-core` (installé à part, hors du projet, pointé sur ce binaire —
      aucune dépendance ajoutée à l'outil). Scénario complet rejoué dans le
      conteneur Docker : connexion, création de page tableau blanc via la modale,
      dessin d'un rectangle et d'une ellipse, connecteur fléché entre les deux,
      sélection (poignées + panneau de style), suppression (connecteur associé
      nettoyé avec la forme), note avec texte, persistance après rechargement.
      **Bogue réel trouvé et corrigé à cette occasion** : impossible de
      resélectionner une forme après l'avoir désélectionnée (seule la sélection
      automatique à la création, un chemin de code différent, fonctionnait). Cause :
      la zone de texte de la forme porte elle-même `data-action="wb-edit-text"`
      (pour sa propre sauvegarde) ; le garde-fou `onControl` du `pointerdown`
      testait aussi `closest('[data-action]')`, qui la détectait donc comme un
      « vrai bouton » même désactivée (mode édition), bloquant silencieusement
      toute sélection. Clause retirée, le test tagName+`disabled` suffisait déjà.
      Suites revérifiées après correctif, inchangées.
    - **Trouvé au passage puis corrigé sur demande explicite** : `public/login.html`
      contenait un `<script>` inline, bloqué par la CSP (`script-src 'self'`, sans
      `unsafe-inline` ni nonce) — confirmé via la console du navigateur headless.
      Effet réel avant correctif : le thème personnalisé ne s'appliquait jamais sur
      la page de connexion, et le bandeau d'erreur après un login raté ne
      s'affichait jamais — silencieusement, sans erreur visible pour l'utilisateur.
      Corrigé en extrayant le script vers `public/login.js` (fichier externe,
      chargé en `defer`, même convention que `osm-core.js`/`app.js` sur les autres
      pages), sans passer par un nonce ni un hash CSP (plus fragile : casse au
      moindre octet changé dans le script). Bogue préexistant, sans lien avec ce
      chantier. Vérifié en conditions réelles : `--bg-color` (et les autres
      variables de thème) bien appliquées sur `/login.html`, bandeau
      « Identifiants incorrects » bien affiché sur `?error=1`, aucune erreur
      console. Suites revérifiées : conventions (114/114, un contrôle de plus),
      `npm test` (279/279, inchangé).

18. **Fiche détaillée des cartes Kanban** (demande explicite du propriétaire). Une carte
    n'était qu'un texte et une pastille de couleur sans nom ; cliquer dessus ne faisait
    rien, double-cliquer ouvrait un `prompt()` limité au texte. Ajout, dans
    `osm-core.js` (`ensureCardDetails`, `checklistProgress`) : `description`, `priority`
    (`''`/`basse`/`normale`/`haute`/`urgente`, sans accent ni majuscule — §2.2), `dueDate`,
    `assignee` (choisi parmi les comptes OSM-DASHBOARD existants, `GET /api/users`, pas de
    texte libre), `labels` (étiquettes nommées et colorées, remplacent l'ancienne pastille
    unique — migration à usage unique, même principe que `page.notes` → `page.shapes` du
    tableau blanc), `checklist`, `comments` (auteur = compte connecté). Modale `#card-modal`
    ouverte par un simple clic sur la carte (le double-clic-`prompt()` est retiré) ; édition
    appliquée à chaque changement de champ, sans bouton « Enregistrer » séparé — même
    principe que le panneau de style du tableau blanc. Le bouton « + Carte » créait aussi une
    carte par `prompt()` : retiré au passage (bloquait les vérifications en navigateur
    piloté), remplacé par une carte vide dont la fiche s'ouvre directement pour la nommer.
    Reliquat de code mort retiré : `SOFT_PALETTE`, plus utilisé une fois la pastille unique
    disparue (son usage annoncé pour les notes du tableau blanc n'existait déjà plus).
    **Bogue réel trouvé et corrigé en vérifiant en navigateur** : la case à cocher d'un
    élément de checklist prenait toute la largeur de sa ligne (texte et bouton de
    suppression rejetés à droite, texte compressé sur plusieurs lignes) — elle héritait de
    `.add-form-spaced input { width:100% }` (règle préexistante pour la modale de page) faute
    de `flex` propre pour s'en affranchir, exactement le piège de spécificité déjà documenté
    ailleurs dans la suite pour les champs de formulaire. Corrigé (`flex:none; width:auto`
    sur la case), revérifié visuellement. Tests : `test/core.test.js` (8 cas nouveaux —
    migration `label`→`labels`, valeurs par défaut, `checklistProgress`) ; `npm test` :
    298/298 (contre 290). Vérifié en navigateur bout en bout (création, priorité, échéance,
    assigné, étiquette, checklist, commentaire, fermeture, rechargement — tout persiste).
    Le tableau blanc (nouvelles formes, typographie du texte, style des connecteurs), demandé
    dans la même conversation, est un chantier séparé, pas engagé ici.
19. **Tableau blanc : formes, typographie, connecteurs** (suite du point 18, demande
    explicite du propriétaire). Trois volets :
    - **Texte dans les formes** : le losange n'était jamais centré verticalement
      (`.wb-shape-text-wrap` sans `align-items` explicite, donc étirement par défaut —
      correct pour un rectangle, visiblement décalé pour un losange dont la zone utile
      est bien plus petite que sa boîte englobante). Ajout de `textAlign`/`textValign`
      par forme (défaut `left`/`top` pour note et texte, `center`/`middle` pour les
      formes géométriques — aucune migration nécessaire, même principe que
      `shape.fill || repli` déjà en place), plus `fontSize`/`fontColor`/`fontBold`/
      `fontFamily` (police : choix fermé parmi 4 valeurs, aucune police externe
      chargée). Compromis assumé : `align-items` autre que `flex-start` réduit la
      zone cliquable de la `<textarea>` à sa hauteur intrinsèque — corrigé par un
      écouteur sur `.wb-shape-text-wrap` qui redonne le focus à la zone de texte
      quand le clic tombe à côté. Delibérément resté sur `<textarea>` plutôt que
      `contenteditable` : la suite documente déjà `document.execCommand`/l'édition
      riche comme un chantier à part sur OSM-BDC, non résolu — l'ouvrir ici pour un
      gain marginal aurait été hors périmètre.
    - **Sélecteur de formes** : `rect`/`ellipse`/`diamond` rejoignent `triangle`,
      `arrow`, `parallelogram`, `star`, `hexagon` derrière un bouton « Formes »
      (popover), au lieu de huit boutons directs. Géométrie des cinq nouvelles formes
      dans `osm-core.js` (`SHAPE_POINTS`, une fonction par forme sur la boîte
      englobante seule — `diamondPoints`, qui vivait jusqu'ici dans `app.js`, y est
      généralisé sans changement de comportement). `shapeEdgePoint`/`connectorPoints`
      (ancrage des connecteurs) n'ont rien demandé de plus : l'approximation par
      boîte englobante, déjà assumée pour le losange, couvre les cinq nouvelles
      formes sans modification.
    - **Connecteurs stylables et sélectionnables** : jusqu'ici `{id, from, to}`,
      couleur/épaisseur fixes en CSS, **aucune sélection possible** (le
      `pointerdown` ne testait que formes et poignées). Ajout de `color`/`width`/
      `dash`/`arrowStyle`. Sélection via un second trait invisible plus large
      superposé au trait visible (`stroke:transparent;stroke-width:14px`, technique
      SVG standard) ; panneau de style dédié quand un connecteur est sélectionné,
      mutuellement exclusif avec la sélection d'une forme. Un `<marker>` de flèche
      généré par connecteur (couleur assortie) remplace le marqueur unique partagé
      à couleur fixe.
    - Tests : `test/core.test.js` (`SHAPE_POINTS`, une forme par cas plus un test de
      translation générique) ; `test/e2e-headless.test.js` étendu (création d'une
      forme via le popover, centrage vertical par défaut du losange vérifié par
      `getComputedStyle`, sélection et style d'un connecteur vérifiés en conditions
      réelles avec deux vrais navigateurs — pas seulement structurel). Deux tests
      existants corrigés pour le nouveau sélecteur (`rect`/`ellipse` ne sont plus
      des boutons directs) et pour le doublement du sélecteur `[data-connector]`
      (trait visible + trait de sélection). `npm test` : 308/308 (contre 298).
      Vérifié aussi manuellement en navigateur : les six formes rendent correctement,
      le losange centre du texte réel (« Décision ») horizontalement et
      verticalement, la palette de styles (alignement/police/taille/couleur/gras)
      s'affiche avec les bons défauts par type de forme.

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
1. ~~**Intégration suite**~~ — **FAIT.** Côté dashboard, v5.3 (quatre widgets + contrat
   d'API). Côté outils sources, les quatre (ITAM, INCIDENT, GRC, BDC) exposent désormais
   `GET /api/osm-summary` conforme au contrat de `lib/osm-suite.js`, jeton de lecture
   obligatoire (`SUMMARY_TOKEN`, en-tête `X-OSM-Token`) — voir le `CONTEXTE-PROJET_OSM-*.md`
   de chacun pour le détail. Le chemin a dû être renommé `/api/summary` → `/api/osm-summary`
   en cours de route : OSM-BDC avait déjà sa propre route à ce chemin (page « Sommaire »,
   sans rapport), collision trouvée en lançant ses tests. Sans jeton configuré côté outil,
   le widget reste en mode « lien enrichi » (comportement par défaut, volontaire). OSM-RISQUE
   n'existe pas encore : son widget reste forcément en mode dégradé.
2. ~~Rotation automatique des pages en mode kiosque (écran mural)~~ — **fait (v5.8)** : intervalle configurable dans Général (`config.kiosk.rotateSeconds`), barre de progression et pause (`Espace`).
3. ~~Historique / annulation de la configuration (garder les N dernières versions)~~ — **fait (v5.8)** : `lib/common/backup.js` branché (`/api/backups`, instantanés manuels, sauvegarde auto avant import/restauration et toutes les 15 min) + journal d'audit `lib/common/audit.js` + verrouillage optimiste `_rev` (HTTP 409).
4. ~~PWA installable~~ — **fait (v5.8)** : `public/manifest.json` et `public/icon.svg`.
5. Pages privées par utilisateur (le dashboard est aujourd'hui entièrement partagé).
6. ~~Facettes croisées dans le widget Cartographie (filtrer par plusieurs tags à la fois)~~ — **fait (v5.8)** : `collectAllTags` / `filterToolsMultiTag` dans `osm-core.js`, filtrage ET logique.
7. Tableau blanc : ~~export SVG/PNG~~ (**fait v5.8**, `exportWhiteboardSvg`) ; calques, groupes, pages multiples restent hors périmètre assumé.
7 bis. ~~Tableau blanc : centrage/position du texte, sélecteur de formes élargi,
   connecteurs stylables~~ — **fait, point 19**.
8. **v5.8 (audit & durcissement global)** : masquage des secrets (`b.token`, `alerts.webhookUrl`) dans `GET /api/config` avec préservation serveur et résolution par `blockId` / env `OSM_<TOOL>_TOKEN` ; `POST /logout` protégé CSRF (`GET /logout` → 405) ; `POST /api/alerts/test` réservé `editDashboard` + webhooks via `guardedFetch` ; normalisation des littéraux IPv6 dans `lib/ssrf.js` ; `GET /api/users/names` pour l'assignation Kanban des éditeurs ; mode lecture seule strict pour les `viewer` ; UI corbeille utilisateurs (`/api/users/trash` + restauration) ; palette de recherche globale unifiée (`Ctrl+K` / `/`, navigation clavier, catégories migrées, signets, cartographie, Kanban, calendrier, tableau blanc) ; alertes Suite OSM et échéances Kanban ; remplacement de tous les `prompt()`/`confirm()` natifs par `#dialog-modal` ; compteurs SNMP 64 bits (`ifXTable`) + cache.
9. **v5.9 (déploiement en une commande, aligné sur OSM-BDC 1.5)** : image GHCR
   `ghcr.io/onclesamu/osm-dashboard` publiée par `.github/workflows/docker-publish.yml`
   (amd64/arm64, tests avant publication) ; `docker-compose.standalone.yml` (volume nommé
   `osm-dashboard-data`, `ALLOW_PRIVATE_NET=1`, `host.docker.internal`) ; en production,
   `SESSION_SECRET` et `ADMIN_PASS_HASH` deviennent **facultatifs** : secret généré et
   conservé dans `<données>/.session-secret` (0600), compte `admin` / `ChangeMoi123!` créé
   avec `defaultPassword` ; test d'écriture du dossier de données au démarrage.
   **Assistant de premier lancement** (`#setup-modal`) : obligatoire pour l'admin tant que
   `defaultPassword` est vrai — nom du tableau de bord, nouveau mot de passe, point de départ
   (page vide ou page d'accueil prête). **Page d'accueil prête** (`starterBlocks`) : horloge
   et météo, post-it d'aide, catégorie de liens vers la suite, et un widget d'indicateurs
   par outil de la suite **qui répond** (`detectOsmTools`, pour ne pas ouvrir une
   installation neuve sur des alertes « injoignable »). **Page vide guidée** : message et
   actions au lieu d'un canvas nu. Correctifs : le widget OSM-INFRA n'avait pas de chargeur
   (figé) ; lien « Ouvrir » des widgets suite sur l'hôte du navigateur au lieu de
   `localhost` ; adresse par défaut côté serveur `OSM_<OUTIL>_URL` puis
   `host.docker.internal` en conteneur ; message « Injoignable » lisible au lieu de
   « fetch failed ». Tests : `test/firstrun.test.js`, scénario e2e étendu, smoke test
   (chargeur pour chaque widget suite, validité de la page d'accueil prête).
10. **v5.9.1 (correctifs de sécurité, revue du 17/12/2026)** :
   - `/api/osm-summary` : un widget désigné par `blockId` prend outil, adresse et jeton
     **uniquement** dans `config.json` (avant, `?url=` l'emportait : n'importe quel compte,
     lecteur compris, pouvait faire envoyer le jeton enregistré vers son propre serveur).
     `OSM_<OUTIL>_TOKEN` n'est envoyé qu'à l'adresse par défaut (`defaultOsmUrl`).
   - `mergePreservedSecrets` : le jeton n'est réinjecté que si `url` et `tool` du widget
     sont inchangés (un éditeur ne peut plus rediriger un widget en gardant le jeton).
   - Lecteurs : Ping / RSS / StatPing / Kuma / favicons / Suite OSM limités aux hôtes
     (nom + port) présents dans la configuration (`lib/config-hosts.js`,
     `requireKnownTarget`) — plus de sondage du LAN avec `ALLOW_PRIVATE_NET=1`.
   - `lib/ssrf.js` : métadonnées cloud toujours refusées (`METADATA_HOSTS`).
   - Alertes Suite OSM : adresse par défaut `defaultOsmUrl` (avant : `localhost`, toujours
     injoignable en conteneur alors que le widget fonctionnait).
   Tests : `test/secrets.test.js` (scénarios d'attaque réels), `test/config-hosts.test.js`.
14. **v5.7 (mise en conformité socle)** : S3 CSRF (`lib/csrf.js` + enveloppe fetch),
    format de hachage `<sel hex>:<hash hex>` avec migration transparente de l'ancien
    `scrypt$…`, variables `ADMIN_*`, cookie `osm.dashboard.sid`, `sameSite=lax` / 8 h,
    mot de passe livré `ChangeMoi123!`, drapeau `defaultPassword` + bandeau (S15),
    et `tests/test-conventions.js` + `osm-conventions.json` (contrôle statique §10).

---

## 8. Comment tester

328 tests, runner natif Node (`npm test`), zéro dépendance de test. Couvrent : anti-SSRF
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
