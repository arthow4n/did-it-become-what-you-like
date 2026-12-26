import { describe, expect, it } from "vitest";
import {
  buildProductIdentifier,
  classifyAndNormalizeBarcode,
  computeObservationEvidenceHash,
  discoverEnrichmentCandidates,
  evaluateIdentifierEnrichment,
  evaluateObservationAssociation,
  mergeIdentifierEnrichment,
  mergeProductMetadata,
  queryBarcodeObservations,
} from "./index.ts";
import {
  type BarcodeAssociation,
  type BarcodeObservation,
  CURRENT_SCHEMA_VERSION,
  type Product,
  type ProductIdentifier,
  type ReceiptParent,
  type ReceiptPurchaseLine,
} from "../schema/index.ts";

const NOW = "2026-12-20T12:00:00.000Z";
const LATER = "2026-12-25T12:00:00.000Z";
const MUCH_LATER = "2027-01-10T12:00:00.000Z";

function receiptFixture(overrides: Partial<ReceiptParent> = {}): ReceiptParent {
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    type: "receipt",
    id: "receipt-1",
    projectId: "proj-1",
    date: "2026-12-10",
    merchant: "ICA Maxi",
    currency: "SEK",
    printedTotal: "-100",
    ...overrides,
  };
}

function lineFixture(
  id: string,
  description: string,
  lineTotal: string,
  receiptId = "receipt-1",
): ReceiptPurchaseLine {
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    type: "receipt-purchase-line",
    id,
    receiptId,
    projectId: "proj-1",
    categoryId: "category-uncategorized",
    description,
    lineTotal,
  };
}

function obsFixture(
  id: string,
  identifierId: string,
  rawValue: string,
  overrides: Partial<BarcodeObservation> = {},
): BarcodeObservation {
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    type: "barcode-observation",
    id,
    projectId: "proj-1",
    ownerType: "receipt",
    ownerId: "receipt-1",
    rawValue,
    symbology: "ean_13",
    identifierId,
    captureOrigin: "camera",
    capturedAt: NOW,
    ...overrides,
  };
}

function assocFixture(
  id: string,
  observationId: string,
  targetId: string,
  receiptId = "receipt-1",
): BarcodeAssociation {
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    type: "barcode-association",
    id,
    projectId: "proj-1",
    receiptId,
    observationId,
    targetType: "receipt-purchase-line",
    targetId,
    relationshipType: "exact_item",
    origin: "mcp",
    verificationStatus: "inferred",
    createdAt: NOW,
    updatedAt: NOW,
  };
}

