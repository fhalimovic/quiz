# Node 22 for the built-in SQLite (node:sqlite), which is why the app needs no
# native modules and the image stays small.
FROM node:22-alpine

ENV NODE_ENV=production \
    QUIZ_DATA_DIR=/data \
    PORT=3000 \
    HOST=0.0.0.0 \
    QUIZ_NO_TUNNEL=1

WORKDIR /app

# Dependencies first, so a code change does not reinstall them.
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev --no-audit --no-fund || npm install --omit=dev --no-audit --no-fund

COPY . .

# The database and everything uploaded from the editor live here, on a volume.
RUN mkdir -p /data/uploads && chown -R node:node /data /app
VOLUME ["/data"]

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD wget -qO- http://127.0.0.1:3000/api/theme > /dev/null || exit 1

CMD ["node", "server.js"]
