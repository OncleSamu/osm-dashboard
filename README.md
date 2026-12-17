# OSM-Dashboard

> Dashboard modulaire auto-hébergé. Fait partie de la suite OSM (port 3000). Voir `CONTEXTE-PROJET_OSM-DASHBOARD.md` pour les conventions de la suite.

Tableau de bord modulaire, léger et auto-hébergé. 31 widgets rangés en 7 catégories, glisser-déposer libre sur un canvas, multi-pages (Widgets, Kanban, Calendrier, Tableau blanc), 16 thèmes, mode kiosque avec rotation automatique, historique de versions et PWA installable.

---

## Installation en une commande

Sur n'importe quelle machine avec Docker, sans cloner le dépôt ni préparer de fichier :

```bash
docker run -d --name osm-dashboard -p 3000:3000 -v osm-dashboard-data:/data -e ALLOW_PRIVATE_NET=1 --add-host host.docker.internal:host-gateway --restart unless-stopped ghcr.io/onclesamu/osm-dashboard:latest
```

Ouvre ensuite `http://<machine>:3000` et connecte-toi avec `admin` / `ChangeMoi123!`.
Un assistant s'ouvre aussitôt : nom du tableau de bord, nouveau mot de passe (obligatoire) et
point de départ, page vide ou **page d'accueil prête** (horloge et météo, notes, liens vers la
suite OSM et indicateurs des outils de la suite détectés sur la machine).

- Les données vivent dans le volume Docker `osm-dashboard-data`.
- Le secret de session est généré au premier démarrage et conservé dans ce volume : personne
  n'est déconnecté par un redémarrage ou une mise à jour.
- `ALLOW_PRIVATE_NET=1` et `--add-host` permettent aux widgets Suite OSM de joindre les autres
  outils publiés sur la même machine (ports 3001 à 3007). Sans eux, le dashboard fonctionne
  aussi, mais les indicateurs de la suite restent en mode « lien ».

