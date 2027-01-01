FROM \
node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 \
    AS toolchain
WORKDIR /app
COPY package.json ./
COPY scripts/install-npm.mjs scripts/verified-download.mjs scripts/run-command.mjs ./scripts/
RUN node scripts/install-npm.mjs && rm -rf .npm-cache

FROM toolchain AS web
COPY .npmrc ./
COPY environments/web/package.json environments/web/package-lock.json ./
COPY scripts/verify-dependencies.mjs ./scripts/
RUN npm ci && node scripts/verify-dependencies.mjs web
COPY . .
RUN npm run build:client && npm run build:demo

FROM toolchain AS server
COPY .npmrc ./
COPY environments/server/package.json environments/server/package-lock.json ./
COPY scripts/verify-dependencies.mjs ./scripts/
RUN npm ci && node scripts/verify-dependencies.mjs server
COPY . .
RUN npm run build:server
RUN --network=none node_modules/.bin/esbuild tests/image/http-feed.ts \
    --bundle --platform=node --format=esm --packages=external --outfile=http-feed.mjs \
    && node http-feed.mjs

FROM toolchain AS production-dependencies
COPY .npmrc ./
COPY environments/server/package.json environments/server/package-lock.json ./
COPY scripts/verify-dependencies.mjs ./scripts/
RUN npm ci --omit=dev && node scripts/verify-dependencies.mjs server --omit-dev

FROM production-dependencies AS browser
RUN apt-get update && apt-get install -y --no-install-recommends unzip
COPY scripts/prepare-browser.mjs ./scripts/
RUN PLAYWRIGHT_BROWSERS_PATH=/ms-playwright node scripts/prepare-browser.mjs

FROM toolchain AS runtime
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN --mount=from=production-dependencies,source=/app/node_modules,target=/app/node_modules \
    node node_modules/playwright-core/cli.js install-deps chromium && rm -rf /var/lib/apt/lists/*
COPY --from=browser /ms-playwright /ms-playwright
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DATABASE_PATH=/data/feedfold.db
COPY --from=production-dependencies --chown=node:node \
    /app/package.json /app/package-lock.json /app/.npmrc ./
COPY --from=production-dependencies --chown=node:node /app/node_modules ./node_modules
COPY --from=production-dependencies --chown=node:node /app/scripts ./scripts
RUN mkdir -p /data && chown node:node /data
COPY --from=web --chown=node:node /app/dist/client ./dist/client
COPY --from=web --chown=node:node /app/dist/demo ./dist/demo
COPY --from=server --chown=node:node /app/dist/server ./dist/server
USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:3000/health').then((response) => { \
        if (!response.ok) { \
            process.exit(1); \
        } \
    }).catch(() => process.exit(1));"]
CMD ["node", "dist/server/index.js"]
