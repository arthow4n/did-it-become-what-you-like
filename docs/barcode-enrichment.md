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
| `barcode-observation` | `BarcodeObservation` | Owned by a `receipt` or standalone manual `expense` (`projectId`, `ownerType`, `ownerId`) | Preserves the exact scanned/entered `rawValue` (including leading zeros, up to 2048 chars), optional `productUrl`, optional source `fieldName` (e.g. `artikelnummer`, `varunummer`, `art.nr`), `externalReferences`, extensible `metadata`, `symbology`, `captureOrigin`, `capturedAt`, `identifierId`, optional `associationReview`, and optional historical `verifiedProductSnapshot`. Multiple scans of the same code remain separate observations. |
| `barcode-association` | `BarcodeAssociation` | Project/receipt-scoped (`projectId`, `receiptId`) | Optional many-to-many link between a receipt-owned `observationId` and a `receipt-purchase-line` or `receipt-adjustment` (`targetId`). Supports open `relationshipType`, `verificationStatus`, `quantity`, explicitly known `allocatedAmount`/`allocatedCurrency`, and extensible `metadata`. Uses fresh UUIDs so removing and re-adding never collides with tombstones. |
| `product-identifier` | `ProductIdentifier` | User-global across all projects | Reusable normalized identifier keyed deterministically by `(kind, scope, normalizedValue)` (supports GTINs, product URLs, Swedish/retailer article numbers, manufacturer part numbers, and custom future kinds). Holds optional `fieldName`, `metadata`, `productId` link, and `enrichment` research tracking (`status`, `attemptCount`, `lastAttemptAt`, `retryAfter`, `researchedFields`, `notApplicableFields`, `sources`, `candidates`, `evidenceFingerprint`). |
| `product` | `Product` | User-global across all projects | Shared product metadata (`name`, `standardizedName`, `brand`, `variant`, `productType`, `manufacturer` (maker), `modelNumber`, `package`, union-merged `externalReferences`, extensible `attributes`, and per-field `fieldMeta` provenance/conflicts). |

## Normalization & Scoped Identifiers

Deterministic normalization lives in `src/domain/barcodes/normalize.ts`:

- **Original preservation**: Every `BarcodeObservation.rawValue` keeps the exact
  scanned or entered string (up to 2048 chars), including leading zeros.
- **Unambiguous GTIN equivalence**: Valid Mod-10 `gtin_8`, `upc_a`, `ean_13`,
  `gtin_14`, and explicitly typed `upc_e` codes (when not restricted-circulation
  and not given a non-global scope) normalize to a single 14-digit global GTIN
  identifier (`pid-gtin-<14digits>`). `displayValue` and `gtinSubtype` are
  derived solely from that 14-digit string so concurrent offline scans on
  different devices produce byte-identical `ProductIdentifier` records.
- **Packaging indicators stay distinct**: GTIN-14 codes with non-zero indicator
  digits (e.g. cases/multipacks) are never collapsed into consumer-unit GTINs.
- **Product URLs (never auto-fetched)**: `http`/`https` URLs (explicit
  `productUrl` or auto-detected `rawValue`) are canonicalized by lowercasing
  scheme/host, stripping `#hash` fragments and common tracking query parameters
  (`utm_*`, `fbclid`, `gclid`, `yclid`, `mc_cid`, `mc_eid`, `ref`, `ref_`,
  `srsltid`, `msclkid`, `igsh`), sorting remaining query parameters, and
  trimming trailing non-root slashes. Default scope is derived from the bare
  hostname (e.g. `host:ikea.com`, `host:systembolaget.se`). Dibwyl never fetches
  or auto-opens stored URLs, and the UI displays only a plain-text hostname hint.
- **Swedish & retailer-specific article numbers**: Store identifiers such as
  IKEA `artikelnummer` (`802.758.87`), Systembolaget `varunummer` (`11402`),
  and Clas Ohlson `art.nr` (`44-3456`) stay scoped (`retailer:<slug>` or
  `merchant:<slug>`) and verbatim with their optional `fieldName` label so
  identical numbers at different retailers never collide.
