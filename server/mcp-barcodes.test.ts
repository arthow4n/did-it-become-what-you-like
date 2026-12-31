import { full, oauthClient } from "./mcp-oauth-fixture.ts";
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

async function setupClient(snapshot: McpSnapshot, mode = "key") {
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

  const oauth = oauthClient((path, init) =>
    handleRequest(
      new Request(env.SERVER_ORIGIN + path, init),
      env,
      store,
      fetcher,
      mcpStore,
    )
  );
  const bearer = mode === "key"
    ? apiKey
    : (await oauth.grant(apiKey, mode === "full" ? full : undefined))
      .access_token;

  async function call(name: string, args: Record<string, unknown> = {}) {
    const res = await handleRequest(
      new Request(`${env.SERVER_ORIGIN}/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${bearer}`,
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

test.each(["key", "full", "omitted"])(
  "end-to-end barcode capture, associations, enrichment, retry, overrides, cross-project reuse, and totals safety (%s)",
  exerciseBarcodeWorkflow,
);

async function exerciseBarcodeWorkflow(mode: string) {
  const snapshot = makeMultiProjectSnapshot();
  const { call } = await setupClient(snapshot, mode);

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
  const createdEntry = recCreated.structuredContent?.entry as
    | { recordId: string }
    | undefined;
  expect(createdEntry?.recordId).toBeTruthy();
  const travelReceiptId = createdEntry!.recordId;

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
  const afterRemoveItems =
    (afterRemove.structuredContent?.items ?? []) as Array<{
      observation: { id: string };
    }>;
  const remainingUnassigned = afterRemoveItems.map((i) => i.observation.id);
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
  const resumedItems =
    (resumedCandidates.structuredContent?.items ?? []) as Array<{
      identifier: { id: string };
      evaluation: { missingFields: string[]; satisfiedFields: string[] };
    }>;
  const oatlyCandidate = resumedItems.find(
    (i) => i.identifier.id === oatlyIdent.id,
  )!;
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
  const afterFailureItems =
    (afterFailure.structuredContent?.items ?? []) as Array<{
      identifier: { id: string };
    }>;
  const afterFailureIds = afterFailureItems.map((i) => i.identifier.id);
  expect(afterFailureIds).not.toContain(coffeeIdent.id);
  expect(afterFailureIds).not.toContain(oatlyIdent.id);
  expect(afterFailureIds).toEqual([promoIdent.id]);

  // Scenario 14: Requesting a newly desired attribute rediscovers completed oatly.
  const newAttrPass = await call("discover_enrichment_candidates", {
    requestedFields: ["name", "attributes.ingredients"],
  });
  const newAttrItems = (newAttrPass.structuredContent?.items ?? []) as Array<{
    identifier: { id: string };
  }>;
  const newAttrIds = newAttrItems.map((i) => i.identifier.id);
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
}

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

test.each(["key", "full", "omitted"])(
  "calibrates and corrects observations, identifiers, enrichment state, and duplicate products via MCP (%s)",
  exerciseCalibration,
);

async function exerciseCalibration(mode: string) {
  const { call } = await setupClient(makeMultiProjectSnapshot(), mode);

  // Capture a receipt with a typo barcode, a duplicate observation, and an association.
  const addRec = await call("add_receipt", {
    projectId: "proj-sweden",
    date: "2026-12-24",
    merchant: "ICA Maxi",
    currency: "SEK",
    purchaseLines: [{ description: "Havredryck", lineTotal: "-32" }],
    barcodeObservations: [
      {
        rawValue: "7394376616509",
        symbology: "ean_13",
        purchaseLineIndexes: [0],
      },
      {
        rawValue: "9999999999999",
        symbology: "ean_13",
        purchaseLineIndexes: [0],
      },
    ],
    idempotencyKey: "cal-rec-1",
  });
  expect(addRec.isError).not.toBe(true);
  const receiptId = (addRec.structuredContent!.entry as { recordId: string })
    .recordId;
  const obsList = await call("query_barcode_observations", { receiptId });
  const obsItems = obsList.structuredContent!.items as Array<{
    observation: { id: string; rawValue: string; identifierId: string };
  }>;
  const typoObs =
    obsItems.find((i) => i.observation.rawValue === "7394376616509")!
      .observation;
  const dupObs =
    obsItems.find((i) => i.observation.rawValue === "9999999999999")!
      .observation;

  // Fix typo barcode + attach fieldName & productUrl, and remove duplicate observation (cascading its association).
  const fixObs = await call("update_barcode_observations", {
    updates: [
      {
        observationId: typoObs.id,
        rawValue: "7394376616501",
        symbology: "ean_13",
        productUrl: "https://www.oatly.com/sv-se/products/havredryck",
        fieldName: "ean",
        articleNumber: "OAT-100",
        clearAssociationReview: true,
      },
    ],
    removals: [dupObs.id],
    idempotencyKey: "cal-fix-obs-1",
  });
  expect(fixObs.isError).not.toBe(true);
  expect(fixObs.structuredContent?.cascadedAssociationCount).toBe(1);

  const afterFixCtx = await call("get_receipt_association_context", {
    receiptId,
  });
  const remainingObs = afterFixCtx.structuredContent!.observations as Array<{
    observation: {
      id: string;
      rawValue: string;
      identifierId: string;
      productUrl?: string;
      fieldName?: string;
    };
    identifier: {
      id: string;
      kind: string;
      scope: string;
    };
  }>;
  expect(remainingObs).toHaveLength(1);
  expect(remainingObs[0]!.observation).toMatchObject({
    id: typoObs.id,
    rawValue: "7394376616501",
    productUrl: "https://www.oatly.com/sv-se/products/havredryck",
    fieldName: "ean",
  });
  // Corrected EAN-13 checksum reclassifies from opaque to global GTIN automatically.
  expect(remainingObs[0]!.identifier).toMatchObject({
    kind: "gtin",
    scope: "global",
  });
  const fixedIdentId = remainingObs[0]!.observation.identifierId;

  // Seed two duplicate products (one with a manualOverride field and a separate retailer identifier).
  const prodRes1 = await call("upsert_product_metadata", {
    items: [
      {
        identifierIds: [fixedIdentId],
        name: "Oatly Barista Manual",
        brand: "Wrong Brand",
        attributes: { wrong_attr: "oops", keep_attr: "ok" },
        fieldStatus: {
          name: { status: "verified", manualOverride: true },
          brand: { status: "inferred" },
        },
        productUrl: "https://www.wrong.example/item",
      },
    ],
    idempotencyKey: "cal-prod-1",
  });
  const prod1Id = (prodRes1.structuredContent!.items as Array<{
    productId: string;
  }>)[0]!.productId;

  const prodRes2 = await call("upsert_product_metadata", {
    items: [
      {
        identifiers: [{ articleNumber: "OAT-BAR-1L", scope: "retailer:coop" }],
        productId: "prod-duplicate-manual",
        manufacturer: "Oatly AB",
        defaultStatus: "verified",
      },
    ],
    idempotencyKey: "cal-prod-2",
  });
  expect(prodRes2.isError).not.toBe(true);
  const coopIdentId = (prodRes2.structuredContent!.items as Array<{
    linkedIdentifierIds: string[];
  }>)[0]!.linkedIdentifierIds[0]!;

  // Mark fixedIdent as not_found with a far-future retryAfter so it's hidden from discovery.
  await call("record_enrichment_attempt", {
    items: [
      {
        identifierId: fixedIdentId,
        status: "not_found",
        retryAfter: "2099-01-01T00:00:00.000Z",
      },
    ],
    idempotencyKey: "cal-attempt-1",
  });

  // Calibrate without overrideManual: manualOverride 'name' is skipped while 'brand', 'wrong_attr', and wrong URL are cleared.
  const cal1 = await call("calibrate_product_catalog", {
    identifierUpdates: [
      { identifierId: fixedIdentId, resetEnrichment: true },
    ],
    mergeProducts: [
      { sourceProductId: "prod-duplicate-manual", targetProductId: prod1Id },
    ],
    productCalibrations: [
      {
        productId: prod1Id,
        clearFields: ["name", "brand"],
        removeAttributes: ["wrong_attr"],
        removeExternalReferences: [
          { kind: "product_url", value: "https://wrong.example/item" },
        ],
      },
    ],
    idempotencyKey: "cal-cat-1",
  });
  expect(cal1.isError).not.toBe(true);
  expect(cal1.structuredContent?.productCalibrations).toMatchObject([
    {
      productId: prod1Id,
      clearedFields: ["brand"],
      skippedManualOverrides: ["name"],
      removedAttributes: ["wrong_attr"],
    },
  ]);

  // Verify fixedIdent is rediscovered after resetEnrichment=true.
  const rediscovered = await call("discover_enrichment_candidates", {
    requestedFields: ["brand"],
  });
  const rediscoveredIds = (rediscovered.structuredContent!.items as Array<{
    identifier: { id: string };
  }>).map((i) => i.identifier.id);
  expect(rediscoveredIds).toContain(fixedIdentId);

  // Verify merged product retained manufacturer from duplicate & manualOverride name, cleared brand/wrong_attr/URL.
  const prodAfter = await call("get_product_metadata", { productId: prod1Id });
  expect(prodAfter.structuredContent?.product).toMatchObject({
    id: prod1Id,
    name: "Oatly Barista Manual",
    manufacturer: "Oatly AB",
    attributes: { keep_attr: "ok" },
  });
  expect(
    (prodAfter.structuredContent!.product as Record<string, unknown>).brand,
  ).toBeUndefined();

  // Deleting while repointed coopIdentId is still linked is rejected.
  const calBlocked = await call("calibrate_product_catalog", {
    identifierUpdates: [{ identifierId: fixedIdentId, productId: null }],
    deleteProductIds: [prod1Id],
    idempotencyKey: "cal-cat-blocked",
  });
  expect(calBlocked.isError).toBe(true);

  // Explicit overrideManual: true clears the manualOverride field; unlinking both identifiers & deleting orphan product works.
  const cal2 = await call("calibrate_product_catalog", {
    identifierUpdates: [
      { identifierId: fixedIdentId, productId: null },
      { identifierId: coopIdentId, productId: null },
    ],
    productCalibrations: [
      { productId: prod1Id, clearFields: ["name"], overrideManual: true },
    ],
    deleteProductIds: [prod1Id],
    idempotencyKey: "cal-cat-2",
  });
  expect(cal2.isError).not.toBe(true);
  expect(cal2.structuredContent?.deletedProductIds).toEqual([prod1Id]);

  const prodGone = await call("get_product_metadata", { productId: prod1Id });
  expect(prodGone.structuredContent?.found).toBe(false);

  // Verify list_pending_entries accepts the new opTypes filter.
  const pendingCal = await call("list_pending_entries", {
    opTypes: ["mutate_barcode_observations", "calibrate_product_catalog"],
  });
  expect(pendingCal.isError).not.toBe(true);
  expect(pendingCal.structuredContent?.count).toBe(3);
}

test("add_receipt reuses pending verified scoped articles only on matching purchase lines", async () => {
  const { call } = await setupClient(makeMultiProjectSnapshot());
  const scope = "retailer:coop";
  const saved = await call("upsert_product_metadata", {
    items: [{
      identifiers: [{ articleNumber: "00071", scope }],
      name: "Testmilk",
      variant: "Plain",
      package: { rawText: "1 L" },
      defaultStatus: "verified",
      defaultSources: [{
        reference: "Synthetic fixture",
        retrievedAt: "2026-12-01T00:00:00.000Z",
      }],
    }],
  });
  expect(saved.isError).not.toBe(true);
  const projectId = "proj-sweden";
  const args = {
    projectId,
    date: "2026-12-22",
    merchant: "Coop Test",
    purchaseLines: [
      { description: "Testmilk Plain 1 L Art.nr 00071", lineTotal: "-16.9" },
      { description: "Testmilk Plain 2 L Art.nr 00071", lineTotal: "-29" },
      { description: "Testmilk Plain", lineTotal: "-12" },
    ],
    idempotencyKey: "article-reuse",
  };
  const hint = await call("get_entry_context", {
    projectId,
    receipt: {
      merchant: args.merchant,
      labels: args.purchaseLines.map((l) => l.description),
    },
  });
  const preview = hint.structuredContent?.receipt as {
    lines: { catalogMatch?: unknown }[];
  };
  expect(preview.lines.map((l) => l.catalogMatch)).toEqual([
    expect.objectContaining({
      scope,
      articleNumber: "00071",
      evidence: "printed_article",
    }),
    undefined,
    undefined,
  ]);
  const created = await call("add_receipt", args);
  expect(created.isError).not.toBe(true);
  expect((await call("add_receipt", args)).structuredContent?.deduplicated)
    .toBe(true);
  const query = await call("query_expenses", {
    projectId,
    barcode: "00071",
    includeBarcodes: true,
    includeProductMetadata: true,
  });
  expect(query.structuredContent?.items).toMatchObject([{
    description: args.purchaseLines[0].description,
    amount: "-16.9",
    barcodeObservations: [{
      rawValue: "00071",
      captureOrigin: "catalog_reuse",
      metadata: { scope },
    }],
    associations: [{ verificationStatus: "inferred" }],
    products: [{
      name: "Testmilk",
      variant: "Plain",
      package: { rawText: "1 L" },
    }],
  }]);
});

test("an explicit article keeps its observation and a prior line assignment wins over reuse", async () => {
  const snapshot = makeMultiProjectSnapshot();
  const now = "2026-12-01T00:00:00.000Z";
  const meta = { status: "verified" as const, updatedAt: now, sources: [] };
  const scope = "retailer:ica";
  snapshot.products.push({
    id: "synthetic-frozen",
    type: "product",
    schemaVersion: CURRENT_SCHEMA_VERSION,
    name: "Frozen test",
    fieldMeta: { name: meta, externalReferences: meta },
    externalReferences: [{ kind: "article_number", value: "03-001", scope }],
    createdAt: now,
    updatedAt: now,
  });
  const { call } = await setupClient(snapshot);
  const projectId = "proj-sweden";
  const result = await call("add_receipt", {
    projectId,
    merchant: "ICA Test",
    date: "2026-12-12",
    purchaseLines: [{ description: "Frozen test", lineTotal: "-5" }, {
      description: "Frozen test art.nr 03-001",
      lineTotal: "-7",
      barcodes: ["MANUAL-TEST"],
    }],
    barcodeObservations: [{
      articleNumber: "03-001",
      scope,
      purchaseLineIndexes: [0],
      metadata: { fixture: true },
    }],
  });
  expect(result.isError).not.toBe(true);
  const query = await call("query_expenses", {
    projectId,
    barcode: "03-001",
    includeBarcodes: true,
    includeProductMetadata: true,
  });
  const rows = query.structuredContent?.items as {
    description: string;
    receiptBarcodeObservations: unknown[];
    barcodeObservations: unknown[];
  }[];
  expect(rows).toHaveLength(2);
  expect(rows[0].receiptBarcodeObservations).toHaveLength(2);
  expect(rows.find((r) => r.description === "Frozen test")).toMatchObject({
    products: [{ id: "synthetic-frozen" }],
    barcodeObservations: [{
      rawValue: "03-001",
      captureOrigin: "mcp",
      metadata: { fixture: true },
    }],
  });
  expect(
    rows.find((r) => r.description.includes("art.nr"))?.barcodeObservations,
  ).toMatchObject([{ rawValue: "MANUAL-TEST" }]);
});
