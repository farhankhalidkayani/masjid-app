# One image: the API (Node runs the TypeScript directly: no transpile step) and the built web app, served from the same process.
# Build:  docker build -t platform .        Run: see compose.prod.yaml and docs/DEPLOY.md
FROM node:22-slim AS build
WORKDIR /app
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile && pnpm --filter @platform/masjid-web build

FROM node:22-slim AS runtime
WORKDIR /app
RUN corepack enable
ENV NODE_ENV=production PORT=3000 WEB_DIST=/app/apps/masjid-web/dist
# Manifests first (cached layer), then production dependencies only, then the sources.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/auth/package.json packages/auth/
COPY packages/db/package.json packages/db/
COPY packages/masjid-domain/package.json packages/masjid-domain/
COPY packages/messaging/package.json packages/messaging/
COPY packages/org/package.json packages/org/
COPY packages/payments/package.json packages/payments/
COPY packages/quality/package.json packages/quality/
COPY packages/school-domain/package.json packages/school-domain/
COPY apps/api/package.json apps/api/
COPY apps/masjid-web/package.json apps/masjid-web/
RUN pnpm install --frozen-lockfile --prod
COPY packages ./packages
COPY apps/api/src ./apps/api/src
COPY apps/api/public ./apps/api/public
COPY --from=build /app/apps/masjid-web/dist ./apps/masjid-web/dist
RUN rm -rf packages/*/test packages/quality && chown -R node:node /app
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "--experimental-strip-types", "--no-warnings", "apps/api/src/main.ts"]
