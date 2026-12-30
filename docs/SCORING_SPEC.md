# ProofChain Supplier Scoring & Analytics Specification (Phase 4 — A2)

## 1. Access Control, Eligibility & Fault Attribution

- **Roles:** Analytics API (`GET /analytics/overview`, `/analytics/suppliers`, `/analytics/suppliers/:id/scorecard`, `/analytics/anomalies`, `POST /analytics/anomalies/:id/dismiss`) allows **Admin** and **Manager** only (`Warehouse` & blind `Warehouse` -> `403`, `Supplier` -> forbidden). Staff-level pattern aggregates return **Admin only**.
- **Supplier Score Privacy:** Suppliers never see their own score (`Organization.settings.supplierCanSeeOwnScore` defaults to `false`). Scores are informational KPIs only and **never trigger automated holds, rejections, or account actions**.
- **Eligible PO Window:** Metrics evaluate strictly across **Closed** Purchase Orders (`status === 'Closed'`).
- **One Attribution Rule (`faultParty`):**
  - Every `Dispute.resolution` includes `faultParty: 'supplier' | 'carrier' | 'internal' | 'none' | 'unattributed'`.
  - Migration converts existing resolved disputes without `faultParty` to `'unattributed'`. All new dispute resolutions require an explicit choice (`supplier | carrier | internal | none`).
  - Only **Resolved** disputes where `resolution.faultParty === 'supplier'` AND `resolution.type !== 'rejected'` count against the supplier (`rejected` means the buyer's claim was rejected, so it never penalizes the supplier).
  - Unresolved disputes (`Open`, `Supplier Notified`, `Supplier Responded`, `Under Review`, `Escalated`) appear separately as `pendingAttributionCount` and **do not affect the score**.

## 2. Sample Minimum & Per-Component Peer Shrinkage

- **Minimum Sample:** Suppliers with fewer than `minClosedPos` (`default: 5`) Closed POs return `{ insufficientData: true, score: null }` (`"Insufficient data"`).
- **Per-Component Peer Baseline (`orgMean_c`):**
  - For each component `c`, `orgMean_c` is computed as the unweighted mean across **peer suppliers in the same organization who have `>= 5` closed POs AND non-null data for component `c`** (never a shared hardcoded constant across components).
  - If **fewer than 5 qualifying peers** exist for component `c` (`peerCount < 5`), **shrinkage is skipped** (`shrunk_c = raw_c`) and `baselineStatus: "no org baseline yet"` is returned.
- **Shrinkage Formula (`k` configurable in org settings, default `10`):**
  - PO-denominated components (`accuracy`, `disputeRate`) shrink using `n = closedPosCount`.
  - Dispute/event-denominated components (`responseTime`, `resolutionTime`, `evidenceCooperation`) shrink using **their own observation count** `n_obs`:
    ```text
    shrunk_c = (n_c * raw_c + k * orgMean_c) / (n_c + k)
    ```

## 3. Component Formulas, Bounds & Dynamic Weight Normalization

Default org weights (integers `>= 0`, **validated to sum to `100` on both write AND read**; invalid stored weights log an error and fall back to defaults):
`{ accuracy: 40, disputeRate: 20, responseTime: 20, resolutionTime: 10, evidenceCooperation: 10 }`.

1. **Fulfilment Accuracy (`accuracy`, default weight `40`, `n = closedPosCount`):**
   - Sum over Closed POs deducting only quantities from **resolved supplier-fault non-rejected disputes**:
     `rawAccuracy = clamp((totalOrderedUnits - supplierFaultLostUnits) / totalOrderedUnits, 0, 1) * 100`.
2. **Dispute Rate (`disputeRate`, default weight `20`, `n = closedPosCount`):**
   - `rate = supplierFaultDisputedClosedPOs / closedPosCount`.
   - Linear vs org `worstDisputeRate` (default `0.25`): `rawDisputeRate = clamp(1 - rate / worstDisputeRate, 0, 1) * 100`.
3. **Response Time (`responseTime`, default weight `20`, `n = responseObsCount`):**
   - Mean hours between dispute creation/first notification and `supplierRespondedAt`.
   - Linear between `[bestResponseHours (default 4h), worstResponseHours (default 72h)]`: `100` at `<= best`, `0` at `>= worst`. Omitted if `responseObsCount === 0`.
4. **Resolution Time (`resolutionTime`, default weight `10`, `n = resolutionObsCount`):**
   - Mean hours between `createdAt` and `resolution.resolvedAt` for resolved supplier-fault disputes.
   - Linear between `[bestResolutionHours (default 24h), worstResolutionHours (default 168h)]`. Omitted if `resolutionObsCount === 0`.
5. **Evidence Cooperation (`evidenceCooperation`, default weight `10`, `n = notifiedDisputesCount`):**
   - Percentage of supplier-notified disputes where the supplier uploaded **at least one counter-evidence item** (`uploadedByRole === 'Supplier'`) — independent of response speed:
     `rawCoop = (disputesWithSupplierUpload / notifiedDisputesCount) * 100`. Omitted if `notifiedDisputesCount === 0`.

**Renormalization When Components Have No Data:**

- Any component with `0` observations marks `available: false` and is excluded from the active weight sum:
  ```text
  activeWeightSum = sum(w_c for all available c)
  effectiveWeight_c = available_c ? (w_c * 100 / activeWeightSum) : 0
  score = round1(sum(shrunk_c * (effectiveWeight_c / 100)))
  ```

## 4. Known-Answer Test Vectors (k = 10)

1. **Perfect Supplier (`n = 10` closed POs, 0 disputes, `>= 5` peers with `orgMean_accuracy = 88`, `orgMean_disputeRate = 76`):**
   - `accuracy`: `raw = 100`, `shrunk = (10*100 + 10*88) / 20 = 94.0`
   - `disputeRate`: `raw = 100`, `shrunk = (10*100 + 10*76) / 20 = 88.0`
   - `responseTime`, `resolutionTime`, `evidenceCooperation`: `0` disputes -> omitted (`activeWeightSum = 40 + 20 = 60`, effective weights `66.67%` / `33.33%`)
   - `finalScore = round1(94.0 * (40/60) + 88.0 * (20/60)) = round1(92.0) = 92.0`
2. **Latency Own Observation Count Vector (`k = 10`, `closedPos = 20`, `2` resolved disputes averaging `38h` response vs `[4h, 72h]` bounds -> `rawResponse = 50.0`, `orgMean_responseTime = 80.0`):**
   - Shrinks using `n_obs = 2` (NOT `closedPos = 20`): `shrunkResponse = (2*50 + 10*80) / 12 = 75.0`.
3. **Evidence Cooperation Vector (`4` notified disputes, supplier uploaded counter-evidence on `3`, `orgMean_coop = 55`, `k = 10`):**
   - `rawCoop = 75.0`, shrinks with `n_obs = 4`: `shrunkCoop = (4*75 + 10*55) / 14 = 60.71`.
4. **Fewer Than 5 Peers (`peerCount = 3`):** No shrinkage applied (`shrunk_c === raw_c`), `baselineStatus = "no org baseline yet"`.
5. **Attribution Exclusions (`2` resolved disputes: 1 `faultParty: 'carrier'`, 1 `type: 'rejected'`; plus `1` Open dispute):**
   - All `3` excluded from penalty (`pendingAttributionCount = 1`), `accuracy = 100`, `disputeRate = 100`.

## 5. Cache Isolation & Invalidation

- `AnalyticsCache` keys include `{ orgId, role, endpoint, params }` (`60s` TTL) so cached Manager payloads are never served to another role or org, invalidated upon shipment submission, PO close, dispute transitions/resolutions, and anomaly dismissals.
