# syntax=docker/dockerfile:1

# ---- dependencies (all, for building and testing) ----
FROM node:22-bookworm-slim AS deps
RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl ca-certificates \
    && apt-get clean
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# ---- build ----
FROM deps AS build
COPY . .
RUN npx prisma generate && npm run build

# ---- test image: docker compose --profile test run --rm test ----
FROM build AS test
ENV NODE_ENV=test
CMD ["sh", "-c", "npx prisma migrate reset --force --skip-seed && npx jest --runInBand"]

# ---- runtime: production dependencies only, non-root user ----
FROM node:22-bookworm-slim AS runtime
# upgrade: pick up Debian security fixes newer than the base image
RUN apt-get update \
    && apt-get upgrade -y \
    && apt-get install -y --no-install-recommends openssl ca-certificates tini \
    && apt-get clean
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY prisma ./prisma
# generate the Prisma client, then remove npm/npx/corepack: the app never uses them at runtime and the copy
# bundled with the base image carries its own vulnerable dependencies (tar, cross-spawn) - smaller attack surface
RUN ./node_modules/.bin/prisma generate \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
              /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /root/.npm
COPY --from=build /app/dist ./dist
COPY public ./public
USER node
EXPOSE 3000
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/main.js"]
