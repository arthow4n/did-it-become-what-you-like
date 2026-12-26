import {
  type BarcodeScope,
  BarcodeScopeSchema,
  type BarcodeSymbology,
  type GtinSubtype,
  type ProductIdentifier,
  type ProductIdentifierKind,
  ProductIdentifierSchema,
} from "../schema/barcodes.ts";
import {
  CURRENT_SCHEMA_VERSION,
  StableIdSchema,
} from "../schema/primitives.ts";
import { stableHashHex } from "./hash.ts";

export function slugifyScopeSegment(raw: string): string {
  const normalized = raw
    .trim()
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return normalized.slice(0, 64) || "unknown";
}

export function merchantScope(merchant: string | undefined): BarcodeScope {
  if (!merchant || !merchant.trim()) return "unscoped";
  return `merchant:${slugifyScopeSegment(merchant)}`;
}

export function normalizeScope(
  explicitScope: string | undefined,
  merchant?: string,
): BarcodeScope {
  if (explicitScope && explicitScope.trim()) {
    const cleaned = explicitScope.trim().toLowerCase();
    const parsed = BarcodeScopeSchema.safeParse(cleaned);
    if (parsed.success) return parsed.data;
    return `retailer:${slugifyScopeSegment(cleaned)}`;
  }
  return merchantScope(merchant);
}

/** Expand a checksum-style 8-digit UPC-E barcode into 12-digit UPC-A. */
export function expandUpce(code: string): string | null {
  const match = /^([01])(\d)(\d)(\d)(\d)(\d)(\d)(\d)$/.exec(code);
  if (!match) return null;
  const [, system, p1, p2, p3, p4, p5, tail, check] = match;
  if (tail === "0" || tail === "1" || tail === "2") {
    return `${system}${p1}${p2}${tail}0000${p3}${p4}${p5}${check}`;
  }
  if (tail === "3") return `${system}${p1}${p2}${p3}00000${p4}${p5}${check}`;
  if (tail === "4") return `${system}${p1}${p2}${p3}${p4}00000${p5}${check}`;
  return `${system}${p1}${p2}${p3}${p4}${p5}0000${tail}${check}`;
}

/** Validate a GS1 Mod-10 checksum for 8-, 12-, 13-, or 14-digit strings. */
export function isValidGtinChecksum(digits: string): boolean {
  if (!/^(?:\d{8}|\d{12}|\d{13}|\d{14})$/.test(digits)) return false;
  const checkDigit = Number(digits.at(-1));
  let sum = 0;
  for (let i = digits.length - 2; i >= 0; i -= 1) {
    sum += Number(digits[i]) * ((digits.length - i) % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10 === checkDigit;
}

const GS1_COMPLEX_PREFIX_PATTERN = /^(?:\]C1|\]d2|\]e0|\]Q3|\(01\)|\(02\))/;
const GS1_AI_MARKER_PATTERN =
  /\((?:00|01|02|10|11|13|15|17|21|30|37|310\d|390\d|392\d)\)/;

function isGs1Complex(rawValue: string, symbology: BarcodeSymbology): boolean {
  if (rawValue.includes("\u001d")) return true;
  if (GS1_COMPLEX_PREFIX_PATTERN.test(rawValue)) return true;
  if (GS1_AI_MARKER_PATTERN.test(rawValue) && !/^\d+$/.test(rawValue)) {
    return true;
  }
  if (symbology === "gs1_databar" && rawValue.length > 14) return true;
  return false;
}

function isRestrictedCirculationDigits(
  digits: string,
  symbology: BarcodeSymbology,
): boolean {
  if (digits.length === 13) {
    if (/^2[0-9]/.test(digits)) return true;
    if (/^98[1-4]/.test(digits)) return true;
    if (digits.startsWith("99")) return true;
    return false;
  }
  if (digits.length === 12) {
    if (symbology === "upc_e") return false;
    if (/^[245]/.test(digits)) return true;
    if (digits.startsWith("99")) return true;
    return false;
  }
  if (digits.length === 8) {
    return /^[02]/.test(digits);
  }
  if (digits.length === 14) {
    if (digits.startsWith("9")) return true;
    if (digits.startsWith("02")) return true;
    if (/^00[245]/.test(digits)) return true;
    if (/^098[1-4]/.test(digits) || digits.startsWith("099")) return true;
    return false;
  }
  return false;
}

