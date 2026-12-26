export const DEFAULT_ENRICHMENT_FIELDS = [
  "name",
  "brand",
  "productType",
  "package",
] as const;

export const CORE_PRODUCT_FIELDS = [
  "name",
  "brand",
  "variant",
  "productType",
  "manufacturer",
  "modelNumber",
  "package",
  "externalReferences",
] as const;

export const WELL_KNOWN_PRODUCT_ATTRIBUTES = {
  ingredients: {
    description:
      "Ingredient list with optional raw printed text and structured ordered items.",
    shape: {
      rawText: "string (verbatim source text, optional)",
      items: "string[] (ordered ingredient names, optional)",
      language: "string (BCP-47 tag like 'sv' or 'en', optional)",
    },
  },
  inci: {
    description:
      "Cosmetic/personal-care INCI declaration as verbatim text and/or ordered array.",
    shape: {
      rawText: "string (optional)",
      items: "string[] (optional)",
    },
  },
  nutrition: {
    description:
      "Nutritional values with explicit measurement basis (never omit basis).",
    shape: {
      basis: "string (e.g. 'per_100g', 'per_100ml', 'per_serving')",
      servingSize: "string (optional, e.g. '30 g')",
      values:
        "object of lower_snake_case nutrient keys with { value: number|string, unit: string }",
    },
  },
  materials: {
    description:
      "Material composition entries with optional percentages and raw text.",
    shape: {
      rawText: "string (optional)",
      parts:
        "Array<{ material: string, percentage?: number, component?: string }>",
    },
  },
  technicalSpecs: {
    description:
      "Key-value technical specifications (e.g. power_w, voltage_v, dimensions_mm).",
    shape: "Record<string, string | number | boolean>",
  },
  countryOfOrigin: {
    description: "Country of manufacture/origin.",
    shape: {
      code: "ISO 3166-1 alpha-2 uppercase string (optional, e.g. 'SE')",
      name: "string (e.g. 'Sweden')",
      rawText: "string (optional)",
    },
  },
} as const;

export const PACKAGE_UNITS = [
  "g",
  "kg",
  "mg",
  "ml",
  "cl",
  "dl",
  "l",
  "oz",
  "fl_oz",
  "lb",
  "pcs",
  "tabs",
  "caps",
  "sheets",
  "m",
  "cm",
  "mm",
  "other",
] as const;

export const BARCODE_ENRICHMENT_CONVENTIONS = {
  coreFields: CORE_PRODUCT_FIELDS,
  defaultRequestedFields: DEFAULT_ENRICHMENT_FIELDS,
  packageSchema: {
    netContent: "Canonical base-10 decimal string for one unit (e.g. '500')",
    unit: PACKAGE_UNITS,
    unitRaw: "Original source unit text when non-standard (optional)",
    packCount:
      "Positive integer count of inner units in a multipack (optional)",
    totalNetContent:
      "Canonical base-10 decimal string for total pack content (optional)",
    rawText: "Original printed package size text (optional)",
  },
  wellKnownAttributes: WELL_KNOWN_PRODUCT_ATTRIBUTES,
  customAttributeKeyPattern:
    "^[a-z][a-z0-9_]{0,63}$ (prefixed as 'attributes.<key>')",
  evidenceStrengthOrder: [
    "manualOverride: true (strongest; never overwritten by non-manual updates)",
    "verified",
    "documented",
    "inferred",
    "ambiguous / not_found",
  ],
  separationRule:
    "Never store prices, discounts, purchased quantities, or actual measured variable weight on shared Product metadata. Use BarcodeAssociation.quantity / allocatedAmount for transaction-specific details.",
} as const;