describe("barcode normalization and identifier scoping", () => {
  it("preserves leading zeroes and unifies equivalent GTIN representations (Scenario 9)", () => {
    const upca = classifyAndNormalizeBarcode({
      rawValue: "036000291452",
      symbology: "upc_a",
    });
    const ean13 = classifyAndNormalizeBarcode({
      rawValue: "0036000291452",
      symbology: "ean_13",
    });
    const gtin14 = classifyAndNormalizeBarcode({
      rawValue: "00036000291452",
      symbology: "gtin_14",
    });

    expect(upca.kind).toBe("gtin");
    expect(upca.scope).toBe("global");
    expect(upca.normalizedValue).toBe("00036000291452");
    expect(upca.id).toBe(ean13.id);
    expect(upca.id).toBe(gtin14.id);

    // Offline devices scanning UPC-A vs EAN-13 produce byte-identical identifiers.
    expect(
      buildProductIdentifier({ rawValue: "036000291452", symbology: "upc_a" }),
    ).toEqual(
      buildProductIdentifier({
        rawValue: "0036000291452",
        symbology: "ean_13",
      }),
    );

    // UPC-E expands unambiguously to matching UPC-A/GTIN-14.
    const upce = classifyAndNormalizeBarcode({
      rawValue: "04252614",
      symbology: "upc_e",
    });
    const upceExpanded = classifyAndNormalizeBarcode({
      rawValue: "042100005264",
      symbology: "upc_a",
    });
    expect(upce.kind).toBe("gtin");
    expect(upce.normalizedValue).toBe("00042100005264");
    expect(upce.id).toBe(upceExpanded.id);
    // GTIN-14 with non-zero packaging indicator stays distinct from consumer unit GTIN.
    const caseGtin14 = classifyAndNormalizeBarcode({
      rawValue: "10036000291459",
      symbology: "gtin_14",
    });
    expect(caseGtin14.kind).toBe("gtin");
    expect(caseGtin14.id).not.toBe(gtin14.id);
  });

  it("keeps restricted-circulation and identical retailer-specific codes separated by scope (Scenario 10)", () => {
    const ica = classifyAndNormalizeBarcode({
      rawValue: "2001234567893",
      symbology: "ean_13",
      merchant: "ICA Maxi",
    });
    const coop = classifyAndNormalizeBarcode({
      rawValue: "2001234567893",
      symbology: "ean_13",
      merchant: "Coop",
    });
    const unscoped = classifyAndNormalizeBarcode({
      rawValue: "2001234567893",
      symbology: "ean_13",
    });

    expect(ica.kind).toBe("restricted_circulation");
    expect(coop.kind).toBe("restricted_circulation");
    expect(ica.scope).toBe("merchant:ica-maxi");
    expect(coop.scope).toBe("merchant:coop");
    expect(unscoped.scope).toBe("unscoped");
    expect(ica.id).not.toBe(coop.id);
    expect(ica.id).not.toBe(unscoped.id);

    const skuA = classifyAndNormalizeBarcode({
      rawValue: "00421",
      symbology: "code_128",
      kind: "retailer_specific",
      scope: "retailer:store-a",
    });
    const skuB = classifyAndNormalizeBarcode({
      rawValue: "00421",
      symbology: "code_128",
      kind: "retailer_specific",
      scope: "retailer:store-b",
    });
    expect(skuA.id).not.toBe(skuB.id);
    expect(skuA.normalizedValue).toBe("00421");
  });

  it("preserves GS1-complex and opaque/QR values without destructive parsing (Scenario 11)", () => {
    const gs1 = classifyAndNormalizeBarcode({
      rawValue: "(01)04006381333931(17)270101(10)LOT42",
      symbology: "gs1_databar",
    });
    expect(gs1.kind).toBe("gs1_complex");
    expect(gs1.normalizedValue).toBe("(01)04006381333931(17)270101(10)LOT42");

    const qr = classifyAndNormalizeBarcode({
      rawValue: "https://shop.example/p/00123",
      symbology: "qr_code",
    });
    expect(qr.kind).toBe("opaque");
    expect(qr.normalizedValue).toBe("https://shop.example/p/00123");

    const badChecksum = classifyAndNormalizeBarcode({
      rawValue: "036000291459",
      symbology: "upc_a",
    });
    expect(badChecksum.kind).toBe("opaque");
    expect(badChecksum.normalizedValue).toBe("036000291459");
  });
});

