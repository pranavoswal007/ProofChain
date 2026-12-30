# ProofChain External Ledger Anchoring Specification (Phase 4 — A1)

## 1. Per-Organization Scope & Anchor Chain

- Every `AnchorBatch` is strictly isolated to a single organization (`orgId`) and a monotonically increasing integer `epoch` (`0, 1, 2, ...`).
- Global cross-tenant Merkle trees are prohibited so leaf counts, roots, and proofs never cross organization boundaries.
- Each `Organization` maintains an `anchorHead: { epoch, root }` record (analogous to `PurchaseOrder.ledgerHead`) so deletion or truncation of the **latest** `AnchorBatch` is immediately detected. Evidence Packs record `anchorHead` alongside the batch proof.
- Each `AnchorBatch` stores `prevAnchorRoot` (32-byte lowercase hex; `"0".repeat(64)` for epoch `0`), hash-linking the org's anchor sequence. Any missing middle anchor batch fails verification (`chainGapDetected: true`).

## 2. Exact Byte Encodings & Merkle Tree Rules

- `treeVersion`: `uint8(1)` (`0x01`).
- **Eligible Leaves:** All Purchase Orders in `orgId` with an initialized `ledgerHead` whose `{ seq, hash }` changed since the org's previous anchor (or all updated POs at `Anchor now`).
- **Sorted Set:** Deduplicate by `chainId` (`poId` UTF-8 bytes) and sort strictly ascending by `Buffer.compare(Buffer.from(a.chainId, 'utf8'), Buffer.from(b.chainId, 'utf8'))`. Shuffled inputs yield identical roots and proofs.
- **Leaf Hash (`0x00` domain tag):**
  ```text
  leafInput = 0x00
           || uint8(treeVersion = 1)
           || uint16BE(chainIdBytes.length) || chainIdBytes
           || uint64BE(seq)
           || headHashBytes(32 raw bytes decoded from hex)
  leafHash  = SHA-256(leafInput)   // 32 bytes
  ```
- **Internal Node (`0x01` domain tag):**
  ```text
  nodeHash = SHA-256(0x01 || leftHash(32 bytes) || rightHash(32 bytes))
  ```
- **Odd-Node Promotion:** An odd trailing node at any tree level is promoted **unchanged** to the next level (never duplicated or self-hashed). A single-leaf tree uses its `leafHash` directly as `root`.

## 3. Ed25519 Signed Payload & Key Registry

- **Exact Signed Payload Preimage:**
  ```text
  signedPayload = rootBytes(32)
               || uint32BE(leafCount)
               || uint64BE(epoch)
               || prevAnchorRootBytes(32)
               || uint16BE(keyIdBytes.length) || keyIdBytes
               || uint8(treeVersion)
  signature     = Ed25519.sign(ANCHOR_SIGNING_KEY, signedPayload)
  ```
- **Public Key Registry (`GET /.well-known/proofchain-anchor-key`):**
  Publishes **all** historical and active public keys:
  ```json
  {
    "keys": [
      {
        "keyId": "anchor-v1",
        "algorithm": "Ed25519",
        "publicKeyPem": "-----BEGIN PUBLIC KEY-----...",
        "status": "active | retired | compromised",
        "validFrom": "2026-01-01T00:00:00.000Z",
        "validUntil": null,
        "compromisedFrom": null
      }
    ]
  }
  ```
- **Compromise & Rotation Semantics:**
  - Anchors signed under a retired (uncompromised) historical `keyId` continue to verify as valid.
  - If a key carries `compromisedFrom`, anchors timestamped **before** `compromisedFrom` remain valid; any anchor stamped at or after `compromisedFrom` fails verification distinctly with status `"signed after key compromise"`.

## 4. RFC 3161 Timestamping & Provider Resilience

- Providers implement `AnchorProvider`:
  - **`rfc3161`** (production/default configurable via `TSA_URL`, e.g. `https://freetsa.org/tsr`, with configurable CA trust roots `TSA_TRUST_ROOTS_PEM`).
  - **`local_file`** (append-only NDJSON receipt file for dev/offline tests).
  - **`opentimestamps`** (deferred beyond Checkpoint A).