- **Restricted-circulation & retailer scoping**: Prefixes reserved for in-store
  / variable-weight / coupon use (e.g. EAN-13 `20–29`, `981–984`, `99`; UPC-A
  `2`, `4`, `5`, `99`) and explicitly scoped retailer codes are stored under
  `merchant:<slug>`, `retailer:<slug>`, or `unscoped` — never merged globally
  across merchants.
- **Non-destructive fallback**: GS1-complex payloads (with FNC1/GS separators
  or AI markers), invalid checksums, QR codes, custom future identifier kinds,
  and opaque codes are kept verbatim under deterministic hashed IDs
  (`pid-<prefix>-<sha256Hex24>`).

## Forward-Compatible Extensibility

To avoid dropping data or requiring destructive schema migrations as new retail
formats, countries, and attributes are added over time:

- **Open JSON catchalls**: All persisted and nested barcode/product Zod schemas
  use `.catchall(BarcodeJsonValueSchema)` instead of `.strict()`. Unknown future
  fields added by newer clients survive parsing (`parseCurrentDataset`), metadata
  merges (`mergeProductMetadata`), UI edits (via `...prior` spreads), causal
  two-device sync, and backup export/restore (`exportDataset` / `importDataset`).
- **Open lower_snake_case vocabularies**: `symbology`, `captureOrigin`,
  identifier `kind`, package `unit`, association `relationshipType`, and
  `externalReferences[].kind` accept any `^[a-z][a-z0-9_]{0,63}$` token rather
  than closed enums. Known values are documented in `KNOWN_*` constants and
  returned via `get_product_metadata({ includeConventions: true })`.
- **Extensible attributes & references**: `Product.attributes` (up to 128 keys)
  and `metadata` bags accept arbitrary structured JSON without schema changes.
  `Product.externalReferences` (up to 64 entries) holds typed references across
  retailers (`product_url`, `manufacturer_url`, `datasheet_url`,
  `article_number`, `varunummer`, `sku`, `mpn`, `asin`, `isbn`, `issn`, `other`,
  plus custom kinds) with optional `scope`, `fieldName`, `url`, `label`, and
  `metadata`.

## Incremental Enrichment & Completeness

Enrichment status is derived on demand from persisted `Product`, `ProductIdentifier.enrichment`,
and purchase context (`src/domain/barcodes/enrichment.ts`):

- **Field-specific completeness**: Callers pass `requestedFields` (defaulting
  to core fields such as `name`, `brand`, `variant`, `productType`, `package`).
  Core fields also include `standardizedName` (canonical cross-retailer name)
  and `manufacturer` (maker/producer; MCP accepts `maker` as an alias).
  Specialized attributes use `attributes.<key>` (e.g. `attributes.ingredients`,
  `attributes.technical_specs`, `attributes.country_of_origin`,
  `attributes.allergens`, `attributes.certifications`,
  `attributes.comparison_unit`, `attributes.alcohol_by_volume`). A product
  marked `completed` for core fields is automatically rediscovered when a
  session later requests a new attribute such as `attributes.ingredients`.
- **Evidence strength & manual overrides**: `mergeProductMetadata` enforces:
  `manualOverride: true` (100) > `verified` (80) > `documented` / `not_applicable`
  (60) > `inferred` (40) > `ambiguous` (20) > `not_found` (10). Weaker updates
  never overwrite stronger values or manual overrides; instead they preserve the
  existing value and append a conflict entry in `fieldMeta[field].conflicts`.
  Unrelated fields and custom attributes are always preserved.
- **Union-merged `externalReferences`**: Distinct `(kind, scope, normalizedValue)`
  references are union-merged across updates even when existing
  `externalReferences` carry higher evidence rank, so adding a second retailer's
  article number or product URL never erases an earlier one.
- **Retry eligibility**: Unsuccessful attempts (`not_found`, `temporary_failure`,
  `ambiguous`) persist via `record_enrichment_attempt` with optional `retryAfter`
  and `evidenceFingerprint`. Candidates remain suppressed until `retryAfter`
  elapses, a new requested field is added, or purchase context changes.
- **Historical vs current data**: Shared `Product` represents current metadata;
  `BarcodeObservation.verifiedProductSnapshot` records what was specifically
  confirmed for a given historical purchase.

## Receipt article reuse

