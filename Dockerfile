FROM node:22-bookworm-slim AS base
# Prisma needs openssl. tini passes stop signals on, so the container stops at once.
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates tini \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app

FROM base AS deps
COPY package.json package-lock.json ./
COPY prisma ./prisma
# The Prisma CLI stays installed: it runs the migrations at startup.
RUN npm ci --omit=dev --no-audit --no-fund && npx --no-install prisma generate

FROM base
ENV NODE_ENV=production PORT=8080
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Shown in the site footer: docker build --build-arg GIT_COMMIT=$(git rev-parse HEAD) .
ARG GIT_COMMIT=
ENV GIT_COMMIT=$GIT_COMMIT
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/css/style.css').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["tini", "--"]
# A failed migration stops the start, so new code never runs on an old database.
CMD ["sh", "-c", "node_modules/.bin/prisma migrate deploy && exec node --max-old-space-size=512 app.js"]
