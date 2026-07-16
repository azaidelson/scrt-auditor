# ---- build stage ----
FROM node:20-bookworm-slim AS build
WORKDIR /app
# Native build deps for better-sqlite3
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
# Puppeteer's postinstall would otherwise download its own ~150MB Chromium;
# the runtime image uses the system Chromium instead (see runtime stage).
ENV PUPPETEER_SKIP_DOWNLOAD=true
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci
COPY . .
RUN npm run build

# ---- runtime stage ----
FROM node:20-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV DATABASE_PATH=/app/data/auditor.db
ENV WEB_DIST=/app/web/dist
# Skip Puppeteer's bundled Chromium download; we install the system package below.
ENV PUPPETEER_SKIP_DOWNLOAD=true
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ \
    chromium fonts-liberation ca-certificates \
    git ripgrep \
  && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci --omit=dev --workspace @auditor/server --include-workspace-root
COPY --from=build /app/shared/dist ./shared/dist
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/web/dist ./web/dist
EXPOSE 3000
CMD ["node", "server/dist/server.js"]