const GTIN_SYMBOLOGIES: ReadonlySet<BarcodeSymbology> = new Set([
  "ean_8",
  "ean_13",
  "upc_a",
  "upc_e",
  "gtin_14",
  "itf",
  "gs1_databar",
  "unknown",
]);

export type BarcodeClassificationInput = {
  readonly rawValue: string;
  readonly symbology?: BarcodeSymbology;
  readonly scope?: string;
  readonly kind?: ProductIdentifierKind;
  readonly merchant?: string;
};

export type BarcodeClassification = {
  readonly id: string;
  readonly kind: ProductIdentifierKind;
  readonly scope: BarcodeScope;
  readonly normalizedValue: string;
  readonly displayValue: string;
  readonly gtinSubtype?: GtinSubtype;
  readonly symbology: BarcodeSymbology;
  readonly rawValue: string;
};

const KIND_SHORT_PREFIX: Readonly<Record<ProductIdentifierKind, string>> = {
  gtin: "gtin",
  restricted_circulation: "rcn",
  retailer_specific: "ret",
  gs1_complex: "gs1",
  opaque: "opq",
};

export function deterministicIdentifierId(
  kind: ProductIdentifierKind,
  scope: BarcodeScope,
  normalizedValue: string,
): string {
  if (
    kind === "gtin" && scope === "global" && /^\d{14}$/.test(normalizedValue)
  ) {
    return StableIdSchema.parse(`pid-gtin-${normalizedValue}`);
  }
  const digest = stableHashHex(
    `${kind}\u0000${scope}\u0000${normalizedValue}`,
    24,
  );
  return StableIdSchema.parse(`pid-${KIND_SHORT_PREFIX[kind]}-${digest}`);
}

/**
 * Classify and normalize a scanned barcode without losing leading zeros or
 * prematurely merging restricted, retailer-specific, or ambiguous codes.
 */
export function classifyAndNormalizeBarcode(
  input: BarcodeClassificationInput,
): BarcodeClassification {
  const rawValue = input.rawValue.trim();
  const symbology: BarcodeSymbology = input.symbology ?? "unknown";
  const explicitKind = input.kind;
  const explicitScope = input.scope?.trim().toLowerCase();

  // Explicit retailer-specific override always stays scoped and verbatim.
  if (explicitKind === "retailer_specific") {
    const scope = normalizeScope(
      explicitScope === "global" ? undefined : explicitScope,
      input.merchant,
    );
    const id = deterministicIdentifierId("retailer_specific", scope, rawValue);
    return {
      id,
      kind: "retailer_specific",
      scope,
      normalizedValue: rawValue,
      displayValue: rawValue,
      symbology,
      rawValue,
    };
  }

  // GS1 AI-bearing or complex payloads are preserved intact for future parsing.
  if (explicitKind === "gs1_complex" || isGs1Complex(rawValue, symbology)) {
    const scope = normalizeScope(
      explicitScope === "global" ? undefined : explicitScope,
      input.merchant,
    );
    const id = deterministicIdentifierId("gs1_complex", scope, rawValue);
    return {
      id,
      kind: "gs1_complex",
      scope,
      normalizedValue: rawValue,
      displayValue: rawValue,
      symbology,
      rawValue,
    };
  }

  // Expand UPC-E only when symbology explicitly says upc_e.
  let gtinCandidate: string | null = null;
  if (symbology === "upc_e" && /^\d{8}$/.test(rawValue)) {
    gtinCandidate = expandUpce(rawValue);
  } else if (
    (GTIN_SYMBOLOGIES.has(symbology) || explicitKind === "gtin") &&
    /^(?:\d{8}|\d{12}|\d{13}|\d{14})$/.test(rawValue)
  ) {
    gtinCandidate = rawValue;
  }

  if (gtinCandidate !== null && isValidGtinChecksum(gtinCandidate)) {
    // Restricted-circulation / variable-weight / coupon prefixes must never be
    // treated as globally unique products.
    if (
      explicitKind === "restricted_circulation" ||
      isRestrictedCirculationDigits(gtinCandidate, symbology)
    ) {
      const scope = normalizeScope(
        explicitScope === "global" ? undefined : explicitScope,
        input.merchant,
      );
      const id = deterministicIdentifierId(
        "restricted_circulation",
        scope,
        rawValue,
      );
      return {
        id,
        kind: "restricted_circulation",
        scope,
        normalizedValue: rawValue,
        displayValue: rawValue,
        symbology,
        rawValue,
      };
    }

    // Explicit non-global scope keeps even valid GTINs isolated.
    if (explicitScope !== undefined && explicitScope !== "global") {
      const scope = normalizeScope(explicitScope, input.merchant);
      const id = deterministicIdentifierId(
        "retailer_specific",
        scope,
        rawValue,
      );
      return {
        id,
        kind: "retailer_specific",
        scope,
        normalizedValue: rawValue,
        displayValue: rawValue,
        symbology,
        rawValue,
      };
    }

    // Standard unambiguous global GTIN: pad to GTIN-14 while keeping indicator
    // digits (1-8) distinct because padStart preserves leading indicator digits.
    // Derive displayValue and gtinSubtype strictly from normalizedValue so two
    // offline devices scanning UPC-A vs EAN-13 produce byte-identical records.
    const normalizedValue = gtinCandidate.padStart(14, "0");
    const displayValue = normalizedValue.startsWith("000000")
      ? normalizedValue.slice(6)
      : normalizedValue.startsWith("0")
      ? normalizedValue.slice(1)
      : normalizedValue;
    const gtinSubtype: GtinSubtype = normalizedValue.startsWith("000000")
      ? "gtin_8"
      : normalizedValue.startsWith("0978") || normalizedValue.startsWith("0979")
      ? "isbn"
      : normalizedValue.startsWith("0977")
      ? "issn"
      : normalizedValue.startsWith("0")
      ? "ean_13"
      : "gtin_14";
    const id = deterministicIdentifierId("gtin", "global", normalizedValue);
    return {
      id,
      kind: "gtin",
      scope: "global",
      normalizedValue,
      displayValue,
      gtinSubtype,
      symbology,
      rawValue,
    };
  }

  const fallbackKind: ProductIdentifierKind =
    explicitKind === "restricted_circulation"
      ? "restricted_circulation"
      : "opaque";
  const scope = normalizeScope(
    explicitScope === "global" ? undefined : explicitScope,
    input.merchant,
  );
  const id = deterministicIdentifierId(fallbackKind, scope, rawValue);
  return {
    id,
    kind: fallbackKind,
    scope,
    normalizedValue: rawValue,
    displayValue: rawValue,
    symbology,
    rawValue,
  };
}