The phone review save (manual and photo), saved item edits and additions,
merchant corrections and MCP `add_receipt` share the offline matcher in
`src/domain/barcodes/receipt-reuse.ts`. Send purchase descriptions exactly as
printed, including any article label, number, size and variant. The existing
`get_entry_context` receipt lookup can return `lines[].catalogMatch` before
saving. Keep the original label in `add_receipt`. The write checks the current
catalog and pending inbox again. No additional call or barcode input is needed.

- A labeled article such as synthetic `Testmilk Plain 1 L Art.nr 00071`
  requires the exact article string in a matching merchant or retailer scope.
  ICA and Coop branch names can use the corresponding chain scope. A branch
  identifier stays specific to its merchant. Bare numbers, prices, fuzzy
  spelling and category hints cannot identify an article.
- The remaining label must match a verified or manually confirmed catalog name
  with its variant and package when present. Case and whitespace are ignored.
  Conflicting evidence, ambiguous identifiers and competing scoped matches
  are skipped. A verified singleton `externalReferences` field or an article
  with `metadata.verification_status` set to `verified` can supply a missing
  identifier. Existing identifier links take precedence over creation.
- Without a printed article the same merchant and label need a verified
  `exact_item` association and a verified size. A prior global GTIN can
  identify the product only when it leads to one matching scoped article.
  A previous inference alone never authorizes reuse.
- Reuse records the scoped article as `captureOrigin: catalog_reuse` with
  scope, product ID and source in metadata. Its line association is
  `inferred`, with evidence `printed_article` or `verified_history`.
  No scan, verified snapshot, quantity, allocation or price is synthesized.
  Only linked lines use these references for MCP product filtering. Ordinary
  receipt observations retain their receipt-wide search behavior.
- The saved phone line shows the catalog match. Correct the description or
  merchant to refresh untouched automatic matches, or remove a catalog
  article through the barcode editor. Explicit links and verified history
  stay intact. Unresolved lines can be saved without a scan.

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
- Observations sent via `add_expense`, `add_receipt`, or
  `add_barcode_observations` accept any combination of `rawValue`, `productUrl`,
  and `articleNumber` (at least one required), plus optional `fieldName`,
  `externalReferences`, and `metadata`. When both `rawValue` and `articleNumber`
  are supplied, the article number is preserved inside `externalReferences`.
- `upsert_product_metadata` accepts `standardizedName`, `manufacturer` (or
  alias `maker`), `productUrl`/`productUrls`, `articleNumbers`,
  `externalReferences`, and `identifiers` (alias for `rawBarcodes`).
- `get_product_metadata` accepts `productUrl` and `articleNumber` alongside
  `identifierId`, `productId`, and `rawValue`, and falls back to matching
  `Product.externalReferences` when the URL or article number is not a
  standalone `ProductIdentifier`.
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
  or `includeProductMetadata: true` to attach observations (including
  `productUrl`, `fieldName`, `externalReferences`, `metadata`), associations,
  and lightweight product summaries (including `standardizedName` and
  `manufacturer`). Filtering by `barcode` matches raw values, equivalent global
  GTINs, canonicalized product URLs, and article numbers (including observation
  `externalReferences`) without duplicating rows or splitting/inflating totals.
- `add_expense` deduplicates retries within the duplicate window by sorted
  unique `identifierId`s (while preserving all raw observations on the initial
  write); all barcode tools also accept an explicit `idempotencyKey`.

## Sync, Backup/Restore, Conflicts, & Deletions

- All four record types sync together through the existing Automerge/Drive
  causal snapshot (`src/adapters/sync/causal.ts`) and conflict resolution
  (`src/domain/conflict/merge.ts`), including optional-field clearing and
  unknown future fields.
- Disjoint edits on concurrent devices merge cleanly, so a stale device adding
  an expense cannot erase newer enrichment synced from another device.
- Canonical JSON export/import preserves all observations, associations,
  identifiers, products, provenance, conflicts, research progress, and unknown
  future fields. Older v1 datasets without the four barcode arrays default them
  to `[]` cleanly.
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

