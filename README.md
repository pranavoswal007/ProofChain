# ProofChain

**Delivery Verification, Tamper-Evident Evidence Ledger & Vendor Dispute Management Platform**

[![Repository](https://img.shields.io/badge/GitHub-ProofChain-181717?style=flat-square&logo=github)](https://github.com/pranavoswal007/ProofChain)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?style=flat-square&logo=typescript)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-4f46e5?style=flat-square)](#)

- **Source Code:** https://github.com/pranavoswal007/ProofChain
- **Demo Deployment Target (Vercel — Hosting Decision Pending Finalization):** https://proofchain-theta.vercel.app

> **Hosting Status Note:** Final production hosting (`Render / Railway / Fly / VPS` vs `Vercel Serverless`) is pending decision (see [Pending Hosting Decision & Risks (C6/C7)](#pending-hosting-decision--risks-c6c7)). In the current demo deployment, setting `ENFORCE_PROD_GUARDS=false` allows booting without external Cloudinary or SMTP credentials; strict production enforcement (`ENFORCE_PROD_GUARDS=true`, default) refuses boot until every security guard passes.

---

## Problem Statement

B2B supply chains routinely lose margin and trust on short shipments and damaged freight: businesses order **500 units**, receive **460**, and lack centralized, tamper-evident proof of what was inspected, photographed, signed, and reconciled. Unstructured emails, WhatsApp screenshots (with stripped EXIF), and editable spreadsheets stall finance approvals and prolong vendor disputes.

**ProofChain** provides an end-to-end verification workflow:

1. Mobile-first, offline-resilient **6-step warehouse receiving wizard** (`localStorage` + IndexedDB blob queue, original-bytes upload, EXIF forensics, dual attestation signatures).
2. Automated multi-delivery **reconciliation engine** with integer minor-unit currency (`en-IN` formatting, per-line GST half-up rounding), blind receiving & price redaction enforced on the API.
3. **PO-keyed HMAC-SHA256 append-only ledger** paired with **per-organization Merkle + Ed25519 + RFC 3161 external anchoring**.
4. Isolated zero-trust **Supplier Portal** (`#token=` fragment -> `httpOnly` cookie session, strict CSP, counter-evidence uploads, resolution proposals).
5. **Analytics & Bayesian supplier scorecards**, threshold anomaly detection, tamper-evident **Evidence Pack PDFs**, public **`/verify/:packId`**, and offline **`npm run verify:pack`** CLI.

---

## Architecture Overview

```mermaid
flowchart LR
  subgraph Client["Frontend (Vite + React 18 PWA)"]
    Landing["Public Landing /<br/>Lazy Hero 3D (SVG Fallback)"]
    App["Authenticated Console<br/>Dashboard · Receiving Wizard ·<br/>Disputes · Analytics · Anchoring"]
    Portal["Isolated Supplier Portal<br/>supplier.html (#token -> cookie)"]
    PublicVerify["Public Pack Verifier<br/>/verify/:packId (Browser SHA-256)"]
  end

  subgraph Server["API & Workers (Node 24 + Express + Socket.io)"]
    API["REST API (/api/v1)<br/>Zod · JWT · RBAC · Pino Redaction"]
    Reconcile["Reconciliation & Dispute Engine<br/>Atomic ledgerIntent + Intent Sweeper"]
    Ledger["HMAC-SHA256 Chain Service<br/>chainId = poId + LedgerHead"]
    Anchor["External Anchor Engine<br/>Per-Org Merkle + Ed25519 + RFC 3161 TSA"]
    Scheduler["Fenced Worker / POST /api/v1/internal/tick<br/>Mongo Lease Lock ($$NOW) + Outbox"]
  end

  subgraph Storage["Persistence & External Services"]
    Mongo[("MongoDB<br/>events · security_events ·<br/>anchor_batches · anchor_keys ·<br/>analytics_cache · migrations")]
    ObjStore["Cloudinary (Prod) /<br/>Local Signed File Stream (Dev)"]
    Mail["SMTP / AES-256-GCM Email Outbox"]
    TSA["RFC 3161 TSA (freetsa.org/tsr)"]
  end

  Landing -->|"Sign in"| App
  App -->|"/api/v1/* + Socket.io"| API
  Portal -->|"/api/v1/supplier/* (Strict Cookie)"| API
  PublicVerify -->|"GET /api/v1/verify/:packId"| API
  API --> Reconcile --> Ledger --> Mongo
  API --> ObjStore
  Scheduler --> Mongo
  Scheduler --> Mail
  Scheduler --> Anchor --> TSA
  Anchor --> Mongo
```

---

## Tech Stack

| Layer                 | Technologies                                                                                                                                                                                                                  |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Frontend**          | React 18, TypeScript, Vite, Tailwind CSS, Framer Motion, TanStack Query, React Hook Form, Zod v4, `openapi-fetch` + `openapi-typescript`, Recharts (lazy on `/analytics`), React Three Fiber / Three.js, `idb-keyval`, `jsQR` |
| **Backend**           | Node.js 24, Express 4, TypeScript, Mongoose 9 (MongoDB), Zod v4, Pino (`pino-http` JSON logging + redaction), JWT (`httpOnly` + CSRF double-submit), Socket.io, Multer, `exifr`, PDFKit, QRCode, Nodemailer, Cloudinary       |
| **Verification & CI** | Jest 30 + `mongodb-memory-server` + Supertest, Vitest + Testing Library, Playwright + `@axe-core/playwright`, Lighthouse CI, ESLint, Prettier, Gitleaks, `npm audit --omit=dev`, OpenAPI 3.0.3 Drift Check                    |

---

## Trust Model & Honest Cryptographic Limits

| Guarantee                                  | Mechanism                                                                                                                                                                                                                                                                                                                                             | Explicit Limitation                                                                                                                                                                                                                                                                                                                                     |
| :----------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Server-Side Append-Only Integrity**      | Every PO event hashes `HMAC-SHA256(LEDGER_SECRET, keyId:chainId:seq:type:shipmentId:prevHash:payload:timestampISO:actor)`. `PO.ledgerHead` catches tail truncation; contiguous `seq` catches middle deletions. `security_events` is hash-linked separately.                                                                                           | **Only the ProofChain server holds `LEDGER_SECRET`.** Third parties cannot recompute HMAC digests themselves. Anyone with _both_ MongoDB write access and `LEDGER_SECRET` could rewrite history after the last external anchor.                                                                                                                         |
| **External Ledger Anchoring (Phase 4)**    | Per-organization sorted leaf Merkle trees (`0x00` leaf, `0x01` internal, `prevAnchorRoot` epoch linking), signed with asymmetric **Ed25519** (`ANCHOR_SIGNING_KEY`, historical keys + `compromisedFrom` published at `GET /.well-known/proofchain-anchor-key`), sealed by an **RFC 3161 TSA** (`TSTInfo.genTime`, default `https://freetsa.org/tsr`). | Proves PO chain heads up to anchored `#seq` existed no later than `TSTInfo.genTime`. Events appended _after_ the latest confirmed anchor rely solely on the server HMAC chain until the next epoch closes.                                                                                                                                              |
| **Offline Evidence Packs (`verify:pack`)** | `EvidencePack` embeds raw-file SHA-256 `manifest.json`, Merkle inclusion proof, Ed25519 signature, and RFC 3161 token. `npm run verify:pack` takes explicit `--key` / `--key-bundle` and `--trust-root` flags and verifies offline without server secrets.                                                                                            | An unanchored pack exits `0` with `"status": "unanchored"` and a warning (never falsifying timestamp proof); once an epoch confirms, `POST /api/v1/purchase-orders/:id/evidence-packs/:packId/refresh-anchor` attaches the proof. Public `/verify/:packId` verifies local PDF SHA-256 in the browser without uploading files or leaking PO/PII details. |
| **Production DB Role Hardening**           | In managed MongoDB deployments, configure an insert-only role on `events` and `security_events` (`insert` + `find` only; revoke `update`/`delete`) for the application user so compromised app credentials cannot execute raw collection rewrites.                                                                                                    | Local dev/test relies on Mongoose model guards (`pre('updateOne'/'deleteOne')`); raw collection tamper detection is continuously tested via Jest.                                                                                                                                                                                                       |

See also [`docs/ANCHORING_SPEC.md`](docs/ANCHORING_SPEC.md) and [`docs/SCORING_SPEC.md`](docs/SCORING_SPEC.md).

---

## STRIDE-Lite Threat Model

| Category                   | Threat                                                                                                              | Controls Implemented                                                                                                                                                                                                                                                                                           | Residual Risk / Status                                                                                                |
| :------------------------- | :------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------- |
| **Spoofing**               | Stolen session tokens, supplier link hijacking, cross-tenant user invite forgery                                    | In-memory access JWT + `httpOnly` `SameSite=Lax` refresh cookie with CSRF header; supplier tokens placed strictly in `#token=` URL fragment exchanged into `SameSite=Strict` `/api/v1/supplier` cookie; optional 6-digit step-up verification (5-attempt lockout); admin-only invite tokens                    | No WebAuthn/MFA for internal staff yet (JWT + cookie rotation active)                                                 |
| **Tampering**              | Raw DB edits to `events`, `security_events`, or anchor batches; disguised SVG/XSS uploads; CSV formula injection    | Keyed HMAC-SHA256 ledger + `PO.ledgerHead`; `security_events` chain; org Merkle + Ed25519 + RFC 3161 TSA; integrity-gate blocks resolve/pack on broken chains until scoped Admin ack; magic-byte validation + PNG-only signatures; `=`/`+`/`-`/`@`/tab CSV cell prefixing                                      | Post-anchor events remain vulnerable if attacker compromises both Mongo write access and `LEDGER_SECRET`              |
| **Repudiation**            | Vendor claims photos were recycled or taken prior to order; driver denies handoff                                   | Original-bytes SHA-256 computed prior to upload; EXIF `DateTimeOriginal` + `OffsetTimeOriginal` (+-14h fallback grace); `TAKEN_BEFORE_PO`, `TAKEN_IN_FUTURE`, `OUTSIDE_DELIVERY_WINDOW`, org-scoped `DUPLICATE_HASH_OTHER_SHIPMENT`; canonical count attestation hash verified server-side on signature submit | Photo metadata without hardware attestation can still be crafted prior to capture (`MISSING_EXIF` flagged as warning) |
| **Information Disclosure** | Blind PO quantities/ratios leaked to Warehouse; supplier seeing internal comments/GPS/staff names; log secret leaks | API-enforced DTO strippers across PO list/detail, shipments, disputes, notifications, sockets, and exports (plus `fulfillmentSummary`/`fillRatio` gate); explicit allowlist supplier serializers + leak-scan tests; Pino JSON logger redacting tokens, cookies, emails, query tokens                           | Browser history / shared unlocked workstation risk mitigated by in-memory JWT & unsaved-draft logout cleanup          |
| **Denial of Service**      | Brute-force on supplier magic links/step-up, pack PDF OOM/concurrency exhaustion, cron stampedes                    | Mongo-backed `$inc`+TTL rate limiters (fail-closed on supplier exchange/step-up, fail-open with log on public verify); 1-at-a-time claimed pack worker lock, max photo/byte caps & per-pack timeout; fenced `DistributedLock` with `$$NOW` + `catchUpCap`                                                      | Single-node in-process intervals do not persist across container restarts; mitigated by `POST /api/v1/internal/tick`  |
| **Elevation of Privilege** | Mass-assignment (`role`, `orgId`, `version`, `isDemo`), NoSQL `$` operator injection, cross-org IDOR                | Zod `.strict()` / allowlist body parsing; global `rejectNoSqlOperators` middleware; route-enumerated RBAC matrix test covering every Express route + automated cross-org IDOR sweep + OpenAPI drift test                                                                                                       | Dev fallback Ed25519 key explicitly disabled in `NODE_ENV=production`                                                 |

---

## PII & Erasure Policy

1. **Zero Raw PII in Immutable Ledger Payloads:** `Event.payload` references opaque IDs (`partyId`, `noteId`) stored in mutable collections (`parties`, `mutable_notes`) rather than raw employee/driver names, emails, or free-text comments.
2. **Right-to-Erasure Compatible (`erasePartyPii` & `eraseEvidenceFile`):** Erasing a user/supplier party clears mutable PII while keeping ledger hashes 100% valid (`verifyChain` stays green). Erasing an evidence file overwrites stored bytes with an explicit tombstone, logs `EVIDENCE_ERASED`, and verification reports `"erased"` distinctly from `"tampered"`.

---

## Key Architecture Decision Records (ADRs)

- **ADR-001 — PO-Keyed Chain (`chainId = poId`) + Atomic `ledgerIntent` Pattern:** Instead of requiring multi-document Mongo transactions (unavailable on standalone dev setups), dispute state mutations perform one conditional `findOneAndUpdate` (`version + 1` + pending `ledgerIntent`), append the idempotent ledger event (`unique (chainId, intentId)` sparse index), then clear the intent. A startup, interval, and read-time sweeper completes interrupted writes cleanly.
- **ADR-002 — Isolated Supplier Portal Entry (`supplier.html`) & URL Fragment Tokens:** Delivering magic links in `#token=...` keeps opaque tokens out of HTTP referrer/access logs. Shipping `supplier.html` as an isolated Vite bundle enforces strict CSP (`script-src 'self'`) with zero admin routes or internal role definitions shipped to vendors.
- **ADR-003 — Per-Org Domain-Separated Merkle Anchoring + Offline Pack Verifier:** Partitioning Merkle batches by `orgId` ensures tenant isolation. Explicit `--key` and `--trust-root` flags on `verify:pack` eliminate hidden network dependencies on ProofChain infrastructure.
- **ADR-004 — Ledger Chain Length & Incremental Verification (`verifyChain`):** Benchmark below confirms 1,000 events verify in `18.75 ms` and 10,000 events verify in `68.96 ms` on local MongoDB. For chains exceeding `5,000`–`10,000` events or strict serverless CPU budgets, scheduled integrity verification should verify incrementally from the latest confirmed `AnchorBatch` checkpoint `{ anchoredSeq, headHash }` and stream cursor batches of `1,000` events.

---

## Operational Runbooks

### 1. Secret Backup & Key Management (`CRITICAL`)

> **WARNING: Losing `LEDGER_SECRET` (or historical secrets referenced by `keyId` in `LEDGER_KEYRING_JSON`) permanently prevents verifying historical chains signed under that key.**

Back up the following out-of-band (e.g., cloud KMS / encrypted Secrets Manager vault):

1. `LEDGER_SECRET` and full `LEDGER_KEYRING_JSON` map (`{ "v1": "...", "v2": "..." }`) + active `LEDGER_KEY_ID`.
2. `ANCHOR_SIGNING_KEY` (Ed25519 PKCS#8 PEM private key), active `ANCHOR_KEY_ID`, `ANCHOR_KEYRING_JSON`, and exported JSON snapshots of `GET /.well-known/proofchain-anchor-key`.
3. `MAIL_OUTBOX_KEY` (32-byte AES-256-GCM key + `MAIL_OUTBOX_KEY_ID`), `JWT_SECRET`, `MAGIC_LINK_SECRET`, `INTERNAL_TICK_SECRET`.

### 2. Ledger Key Rotation (`LEDGER_KEY_ID` -> `v2`)

1. Generate a new 32+ byte secret for `v2`.
2. Move current `v1` secret into `LEDGER_KEYRING_JSON='{"v1":"<old-secret>","v2":"<new-secret>"}'`.
3. Set `LEDGER_KEY_ID="v2"` and `LEDGER_SECRET="<new-secret>"` atomically across instances.
4. Verification automatically inspects each event's stored `keyId` and validates mixed `v1`/`v2` chains seamlessly. Never remove `v1` from `LEDGER_KEYRING_JSON` while historical `v1` events exist.

### 3. Anchor Key Compromise Runbook

1. Immediately stop signing with the compromised key; rotate `ANCHOR_KEY_ID` and `ANCHOR_SIGNING_KEY` to `anchor-v2`.
2. Mark the old `AnchorKey` record in MongoDB with `status: 'compromised'` and `compromisedFrom: <ISO timestamp>`.
3. Verify existing packs: epochs sealed **before** `compromisedFrom` remain valid (`verified`), whereas any batch stamped at or after `compromisedFrom` fails verification distinctly with `"signed after key compromise"`.
4. Issue a fresh epoch (`POST /api/v1/anchors/now`) under `anchor-v2` and notify Admins to refresh unconfirmed packs.

### 4. Tamper Alert Investigation (`INTEGRITY_FAILURE_DETECTED`)

1. Persistent warning banner blocks Dispute **Resolve** and **Evidence Pack** generation until resolved/acknowledged.
2. Inspect `GET /api/v1/purchase-orders/:id/verify` (`brokenAtIndex`, `reason`) and `security_events` collection (`verifySecurityEventsChain`).
3. Compare live events before/up to `brokenAtIndex` against the most recent external `AnchorBatch` (`verifyAnchorForPO`) and database backups.
4. Once forensics are complete, an **Admin** submits a scoped acknowledgement (`POST /api/v1/purchase-orders/:id/integrity/acknowledge`) bound strictly to `(chainId, brokenAtIndex, observedHeadHash)` with a required reason; this unblocks operations while recording an immutable audit entry in `security_events`. (A subsequent corruption at a different index or head hash re-blocks automatically.)

### 5. Backup, Restore & Verification Drill

Run an automated non-destructive restore drill (dumps source DB collections -> restores into a temporary `proofchain_restore_drill_*` database -> runs `verifyChain` on every PO, `verifyAnchorForPO` on every anchored PO, and `verifySecurityEventsChain` per org -> drops the temporary DB):

```bash
npm run restore:drill --workspace=server
# Optional fault-injection test (exits 1 as expected when tampered):
npm run restore:drill --workspace=server -- --tamper=ledger_event
```

### 6. Database Migrations & Readiness Probes

- **Migrations (`migrations` collection):**
  ```bash
  npm run migrate --workspace=server -- --dry-run
  npm run migrate --workspace=server
  ```
- **Probes:**
  - `GET /healthz`: Liveness (`200 { status: "ok", service: "proofchain-api" }`, zero dependencies/secrets).
  - `GET /readyz`: Readiness (`200`/`503` inspecting MongoDB `ping()`, `sla-scheduler` lease lock status, and anchor provider readiness without leaking hostnames, versions, or secrets).

### 7. Incident Response Summary

1. Trigger `GET /readyz` + inspect Pino structured JSON logs (`X-Request-Id` trace correlation).
2. Pause external worker traffic or revoke compromised Supplier Portal tokens (`DELETE` / revoke endpoint immediately kills active supplier session cookies).
3. Run `npm run restore:drill --workspace=server` against latest backup snapshot before promoting recovery DB.

---

## Hosted Demo vs Production Boot Guards (`ENFORCE_PROD_GUARDS`)

When `NODE_ENV=production` and `ENFORCE_PROD_GUARDS=true` (**default**), ProofChain **refuses to boot** (`assertProductionBootGuards`) if any guard fails:

- Cloudinary credentials missing (local upload storage is prohibited in strict production)
- `SMTP_HOST` / `SMTP_USER` / `SMTP_PASS` missing
- `DEMO_MODE=true` enabled in production
- Any symmetric secret (`LEDGER_SECRET`, `MAIL_OUTBOX_KEY`, `JWT_SECRET`, `MAGIC_LINK_SECRET`, `INTERNAL_TICK_SECRET`) is `< 32` bytes or reuses key material across secrets
- `ANCHOR_SIGNING_KEY` missing or not a valid Ed25519 key (dev fallback key derivation is strictly restricted to `NODE_ENV !== 'production'`), or `ANCHOR_KEY_ID` blank
- `CLIENT_URL` missing, wildcard (`*`), or non-HTTPS / `localhost`
- `COOKIE_SECURE` disabled (`false`)

### Hosted Demo Setup Guide (`DEMO_MODE=true`)

Deploy demos **only** in an isolated demo environment (separate database and project):

1. Set `DEMO_MODE=true` and `ENFORCE_PROD_GUARDS=false` (bypasses Cloudinary, SMTP, and non-HTTPS/demo-tamper guards explicitly for demo sandboxes — **never** use `ENFORCE_PROD_GUARDS=false` or `DEMO_MODE=true` with real customer data).
2. Seed sample data (`ALLOW_PROD_SEED=true npm run seed`).
3. Admins have reversible tamper controls on `isDemo: true` POs (`PO-2026-1012-TAMPERED-DEMO`) and can reset demo state cleanly via seed/admin demo reset endpoints.

---

## Benchmarks & Performance Results

> All database and throughput figures below were measured on **local MongoDB only** (`MongoDB 9.0.9`, hardware: **`darwin arm64, Apple M5 x10, 16 GB RAM`**). Managed Atlas free-tier numbers were not benchmarked. Lighthouse CI scores are **CI numbers on locally served static builds**, not live production traffic.

### 1. Analytics Load Benchmark (`npm run seed:load`)

Dataset: **50,000 disputes**, **5,000 POs**, **200 suppliers** (`100` cold runs per endpoint with `AnalyticsCache.countDocuments === 0` verified before each cold measurement):

- **`GET /api/v1/analytics/overview` (cold):** `p50 = 78.94 ms`, **`p95 = 80.11 ms`** (warm cache hit: `1.19 ms`)
- **`GET /api/v1/analytics/suppliers/:id/scorecard` (cold):** `p50 = 96.04 ms`, **`p95 = 98.21 ms`**
- **MongoDB `.explain('executionStats')`:** Overview Dispute match (`IXSCAN`/`PROJECTION_COVERED`, `8 ms`, `0` docs examined), Closed PO match (`IXSCAN` `orgId_1_status_1_expectedDeliveryDate_1`, `1 ms`, `3500` docs), Scorecard Dispute match (`IXSCAN`, `0 ms`, `500` docs).

### 2. Ledger `verifyChain` Scaling (`npm run bench:ledger`)

- **1,000-event chain:** **`18.75 ms`** (`valid: true`)
- **10,000-event chain:** **`68.96 ms`** (`valid: true`)
- **Decision:** Direct full-chain verification handles up to ~10,000 events per PO well below `100 ms`; see ADR-004 for incremental suffix checkpointing beyond 10,000 events.

### 3. Client Bundle & Lighthouse CI Budgets (`npx lhci autorun`)

- **Landing `/` Initial JS (gzipped):** `~92.45 KB` (budget `<= 150 KB`)
- **Lazy 3D Chunk (`three-vendor` + `HeroChain3D` gzipped):** `~218.13 KB` (budget `<= 250 KB`)
- **Recharts Isolation:** `AnalyticsPage` chunk (`~112.75 KB` gzip) — zero Recharts code in `/`, `main`, `AppShell`, or `supplier.html`.
- **Mobile 390x844 CI Audit (locally served `./client/dist`):** Performance **`0.98`** (`>= 0.85`), Accessibility **`1.00`**, LCP **`1978 ms`** (`< 2500 ms`), CLS **`0`** (`< 0.1`), TBT **`0 ms`**.

---

## Screenshots (Committed Phase 4 Captures)

| Surface                        | Desktop (`1280x800`)                                                                  | Mobile (`390x844`)                                                                |
| :----------------------------- | :------------------------------------------------------------------------------------ | :-------------------------------------------------------------------------------- |
| **Landing (`/`, Light)**       | ![Landing Desktop Light](docs/screenshots/phase4/landing-1280-light.png)              | ![Landing Mobile Light](docs/screenshots/phase4/landing-390-light.png)            |
| **Landing (`/`, Dark)**        | ![Landing Desktop Dark](docs/screenshots/phase4/landing-1280-dark.png)                | ![Landing Mobile Dark](docs/screenshots/phase4/landing-390-dark.png)              |
| **Analytics Dashboard**        | ![Analytics Desktop Light](docs/screenshots/phase4/analytics-1280-light.png)          | ![Analytics Mobile Dark](docs/screenshots/phase4/analytics-390-dark.png)          |
| **Supplier Scorecard**         | ![Scorecard Desktop Light](docs/screenshots/phase4/scorecard-1280-light.png)          | ![Scorecard Mobile Light](docs/screenshots/phase4/scorecard-390-light.png)        |
| **PO Anchoring + 3D Fill Box** | ![PO Anchoring Desktop Light](docs/screenshots/phase4/po-anchoring-3d-1280-light.png) | ![PO Anchoring Mobile Dark](docs/screenshots/phase4/po-anchoring-3d-390-dark.png) |

---

## End-to-End Interview Demo Script

Run `npm run seed && DEMO_MODE=true npm run dev` and log in at `http://localhost:5173/login` (`DemoPass123!`):

1. **Receive 460 / 500 (`warehouse@proofchain.demo`):** Open **Receive Shipment** on `PO-2026-1001`, count `460`, attach a dock photo (verify EXIF + SHA-256 chip), sign receiver + driver, select **This is the final delivery**, submit -> confirms automatic shortage dispute for `40` units (`INR 80,000.00` ex-tax / `INR 94,400.00` incl. GST payment hold).
2. **Supplier Portal (`manager@proofchain.demo` -> isolated incognito tab):** Open the new dispute -> **Notify supplier** -> copy fragment `#token=...` portal URL -> open in incognito -> submit responder name + attestation + counter-evidence -> review updated status in Manager console.
3. **Resolve (`manager@proofchain.demo`):** Propose credit note (`faultParty: supplier`), confirm GST breakdown and payment hold release on **Resolve**.
4. **Anchor & Offline Verify (`admin@proofchain.demo`):** Open the PO detail page -> click **Anchor now** -> confirm green `"Anchored through event #N ..."` badge -> **Generate Evidence Pack** -> open `/verify/:packId` and drop downloaded PDF to confirm browser SHA-256 match, OR verify offline with `npm run verify:pack`.
5. **Simulate Tamper -> Detect -> Acknowledge -> Restore (`admin@proofchain.demo`):** On `PO-2026-1007` (with `DEMO_MODE=true`), click **Simulate tampering** -> run **Verify integrity** -> observe red tamper alert & `brokenAtIndex` + integrity gate blocking resolution/packs -> submit Admin acknowledgement reason -> click **Restore** to revert cleanly and re-verify valid.

---

## Quick Start & Commands

```bash
cp .env.example .env          # Configure secrets and MONGODB_URI
npm install                   # Install monorepo dependencies
npm run migrate --workspace=server   # Apply versioned DB migrations & sync indexes
npm run seed                  # Seed 12 POs, 4 suppliers, disputes & demo tamper PO
DEMO_MODE=true npm run dev    # Start Express API (4000) + Vite PWA client (5173)
npm run format:check          # Prettier validation
npm run lint                  # ESLint TypeScript rules
npm run build                 # Production TS build + Vite multi-entry client build
npm test                      # Full Jest suite (with --verbose for per-test reporting)
npm test --workspace=client   # Vitest unit, security & bundle-audit suites
npm run e2e --workspace=client# Playwright dev-demo + prod-preview + axe-core checks
npx lhci autorun              # Lighthouse CI mobile performance & accessibility gates
npm run verify:pack -- <pack.zip|manifest.json> --key <pub.pem> --trust-root <ca.pem>
```

---

## Changelog

- **Phase 1 — Core Foundation:** Express clean architecture, Mongoose models, partial/cumulative reconciliation engine, integer minor-unit INR pricing, initial hash-chained ledger, JWT RBAC, seed data.
- **Phase 2 — Evidence & Warehouse Receiving:** PO-keyed HMAC-SHA256 ledger (`chainId = poId`, `(chainId, seq)` uniqueness, E11000 retries), original-bytes magic-byte/EXIF pipeline (IST offset tolerance, HEIC preview, org-scoped duplicate detection), PNG-only signatures with count attestation hash, 6-step mobile PWA wizard with IndexedDB draft queue, API-enforced blind mode & price redaction.
- **Phase 3 — Dispute Engine, Portal & Packs:** Atomic `ledgerIntent` sweeper, Mongo-lease-fenced scheduler, isolated fragment-token supplier portal (`supplier.html` + `httpOnly` cookie + step-up + AES-256-GCM outbox), integrity gate & tamper simulation (`DEMO_MODE`), PDFKit Internal/Shareable Evidence Packs, public `/verify/:packId`, structured notifications, Socket.io role redaction, Pino PII isolation.
- **Phase 4 — Anchoring, Analytics, 3D Landing & Production Readiness:** Per-org Merkle + Ed25519 + RFC 3161 anchoring & offline `verify:pack` CLI, Mongo-cached analytics & Bayesian supplier scorecards, rule-based anomaly indicators, public `/` landing page with idle-loaded Hero 3D & gated Shipment 3D fill box, pinned CI workflow + Dependabot, Pino JSON HTTP logging + redaction, versioned migration runner, `/healthz`/`/readyz`, graceful lease-releasing shutdown, tested backup/restore drill, and finalized Docker/Compose/Render/Vercel/k6 production deployment configuration.

---

## Production Deployment Guide (Vercel Client + Render API + MongoDB Atlas)

**Chosen Architecture:**

- **Frontend (`/client`):** Static Vite SPA + isolated [`supplier.html`](client/supplier.html) hosted on **Vercel** (`client/dist`). Root [`vercel.json`](vercel.json) rewrites `/api/*`, `/socket.io/*`, and `/.well-known/*` to your Render API origin so `httpOnly` `SameSite=Strict`/`Lax` cookies remain **first-party**. (The legacy single-host Vercel serverless config is archived at [`docs/archive/vercel.single-host.json`](docs/archive/vercel.single-host.json).)
- **Backend (`/server`):** Persistent containerized Node 24 Express + Socket.io API (`proofchain-api`) deployed on **Render** via [`Dockerfile`](Dockerfile) and [`render.yaml`](render.yaml), paired with a scheduled Render Cron job (`proofchain-tick`). Supports full **25 MB** original-byte photo/PDF uploads (coherent across Multer, Nginx, Render, and the mobile wizard), persistent WebSockets (`VITE_SOCKET_URL`) with automatic HTTP long-polling fallback, and graceful `SIGTERM` lease release.
- **Database:** **MongoDB Atlas** replica set (`MONGODB_URI` with TLS).
- **Local Production-Parity Stack:** [`docker-compose.yml`](docker-compose.yml) + [`deploy/nginx/default.conf`](deploy/nginx/default.conf) runs `mongo:7.0.15` (`rs0`), `mailhog/mailhog:v1.0.1`, `api`, and `nginx:1.27.3-alpine`.

### Go-Live Checklist

1. **MongoDB Atlas & Migrations:**
   - Provision an Atlas cluster (`rs0`), create a least-privilege application DB user, allowlist Render outbound IPs, and save `mongodb+srv://...` as `MONGODB_URI`.
   - Run migrations before first traffic:
     ```bash
     MONGODB_URI="mongodb+srv://..." npm run migrate --workspace=server -- --dry-run
     MONGODB_URI="mongodb+srv://..." npm run migrate --workspace=server
     ```

2. **Secrets & Offline Backup:**
   - Generate distinct `>= 32`-byte secrets (`openssl rand -base64 32`) for `JWT_SECRET`, `MAGIC_LINK_SECRET`, `LEDGER_SECRET`, `MAIL_OUTBOX_KEY` (exactly 32 decoded bytes), and `INTERNAL_TICK_SECRET`, plus an Ed25519 PKCS#8 PEM for `ANCHOR_SIGNING_KEY` (`ANCHOR_KEY_ID=anchor-ed25519-2026-01`).
   - Back up the `LEDGER_SECRET` keyring, historical `ANCHOR_SIGNING_KEY` PEM + public keys, and `MAIL_OUTBOX_KEY` in your password manager/KMS immediately (losing `LEDGER_SECRET` prevents re-verifying historical HMAC chains).

3. **Cloudinary & SMTP:**
   - Configure authenticated storage (`CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`) and transactional SMTP (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`).

4. **Render API & Scheduled Cron (`render.yaml`):**
   - Deploy `proofchain-api` via [`render.yaml`](render.yaml) (`Health Check Path: /readyz`, max evidence upload **25 MB**, `ENFORCE_PROD_GUARDS=true`, `COOKIE_SECURE=true`, `DEMO_MODE=false`, `CLIENT_URL=https://<your-vercel-domain>.vercel.app`).
   - Set `PROOFCHAIN_API_URL` on `proofchain-tick` strictly to the **public Render Web Service URL** (e.g. `https://proofchain-api.onrender.com`, no trailing slash). The cron invokes `POST ${PROOFCHAIN_API_URL}/api/v1/internal/tick` every 5 minutes using **`X-Internal-Secret: <INTERNAL_TICK_SECRET>`** (timing-safe validated, rate-limited at 60 req/min, and idempotent; legacy aliases such as `X-Internal-Tick-Secret` are rejected with `403`, and unset secret returns `404`).

5. **Initial Admin Bootstrap OR Hosted Demo Seed (One-Time):**
   - **Real Production (`NODE_ENV=production`, `DEMO_MODE=false`):** `DemoPass123!` and `@proofchain.demo` accounts are blocked. Create your first organization and Admin without exposing any password in logs:
     ```bash
     MONGODB_URI="mongodb+srv://..." BOOTSTRAP_ORG_NAME="Acme Supply" BOOTSTRAP_ADMIN_EMAIL="ops@acme.com" BOOTSTRAP_ADMIN_PASSWORD="<12+-char-secret>" npm run bootstrap:admin
     ```
     _(Omit `BOOTSTRAP_ADMIN_PASSWORD` in an interactive TTY to enter it via muted prompt.)_
   - **Separate Hosted Demo Only:** Set both `ALLOW_PROD_SEED=true` and `DEMO_MODE=true` when running `npm run seed --workspace=server`. Never enable these on production.

6. **Vercel Client & Realtime Socket Config (`vercel.json`):**
   - Replace `REPLACE_WITH_RENDER_API_HOST.onrender.com` in [`vercel.json`](vercel.json) with your public Render API hostname.
   - In Vercel Project Settings, build with `npm run build --workspace=client`, output `client/dist`, and set **`VITE_SOCKET_URL=https://<your-render-api>.onrender.com`** so authenticated Socket.io clients connect directly to Render with WebSockets + long-polling fallback. If `VITE_SOCKET_URL` is omitted, the client automatically uses HTTP long-polling through the same-origin proxy (never attempting WebSocket upgrades through Vercel rewrites).

7. **Deploy-Time Smoke & Load Verification:**
   ```bash
   # Liveness, readiness, and public Ed25519 anchor keys
   curl -fsS https://<your-render-api>.onrender.com/healthz
   curl -fsS https://<your-render-api>.onrender.com/readyz
   curl -fsS https://<your-vercel-domain>.vercel.app/.well-known/proofchain-anchor-key

   # Deploy-time cron tick smoke test (verifies X-Internal-Secret & idempotency)
   curl -fsS -X POST https://<your-render-api>.onrender.com/api/v1/internal/tick \
     -H "X-Internal-Secret: $INTERNAL_TICK_SECRET"

   # Phone-photo smoke check (> 5 MB, < 25 MB): log into the Receive Shipment wizard,
   # upload a >5 MB mobile photo, verify 201 upload, unchanged client/server SHA-256, and zero 413 error.

   # k6 read + analytics smoke (<300ms p95 target, <1% errors) against your live Render host
   k6 run -e BASE_URL=https://<your-render-api>.onrender.com \
          -e LOGIN_EMAIL=<admin-or-manager-email> \
          -e LOGIN_PASSWORD='<password>' k6/smoke.js
   ```

> **Verification Scope Reminder:** `docker build` / `docker compose up` and the live `k6` load run against Render + Atlas remain **untested until the first live deploy** (local CI, Jest, Vitest, Playwright, and local-Mongo restore drills are all verified). On a legacy **Vercel-only** single-host preview ([`docs/archive/vercel.single-host.json`](docs/archive/vercel.single-host.json)), serverless uploads hit Vercel's ~4.5 MB ceiling, in-process timers do not survive, and Socket.io falls back to HTTP polling.
