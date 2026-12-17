# syntaxe : image officielle Node LTS, variante slim (légère mais complète)
FROM node:22-slim

# Métadonnées
LABEL org.opencontainers.image.title="OSM-Dashboard"
LABEL org.opencontainers.image.description="Tableau de bord modulaire auto-hébergé"
LABEL org.opencontainers.image.source="https://github.com/OncleSamu/osm-dashboard"

# Dossier de travail
WORKDIR /app

# 1. Dépendances d'abord : cette couche n'est reconstruite que si package.json change.
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

# 2. Le reste du code
COPY server.js ./
COPY lib ./lib
COPY public ./public

# Les fichiers d'état (config, sessions, utilisateurs) vivent dans un volume,
# pas dans l'image. On crée le dossier et on le donne à l'utilisateur node.
RUN mkdir -p /data && chown -R node:node /app /data

# Ne jamais tourner en root dans un conteneur exposé.
USER node

ENV NODE_ENV=production
ENV PORT=3000
# Les fichiers d'état sont redirigés vers le volume /data (voir server.js).
ENV OSM_DATA_DIR=/data

EXPOSE 3000

# Vérification de vie : le conteneur est « healthy » si la page de login répond.
HEALTHCHECK --interval=30s --timeout=4s --start-period=5s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/login.html').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
