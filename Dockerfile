# Twitch First Chat – immagine multi-architettura (linux/amd64, linux/arm64).
# Nessun segreto nell'immagine: credenziali e password arrivano da variabili
# d'ambiente o dalla dashboard e vengono salvate solo nel volume /data.
FROM node:24-alpine

ARG VERSION=dev
LABEL org.opencontainers.image.title="Twitch First Chat" \
      org.opencontainers.image.description="iOS-style notification for OBS when a viewer chats for the first time in your Twitch stream" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.licenses="MIT"

ENV NODE_ENV=production \
    PORT=3977 \
    DATA_DIR=/data

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force

COPY src ./src
COPY public ./public

# Utente non root (uid/gid 1000, lo stesso usato da Umbrel per i dati delle app).
RUN mkdir -p /data && chown node:node /data
USER node

EXPOSE 3977
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3977/healthz >/dev/null || exit 1

CMD ["node", "--disable-warning=ExperimentalWarning", "--max-old-space-size=96", "src/server.js"]