- **RFC 3161 Verification Checks:**
  1. Generate a random 64-bit `nonce` and request `TimeStampReq` over SHA-256 `messageImprint = rootBytes` (`certReq = true`).
  2. Parse DER `TimeStampResp` / CMS `SignedData` / `TSTInfo`: verify `PKIStatus` granted (`0 | 1`), exact `nonce` match, and exact SHA-256 `messageImprint` match.
  3. Extract `TSTInfo.genTime` (**proven time is strictly `genTime`**, never `createdAt` or DB clock).
  4. Verify CMS signature against embedded signing certificate, confirm `signerCert` includes `id-kp-timeStamping` EKU (`1.3.6.1.5.5.7.3.8`), confirm `validFrom <= genTime <= validTo` at `genTime`, and verify certificate chain up to configured `TSA_TRUST_ROOTS_PEM`.
- **Provider Outages:** Failures never block PO receiving, disputes, or Evidence Packs; the batch persists as `status: 'pending'` (or `'failed'` after max attempts) with exponential backoff retried via `POST /internal/tick`.

## 5. `verifyAnchor(poId)` & Offline `verify:pack` CLI

- `verifyAnchor(poId)` locates the **latest** confirmed anchor batch containing `poId`, verifies `anchorHead` continuity + `prevAnchorRoot` linkage + Merkle proof + Ed25519 signature + TSA token (`genTime`) + live `Event` match at `(chainId=poId, seq, hash)`, and reports:
  `"Anchored through event #N at <genTime>; M newer events unanchored"`.
- `npm run verify:pack -- <pack.zip|manifest.json> [--key <pubkey.pem>] [--key-bundle <keys.json>] [--trust-root <ca.pem>]` verifies Evidence Packs **offline with zero server secrets and zero server fetches**: checks file SHA-256 digests, Merkle inclusion proof, Ed25519 signature against supplied/pinned keys, and RFC 3161 timestamp receipt against supplied/pinned trust roots.
  - **Exit statuses:**
    - `status: "verified"` -> exit `0` (files, Merkle proof, Ed25519 signature, and TSA token verified).
    - `status: "unanchored"` -> exit `0` **with explicit warning** when the pack had no confirmed anchor at generation/refresh time, provided all file SHA-256 digests match.
    - `status: "failed"` -> exit `1` on file tamper, Merkle proof tamper, wrong/invalid Ed25519 public key, or failed TSA verification.
- **Leaf Eligibility ("Changed Since Last Anchor CREATED"):** Every batch checks prior created batches across **all statuses** (`pending | confirmed | failed`), so a `pending` batch never blocks subsequent events—any PO receiving new ledger events after a `pending` batch is included cleanly in the next batch.

## 6. Key Leak / Loss Runbook & Honest Trust Boundary

- **Honest Trust Limitation:** External anchoring proves PO chain heads existed no later than TSA `genTime`. Anyone holding both MongoDB write access and `LEDGER_SECRET` could still mutate events appended **after** the last anchor until the next anchor epoch; external verifiers rely on anchors, Ed25519 signatures, TSA receipts, and file SHA-256 hashes rather than recomputing HMACs.
- **Signing Key Leak Runbook:** Mark compromised key's `compromisedFrom` in the public key registry immediately -> provision new `ANCHOR_SIGNING_KEY` + incremented `ANCHOR_KEY_ID` -> execute `POST /api/v1/anchors/now` to seal a replacement epoch root under the new key -> audit batches created after `compromisedFrom`.
- **Signing Key Loss Runbook:** Because all historical public keys remain published at `/.well-known/proofchain-anchor-key`, existing confirmed anchors still verify without the lost private key; rotate `ANCHOR_KEY_ID` + `ANCHOR_SIGNING_KEY` cleanly to resume future anchoring.
