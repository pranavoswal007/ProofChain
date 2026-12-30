# ==============================================================================
# ProofChain API Container Image (Finalized for Render Docker & Local Parity)
# Multi-stage build, non-root execution (UID/GID 1001), zero devDependencies in runtime.
# ==============================================================================

FROM node:24.13.0-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY server/package.json ./server/
COPY client/package.json ./client/
RUN npm ci

COPY server ./server
COPY docs ./docs
RUN npm run build --workspace=server

FROM node:24.13.0-alpine AS deps
WORKDIR /app

COPY package.json package-lock.json ./
COPY server/package.json ./server/
COPY client/package.json ./client/
RUN npm ci --omit=dev --workspace=server --include-workspace-root && npm cache clean --force

FROM node:24.13.0-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=4000

RUN addgroup -g 1001 -S proofchain && adduser -S proofchain -u 1001

COPY --from=deps --chown=proofchain:proofchain /app/package.json ./package.json
COPY --from=deps --chown=proofchain:proofchain /app/node_modules ./node_modules
COPY --from=builder --chown=proofchain:proofchain /app/server/package.json ./server/package.json
COPY --from=builder --chown=proofchain:proofchain /app/server/dist ./server/dist
COPY --from=builder --chown=proofchain:proofchain /app/docs ./docs

USER proofchain
EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:4000/healthz || exit 1

CMD ["node", "server/dist/index.js"]
