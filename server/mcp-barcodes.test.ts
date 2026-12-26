import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { buildProductIdentifier } from "../src/domain/barcodes/index.ts";
import {
  buildMcpSnapshot,
  MCP_SNAPSHOT_FILE_NAME,
  type McpSnapshot,
} from "../src/domain/mcp/index.ts";
import {
  CURRENT_SCHEMA_VERSION,
  DATASET_FORMAT,
  UNCATEGORIZED_CATEGORY_ID,
} from "../src/domain/schema/index.ts";
import { encryptToken, hashSessionToken, randomToken } from "./crypto.ts";
import type { McpStore } from "./mcp-store.ts";
import { handleRequest } from "./server.ts";
import type { SessionStore } from "./store.ts";
import { createTestDatabase } from "./test-database.ts";

const env = {
  FRONTEND_URL: "https://example.github.io/app/",
  SERVER_ORIGIN: "https://sync.example.workers.dev",
  GOOGLE_CLIENT_ID: "fixture-client",
  GOOGLE_CLIENT_SECRET: "fixture-secret",
  ALLOWED_GOOGLE_EMAILS: "alice@example.test",
  ENCRYPTION_SECRET: "fixture-encryption-key".repeat(3),
};
const frontendOrigin = new URL(env.FRONTEND_URL).origin;

let dispose: () => Promise<void>;
let db: D1Database;
let store: SessionStore;
let mcpStore: McpStore;

beforeAll(async () => {
  ({ db, store, mcpStore, dispose } = await createTestDatabase());
});

afterAll(async () => await dispose?.());

beforeEach(async () => {
  await db.batch([
    db.prepare("DELETE FROM mcp_inbox"),
    db.prepare("DELETE FROM mcp_oauth_tokens"),
    db.prepare("DELETE FROM mcp_oauth_codes"),
    db.prepare("DELETE FROM mcp_oauth_clients"),
    db.prepare("DELETE FROM mcp_api_keys"),
    db.prepare("DELETE FROM sessions"),
  ]);
});

function makeMultiProjectSnapshot(): McpSnapshot {
  return buildMcpSnapshot(
    {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      format: DATASET_FORMAT,
      projects: [
        {
          schemaVersion: CURRENT_SCHEMA_VERSION,
          type: "project",
          id: "proj-sweden",
          name: "Sweden",
          defaultCurrency: "SEK",
          archived: false,
        },
        {
          schemaVersion: CURRENT_SCHEMA_VERSION,
          type: "project",
          id: "proj-travel",
          name: "Travel",
          defaultCurrency: "EUR",
          archived: false,
        },
      ],
      categories: [
        {
          schemaVersion: CURRENT_SCHEMA_VERSION,
          type: "category",
          id: UNCATEGORIZED_CATEGORY_ID,
          name: "Uncategorized",
          sortOrder: 0,
          archived: false,
          system: true,
        },
      ],
      expenses: [
        {
          schemaVersion: CURRENT_SCHEMA_VERSION,
          type: "expense",
          id: "exp-synced-1",
          projectId: "proj-sweden",
          categoryId: UNCATEGORIZED_CATEGORY_ID,
          date: "2026-12-01",
          amount: "-40",
          currency: "SEK",
          merchant: "ICA Maxi",
          description: "Oatly Barista",
          source: "receipt-line",
          receiptId: "rec-synced",
          receiptLineId: "line-synced-1",
        },
        {
          schemaVersion: CURRENT_SCHEMA_VERSION,
          type: "expense",
          id: "exp-synced-2",
          projectId: "proj-sweden",
          categoryId: UNCATEGORIZED_CATEGORY_ID,
          date: "2026-12-01",
          amount: "-60",
          currency: "SEK",
          merchant: "ICA Maxi",
          description: "Bundle Coffee",
          source: "receipt-line",
          receiptId: "rec-synced",
          receiptLineId: "line-synced-2",
        },
      ],
      receipts: [
        {
          schemaVersion: CURRENT_SCHEMA_VERSION,
          type: "receipt",
          id: "rec-synced",
          projectId: "proj-sweden",
          date: "2026-12-01",
          merchant: "ICA Maxi",
          currency: "SEK",
          printedTotal: "-100",
        },
      ],
      receiptPurchaseLines: [
        {
          schemaVersion: CURRENT_SCHEMA_VERSION,
          type: "receipt-purchase-line",
          id: "line-synced-1",
          receiptId: "rec-synced",
          projectId: "proj-sweden",
          categoryId: UNCATEGORIZED_CATEGORY_ID,
          description: "Oatly Barista",
          lineTotal: "-40",
        },
        {
          schemaVersion: CURRENT_SCHEMA_VERSION,
          type: "receipt-purchase-line",
          id: "line-synced-2",
          receiptId: "rec-synced",
          projectId: "proj-sweden",
          categoryId: UNCATEGORIZED_CATEGORY_ID,
          description: "Bundle Coffee",
          lineTotal: "-60",
        },
      ],
      receiptAdjustments: [],
      barcodeObservations: [],
      barcodeAssociations: [],
      productIdentifiers: [],
      products: [],
      devices: [],
      tombstones: [],
      retirementMarkers: [],
      revisions: [],
      settings: {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "portable-settings",
        id: "settings-portable",
        expenseDayBoundary: "03:00",
      },
    },
    1,
    "2026-12-01T00:00:00.000Z",
  );
}

