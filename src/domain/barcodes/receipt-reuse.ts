import {
  type BarcodeAssociation,
  BarcodeAssociationSchema,
  type BarcodeObservation,
  BarcodeObservationSchema,
  BarcodeRawValueSchema,
  CURRENT_SCHEMA_VERSION,
  MAX_BARCODES_PER_RECORD,
  type Product,
  type ProductIdentifier,
  type ReceiptParent,
  type ReceiptPurchaseLine,
} from "../schema/index.ts";
import { buildProductIdentifier, merchantScope } from "./normalize.ts";

type Catalog = {
  productIdentifiers: readonly ProductIdentifier[];
  products: readonly Product[];
  barcodeAssociations: readonly BarcodeAssociation[];
  barcodeObservations: readonly BarcodeObservation[];
  receipts: readonly ReceiptParent[];
  purchaseLines: readonly ReceiptPurchaseLine[];
};

function text(value: string) {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function verified(product: Product, key: string) {
  const meta = product.fieldMeta[key];
  return meta && !meta.conflicts?.length &&
    (meta.manualOverride || meta.status === "verified");
}

function scopes(merchant: string) {
  const scope = merchantScope(merchant);
  const slug = scope.slice("merchant:".length);
  if (!slug || slug === "unknown" || slug.length >= 64) {
    return new Set<string>();
  }
  const result = new Set([scope, "retailer:" + slug]);
  // Only recognized chain formats. A branch-specific merchant ID stays local.
  if (/^(?:maxi-)?ica(?:-|$)/.test(slug) && !slug.split("-").includes("coop")) {
    result.add("retailer:ica");
  }
  if (
    /^(?:(?:stora|lilla)-)?coop(?:-|$)/.test(slug) &&
    !slug.split("-").includes("ica")
  ) result.add("retailer:coop");
  return result;
}

const label =
  /(?:^|\s)(?:art\.?\s*nr\.?|artikelnummer|varunummer|article number)(?:\s*[:#]\s*|\s+)([\w.-]+)(?=\s|$)/gi;

function exactDescription(
  description: string,
  product: Product,
  printed: boolean,
) {
  const size = product.package?.rawText ??
    (product.package?.unit && product.package.netContent
      ? product.package.netContent + " " + product.package.unit
      : undefined);
  if ((!printed || product.package) && !size) return false;
  if (size && !verified(product, "package")) return false;
  if (
    product.package?.packCount && product.package.packCount > 1 &&
    !product.package.rawText
  ) return false;
  if (product.variant && !verified(product, "variant")) return false;
  for (const key of ["name", "standardizedName"] as const) {
    const name = product[key];
    if (!name || !verified(product, key)) continue;
    for (const brand of new Set(["", product.brand])) {
      const full = [brand, name, product.variant, size].filter(Boolean).join(
        " ",
      );
      if (text(full) === description) return true;
    }
  }
  return false;
}

type Candidate = {
  identifier: ProductIdentifier;
  product: Product;
  source: "identifier" | "external_reference";
};

// A verified field on a union-merged array cannot vouch for later additions.
// Accept a singleton or explicit verification on the individual reference.
function candidates(catalog: Catalog, merchant: string) {
  const allowed = scopes(merchant);
  const products = new Map(catalog.products.map((p) => [p.id, p]));
  const known = new Map(catalog.productIdentifiers.map((i) => [i.id, i]));
  const byValue = new Map<string, Candidate | null>();
  function add(
    identifier: ProductIdentifier,
    product: Product | undefined,
    source: Candidate["source"],
    trusted: boolean,
  ) {
    const value = identifier.normalizedValue;
    if (!BarcodeRawValueSchema.safeParse(value).success) return;
    const prior = byValue.get(value);
    if (
      prior === null || !trusted || !product ||
      identifier.enrichment?.status === "ambiguous" ||
      (identifier.metadata?.verification_status !== undefined &&
        identifier.metadata.verification_status !== "verified") ||
      (prior &&
        (prior.product.id !== product.id ||
          prior.identifier.id !== identifier.id)) ||
      ["name", "standardizedName", "variant", "package", "externalReferences"]
        .some((key) => product.fieldMeta[key]?.conflicts?.length)
    ) {
      byValue.set(value, null);
    } else byValue.set(value, { identifier, product, source });
  }
  for (const identifier of catalog.productIdentifiers) {
    if (
      identifier.kind !== "article_number" || !allowed.has(identifier.scope)
    ) continue;
    const product = identifier.productId
      ? products.get(identifier.productId)
      : undefined;
    add(
      identifier,
      product,
      "identifier",
      !!product &&
        !!(verified(product, "name") || verified(product, "standardizedName")),
    );
  }
  for (const product of catalog.products) {
    for (const ref of product.externalReferences ?? []) {
      if (
        ref.kind !== "article_number" || !ref.scope || !allowed.has(ref.scope)
      ) continue;
      if (!BarcodeRawValueSchema.safeParse(ref.value).success) continue;
      const article = buildProductIdentifier({
        kind: "article_number",
        scope: ref.scope,
        rawValue: ref.value,
        fieldName: ref.fieldName,
      });
      const existing = known.get(article.id);
      if (existing?.productId === product.id) continue;
      add(
        { ...article, productId: product.id },
        product,
        "external_reference",
        !existing &&
          (ref.metadata?.verification_status !== undefined
            ? ref.metadata.verification_status === "verified"
            : product.externalReferences?.length === 1 &&
              !!verified(product, "externalReferences")),
      );
    }
  }
  return byValue;
}

// Build once per receipt. Entry hints and writes must agree without the
// read path allocating observations, IDs or timestamps.
export function receiptArticleMatcher(
  catalog: Catalog,
  merchant?: string,
  receiptId?: string,
) {
  if (!merchant) return;
  const articles = candidates(catalog, merchant);
  if (!articles.size) {
    return undefined;
  }
  const byId = new Map(
    [...articles.values()].flatMap((c) =>
      c ? [[c.identifier.id, c] as const] : []
    ),
  );
  // A previous verified package scan may establish the product, but
  // reuse only its unique scoped article. Never copy a GTIN as a new scan.
  const articleByProduct = new Map<string, string | null>();
  for (const { product, identifier } of byId.values()) {
    articleByProduct.set(
      product.id,
      articleByProduct.has(product.id) ? null : identifier.id,
    );
  }
  const articleForScan = new Map(
    catalog.productIdentifiers.filter((i) =>
      i.kind === "gtin" && i.scope === "global" && i.productId &&
      i.enrichment?.status !== "ambiguous"
    ).map((i) => [i.id, articleByProduct.get(i.productId!)]),
  );
  const receipts = new Set(
    catalog.receipts.filter((r) =>
      r.id !== receiptId && r.merchant && text(r.merchant) === text(merchant)
    ).map((r) => r.id),
  );
  const previous = new Map(
    catalog.purchaseLines.filter((l) => receipts.has(l.receiptId)).map(
      (l) => [l.id, l],
    ),
  );
  const pastObs = new Map(catalog.barcodeObservations.map((o) => [o.id, o]));
  const history = new Map<string, string | null>();
  for (const link of catalog.barcodeAssociations) {
    const line = previous.get(link.targetId);
    const obs = pastObs.get(link.observationId);
    if (
      !line || !obs || link.verificationStatus !== "verified" ||
      link.relationshipType !== "exact_item" ||
      obs.ownerType !== "receipt" || obs.ownerId !== line.receiptId ||
      link.receiptId !== line.receiptId ||
      (obs.associationReview && obs.associationReview.status !== "completed")
    ) continue;
    const key = text(line.description.replace(label, " "));
    const articleId = articleForScan.has(obs.identifierId)
      ? articleForScan.get(obs.identifierId) ?? null
      : obs.identifierId;
    history.set(
      key,
      history.has(key) && history.get(key) !== articleId ? null : articleId,
    );
  }

  function match(raw: string) {
    const matches = [...raw.matchAll(label)];
    if (matches.length > 1) return;
    const printed = matches[0]?.[1];
    const description = text(raw.replace(label, " "));
    const past = history.get(description);
    const candidate = printed
      ? articles.get(printed)
      : past
      ? byId.get(past)
      : undefined;
    if (
      !candidate ||
      !exactDescription(description, candidate.product, !!printed)
    ) return;

    return {
      ...candidate,
      evidence: printed ? "printed_article" : "verified_history",
    };
  }
  return { match, byId };
}

export function reuseReceiptArticles(
  catalog: Catalog,
  receipt: Pick<ReceiptParent, "id" | "merchant" | "projectId">,
  lines: readonly ReceiptPurchaseLine[],
  observations: readonly BarcodeObservation[],
  associations: readonly BarcodeAssociation[],
  now: string,
  nextId: (kind: "barcode-observation" | "barcode-association") => string,
) {
  const identifiers = new Map<string, ProductIdentifier>();
  const added: BarcodeObservation[] = [];
  const links: BarcodeAssociation[] = [];
  const matcher = lines.length
    ? receiptArticleMatcher(catalog, receipt.merchant, receipt.id)
    : undefined;
  if (matcher) {
    const linked = new Set(associations.map((a) => a.targetId));
    const linesById = new Map(lines.map((l) => [l.id, l]));
    // Explicit, indexed MCP article inputs already have an observation and
    // link. Supply only a missing identifier backed by a verified reference.
    for (const assoc of associations) {
      const line = linesById.get(assoc.targetId);
      const obs = observations.find((o) => o.id === assoc.observationId);
      if (
        !line || !obs || obs.captureOrigin !== "mcp" ||
        obs.symbology !== "article_number"
      ) continue;
      const match = matcher.byId.get(obs.identifierId);
      if (
        match?.source === "external_reference" &&
        exactDescription(text(line.description), match.product, true)
      ) identifiers.set(match.identifier.id, match.identifier);
    }
    const explicit = new Set(
      observations.filter((o) => o.captureOrigin !== "catalog_reuse").map((o) =>
        o.identifierId
      ),
    );
    for (const line of lines) {
      if (
        added.length + observations.length >= MAX_BARCODES_PER_RECORD ||
        links.length + associations.length >= 400
      ) break;
      if (linked.has(line.id)) continue;
      const candidate = matcher.match(line.description);
      if (!candidate || explicit.has(candidate.identifier.id)) continue;
      const { identifier, product, source } = candidate;
      identifiers.set(identifier.id, identifier);
      let observation = added.find((o) => o.identifierId === identifier.id) ??
        observations.find((o) =>
          o.captureOrigin === "catalog_reuse" &&
          o.identifierId === identifier.id && !o.associationReview &&
          o.metadata?.product_id === product.id
        );
      if (!observation) {
        observation = BarcodeObservationSchema.parse({
          schemaVersion: CURRENT_SCHEMA_VERSION,
          type: "barcode-observation",
          id: nextId("barcode-observation"),
          projectId: receipt.projectId,
          ownerType: "receipt",
          ownerId: receipt.id,
          identifierId: identifier.id,
          rawValue: identifier.normalizedValue,
          symbology: "article_number",
          captureOrigin: "catalog_reuse",
          capturedAt: now,
          metadata: { scope: identifier.scope, product_id: product.id, source },
        });
        added.push(observation);
      }
      links.push(BarcodeAssociationSchema.parse({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "barcode-association",
        id: nextId("barcode-association"),
        projectId: receipt.projectId,
        receiptId: receipt.id,
        observationId: observation.id,
        targetId: line.id,
        targetType: "receipt-purchase-line",
        relationshipType: "exact_item",
        verificationStatus: "inferred",
        origin: "import",
        createdAt: now,
        updatedAt: now,
        metadata: {
          evidence: candidate.evidence,
        },
      }));
    }
  }
  return {
    identifiers: [...identifiers.values()],
    observations: added,
    associations: links,
  };
}