7. **Capture a Swedish store article number & product URL, then enrich**

   ```json
   {
     "tool": "add_barcode_observations",
     "arguments": {
       "ownerType": "receipt",
       "ownerId": "receipt-ikea-1",
       "observations": [
         {
           "articleNumber": "802.758.87",
           "fieldName": "artikelnummer",
           "scope": "retailer:ikea",
           "productUrl": "https://www.ikea.com/se/sv/p/kallax-hylla-vit-80275887/"
         }
       ],
       "idempotencyKey": "ikea-art-1"
     }
   }
   ```

   ```json
   {
     "tool": "upsert_product_metadata",
     "arguments": {
       "items": [
         {
           "identifiers": [
             {
               "articleNumber": "802.758.87",
               "scope": "retailer:ikea",
               "fieldName": "artikelnummer"
             }
           ],
           "name": "KALLAX",
           "standardizedName": "KALLAX Shelf unit white 77x147 cm",
           "maker": "IKEA of Sweden",
           "productUrl": "https://www.ikea.com/se/sv/p/kallax-hylla-vit-80275887/",
           "articleNumbers": [
             { "value": "802.758.87", "scope": "retailer:ikea", "fieldName": "artikelnummer" }
           ],
           "attributes": { "country_of_origin": "PL", "technical_specs": { "width_cm": 77 } }
         }
       ],
       "idempotencyKey": "ikea-meta-1"
     }
   }
   ```

## Calibration & Error Correction

Two dedicated MCP tools allow models to fix mistakes without rewriting or
altering financial records:

- **`update_barcode_observations`**: Fixes typos in `rawValue`, `symbology`,
  `kind`, `scope`, `productUrl`, `fieldName`, `articleNumber`,
  `externalReferences`, `metadata`, or `note` (passing `null` clears nullable
  fields), clears `associationReview` or `verifiedProductSnapshot`, and
  removes wrong or duplicate observations (automatically cascading removal and
  tombstoning of any associations referencing them). Recomputes
  `ProductIdentifier` automatically when identifier-defining fields change.
- **`calibrate_product_catalog`**: Executes in deterministic order:
  1. `identifierUpdates` — unlink (`productId: null`) or relink identifiers,
     update `fieldName`/`metadata`, reset enrichment (`resetEnrichment: true`)
     so items return to `never_researched`, or patch `status`/`retryAfter`/
     `candidates`/`researchedFields`/`notApplicableFields`.
  2. `mergeProducts` — merge a duplicate `sourceProductId` into
     `targetProductId` (target wins ties, stronger evidence wins,
     `externalReferences` are union-merged, unknown catchall fields absent on
     target are preserved), repoint all identifiers to `targetProductId`, and
     tombstone `sourceProductId`.
  3. `productCalibrations` — clear core fields (`clearFields`), remove custom
     attributes (`removeAttributes`), remove specific `externalReferences`
     (matching canonicalized URLs), clear conflicts (`clearAllConflicts` /
     `clearConflictsForFields`), or clear manual override flags
     (`clearManualOverridesForFields`). Fields with `manualOverride: true` are
     protected and returned in `skippedManualOverrides` unless
     `overrideManual: true` is explicitly passed.
  4. `deleteProductIds` — delete orphaned products; rejected (or skipped with a
     warning during concurrent sync ingestion) if any identifier still
     references the product.

```json
{
  "tool": "calibrate_product_catalog",
  "arguments": {
    "identifierUpdates": [
      { "identifierId": "pid-gtin-07394376616501", "resetEnrichment": true }
    ],
    "mergeProducts": [
      { "sourceProductId": "prod-dup", "targetProductId": "prod-canonical" }
    ],
    "productCalibrations": [
      {
        "productId": "prod-canonical",
        "removeAttributes": ["wrong_attr"],
        "removeExternalReferences": [
          { "kind": "product_url", "value": "https://wrong.example/item" }
        ],
        "clearAllConflicts": true
      }
    ],
    "idempotencyKey": "calibrate-oatly-1"
  }
}
```

## Breaking Changes (Barcode-Specific)

Because the prior barcode implementation was unused, the legacy inline
`barcodes: string[]` fields on `Expense`, `ReceiptParent`, and
`ReceiptPurchaseLine` (and `BarcodesSchema`) have been removed and replaced by
`BarcodeObservation`, `BarcodeAssociation`, `ProductIdentifier`, and `Product`.
Existing financial records remain intact and older datasets load cleanly with
empty barcode arrays.