async function setupClient(snapshot: McpSnapshot) {
  const session = randomToken();
  const encrypted = await encryptToken("rt-alice", env.ENCRYPTION_SECRET);
  const now = Date.now();
  await store.saveHandoff(
    await hashSessionToken("ticket-" + session),
    "challenge",
    { ...encrypted, email: "alice@example.test" },
    now + 60_000,
  );
  await store.establishSession(
    await hashSessionToken("ticket-" + session),
    "challenge",
    await hashSessionToken(session),
    now,
    now + 3_600_000,
  );
  const cookie = `__Host-drive_session=${session}`;
  const fetcher: typeof fetch = async (input) => {
    const url = typeof input === "string"
      ? input
      : input instanceof URL
      ? input.toString()
      : input.url;
    if (url.startsWith("https://oauth2.googleapis.com/token")) {
      return Response.json({ access_token: "at-alice" });
    }
    if (url.includes("/drive/v3/files?")) {
      if (url.includes(MCP_SNAPSHOT_FILE_NAME)) {
        return Response.json({
          files: [{ id: "snap-1", name: MCP_SNAPSHOT_FILE_NAME }],
        });
      }
      return Response.json({ files: [] });
    }
    if (url.includes("/drive/v3/files/snap-1?alt=media")) {
      return Response.json(snapshot);
    }
    return new Response("Not Found", { status: 404 });
  };
  const keyRes = await handleRequest(
    new Request(`${env.SERVER_ORIGIN}/api/mcp/key`, {
      method: "POST",
      headers: { Origin: frontendOrigin, Cookie: cookie },
    }),
    env,
    store,
    fetcher,
    mcpStore,
  );
  const { apiKey } = await keyRes.json<{ apiKey: string }>();

  async function call(name: string, args: Record<string, unknown> = {}) {
    const res = await handleRequest(
      new Request(`${env.SERVER_ORIGIN}/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      }),
      env,
      store,
      fetcher,
      mcpStore,
    );
    const body = await res.json<{
      result: {
        isError?: boolean;
        content: { text: string }[];
        structuredContent?: Record<string, unknown>;
      };
    }>();
    return body.result;
  }

  return { call };
}

test("end-to-end barcode capture, associations, enrichment, retry, overrides, cross-project reuse, and totals safety", async () => {
  const snapshot = makeMultiProjectSnapshot();
  const { call } = await setupClient(snapshot);

  const oatlyEan = "7394376616501";
  const coffeeEan = "4006381333931";
  const promoEan = "5901234123457";
  const oatlyIdent = buildProductIdentifier({
    rawValue: oatlyEan,
    symbology: "ean_13",
  });
  const coffeeIdent = buildProductIdentifier({
    rawValue: coffeeEan,
    symbology: "ean_13",
  });
  const promoIdent = buildProductIdentifier({
    rawValue: promoEan,
    symbology: "ean_13",
  });

  // Scenario 1 & 2: Create a receipt with assigned and unassigned barcodes (second project for cross-project reuse).
  const recCreated = await call("add_receipt", {
    projectId: "proj-travel",
    date: "2026-12-05",
    merchant: "Travel Mart",
    purchaseLines: [
      { description: "Oat Drink", lineTotal: "-4.50" },
      { description: "Snack", lineTotal: "-3.00" },
    ],
    barcodeObservations: [
      {
        rawValue: oatlyEan,
        symbology: "ean_13",
        purchaseLineIndexes: [0],
      },
      {
        rawValue: promoEan,
        symbology: "ean_13",
      },
    ],
    idempotencyKey: "rec-travel-1",
  });
  expect(recCreated.isError).not.toBe(true);
  const travelReceiptId = (recCreated.structuredContent?.entry as {
    recordId: string;
  }).recordId;

  // Scenario 15: Retrying add_receipt with same idempotencyKey deduplicates.
  const recRetry = await call("add_receipt", {
    projectId: "proj-travel",
    date: "2026-12-05",
    merchant: "Travel Mart",
    purchaseLines: [
      { description: "Oat Drink", lineTotal: "-4.50" },
      { description: "Snack", lineTotal: "-3.00" },
    ],
    idempotencyKey: "rec-travel-1",
  });
  expect(recRetry.structuredContent?.status).toBe("already_queued");

  // Scenario 3: Add barcode observations retrospectively to existing synchronized receipt.
  const retroAdd = await call("add_barcode_observations", {
    ownerType: "receipt",
    ownerId: "rec-synced",
    observations: [
      { rawValue: oatlyEan, symbology: "ean_13" },
      { rawValue: coffeeEan, symbology: "ean_13" },
      { rawValue: promoEan, symbology: "ean_13" },
    ],
    idempotencyKey: "retro-synced-1",
  });
  expect(retroAdd.isError).not.toBe(true);
  const retroObs = retroAdd.structuredContent?.observations as Array<{
    id: string;
    rawValue: string;
    identifierId: string;
  }>;
  expect(retroObs).toHaveLength(3);
  const obsOatly = retroObs.find((o) => o.rawValue === oatlyEan)!;
  const obsCoffee = retroObs.find((o) => o.rawValue === coffeeEan)!;
  const obsPromo = retroObs.find((o) => o.rawValue === promoEan)!;

  // Scenario 15: Retrying add_barcode_observations with same idempotencyKey creates no duplicates.
  const retroRetry = await call("add_barcode_observations", {
    ownerType: "receipt",
    ownerId: "rec-synced",
    observations: [{ rawValue: oatlyEan, symbology: "ean_13" }],
    idempotencyKey: "retro-synced-1",
  });
  expect(retroRetry.structuredContent?.status).toBe("already_queued");

  // Retrieve bounded receipt context for LLM-assisted matching.
  const ctxRes = await call("get_receipt_association_context", {
    receiptId: "rec-synced",
  });
  expect(ctxRes.isError).not.toBe(true);
  expect(ctxRes.structuredContent).toMatchObject({
    receipt: { id: "rec-synced", merchant: "ICA Maxi" },
  });

  // Scenario 4 & 5: One observation -> multiple lines, multiple observations -> one line.
  const assocRes = await call("update_barcode_associations", {
    receiptId: "rec-synced",
    upserts: [
      {
        observationId: obsOatly.id,
        targetId: "line-synced-1",
        relationshipType: "exact_item",
        verificationStatus: "verified",
      },
      {
        observationId: obsOatly.id,
        targetId: "line-synced-2",
        relationshipType: "bundle_component",
        verificationStatus: "inferred",
      },
      {
        observationId: obsCoffee.id,
        targetId: "line-synced-2",
        relationshipType: "exact_item",
        verificationStatus: "inferred",
      },
    ],
    reviews: [
      // Scenario 7: Record that promo observation has no matching line.
      {
        observationId: obsPromo.id,
        status: "no_matching_line",
        reason: "Flyer promo barcode without a separate receipt line.",
      },
    ],
    idempotencyKey: "assoc-synced-1",
  });
  expect(assocRes.isError).not.toBe(true);

  const obsQuery = await call("query_barcode_observations", {
    receiptId: "rec-synced",
  });
  const queriedObs = obsQuery.structuredContent?.items as Array<{
    observation: { id: string };
    associations: Array<{ id: string; targetId: string }>;
    evaluation: { effectiveStatus: string; needsWork: boolean };
  }>;
  expect(queriedObs).toHaveLength(3);
  const promoEntry = queriedObs.find((i) => i.observation.id === obsPromo.id)!;
  expect(promoEntry.evaluation.effectiveStatus).toBe("no_matching_line");
  expect(promoEntry.evaluation.needsWork).toBe(false);

  // Scenario 6: Remove one association while retaining the observation.
  const coffeeAssocId =
    queriedObs.find((i) => i.observation.id === obsCoffee.id)!.associations[0]!
      .id;
  const removedRes = await call("update_barcode_associations", {
    receiptId: "rec-synced",
    removals: [coffeeAssocId],
    idempotencyKey: "assoc-remove-1",
  });
  expect(removedRes.isError).not.toBe(true);
  const afterRemove = await call("query_barcode_observations", {
    receiptId: "rec-synced",
    needsAssociationWork: true,
  });
  const remainingUnassigned = (afterRemove.structuredContent?.items as Array<{
    observation: { id: string };
  }>).map((i) => i.observation.id);
  expect(remainingUnassigned).toContain(obsCoffee.id);
  expect(remainingUnassigned).not.toContain(obsPromo.id);

  // Scenario 12 & 16: Discover enrichment candidates, partially enrich one, resume to see remaining.
  const initialCandidates = await call("discover_enrichment_candidates", {
    requestedFields: ["name", "brand", "package"],
  });
  expect(initialCandidates.structuredContent?.total).toBe(3);

  const partialUpsert = await call("upsert_product_metadata", {
    items: [
      {
        identifierIds: [oatlyIdent.id],
        name: "Oat Drink Barista",
        brand: "Oatly",
        defaultStatus: "verified",
        defaultManualOverride: true,
        defaultSources: [{
          reference: "Label photo",
          retrievedAt: "2026-12-10T10:00:00.000Z",
        }],
      },
    ],
    idempotencyKey: "enrich-oatly-partial",
  });
  expect(partialUpsert.isError).not.toBe(true);

  // Resuming shows oatly still missing only "package".
  const resumedCandidates = await call("discover_enrichment_candidates", {
    requestedFields: ["name", "brand", "package"],
  });
  const oatlyCandidate = (resumedCandidates.structuredContent?.items as Array<{
    identifier: { id: string };
    evaluation: { missingFields: string[]; satisfiedFields: string[] };
  }>).find((i) => i.identifier.id === oatlyIdent.id)!;
  expect(oatlyCandidate.evaluation.missingFields).toEqual(["package"]);
  expect(oatlyCandidate.evaluation.satisfiedFields).toEqual(["name", "brand"]);

  // Scenario 17: Weaker AI update preserves manual override on name while adding package.
  const weakerUpdate = await call("upsert_product_metadata", {
    items: [
      {
        identifierIds: [oatlyIdent.id],
        name: "Generic Oat Milk",
        package: { rawText: "1 L", netContent: "1", unit: "l" },
        defaultStatus: "inferred",
        defaultSources: [{
          url: "https://example.test/oat",
          retrievedAt: "2026-12-10T11:00:00.000Z",
        }],
      },
    ],
    idempotencyKey: "enrich-oatly-weaker",
  });
  expect(weakerUpdate.isError).not.toBe(true);

  // Scenario 8: Metadata enriched once is visible across both projects.
  const metaCheck = await call("get_product_metadata", {
    identifierId: oatlyIdent.id,
    includePurchaseContext: true,
  });
  expect(metaCheck.structuredContent).toMatchObject({
    product: {
      name: "Oat Drink Barista",
      brand: "Oatly",
      package: { rawText: "1 L", netContent: "1", unit: "l" },
    },
  });
  const contexts = metaCheck.structuredContent?.purchaseContext as Array<{
    projectId: string;
  }>;
  expect(new Set(contexts.map((c) => c.projectId))).toEqual(
    new Set(["proj-sweden", "proj-travel"]),
  );

  // Scenario 13: Record unsuccessful attempt with future retryAfter suppresses rediscovery.
  const attemptRes = await call("record_enrichment_attempt", {
    items: [
      {
        identifierId: coffeeIdent.id,
        status: "not_found",
        retryAfter: "2099-01-01T00:00:00.000Z",
        lastOutcomeNote: "No public listing found",
        researchedFields: ["name", "brand", "package"],
      },
    ],
    idempotencyKey: "attempt-coffee-1",
  });
  expect(attemptRes.isError).not.toBe(true);

  const afterFailure = await call("discover_enrichment_candidates", {
    requestedFields: ["name", "brand", "package"],
  });
  const afterFailureIds = (afterFailure.structuredContent?.items as Array<{
    identifier: { id: string };
  }>).map((i) => i.identifier.id);
  expect(afterFailureIds).not.toContain(coffeeIdent.id);
  expect(afterFailureIds).not.toContain(oatlyIdent.id);
  expect(afterFailureIds).toEqual([promoIdent.id]);

  // Scenario 14: Requesting a newly desired attribute rediscovers completed oatly.
  const newAttrPass = await call("discover_enrichment_candidates", {
    requestedFields: ["name", "attributes.ingredients"],
  });
  const newAttrIds = (newAttrPass.structuredContent?.items as Array<{
    identifier: { id: string };
  }>).map((i) => i.identifier.id);
  expect(newAttrIds).toContain(oatlyIdent.id);

  // Scenario 22 & 23: Many-to-many join never duplicates rows or inflates totals; financial amounts untouched.
  const joinedQuery = await call("query_expenses", {
    projectId: "proj-sweden",
    identifierId: oatlyIdent.id,
    includeBarcodes: true,
    includeProductMetadata: true,
  });
  expect(joinedQuery.structuredContent).toMatchObject({
    totalMatched: 2,
    totals: [{ currency: "SEK", net: "-100" }],
    financialTotalsNote: expect.stringContaining("without duplicating"),
    items: expect.arrayContaining([
      expect.objectContaining({
        id: "line-synced-1",
        amount: "-40",
        products: [expect.objectContaining({ name: "Oat Drink Barista" })],
      }),
      expect.objectContaining({
        id: "line-synced-2",
        amount: "-60",
        products: [expect.objectContaining({ name: "Oat Drink Barista" })],
      }),
    ]),
  });

  // Coverage summary & list_pending_entries filtering work cleanly.
  const summary = await call("get_barcode_coverage_summary", {
    includeConventions: true,
  });
  expect(summary.isError).not.toBe(true);
  expect(summary.structuredContent).toMatchObject({
    identifiers: { total: 3 },
    conventions: expect.anything(),
  });

  const pendingFiltered = await call("list_pending_entries", {
    opTypes: ["upsert_product_metadata", "record_enrichment_attempt"],
  });
  expect(pendingFiltered.structuredContent?.count).toBe(3);

  // Travel receipt also resolves the enriched product metadata via query_expenses.
  const travelQuery = await call("query_expenses", {
    projectId: "proj-travel",
    identifierId: oatlyIdent.id,
    includeProductMetadata: true,
  });
  expect(travelQuery.structuredContent).toMatchObject({
    totalMatched: 2,
    totals: [{ currency: "EUR", net: "-7.5" }],
    items: expect.arrayContaining([
      expect.objectContaining({
        receiptId: travelReceiptId,
        products: [expect.objectContaining({ name: "Oat Drink Barista" })],
      }),
    ]),
  });
});

test("supports product URLs, Swedish article numbers, standardizedName, maker alias, union-merged references, and discovery hints via MCP", async () => {
  const { call } = await setupClient(makeMultiProjectSnapshot());
  const ikeaUrl =
    "https://www.ikea.com/se/sv/p/kallax-hylla-vit-80275887/?utm_source=chatgpt&fbclid=xyz123";
  const systembolagetUrl =
    "https://www.systembolaget.se/produkt/vin/exempel-1140201/";

  // Add receipt with URL-only, Swedish article-number, and combined barcode+URL+articleNumber observations.
  const recRes = await call("add_receipt", {
    projectId: "proj-sweden",
    date: "2026-12-22",
    merchant: "IKEA Kungens Kurva",
    currency: "SEK",
    purchaseLines: [
      { description: "KALLAX hylla vit", lineTotal: "-699" },
      { description: "Vinflaska 750ml", lineTotal: "-149" },
      { description: "Fruktmix", lineTotal: "-45" },
    ],
    barcodeObservations: [
      {
        productUrl: ikeaUrl,
        purchaseLineIndexes: [0],
        note: "From IKEA web page",
      },
      {
        articleNumber: "11402",
        fieldName: "varunummer",
        scope: "retailer:systembolaget",
        productUrl: systembolagetUrl,
        purchaseLineIndexes: [1],
      },
      {
        rawValue: "7310865004703",
        symbology: "ean_13",
        articleNumber: "802.758.87",
        fieldName: "artikelnummer",
        productUrl:
          "https://www.ikea.com/se/sv/p/kallax-hylla-vit-80275887/?b=2&a=1",
        purchaseLineIndexes: [2],
        metadata: { source_region: "SE" },
      },
    ],
    idempotencyKey: "rec-sweden-ext-1",
  });
  expect(recRes.isError).not.toBe(true);

  // Candidate discovery surfaces URLs, fieldNames, and externalReferences.
  const discovered = await call("discover_enrichment_candidates", {
    requestedFields: ["standardizedName", "manufacturer"],
  });
  expect(discovered.isError).not.toBe(true);
  const discoveredItems = discovered.structuredContent?.items as Array<{
    identifier: { id: string; kind: string; scope: string };
    productUrls: string[];
    fieldNames: string[];
    externalReferences: Array<{ kind: string; value: string }>;
  }>;
  const ikeaCandidate = discoveredItems.find((i) =>
    i.identifier.kind === "product_url"
  );
  expect(ikeaCandidate).toBeDefined();
  expect(ikeaCandidate?.identifier.scope).toBe("host:ikea.com");
  expect(ikeaCandidate?.productUrls[0]).toContain("ikea.com/se/sv/p/kallax");
  const artCandidate = discoveredItems.find((i) =>
    i.identifier.kind === "article_number"
  );
  expect(artCandidate?.fieldNames).toContain("varunummer");

  // Enrich IKEA product using standardizedName, maker alias, productUrl, articleNumbers, and identifiers alias.
  const upsert1 = await call("upsert_product_metadata", {
    items: [
      {
        identifiers: [{ productUrl: ikeaUrl }],
        name: "KALLAX",
        standardizedName: "KALLAX Shelf unit white 77x147 cm",
        maker: "IKEA of Sweden",
        productUrl: ikeaUrl,
        articleNumbers: [
          {
            value: "802.758.87",
            scope: "retailer:ikea",
            fieldName: "artikelnummer",
            label: "IKEA SE article number",
          },
        ],
        attributes: {
          country_of_origin: "PL",
          technical_specs: { width_cm: 77, height_cm: 147 },
        },
        defaultStatus: "verified",
        defaultSources: [
          {
            url: "https://www.ikea.com/se/sv/p/kallax-hylla-vit-80275887/",
            retrievedAt: "2026-12-22T10:00:00.000Z",
          },
        ],
      },
    ],
    idempotencyKey: "upsert-ikea-1",
  });
  expect(upsert1.isError).not.toBe(true);
  expect(upsert1.structuredContent).toBeDefined();
  const ikeaProductId = (upsert1.structuredContent!.items as Array<{
    productId: string;
  }>)[0]!.productId;

  // Second weaker upsert adds a second retailer article number; existing IKEA ref is union-merged, not erased.
  const upsert2 = await call("upsert_product_metadata", {
    items: [
      {
        productId: ikeaProductId,
        articleNumbers: [
          {
            value: "44-3456",
            scope: "retailer:clas-ohlson",
            fieldName: "art.nr",
          },
        ],
        defaultStatus: "inferred",
        defaultSources: [
          {
            reference: "Retailer cross-listing",
            retrievedAt: "2026-12-23T10:00:00.000Z",
          },
        ],
      },
    ],
    idempotencyKey: "upsert-ikea-2",
  });
  expect(upsert2.isError).not.toBe(true);

  // Lookup by canonicalized URL (different tracking params) succeeds.
  const byUrl = await call("get_product_metadata", {
    productUrl:
      "https://ikea.com/se/sv/p/kallax-hylla-vit-80275887?utm_medium=social",
    includePurchaseContext: true,
  });
  expect(byUrl.isError).not.toBe(true);
  expect(byUrl.structuredContent?.found).toBe(true);
  expect(byUrl.structuredContent?.product).toMatchObject({
    id: ikeaProductId,
    standardizedName: "KALLAX Shelf unit white 77x147 cm",
    manufacturer: "IKEA of Sweden",
  });
  const refs = (byUrl.structuredContent!.product as {
    externalReferences: Array<{ kind: string; value: string; scope?: string }>;
  }).externalReferences;
  expect(refs.map((r) => r.value)).toEqual(
    expect.arrayContaining(["802.758.87", "44-3456"]),
  );

  // Lookup by articleNumber via externalReferences fallback succeeds (even though primary identifier is product_url).
  const byArticle = await call("get_product_metadata", {
    articleNumber: "44-3456",
    scope: "retailer:clas-ohlson",
  });
  expect(byArticle.structuredContent?.found).toBe(true);
  expect(byArticle.structuredContent?.product).toMatchObject({
    id: ikeaProductId,
  });

  // query_expenses matches by product URL (ignoring tracking params) and returns standardizedName & manufacturer.
  const byUrlQuery = await call("query_expenses", {
    projectId: "proj-sweden",
    barcode:
      "https://www.ikea.com/se/sv/p/kallax-hylla-vit-80275887/?gclid=abc",
    includeBarcodes: true,
    includeProductMetadata: true,
  });
  expect(byUrlQuery.isError).not.toBe(true);
  const queryItems = byUrlQuery.structuredContent?.items as Array<{
    products?: Array<{ standardizedName?: string; manufacturer?: string }>;
    receiptBarcodeObservations?: Array<{
      productUrl?: string;
      fieldName?: string;
    }>;
  }>;
  expect(queryItems.length).toBeGreaterThanOrEqual(1);
  expect(
    queryItems.some((item) =>
      item.products?.some((p) =>
        p.standardizedName === "KALLAX Shelf unit white 77x147 cm" &&
        p.manufacturer === "IKEA of Sweden"
      )
    ),
  ).toBe(true);
  expect(
    queryItems[0]?.receiptBarcodeObservations?.some((o) =>
      o.fieldName === "artikelnummer"
    ),
  ).toBe(true);

  // add_barcode_observations accepts article-number-only observation and custom open symbology/kind tokens.
  const retroRes = await call("add_barcode_observations", {
    ownerType: "receipt",
    ownerId: "rec-synced",
    observations: [
      {
        articleNumber: "802.758.87",
        fieldName: "artikelnummer",
        scope: "retailer:ikea",
        symbology: "custom_qr_v2",
        kind: "swedish_catalog_id",
        metadata: { label_lang: "sv" },
      },
    ],
    idempotencyKey: "retro-art-1",
  });
  expect(retroRes.isError).not.toBe(true);
  expect(retroRes.structuredContent?.observations).toMatchObject([
    {
      rawValue: "802.758.87",
      symbology: "custom_qr_v2",
      fieldName: "artikelnummer",
    },
  ]);
});