/**
 * Construct a deterministic ProductIdentifier record with no wall-clock
 * timestamps so concurrent offline scans of the same code merge cleanly.
 */
export function buildProductIdentifier(
  input: BarcodeClassificationInput,
): ProductIdentifier {
  const classified = classifyAndNormalizeBarcode(input);
  return ProductIdentifierSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    type: "product-identifier",
    id: classified.id,
    kind: classified.kind,
    scope: classified.scope,
    normalizedValue: classified.normalizedValue,
    displayValue: classified.displayValue,
    ...(classified.gtinSubtype === undefined
      ? {}
      : { gtinSubtype: classified.gtinSubtype }),
  });
}

/**
 * Match a barcode query string against an observation and its identifier.
 * Global GTIN equivalents match unambiguously; scoped/opaque values require
 * exact normalized or raw equality (and matching scope when provided).
 */
export function matchesBarcodeQuery(
  observation: {
    readonly rawValue: string;
    readonly symbology: BarcodeSymbology;
  },
  identifier: ProductIdentifier | undefined,
  queryRaw: string,
  queryScope?: string,
  querySymbology?: BarcodeSymbology,
): boolean {
  const trimmed = queryRaw.trim();
  if (!trimmed) return false;
  if (queryScope !== undefined && identifier !== undefined) {
    if (identifier.scope !== queryScope.trim().toLowerCase()) return false;
  }
  if (observation.rawValue === trimmed) return true;
  if (!identifier) return false;
  if (identifier.normalizedValue === trimmed) return true;
  const queryClassified = classifyAndNormalizeBarcode({
    rawValue: trimmed,
    symbology: querySymbology,
    scope: queryScope,
  });
  if (
    queryClassified.kind === "gtin" &&
    identifier.kind === "gtin" &&
    queryClassified.scope === "global" &&
    identifier.scope === "global"
  ) {
    return queryClassified.normalizedValue === identifier.normalizedValue;
  }
  if (
    queryScope !== undefined &&
    queryClassified.kind === identifier.kind &&
    queryClassified.scope === identifier.scope &&
    queryClassified.normalizedValue === identifier.normalizedValue
  ) {
    return true;
  }
  return false;
}