Même chose avec Compose (fichier fourni, image prête à l'emploi, volume nommé) :

```bash
docker compose -f docker-compose.standalone.yml up -d
```

Mise à jour : `docker pull ghcr.io/onclesamu/osm-dashboard:latest && docker rm -f osm-dashboard`
puis la même commande `docker run` (les données restent dans le volume).

> L'image est publiée par GitHub Actions (`.github/workflows/docker-publish.yml`) à chaque
> push sur `master`, pour amd64 et arm64. Après la toute première publication, rendre le
> paquet public une fois : GitHub > Packages > osm-dashboard > Package settings > Change
> visibility > Public.

---

## Installation depuis les sources

**Prérequis : Node.js 18.15 minimum** (le serveur utilise le `fetch` natif et `fs.statfs`, absents avant).

```bash
node -v          # doit afficher v18.x ou plus
npm install
node server.js
```

Ouvre **http://localhost:3000** → identifiants par défaut `admin` / `ChangeMoi123!`, puis
l'assistant de premier lancement demande un nouveau mot de passe.

### Dépendances optionnelles

`dockerode` et `net-snmp` sont installés automatiquement par `npm install`. Si leur compilation échoue, npm continue sans planter : les widgets Docker et SNMP afficheront simplement « Module absent », tout le reste fonctionne.

Pour s'en passer volontairement : `npm install --omit=optional`

---

## Installation via Docker Compose (suite OSM, dossier de l'hôte)

`docker-compose.yml` est la variante de la suite : données dans `./data` à côté du fichier
(montage lié, convention suite §9). Aucun réglage n'est obligatoire.

```bash
mkdir -p data && sudo chown -R 1000:1000 data   # le conteneur tourne en uid 1000
docker compose up -d
```

Accès sur `http://localhost:3000`. Pour imposer le secret de session ou le mot de passe admin
initial, copie `.env.example` en `.env` et renseigne `SESSION_SECRET` et `ADMIN_PASS_HASH`
(hash : `docker compose run --rm osm-dashboard node server.js --hash "TonMotDePasse"`).

### Widgets système en conteneur

Par défaut, un conteneur ne voit **que lui-même**. Pour surveiller la machine hôte, décommente les montages dans `docker-compose.yml` :

| Widget | Montage à ajouter | Effet |
|---|---|---|
| **Docker** | `/var/run/docker.sock:/var/run/docker.sock:ro` | Liste les conteneurs de l'hôte |
| **Disques** | `/:/host:ro` | Surveille les vrais volumes de l'hôte (chemins traduits automatiquement) |
| **SysInfo** | *(non contournable simplement)* | Affiche « (conteneur) » : le module `os` de Node mesure le conteneur, pas l'hôte |

> Le socket Docker donne accès à toute l'API Docker : ne l'ajoute qu'en confiance, et de préférence en lecture seule (`:ro`).

### Derrière un reverse proxy HTTPS

Ajoute `TRUST_PROXY=1` dans `.env` (nginx, Traefik, Caddy). Le cookie de session passe alors en `Secure`.

---

## Sécurisation (avant toute exposition)

Sans configuration, le serveur démarre aussi en production : compte `admin` / `ChangeMoi123!`
marqué « mot de passe par défaut » (assistant obligatoire et bandeau tant qu'il n'est pas
changé), secret de session généré et conservé dans `<données>/.session-secret` (droits 600).

Pour tout fixer à l'avance (déploiement automatisé, plusieurs instances) :

```bash
# Hash du mot de passe admin initial (scrypt)
node server.js --hash "monMotDePasse"
#    -> <sel hex>:<hash hex>

# Secret de session
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"

NODE_ENV=production ADMIN_PASS_HASH='<sel>:<hash>' SESSION_SECRET='...' node server.js
```

Derrière un reverse proxy HTTPS, ajoute `TRUST_PROXY=1` : le cookie de session passe en
`Secure`. Le mot de passe n'est jamais stocké en clair, la comparaison est à temps constant, et
le login est limité à 5 tentatives par quart d'heure.

---

### Déploiement réel : trois pièges connus (WSL2 / Ubuntu)

Enseignements du premier déploiement de la suite (CONVENTIONS §9.1), indépendants du code :

1. **`package-lock.json` désynchronisé** → `npm ci` échoue et le build s'arrête. Après tout ajout ou retrait de dépendance, lancer `npm install --package-lock-only` dans la même itération.
2. **`permission denied ... /var/run/docker.sock`** → l'utilisateur n'a pas accès au démon. Sous Docker Desktop, activer l'intégration WSL ; sinon `sudo usermod -aG docker $USER` puis rouvrir la session.
3. **Projet sous `/mnt/c/...` (ou dossier OneDrive)** : les permissions Linux n'y sont pas réelles, le `chown` est sans effet, le conteneur non-root reçoit `EACCES`, et la synchronisation cloud peut corrompre les données. **Le projet doit vivre dans le système de fichiers Linux** (`~/osm/dashboard`).

## Intégration à la suite OSM

Le dashboard peut afficher les indicateurs des autres outils de la suite (ITAM, INCIDENT, GRC, BDC, INFRA) via la catégorie de widgets « Suite OSM ».

Pour qu'un widget passe en mode « live », l'outil source doit exposer :

```
GET {url}/api/osm-summary
```

qui répond :

```json
{
  "status": "ok",
  "metrics": [
    { "label": "Actifs", "value": 142, "level": "info" },
    { "label": "Garanties expirées", "value": 3, "level": "warn" },
    { "label": "Licences dépassées", "value": 1, "level": "crit" }
  ]
}
```

- `value` : un nombre (compteur) ou une chaîne courte (ex. `"78 %"`).
- `level` : `ok`, `info`, `warn` ou `crit` (couleur du KPI).
- Jeton facultatif : s'il est configuré dans le widget, il est envoyé en en-tête `X-OSM-Token`.
  Le jeton d'un widget ne part **que vers l'adresse enregistrée dans ce widget** : changer
  l'adresse efface le jeton (il faut le ressaisir). `OSM_<OUTIL>_TOKEN` ne part que vers
  l'adresse par défaut de l'outil (`OSM_<OUTIL>_URL`, ou son port sur l'hôte).

Le contrat complet est dans `lib/osm-suite.js`. **Sans configuration, les widgets fonctionnent en mode « lien enrichi »** (raccourci vers l'outil) — aucun jeton n'est nécessaire pour commencer.

Adresse par défaut d'un outil sans URL saisie dans le widget : `OSM_<OUTIL>_URL` si défini
(ex. `OSM_BDC_URL=http://bdc.lan:3005`), sinon son port sur la machine qui héberge le dashboard
(`host.docker.internal` depuis un conteneur, `localhost` sinon). Le bouton « Ouvrir » vise la
machine affichée dans la barre d'adresse du navigateur.

> Les outils OSM tournent en réseau interne (ports 3001 à 3007). L'anti-SSRF bloque les adresses internes par défaut : autorise-les avec `OUTBOUND_ALLOWLIST` ou `ALLOW_PRIVATE_NET=1`.

## Tests

```bash
npm test
```

328 tests (runner intégré de Node ; le scénario navigateur réel utilise `puppeteer-core` et un Chrome déjà installé, sinon il est ignoré). Ils couvrent ce qui casse silencieusement :

| Suite | Ce qui est vérifié |
|---|---|
| `ssrf.test.js` | Plages privées, IPv4 encapsulée en IPv6 (`::ffff:192.168.1.1`), DNS rebinding, réponse DNS mixte, liste blanche |
| `validate.test.js` | La validation qui protège `config.json` d'une écriture corrompue |
| `feed.test.js` | Parseur RSS/Atom : CDATA, entités, dates, XML tronqué |
| `core.test.js` | Échappement XSS, `javascript:` neutralisé, **migration `children → sections`**, grille libre |
| `alerts.test.js` | Seuils, règles désactivées, source en panne, tri des sévérités, clés stables |
| `users.test.js` | Garde-fous anti-verrouillage, révocation de sessions, jamais de hash exposé |
| `roles.test.js` | Requêtes forgées : un lecteur qui poste directement se prend un **403** |
| `browser.test.js` | Collisions de scope entre `osm-core.js` et `app.js`, ordre des `<script>`, IDs du DOM |
| `session-store.test.js` | Purge des expirées, survie au redémarrage, fichier corrompu |
| `server.test.js` | Bout en bout : auth, cookies, en-têtes, fichiers sensibles non exposés |
| `firstrun.test.js` | Installation en une commande : démarrage en production sans configuration, admin « par défaut », secret de session conservé |
| `e2e-headless.test.js` | Vrai navigateur : connexion, assistant de premier lancement, page d'accueil prête, tableau blanc |

La logique pure vit dans `lib/` (serveur) et `public/osm-core.js` (partagé navigateur/Node) — c'est ce qui la rend testable sans démarrer le serveur ni un navigateur.

---

## Windows

Trois particularités :

| Point | Détail |
|---|---|
| **Variables d'env.** | Syntaxe PowerShell : `$env:NODE_ENV="production"` puis `node server.js` (le `VAR=x node ...` de Linux ne marche pas) |
| **Docker** | Le socket Unix n'existe pas. Utilise le named pipe : `$env:DOCKER_SOCKET="//./pipe/docker_engine"`. Sous WSL2, préfère lancer OSM-Dashboard *dans* WSL. |
| **CPU du SysInfo** | Restera à 0 %. `os.loadavg()` renvoie toujours `[0,0,0]` sous Windows — limite de Node, pas un bug. La RAM s'affiche correctement. |

---

## Arborescence

Le serveur sert le statique depuis `./public`. **Cette séparation est importante** : `server.js`, `config.json` et `package.json` doivent rester à la racine, sinon ils deviennent téléchargeables par n'importe qui.

```
mon-dash/
├── server.js            # serveur Express + API des widgets
├── package.json
├── config.json          # créé automatiquement au 1er lancement
├── sessions.json        # sessions persistantes (créé automatiquement)
├── users.json           # comptes (créé automatiquement)
├── .env.example
├── lib/                 # logique pure, testable sans serveur
│   ├── ssrf.js          #   protection anti-SSRF
│   ├── validate.js      #   validation de la config
│   ├── feed.js          #   parseur RSS/Atom
│   ├── alerts.js        #   moteur d'alertes (sources injectables)
│   ├── users.js         #   comptes, rôles, garde-fous
│   ├── password.js      #   hachage scrypt « <sel>:<hash> » + migration
│   └── session-store.js #   store de sessions persistant
├── test/                # 164 tests (runner natif de Node)
└── public/              # servi statiquement
    ├── index.html
    ├── login.html
    ├── docs.html        # documentation des widgets
    ├── osm-core.js    # helpers purs, partagés avec les tests
    ├── app.js           # logique du dashboard
    └── style.css
```

---

## Les 31 widgets

La documentation détaillée (format du champ attendu, endpoint, cache, dépannage) est accessible depuis le bouton **Docs** de l'en-tête.

**Plug & Play — aucune configuration**
Lien Simple · Catégorie · **Cartographie** (multi-tags) · Tableau Custom · Liste Custom · To-Do List · Post-it · Image · Iframe · Lecteur PDF · Lecteur Média (YouTube/Spotify) · **Échéances** · **Signets**

**Supervision locale**
SysInfo Hôte + sparklines (natif) · **Disques** (natif) · Docker (`dockerode`) · Supervision SNMP (`net-snmp`) · Moniteur Ping

**Services externes** — tous proxifiés par le serveur, aucun appel depuis le navigateur
Flux RSS (parseur maison) · Alertes CVE · GitHub · Horloge & Météo (Open-Meteo) · Domain Monitor (RDAP) · Public IP · **Uptime Kuma** · StatPing

**Suite OSM** — indicateurs en direct via `/api/osm-summary` (jeton résolu côté serveur)
OSM-ITAM · OSM-INCIDENT · OSM-GRC · OSM-BDC · OSM-INFRA

---

## Utilisateurs & rôles

Le dashboard est **partagé** ; les rôles décident qui peut le modifier. Le premier démarrage crée le compte admin depuis `ADMIN_USER` / `ADMIN_PASS_HASH` et le stocke dans `users.json` — ensuite, tout se gère depuis Réglages → **Utilisateurs**.

| Rôle | Droits |
|---|---|
| **Administrateur** | Tout + gestion des comptes |
| **Éditeur** | Modifie le dashboard, pas les comptes |
| **Lecteur** | Consultation seule |

**Accès système** — une permission séparée du rôle. Docker, SysInfo, SNMP et Disques exposent tes conteneurs, ton nom d'hôte, ton OS : ils sont **fermés aux lecteurs par défaut**, et les alertes correspondantes sont filtrées de la même façon.

**Les garde-fous qui comptent :**
- Impossible de supprimer, désactiver ou rétrograder le **dernier administrateur**, ni de changer son propre rôle.
- Changer un rôle ou un mot de passe **coupe instantanément les sessions ouvertes** (sans ça, une rétrogradation ne prendrait effet qu'à la reconnexion).
- Les rôles sont vérifiés **sur chaque route du serveur**, pas seulement dans l'interface.
- Un **lecteur** ne peut faire contacter par le serveur (Ping, RSS, StatPing, Kuma, favicons,
  Suite OSM) que des adresses **déjà présentes dans la configuration** (même hôte et même port) :
  il ne peut pas se servir du dashboard pour sonder le réseau local.

---

## Alertes

Réglages → **Alertes**. Elles se basent sur les widgets **déjà posés** : pas de configuration en double.

**Quelles alertes** — disque plein, RAM saturée, CPU (désactivé par défaut, trop bruyant), conteneur Docker arrêté, service injoignable (Ping / Kuma / StatPing), domaine proche de l'expiration, échéance imminente. Chaque règle a un interrupteur et, quand c'est pertinent, un seuil.

**Comment être prévenu** — bannière en haut du dashboard (par défaut), notifications du navigateur (autorisation requise), ou **webhook** : Discord, Slack, ntfy, Gotify… Le format est détecté depuis l'URL. Le webhook est envoyé **par le serveur**, donc il fonctionne même si aucun onglet n'est ouvert. Seules les alertes **nouvelles** sont envoyées — pas de spam.

---

## Mobile

Sous 900 px, les cartes s'empilent verticalement dans l'ordre de lecture du canvas. Le mode édition est désactivé (déplacer/redimensionner n'a pas de sens dans une pile), tout le reste fonctionne.

---

## Raccourcis & modes

| Touche | Action |
|---|---|
| `/` | Recherche globale |
| `E` | Mode édition (déplacer / redimensionner / dupliquer) |
| `K` | Mode kiosque |
| `Échap` | Quitter le kiosque |

**Mode édition** — chaque carte reçoit une barre d'outils : `⧉` dupliquer (copie profonde), `↗` envoyer vers une autre page, `` supprimer.

**Mode kiosque** — plein écran, sans en-tête ni onglets, et **sans aucun contrôle d'écriture** (champs d'ajout, croix de suppression, bascules de vue). Pensé pour un écran mural.

---

## Variables d'environnement

| Variable | Rôle |
|---|---|
| `ADMIN_USER` | Nom d'utilisateur (défaut : `admin`) |
| `ADMIN_PASS_HASH` | Facultatif. Hash scrypt « <sel>:<hash> » du mot de passe admin initial (repli `DASHBOARD_*`, `OSM_*`, `DASHY_*`). Sans lui : `ChangeMoi123!` + assistant obligatoire |
| `OSM_DATA_DIR` | Dossier des fichiers d'état (config, comptes, sessions). Défaut : dossier du projet ; `/data` en conteneur |

> **Compatibilité** : les anciennes variables `DASHY_USER` / `DASHY_PASS_HASH` / `DASHY_PASS` restent lues en repli, pour ne pas casser une installation existante.
| `SESSION_SECRET` | Facultatif. Secret de signature des sessions ; sinon généré et conservé dans `<données>/.session-secret` |
| `OSM_<OUTIL>_TOKEN` / `OSM_<OUTIL>_URL` | Jeton de lecture et adresse par défaut d'un outil de la suite (ex. `OSM_BDC_TOKEN`) |
| `PORT` | Port d'écoute (défaut : `3000`) |
| `TRUST_PROXY` | `1` si derrière nginx / Traefik en HTTPS |
| `ALLOW_PRIVATE_NET` | `1` pour autoriser ping / StatPing / RSS vers le LAN |
| `OUTBOUND_ALLOWLIST` | Liste blanche d'hôtes, séparés par des virgules — plus sûr que la variable ci-dessus |
| `GITHUB_TOKEN` | Quota GitHub : 60/h → 5000/h |
| `DOCKER_SOCKET` | Défaut : `/var/run/docker.sock` |
| `SNMP_COMMUNITY` | Communauté SNMP v2c (défaut : `public`) |
| `WHOAPI_KEY` | Facultatif — RDAP est utilisé sinon |

### Protection anti-SSRF

Les widgets qui prennent une URL de l'utilisateur (Ping, StatPing, RSS) sont protégés : le serveur **bloque par défaut les adresses privées et loopback**, et revalide chaque redirection.

Conséquence pratique : si tu supervises ton NAS en `192.168.1.x`, il faut l'autoriser explicitement.

```bash
OUTBOUND_ALLOWLIST=nas.lan,192.168.1.10    # recommandé : liste blanche stricte
ALLOW_PRIVATE_NET=1                        # ou : rouvre tout le réseau local
```

Le SNMP est exempté de cette règle — viser le LAN est précisément son usage.

Même avec `ALLOW_PRIVATE_NET=1` ou une liste blanche, les services de métadonnées cloud
(`169.254.169.254`, `metadata.google.internal`…) restent toujours bloqués. Et un lecteur ne peut
viser que les adresses déjà présentes dans la configuration (voir « Utilisateurs & rôles »).

---

## Sauvegarde

Toute la configuration tient dans `config.json`. Les boutons **Exporter** / **Importer** des Réglages permettent de la télécharger et de la restaurer. À l'import, la structure est validée côté serveur : un fichier malformé est rejeté sans écraser la config existante.

L'écriture sur disque est atomique (fichier temporaire + `rename`), donc une coupure en pleine sauvegarde ne peut pas corrompre le fichier.

Avec le volume nommé `osm-dashboard-data` (installation en une commande) :

```bash
# Sauvegarde du volume dans le dossier courant
docker run --rm -v osm-dashboard-data:/data -v "$PWD":/sauv alpine tar czf /sauv/osm-dashboard-$(date +%F).tar.gz -C /data .

# Restauration (conteneur arrêté)
docker stop osm-dashboard
docker run --rm -v osm-dashboard-data:/data -v "$PWD":/sauv alpine sh -c "rm -rf /data/* /data/.session-secret && tar xzf /sauv/osm-dashboard-AAAA-MM-JJ.tar.gz -C /data && chown -R 1000:1000 /data"
docker start osm-dashboard
```

---

## Thèmes

16 palettes prêtes à l'emploi (Nord, Dracula, Catppuccin, Gruvbox, Tokyo Night, Solarized, OLED, Terminal…), 5 familles de polices, et des réglages d'arrondi, d'ombres et de fond de canvas. Tout est prévisualisé en direct : « Annuler » restaure le thème sauvegardé.

Les polices sont des piles **système** — aucun chargement externe, ce qui permet de conserver une CSP stricte (`connect-src 'self'`).

---

## Dépannage rapide

| Symptôme | Cause probable |
|---|---|
| Page blanche | Les fichiers HTML ne sont pas dans `public/` |
| Connexion impossible derrière un proxy | `TRUST_PROXY=1` rend le cookie `Secure` : accès en HTTPS obligatoire |
| Le conteneur s'arrête au démarrage | Dossier de données non inscriptible : volume nommé, ou `sudo chown -R 1000:1000 data` |
| Widget Docker : « Accès refusé » | `sudo usermod -aG docker $USER` puis **reconnexion** |
| Débit SNMP affiché « … » | Normal au 1er relevé : un débit se calcule entre deux échantillons |
| Iframe vide | Le site distant envoie `X-Frame-Options: DENY` — rien à faire côté OSM-Dashboard |
| Domain Monitor en `.fr` | Plusieurs ccTLD n'exposent pas de serveur RDAP public. Utilise `WHOAPI_KEY`. |
| Ping vers le LAN qui échoue | Protection anti-SSRF — voir `OUTBOUND_ALLOWLIST` |
