# Barcode Metadata Enrichment & Expense Associations

Dibwyl stores barcode captures, normalized product identifiers, shared product
metadata, and optional receipt-line associations directly inside the existing
local-first dataset, Automerge/Drive causal sync, backup/restore export, and
MCP inbox pipeline. Ordinary bookkeeping stays fast and offline-capable with
no external product database, embedded LLM, or enrichment requirement.

## Data Model & Ownership

All financial records (`Expense`, `ReceiptParent`, `ReceiptPurchaseLine`,
`ReceiptAdjustment`) are kept pure and no longer carry inline `barcodes` arrays.
Four record types live alongside them in the IndexedDB `records` store and in
`PortableDataset`:

| Record type | Entity | Ownership / Scope | Purpose |
| --- | --- | --- | --- |
| `barcode-observation` | `BarcodeObservation` | Owned by a `receipt` or standalone manual `expense` (`projectId`, `ownerType`, `ownerId`) | Preserves the exact scanned `rawValue` (including leading zeros), `symbology`, `captureOrigin`, `capturedAt`, `identifierId`, optional `associationReview`, and optional historical `verifiedProductSnapshot`. Multiple scans of the same code remain separate observations. |
| `barcode-association` | `BarcodeAssociation` | Project/receipt-scoped (`projectId`, `receiptId`) | Optional many-to-many link between a receipt-owned `observationId` and a `receipt-purchase-line` or `receipt-adjustment` (`targetId`). Supports `relationshipType`, `verificationStatus`, `quantity`, and explicitly known `allocatedAmount`/`allocatedCurrency`. Uses fresh UUIDs so removing and re-adding never collides with tombstones. |
| `product-identifier` | `ProductIdentifier` | User-global across all projects | Reusable normalized identifier keyed deterministically by `(kind, scope, normalizedValue)`. Holds optional `productId` link and `enrichment` research tracking (`status`, `attemptCount`, `lastAttemptAt`, `retryAfter`, `researchedFields`, `notApplicableFields`, `sources`, `candidates`, `evidenceFingerprint`). |
| `product` | `Product` | User-global across all projects | Shared product metadata (`name`, `brand`, `variant`, `productType`, `manufacturer`, `modelNumber`, `package`, `externalReferences`, extensible `attributes`, and per-field `fieldMeta` provenance/conflicts). |

## Normalization & Scoped Identifiers

Deterministic normalization lives in `src/domain/barcodes/normalize.ts`:

- **Original preservation**: Every `BarcodeObservation.rawValue` keeps the exact
  scanned string, including leading zeros.
- **Unambiguous GTIN equivalence**: Valid Mod-10 `gtin_8`, `upc_a`, `ean_13`,
  `gtin_14`, and explicitly typed `upc_e` codes (when not restricted-circulation
  and not given a non-global scope) normalize to a single 14-digit global GTIN
  identifier (`pid-gtin-<14digits>`). `displayValue` and `gtinSubtype` are
  derived solely from that 14-digit string so concurrent offline scans on
  different devices produce byte-identical `ProductIdentifier` records.
- **Packaging indicators stay distinct**: GTIN-14 codes with non-zero indicator
  digits (e.g. cases/multipacks) are never collapsed into consumer-unit GTINs.
- **Restricted-circulation & retailer scoping**: Prefixes reserved for in-store
  / variable-weight / coupon use (e.g. EAN-13 `20–29`, `981–984`, `99`; UPC-A
  `2`, `4`, `5`, `99`) and explicitly scoped retailer codes are stored under
  `merchant:<slug>`, `retailer:<slug>`, or `unscoped` — never merged globally
  across merchants.
- **Non-destructive fallback**: GS1-complex payloads (with FNC1/GS separators
  or AI markers), invalid checksums, URLs, QR codes, and opaque codes are kept
  verbatim under deterministic hashed IDs (`pid-<kind>-<sha256Hex24>`).

## Incremental Enrichment & Completeness

Enrichment status is derived on demand from persisted `Product`, `ProductIdentifier.enrichment`,
and purchase context (`src/domain/barcodes/enrichment.ts`):

