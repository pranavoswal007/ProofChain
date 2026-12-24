# ProofChain

**Delivery Verification, Tamper-Evident Evidence Ledger & Vendor Dispute Management Platform**

[![Live Demo](https://img.shields.io/badge/Live%20Demo-Vercel-000000?style=flat-square&logo=vercel)](https://proofchain-theta.vercel.app)
[![Repository](https://img.shields.io/badge/GitHub-ProofChain-181717?style=flat-square&logo=github)](https://github.com/pranavoswal007/ProofChain)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?style=flat-square&logo=typescript)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-4f46e5?style=flat-square)](#)

- **Live Deployment (Vercel):** https://proofchain-theta.vercel.app _(Frontend + Serverless Express API)_
- **Source Code:** https://github.com/pranavoswal007/ProofChain

> **Note on Live Environment Database:** The frontend and `/api/v1/*` Vercel Serverless Functions are deployed live (`GET /api/v1/health` returns `200 OK`). Database-backed endpoints return `503` until `MONGODB_URI` (e.g., MongoDB Atlas) is configured in **Vercel Project Settings -> Environment Variables**. See [Deploying to Vercel](#deploying-to-vercel) below.

---

## Problem Statement

B2B supply chains routinely lose margin and trust on short shipments and damaged freight: businesses order `500` units, receive `460`, and lack centralized, tamper-evident proof of what was inspected, photographed, signed, and reconciled. Fragmented emails and editable spreadsheets stall vendor payouts and prolong disputes.

**ProofChain** solves this end-to-end with a mobile-first, offline-resilient warehouse receiving workflow, raw-buffer cryptographic evidence hashing, automated multi-delivery reconciliation, a keyed append-only event ledger, an isolated zero-trust supplier dispute portal, and court-ready verifiable Evidence Pack PDFs.

---

## Tech Stack

| Layer                 | Technologies                                                                                                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Frontend**          | React 18, TypeScript, Vite, Tailwind CSS, Framer Motion, TanStack Query, React Hook Form, Zod, `openapi-fetch` + `openapi-typescript`, IndexedDB (`idb-keyval`), `jsQR`, Service Worker PWA |
| **Backend**           | Node.js 24, Express, TypeScript, Mongoose (MongoDB), Zod, JWT (`httpOnly` + `SameSite` cookies & CSRF), Socket.io, Multer, `exifr`, PDFKit, QRCode, Nodemailer, Cloudinary                  |
| **Testing & Quality** | Jest + `mongodb-memory-server` + Supertest, Vitest + Testing Library, Playwright E2E + `@axe-core/playwright`, ESLint, Prettier, OpenAPI 3.0.3 Drift Verification                           |
| **Deployment**        | Vercel (Static Vite multi-entry build + Node Serverless Express Function [`api/index.ts`](./api/index.ts) via [`vercel.json`](./vercel.json))                                               |

---

## Architecture & Engineering Highlights (Phases 1–3)

### Phase 1 — Core Domain, Reconciliation Engine & Ledger Foundation

- **Clean Layered Server Architecture:** `routes -> controllers -> services -> models` with strict Zod request validation and centralized error handling.
- **PO-Keyed HMAC-SHA256 Append-Only Ledger:** Every lifecycle transition appends an immutable `Event` (`chainId = poId`, unique compound index `(chainId, seq)`) with E11000 conflict retry + backoff/jitter, Mongoose mutation guards blocking updates/deletes, and `PurchaseOrder.ledgerHead` comparison to detect middle deletion or tail truncation.
- **Reconciliation Engine & Integer Minor-Unit Money:** Tracks cumulative `goodQty = receivedQty - damagedQty` across partial shipments, calculates `discrepancy = orderedQty - goodQty` (`matched`, `shortage`, `overage`, `damaged`), stores all monetary amounts as integer minor units (e.g., INR paise) with per-line GST basis-point half-up rounding, and formats client/PDF values via `en-IN` grouping.

### Phase 2 — Evidence Forensics & Offline-Resilient Receiving Wizard

- **Raw-Buffer Hashing & Magic-Byte Validation:** Validates file signatures (JPEG, PNG, PDF, HEIC/HEIF `ftyp`, PNG-only signatures rejecting SVG XSS) and computes `SHA-256` on untouched original buffers before Cloudinary/disk storage.
- **EXIF Forensics & Timezone Tolerance:** Extracts `DateTimeOriginal`, `OffsetTimeOriginal`, GPS coordinates, and device metadata with `exifr`; applies a `+/-14h` grace window when EXIF offset is absent; flags `TAKEN_BEFORE_PO`, `TAKEN_IN_FUTURE`, `OUTSIDE_DELIVERY_WINDOW`, `MISSING_EXIF` (warning-only on photos), and org-scoped `DUPLICATE_HASH_OTHER_SHIPMENT`.
- **Mobile-First 6-Step PWA Wizard (`390px`):** Draft shipments (`Draft` status) persist form state in `localStorage` and raw `File/Blob` evidence in IndexedDB keyed by `userId + orgId`, preserving idempotency keys across offline reloads and double-submit retries.
- **API-Enforced Blind Mode & Price Redaction:** Strips `orderedQty`, `unitPrice`, `totalValue`, discrepancies, disputes, timelines, and Socket.io dispute payloads on the server for blind/restricted Warehouse roles.

### Phase 3 — Dispute State Machine, Isolated Supplier Portal & Verifiable Evidence Packs

- **Atomic State/Ledger Intent Sweeper & Fenced Scheduler:** Conditional `findOneAndUpdate` (`version + 1` optimistic concurrency + `ledgerIntent`) paired with a startup/lazy/interval sweeper and Mongo-lease-fenced (`$$NOW` + fence token) SLA/integrity cron jobs.
- **Strict-CSP Isolated Supplier Magic-Link Portal:** Builds as an independent Vite entry (`supplier.html`) with no admin bundle or third-party scripts; delivers opaque `crypto.randomBytes(32)` tokens exclusively in the URL fragment (`#token=...`), exchanges them for a `/api/v1/supplier`-scoped `httpOnly`, `SameSite=Strict` sliding cookie, enforces optional 6-digit step-up codes, and encrypts email outbox rows with **AES-256-GCM** (`MAIL_OUTBOX_KEY`, wiped on send + 24h TTL).
- **Tamper Gating & PII Isolation:** Nightly `integrity_sweep` flags any broken chain in `security_events`, disables dispute resolution and Evidence Pack generation until Admin acknowledgement, and keeps `Event.payload` free of raw PII by referencing mutable `Party` / `MutableNote` records (`erasePartyPii` preserves 100% chain integrity).
- **Evidence Pack PDFs & Browser-Only Verification:** Async PDFKit generation (with `"Internal"` and `"Shareable"` variants, downscaled image previews, per-file SHA-256 `manifest.json`, chain head attestation, and QR code) paired with public `/verify/:packId` where third parties hash the PDF locally in-browser without uploading.

---

## Phase 4 — External Ledger Anchoring & Trustless Third-Party Verification (Roadmap)

ProofChain currently protects ledger integrity with a server-held `LEDGER_SECRET` (`HMAC-SHA256`), meaning **only the ProofChain API server can verify the hash chain** (a compromised party holding _both_ database write access and `LEDGER_SECRET` could rewrite history). **Phase 4** eliminates that single-trust boundary:

1. **Deterministic Merkle Tree Batching (`MerkleAnchor` Job):**
   - Periodically aggregate active `PurchaseOrder.ledgerHead` hashes (`chainId`, `seq`, `hash`, `timestamp`) into a canonical binary **SHA-256 Merkle Tree** via the fenced scheduler.
   - Store compact Merkle inclusion proofs (`leafHash`, `siblingHashes[]`, `rootHash`, `anchorEpoch`) alongside each `EvidencePack` manifest.
2. **External Immutable Anchoring Adapters:**
   - **RFC 3161 Trusted Timestamping (TSA):** Submit each epoch `rootHash` to a public RFC 3161 TSA and persist the signed `.tsr` timestamp token for legally recognized proof-of-existence prior to timestamp `T`.
   - **WORM Cloud Audit Mirror (S3 Object Lock / Compliance Mode):** Stream signed epoch checkpoints and Evidence Pack digests to immutable WORM storage (`RetainUntilDate`) isolated from application DB credentials.
   - **Optional Public Transparency Log / L2 Anchor:** Publish the `rootHash` commitment on-chain (e.g., Base/Arbitrum calldata) or to a Sigstore/Rekor-style append-only transparency log for zero-trust public auditability.
3. **Asymmetric Ed25519 Envelope Attestation:**
   - Co-sign `Event` checkpoints and `EvidencePack` manifests with an asymmetric **Ed25519** private key (KMS-backed), publishing the public verification key at `GET /.well-known/proofchain-jwks.json` so suppliers and insurers verify signatures offline without knowing `LEDGER_SECRET`.
4. **Zero-Knowledge / Standalone Auditor Verification (`/verify/:packId` + CLI):**
   - Upgrade `/verify/:packId` and publish an open-source `npx @proofchain/verify <pack.pdf>` CLI that verifies: (a) local PDF & `manifest.json` SHA-256 digests, (b) Ed25519 signature against the public key, (c) Merkle inclusion proof up to `rootHash`, and (d) independent verification of `rootHash` against the RFC 3161 token or public chain transaction—requiring **zero trust in ProofChain's database or API server**.

---

## Monorepo Structure

```
ProofChain/
├── api/
│   └── index.ts            # Vercel Serverless Function entrypoint forwarding to Express
├── client/                 # Vite + React + TypeScript PWA (main app + isolated supplier.html)
├── server/                 # Node + Express + Mongoose + TypeScript API & Jest suites
│   └── src/
│       ├── config/         # Env validation, MongoDB, Cloudinary, OpenAPI spec
│       ├── controllers/    # Thin HTTP request/response handlers
│       ├── middleware/     # JWT & supplier-session auth, RBAC, Zod validation, Multer, errors
│       ├── models/         # Mongoose schemas (User, Org, Supplier, PO, Shipment, Evidence, Dispute, Event, ...)
│       ├── routes/         # Express v1 route definitions
│       ├── services/       # Business logic (reconciliation, HMAC ledger, packs, scheduler, outbox)
│       ├── sockets/        # Socket.io org-scoped real-time notifications
│       ├── validators/     # Zod schemas for every endpoint
│       ├── vercelHandler.ts# Serverless adapter with lazy DB connect & cold-start intent sweep
│       └── __tests__/      # Jest unit, role-matrix, security, concurrency & integration tests
├── docs/
│   ├── openapi.json        # Exported OpenAPI 3.0.3 contract (checked for drift in CI tests)
│   └── proofchain.postman_collection.json
└── vercel.json             # Production headers (CSP, frame-ancestors, no-referrer) & rewrites
```

---

## Quick Start (Local Development)

1. **Configure environment**
   ```bash
   cp .env.example .env
   ```
2. **Install dependencies**
   ```bash
   npm install
   ```
3. **Start MongoDB & seed demo data** _(12 POs, 4 suppliers, disputes across every status, tampered-chain demo PO)_
   ```bash
   npm run seed
   ```
4. **Run the API & Web client** _(Vite proxies `/api/v1` and `/socket.io` to Express on port `4000` so cookies stay first-party)_
   ```bash
   DEMO_MODE=true npm run dev
   ```
   - Main App: `http://localhost:5173`
   - Isolated Supplier Portal: `http://localhost:5173/supplier`
   - API Health: `http://localhost:5173/api/v1/health`

---

## Deploying to Vercel

ProofChain deploys as a unified Vercel project (`client/dist` static output + [`api/index.ts`](./api/index.ts) Node 24 Serverless Express API):

1. Link & deploy with Vercel CLI (`vercel link && vercel --prod`).
2. Configure environment variables in **Vercel Project Settings -> Environment Variables**:
   - `MONGODB_URI` _(required for DB routes — e.g. MongoDB Atlas `mongodb+srv://...` with Network Access allowing `0.0.0.0/0`)_
   - `JWT_SECRET`, `MAGIC_LINK_SECRET`, `LEDGER_SECRET` _(distinct 32+ char random secrets)_
   - `MAIL_OUTBOX_KEY` _(distinct 64-hex-char AES-256-GCM key)_
   - Optional: `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` _(for persistent evidence storage across serverless invocations; falls back to `/tmp/proofchain-uploads` otherwise)_ and `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS`.
3. Optionally seed the cloud cluster once from local terminal:
   ```bash
   MONGODB_URI="your-atlas-uri" ALLOW_PROD_SEED=true npm run seed
   ```

---

## Core Engineering & Security Guarantees

- **Keyed Ledger Chain Formula:**
  ```
  hash = HMAC-SHA256(LEDGER_SECRET, "${keyId}:${chainId}:${seq}:${type}:${shipmentId}:${prevHash}:${canonicalJSON(payload)}:${timestampISO}:${actor}")
  ```
  (`prevHash = "0".repeat(64)` for genesis; `PurchaseOrder.ledgerHead` detects tail truncation; external anchoring planned in Phase 4.)
- **Hosted Security Headers ([`vercel.json`](./vercel.json)):** Enforces strict `Content-Security-Policy`, `frame-ancestors 'none'`, and `X-Frame-Options: DENY` on `/*`, plus `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex, nofollow`, and `Cache-Control: no-store` on `/supplier`, `/supplier.html`, and `/portal/*`.
- **CSV Injection Protection:** Discrepancy CSV exports prefix formula triggers (`=`, `+`, `-`, `@`, tab, CR) and include UTF-8 BOM for Excel.

---

## Verification & Quality Gates

```bash
npm run format:check          # Prettier formatting across monorepo
npm run lint                  # ESLint TypeScript rules
npm run build                 # Server tsc + Client Vite multi-entry production build
npm test                      # Server Jest suites (mongodb-memory-server, 250+ tests incl. RBAC & OpenAPI drift)
npm test --workspace=client   # Client Vitest unit & component tests
npm run e2e --workspace=client# Playwright desktop/390px E2E + axe-core accessibility audits
```

## API Documentation

- Live OpenAPI 3.0.3 JSON: `GET /api/v1/openapi.json` ([`docs/openapi.json`](docs/openapi.json))
- Postman Collection: [`docs/proofchain.postman_collection.json`](docs/proofchain.postman_collection.json)