describe("incremental enrichment, retry eligibility, and manual overrides", () => {
  it("discovers only missing requested fields after partial enrichment (Scenario 12)", () => {
    const ident = buildProductIdentifier({
      rawValue: "0036000291452",
      symbology: "ean_13",
    });
    const merged = mergeProductMetadata(
      undefined,
      "prod-kleenex",
      {
        name: "Facial Tissues",
        brand: "Kleenex",
        defaultStatus: "documented",
        defaultSources: [{
          url: "https://example.test/kleenex",
          retrievedAt: NOW,
        }],
      },
      NOW,
    );
    const partialIdent: ProductIdentifier = {
      ...ident,
      productId: merged.product.id,
      enrichment: mergeIdentifierEnrichment(
        ident.enrichment,
        {
          status: "partial",
          researchedFields: ["name", "brand"],
        },
        NOW,
      ),
    };

    const evalResult = evaluateIdentifierEnrichment(
      partialIdent,
      merged.product,
      ["name", "brand", "package"],
      NOW,
    );
    expect(evalResult.missingFields).toEqual(["package"]);
    expect(evalResult.satisfiedFields).toEqual(["name", "brand"]);
    expect(evalResult.needsWork).toBe(true);
  });

  it("persists unsuccessful attempts, respects retryAfter, and reconsiders on new evidence (Scenario 13)", () => {
    const ident = buildProductIdentifier({
      rawValue: "7310865004703",
      symbology: "ean_13",
    });
    const failed: ProductIdentifier = {
      ...ident,
      enrichment: mergeIdentifierEnrichment(
        undefined,
        {
          status: "not_found",
          retryAfter: MUCH_LATER,
          researchedFields: ["name", "brand", "package"],
          evidenceFingerprint: "fp-old",
          lastOutcomeNote: "Not listed in GS1 or retailer catalog.",
        },
        NOW,
      ),
    };

    const suppressed = evaluateIdentifierEnrichment(
      failed,
      undefined,
      ["name", "brand", "package"],
      LATER,
      "fp-old",
    );
    expect(suppressed.needsWork).toBe(false);
    expect(suppressed.retryEligible).toBe(false);

    const afterRetryWindow = evaluateIdentifierEnrichment(
      failed,
      undefined,
      ["name", "brand", "package"],
      MUCH_LATER,
      "fp-old",
    );
    expect(afterRetryWindow.needsWork).toBe(true);
    expect(afterRetryWindow.retryEligible).toBe(true);

    const newEvidence = evaluateIdentifierEnrichment(
      failed,
      undefined,
      ["name", "brand", "package"],
      LATER,
      "fp-new-merchant-line",
    );
    expect(newEvidence.needsWork).toBe(true);
    expect(newEvidence.retryEligible).toBe(true);
    expect(newEvidence.retryReason).toBe("new_evidence");
  });

  it("rediscovers a previously completed identifier when a new attribute is requested (Scenario 14)", () => {
    const ident = buildProductIdentifier({
      rawValue: "4006381333931",
      symbology: "ean_13",
    });
    const merged = mergeProductMetadata(
      undefined,
      "prod-pen",
      {
        name: "Highlighter",
        brand: "Stabilo",
        variant: "Yellow",
        productType: "Stationery",
        package: { rawText: "1 st", netContent: "1", unit: "pcs" },
        defaultStatus: "verified",
        defaultSources: [{
          reference: "Manual inspection",
          retrievedAt: NOW,
        }],
      },
      NOW,
    );
    const completedIdent: ProductIdentifier = {
      ...ident,
      productId: merged.product.id,
      enrichment: mergeIdentifierEnrichment(
        undefined,
        {
          status: "completed",
          researchedFields: [
            "name",
            "brand",
            "variant",
            "productType",
            "package",
          ],
        },
        NOW,
      ),
    };

    const dataset = {
      expenses: [],
      receipts: [receiptFixture()],
      receiptPurchaseLines: [lineFixture("line-1", "Stabilo", "-25")],
      receiptAdjustments: [],
      barcodeObservations: [
        obsFixture("bobs-1", completedIdent.id, "4006381333931"),
      ],
      barcodeAssociations: [],
      productIdentifiers: [completedIdent],
      products: [merged.product],
    };

    const defaultPass = discoverEnrichmentCandidates(dataset, {
      requestedFields: ["name", "brand", "package"],
      nowIso: LATER,
    });
    expect(defaultPass.items).toHaveLength(0);

    const ingredientsPass = discoverEnrichmentCandidates(dataset, {
      requestedFields: ["name", "attributes.ingredients"],
      nowIso: LATER,
    });
    expect(ingredientsPass.items).toHaveLength(1);
    expect(ingredientsPass.items[0]?.evaluation.missingFields).toEqual([
      "attributes.ingredients",
    ]);
  });

  it("never lets weaker AI updates overwrite manual overrides or stronger evidence and records conflicts (Scenario 17)", () => {
    const manual = mergeProductMetadata(
      undefined,
      "prod-oat",
      {
        name: "Oat Drink Barista",
        brand: "Oatly",
        attributes: { ingredients: "Water, oats 10%, rapeseed oil" },
        defaultStatus: "verified",
        defaultManualOverride: true,
        defaultSources: [{ reference: "Label photo", retrievedAt: NOW }],
      },
      NOW,
    );

    const weaker = mergeProductMetadata(
      manual.product,
      manual.product.id,
      {
        name: "Generic Oat Milk",
        brand: "Other Brand",
        variant: "1L Tetra Pak",
        defaultStatus: "inferred",
        defaultSources: [{
          url: "https://example.test/listing",
          retrievedAt: LATER,
        }],
      },
      LATER,
    );

    expect(weaker.product.name).toBe("Oat Drink Barista");
    expect(weaker.product.brand).toBe("Oatly");
    // Unrelated new field is still added.
    expect(weaker.product.variant).toBe("1L Tetra Pak");
    // Existing specialized attribute is preserved untouched.
    expect(weaker.product.attributes?.ingredients).toBe(
      "Water, oats 10%, rapeseed oil",
    );
    expect(weaker.preservedFields).toEqual(
      expect.arrayContaining(["name", "brand"]),
    );
    expect(weaker.recordedConflicts).toEqual(
      expect.arrayContaining(["name", "brand"]),
    );
    expect(weaker.product.fieldMeta?.name?.conflicts).toHaveLength(1);
    expect(weaker.product.fieldMeta?.name?.manualOverride).toBe(true);
  });
});