- **Field-specific completeness**: Callers pass `requestedFields` (defaulting
  to core fields such as `name`, `brand`, `variant`, `productType`, `package`).
  Specialized attributes use `attributes.<key>` (e.g. `attributes.ingredients`).
  A product marked `completed` for core fields is automatically rediscovered
  when a session later requests a new attribute such as `attributes.ingredients`.
- **Evidence strength & manual overrides**: `mergeProductMetadata` enforces:
  `manualOverride: true` (100) > `verified` (80) > `documented` / `not_applicable`
  (60) > `inferred` (40) > `ambiguous` (20) > `not_found` (10). Weaker updates
  never overwrite stronger values or manual overrides; instead they preserve the
  existing value and append a conflict entry in `fieldMeta[field].conflicts`.
  Unrelated fields and custom attributes are always preserved.
- **Retry eligibility**: Unsuccessful attempts (`not_found`, `temporary_failure`,
  `ambiguous`) persist via `record_enrichment_attempt` with optional `retryAfter`
  and `evidenceFingerprint`. Candidates remain suppressed until `retryAfter`
  elapses, a new requested field is added, or purchase context changes.
- **Historical vs current data**: Shared `Product` represents current metadata;
  `BarcodeObservation.verifiedProductSnapshot` records what was specifically
  confirmed for a given historical purchase.

## Independent Association Backlog

Product enrichment and receipt-line matching are tracked independently
(`src/domain/barcodes/associations.ts`):

- Standalone manual expenses are already bound to their expense owner.
- Receipt-owned observations without associations default to `unreviewed` and
  appear in `query_barcode_observations({ needsAssociationWork: true })`.
- Observations reviewed as `no_matching_line`, `ambiguous`, or `partial` record
  an `evidenceHash` over the receipt merchant, lines, adjustments, and resolved
  product summary. They stop reappearing in the backlog until that evidence
  changes.

## MCP Integration (D1 Inbox + Drive Snapshot Overlay)

Dibwyl reuses the existing Cloudflare D1 `mcp_inbox` and Google Drive
`mcp-snapshot.json` with zero additional databases or sync services:

- All writes append validated, idempotent operations (`opType`) to `mcp_inbox`:
  `add_expense`, `add_receipt`, `add_barcode_observations`,
  `mutate_barcode_associations`, `upsert_product_metadata`, and
  `record_enrichment_attempt`.
- Every read tool overlays pending inbox operations chronologically on top of
  the latest `mcp-snapshot.json`, giving immediate read-after-write consistency
  for both pending and already-synchronized records.
- On app sync, `planMcpInboxIngestion` validates and merges pending operations
  into IndexedDB (`recordsToPut` + `recordsToDelete` + tombstones for removed
  associations) in a single `readwrite` transaction and acknowledges applied
  `opId`s. Targets deleted concurrently are skipped cleanly with warnings.
- Metadata and association operations never modify financial records. When
  `upsert_product_metadata` populates fields on an identifier previously marked
  `not_found` or `temporary_failure`, its status advances to `partial` and
  `retryAfter` is cleared.
- `query_expenses` keeps default responses lean. Pass `includeBarcodes: true`
  or `includeProductMetadata: true` to attach observations, associations, and
  lightweight product summaries. Filtering by `barcode`, `identifierId`, or
  `productId` matches distinct rows without duplicating multi-barcode items or
  splitting/inflating financial totals.
- `add_expense` deduplicates retries within the duplicate window by sorted
  unique `identifierId`s (while preserving all raw observations on the initial
  write); all barcode tools also accept an explicit `idempotencyKey`.

## Sync, Backup/Restore, Conflicts, & Deletions

- All four record types sync together through the existing Automerge/Drive
  causal snapshot (`src/adapters/sync/causal.ts`) and conflict resolution
  (`src/domain/conflict/merge.ts`), including optional-field clearing.
- Disjoint edits on concurrent devices merge cleanly, so a stale device adding
  an expense cannot erase newer enrichment synced from another device.
- Canonical JSON export/import preserves all observations, associations,
  identifiers, products, provenance, conflicts, and research progress. Older v1
  datasets without the four barcode arrays default them to `[]` cleanly.
- Deleting a receipt purchase line or adjustment preserves receipt-level
  observations and deletes + tombstones obsolete associations targeting that
  line. Deleting a receipt or project removes project-scoped observations and
  associations while preserving user-global `ProductIdentifier` and `Product`
  records.

## Example MCP Workflows

1. **Create a receipt with assigned & unassigned barcodes**

   ```json
   {
     "tool": "add_receipt",
     "arguments": {
       "projectId": "proj-home",
       "date": "2026-12-10",
       "merchant": "ICA Maxi",
       "purchaseLines": [
         { "description": "Oatly Barista", "lineTotal": "-38" },
         { "description": "Mystery Item", "lineTotal": "-19" }
       ],
       "barcodeObservations": [
         { "rawValue": "7394376616501", "symbology": "ean_13", "purchaseLineIndexes": [0] },
         { "rawValue": "4006381333931", "symbology": "ean_13" }
       ],
       "idempotencyKey": "ica-2026-12-10"
     }
   }
   ```

2. **Add barcodes retrospectively to an existing synchronized receipt**

   ```json
   {
     "tool": "add_barcode_observations",
     "arguments": {
       "ownerType": "receipt",
       "ownerId": "receipt-123",
       "observations": [
         { "rawValue": "036000291452", "symbology": "upc_a" }
       ],
       "idempotencyKey": "retro-receipt-123"
     }
   }
   ```

3. **Discover enrichment candidates & submit incremental metadata**

   ```json
   {
     "tool": "discover_enrichment_candidates",
     "arguments": {
       "requestedFields": ["name", "brand", "package", "attributes.ingredients"],
       "limit": 20
     }
   }
   ```

   ```json
   {
     "tool": "upsert_product_metadata",
     "arguments": {
       "items": [
         {
           "identifierIds": ["pid-gtin-07394376616501"],
           "name": "Oat Drink Barista Edition",
           "brand": "Oatly",
           "package": { "rawText": "1 L", "netContent": "1", "unit": "l" },
           "defaultStatus": "documented",
           "defaultSources": [
             { "url": "https://www.oatly.com/", "retrievedAt": "2026-12-10T10:00:00.000Z" }
           ]
         }
       ],
       "idempotencyKey": "enrich-oatly-batch-1"
     }
   }
   ```

4. **Record unsuccessful lookup with retry window**

   ```json
   {
     "tool": "record_enrichment_attempt",
     "arguments": {
       "items": [
         {
           "identifierId": "pid-gtin-04006381333931",
           "status": "not_found",
           "retryAfter": "2027-01-10T00:00:00.000Z",
           "lastOutcomeNote": "No public catalog match found.",
           "researchedFields": ["name", "brand", "package"]
         }
       ],
       "idempotencyKey": "attempt-4006381333931"
     }
   }
   ```

5. **Retrospectively review and associate unassigned receipt observations**

   Call `query_barcode_observations({ needsAssociationWork: true })`, inspect
   each receipt via `get_receipt_association_context({ receiptId })`, then
   commit links and review outcomes:

   ```json
   {
     "tool": "update_barcode_associations",
     "arguments": {
       "receiptId": "receipt-123",
       "upserts": [
         {
           "observationId": "bobs-1",
           "targetId": "line-2",
           "relationshipType": "exact_item",
           "verificationStatus": "inferred"
         }
       ],
       "reviews": [
         {
           "observationId": "bobs-2",
           "status": "no_matching_line",
           "reason": "Packaging scan not printed separately on receipt."
         }
       ],
       "idempotencyKey": "assoc-receipt-123"
     }
   }
   ```

6. **Resume an interrupted session**

   Call `get_barcode_coverage_summary({ includeConventions: true })` to inspect
   remaining enrichment and association counts and field conventions, then call
   `discover_enrichment_candidates` or `query_barcode_observations({ needsAssociationWork: true })`
   — no full ledger scan required.

## Breaking Changes (Barcode-Specific)

Because the prior barcode implementation was unused, the legacy inline
`barcodes: string[]` fields on `Expense`, `ReceiptParent`, and
`ReceiptPurchaseLine` (and `BarcodesSchema`) have been removed and replaced by
`BarcodeObservation`, `BarcodeAssociation`, `ProductIdentifier`, and `Product`.
Existing financial records remain intact and older datasets load cleanly with
empty barcode arrays.