describe("many-to-many associations and independent review backlog", () => {
  it("supports 1-to-many, many-to-1, and removal while keeping observations (Scenarios 4, 5, 6)", () => {
    const receipt = receiptFixture();
    const lines = [
      lineFixture("line-1", "Multipack A", "-20"),
      lineFixture("line-2", "Multipack B", "-20"),
      lineFixture("line-3", "Combo", "-40"),
    ];
    const obsA = obsFixture("bobs-a", "pid-a", "7310865004703");
    const obsB = obsFixture("bobs-b", "pid-b", "7310865004710");
    const obsUnassigned = obsFixture("bobs-u", "pid-u", "7310865004727");
    const associations = [
      // One observation -> multiple lines
      assocFixture("bass-1", obsA.id, "line-1"),
      assocFixture("bass-2", obsA.id, "line-2"),
      // Multiple observations -> one line
      assocFixture("bass-3", obsA.id, "line-3"),
      assocFixture("bass-4", obsB.id, "line-3"),
    ];
    const dataset = {
      expenses: [],
      receipts: [receipt],
      receiptPurchaseLines: lines,
      receiptAdjustments: [],
      barcodeObservations: [obsA, obsB, obsUnassigned],
      barcodeAssociations: associations,
      productIdentifiers: [],
      products: [],
    };

    const needsWork = queryBarcodeObservations(dataset, {
      needsAssociationWork: true,
    });
    expect(needsWork.items.map((item) => item.observation.id)).toEqual([
      obsUnassigned.id,
    ]);

    // Removing all associations for obsB retains the observation and surfaces it for review.
    const afterRemoval = queryBarcodeObservations(
      {
        ...dataset,
        barcodeAssociations: associations.filter((a) =>
          a.observationId !== obsB.id
        ),
      },
      { needsAssociationWork: true },
    );
    expect(afterRemoval.items.map((item) => item.observation.id).sort())
      .toEqual(
        [obsB.id, obsUnassigned.id].sort(),
      );
  });

  it("suppresses reviewed no_matching_line observations until evidence changes (Scenario 7)", () => {
    const receipt = receiptFixture();
    const lines = [lineFixture("line-1", "Mystery Fee", "-10")];
    const baseHash = computeObservationEvidenceHash({
      receipt,
      purchaseLines: lines,
      adjustments: [],
      product: undefined,
    });
    const reviewedObs = obsFixture("bobs-none", "pid-x", "4006381333931", {
      associationReview: {
        status: "no_matching_line",
        reviewedAt: NOW,
        reviewedBy: "mcp",
        reason: "No corresponding line item printed on receipt.",
        evidenceHash: baseHash,
      },
    });

    const unchanged = evaluateObservationAssociation({
      observation: reviewedObs,
      associations: [],
      receipt,
      purchaseLines: lines,
      adjustments: [],
    });
    expect(unchanged.needsWork).toBe(false);
    expect(unchanged.needsReconsideration).toBe(false);

    const product: Product = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      type: "product",
      id: "prod-resolved",
      name: "Deposit Bag",
      fieldMeta: {},
      createdAt: LATER,
      updatedAt: LATER,
    };
    const reconsidered = evaluateObservationAssociation({
      observation: reviewedObs,
      associations: [],
      receipt,
      purchaseLines: lines,
      adjustments: [],
      product,
    });
    expect(reconsidered.needsWork).toBe(true);
    expect(reconsidered.needsReconsideration).toBe(true);
  });
});
