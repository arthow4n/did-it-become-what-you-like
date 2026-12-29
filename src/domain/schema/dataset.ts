import { z } from "zod";
import {
  BarcodeAssociationSchema,
  BarcodeObservationSchema,
  ProductIdentifierSchema,
  ProductSchema,
} from "./barcodes.ts";
import {
  CategorySchema,
  DeviceSchema,
  ExpenseSchema,
  PortableSettingsSchema,
  ProjectSchema,
  ReceiptAdjustmentSchema,
  type ReceiptLine,
  ReceiptParentSchema,
  ReceiptPurchaseLineSchema,
  RetirementMarkerSchema,
  RevisionSchema,
  TombstoneSchema,
} from "./records.ts";
import {
  CURRENT_SCHEMA_VERSION,
  DATASET_FORMAT,
  InstantSchema,
  UNCATEGORIZED_CATEGORY_ID,
} from "./primitives.ts";

export const PortableDatasetSchema = z.object({
  schemaVersion: z.literal(CURRENT_SCHEMA_VERSION),
  format: z.literal(DATASET_FORMAT),
  exportedAt: InstantSchema.optional(),
  projects: z.array(ProjectSchema),
  categories: z.array(CategorySchema),
  expenses: z.array(ExpenseSchema),
  receipts: z.array(ReceiptParentSchema),
  receiptPurchaseLines: z.array(ReceiptPurchaseLineSchema),
  receiptAdjustments: z.array(ReceiptAdjustmentSchema),
  barcodeObservations: z.array(BarcodeObservationSchema).default([]),
  barcodeAssociations: z.array(BarcodeAssociationSchema).default([]),
  productIdentifiers: z.array(ProductIdentifierSchema).default([]),
  products: z.array(ProductSchema).default([]),
  devices: z.array(DeviceSchema),
  tombstones: z.array(TombstoneSchema),
  retirementMarkers: z.array(RetirementMarkerSchema),
  revisions: z.array(RevisionSchema),
  settings: PortableSettingsSchema,
}).strict().superRefine(validateDatasetInvariants);

export type PortableDataset = z.infer<typeof PortableDatasetSchema>;

export const DATASET_RECORD_TYPE_TO_GROUP = {
  project: "projects",
  category: "categories",
  expense: "expenses",
  receipt: "receipts",
  "receipt-purchase-line": "receiptPurchaseLines",
  "receipt-adjustment": "receiptAdjustments",
  "barcode-observation": "barcodeObservations",
  "barcode-association": "barcodeAssociations",
  "product-identifier": "productIdentifiers",
  product: "products",
  device: "devices",
  tombstone: "tombstones",
  "retirement-marker": "retirementMarkers",
  revision: "revisions",
} as const;

export type DatasetRecordGroupKey = typeof DATASET_RECORD_TYPE_TO_GROUP[
  keyof typeof DATASET_RECORD_TYPE_TO_GROUP
];

/**
 * Single source of truth for flattening a PortableDataset into its individual
 * persisted record objects. Used by local storage, causal sync, and backups
 * to avoid record-type drift.
 */
export function datasetRecordValues(dataset: PortableDataset): unknown[] {
  return [
    ...dataset.projects,
    ...dataset.categories,
    ...dataset.expenses,
    ...dataset.receipts,
    ...dataset.receiptPurchaseLines,
    ...dataset.receiptAdjustments,
    ...(dataset.barcodeObservations ?? []),
    ...(dataset.barcodeAssociations ?? []),
    ...(dataset.productIdentifiers ?? []),
    ...(dataset.products ?? []),
    ...dataset.devices,
    ...dataset.tombstones,
    ...dataset.retirementMarkers,
    ...dataset.revisions,
    dataset.settings,
  ];
}

/**
 * Single source of truth for grouping flat persisted records back into
 * PortableDataset arrays (excluding schemaVersion, format, and defaults).
 */
export function groupRecordValuesIntoDataset<T>(values: readonly T[]): {
  readonly groups: Record<DatasetRecordGroupKey, T[]>;
  readonly settings: T | undefined;
} {
  const groups: Record<DatasetRecordGroupKey, T[]> = {
    projects: [],
    categories: [],
    expenses: [],
    receipts: [],
    receiptPurchaseLines: [],
    receiptAdjustments: [],
    barcodeObservations: [],
    barcodeAssociations: [],
    productIdentifiers: [],
    products: [],
    devices: [],
    tombstones: [],
    retirementMarkers: [],
    revisions: [],
  };
  let settings: T | undefined;
  for (const value of values) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const type = (value as { readonly type?: unknown }).type;
    if (type === "portable-settings") {
      settings = value;
      continue;
    }
    if (typeof type === "string" && type in DATASET_RECORD_TYPE_TO_GROUP) {
      const group = DATASET_RECORD_TYPE_TO_GROUP[
        type as keyof typeof DATASET_RECORD_TYPE_TO_GROUP
      ];
      groups[group].push(value);
    }
  }
  return { groups, settings };
}

type DatasetLike = Omit<PortableDataset, "schemaVersion" | "format">;

function addIssue(
  ctx: Pick<z.RefinementCtx, "addIssue">,
  path: PropertyKey[],
  message: string,
): void {
  ctx.addIssue({ code: "custom", path, message });
}

function validateDatasetInvariants(
  dataset: DatasetLike & { schemaVersion?: number; format?: string },
  ctx: Pick<z.RefinementCtx, "addIssue">,
): void {
  const observations = dataset.barcodeObservations ?? [];
  const associations = dataset.barcodeAssociations ?? [];
  const identifiers = dataset.productIdentifiers ?? [];
  const products = dataset.products ?? [];

  const records = [
    ...dataset.projects,
    ...dataset.categories,
    ...dataset.expenses,
    ...dataset.receipts,
    ...dataset.receiptPurchaseLines,
    ...dataset.receiptAdjustments,
    ...observations,
    ...associations,
    ...identifiers,
    ...products,
    ...dataset.devices,
    ...dataset.tombstones,
    ...dataset.retirementMarkers,
    ...dataset.revisions,
    dataset.settings,
  ];
  const ids = new Set<string>();
  records.forEach((record, index) => {
    if (ids.has(record.id)) {
      addIssue(
        ctx,
        ["records", index, "id"],
        `duplicate stable ID: ${record.id}`,
      );
    }
    ids.add(record.id);
  });

  const projects = new Set(dataset.projects.map((project) => project.id));
  const categories = new Set(dataset.categories.map((category) => category.id));
  const receipts = new Map(
    dataset.receipts.map((receipt) => [receipt.id, receipt]),
  );
  const expenses = new Map(
    dataset.expenses.map((expense) => [expense.id, expense]),
  );
  const purchaseLines = new Map(
    dataset.receiptPurchaseLines.map((line) => [line.id, line] as const),
  );
  const receiptLines = new Map<string, ReceiptLine>();
  for (const line of dataset.receiptPurchaseLines) {
    receiptLines.set(line.id, line);
  }
  for (const line of dataset.receiptAdjustments) {
    receiptLines.set(line.id, line);
  }
  const productsById = new Map(
    products.map((product) => [product.id, product]),
  );
  const identifiersById = new Map(
    identifiers.map((identifier) => [identifier.id, identifier]),
  );
  const observationsById = new Map(
    observations.map((observation) => [observation.id, observation]),
  );

  const uncategorized = dataset.categories.filter((category) =>
    category.id === UNCATEGORIZED_CATEGORY_ID
  );
  if (uncategorized.length !== 1) {
    addIssue(
      ctx,
      ["categories"],
      "exactly one Uncategorized system category is required",
    );
  }

  const activeNames = new Map<string, number>();
  dataset.categories.forEach((category, index) => {
    if (category.archived) return;
    const normalized = category.name.trim().toLocaleLowerCase("en-US");
    const previous = activeNames.get(normalized);
    if (previous !== undefined) {
      addIssue(
        ctx,
        ["categories", index, "name"],
        `active category name duplicates categories.${previous}`,
      );
    } else {
      activeNames.set(normalized, index);
    }
  });

  dataset.expenses.forEach((expense, index) => {
    if (!projects.has(expense.projectId)) {
      addIssue(
        ctx,
        ["expenses", index, "projectId"],
        "references an unknown project",
      );
    }
    if (!categories.has(expense.categoryId)) {
      addIssue(
        ctx,
        ["expenses", index, "categoryId"],
        "references an unknown category",
      );
    }
    if (expense.receiptId) {
      const receipt = receipts.get(expense.receiptId);
      if (!receipt) {
        addIssue(
          ctx,
          ["expenses", index, "receiptId"],
          "references an unknown receipt",
        );
      } else if (receipt.projectId !== expense.projectId) {
        addIssue(
          ctx,
          ["expenses", index, "projectId"],
          "must match the receipt project",
        );
      }
    }
    if (expense.receiptLineId) {
      const line = receiptLines.get(expense.receiptLineId);
      if (!line) {
        addIssue(
          ctx,
          ["expenses", index, "receiptLineId"],
          "references an unknown receipt line",
        );
      } else {
        if (expense.receiptId !== line.receiptId) {
          addIssue(
            ctx,
            ["expenses", index, "receiptId"],
            "must match the receipt line receipt",
          );
        }
        if (expense.projectId !== line.projectId) {
          addIssue(
            ctx,
            ["expenses", index, "projectId"],
            "must match the receipt line project",
          );
        }
      }
    }
  });

  dataset.receiptPurchaseLines.forEach((line, index) => {
    const parent = receipts.get(line.receiptId);
    if (!parent) {
      addIssue(
        ctx,
        ["receiptPurchaseLines", index, "receiptId"],
        "references an unknown receipt",
      );
    } else if (parent.projectId !== line.projectId) {
      addIssue(
        ctx,
        ["receiptPurchaseLines", index, "projectId"],
        "must match the receipt project",
      );
    }
    if (!categories.has(line.categoryId)) {
      addIssue(
        ctx,
        ["receiptPurchaseLines", index, "categoryId"],
        "references an unknown category",
      );
    }
  });

  dataset.receiptAdjustments.forEach((adjustment, index) => {
    const parent = receipts.get(adjustment.receiptId);
    if (!parent) {
      addIssue(
        ctx,
        ["receiptAdjustments", index, "receiptId"],
        "references an unknown receipt",
      );
    } else if (parent.projectId !== adjustment.projectId) {
      addIssue(
        ctx,
        ["receiptAdjustments", index, "projectId"],
        "must match the receipt project",
      );
    }
    if (!categories.has(adjustment.categoryId)) {
      addIssue(
        ctx,
        ["receiptAdjustments", index, "categoryId"],
        "references an unknown category",
      );
    }
    if (adjustment.lineId) {
      const line = purchaseLines.get(adjustment.lineId);
      if (!line || line.receiptId !== adjustment.receiptId) {
        addIssue(
          ctx,
          ["receiptAdjustments", index, "lineId"],
          "must reference a purchase line on the same receipt",
        );
      }
    }
  });

  const identifierKeys = new Set<string>();
  identifiers.forEach((identifier, index) => {
    const key =
      `${identifier.kind}\u0000${identifier.scope}\u0000${identifier.normalizedValue}`;
    if (identifierKeys.has(key)) {
      addIssue(
        ctx,
        ["productIdentifiers", index, "normalizedValue"],
        "duplicates an existing product identifier with the same kind, scope, and value",
      );
    } else {
      identifierKeys.add(key);
    }
    if (
      identifier.productId !== undefined &&
      !productsById.has(identifier.productId)
    ) {
      addIssue(
        ctx,
        ["productIdentifiers", index, "productId"],
        "references an unknown product",
      );
    }
  });

  observations.forEach((observation, index) => {
    if (!projects.has(observation.projectId)) {
      addIssue(
        ctx,
        ["barcodeObservations", index, "projectId"],
        "references an unknown project",
      );
    }
    if (!identifiersById.has(observation.identifierId)) {
      addIssue(
        ctx,
        ["barcodeObservations", index, "identifierId"],
        "references an unknown product identifier",
      );
    }
    if (observation.ownerType === "receipt") {
      const receipt = receipts.get(observation.ownerId);
      if (!receipt) {
        addIssue(
          ctx,
          ["barcodeObservations", index, "ownerId"],
          "references an unknown receipt",
        );
      } else if (receipt.projectId !== observation.projectId) {
        addIssue(
          ctx,
          ["barcodeObservations", index, "projectId"],
          "must match the owning receipt project",
        );
      }
    } else {
      const expense = expenses.get(observation.ownerId);
      if (!expense) {
        addIssue(
          ctx,
          ["barcodeObservations", index, "ownerId"],
          "references an unknown expense",
        );
      } else {
        if (expense.source !== "manual") {
          addIssue(
            ctx,
            ["barcodeObservations", index, "ownerId"],
            "expense barcode observations must belong to a standalone manual expense",
          );
        }
        if (expense.projectId !== observation.projectId) {
          addIssue(
            ctx,
            ["barcodeObservations", index, "projectId"],
            "must match the owning expense project",
          );
        }
      }
    }
  });

  const associationPairs = new Set<string>();
  associations.forEach((association, index) => {
    const pairKey = `${association.observationId}\u0000${association.targetId}`;
    if (associationPairs.has(pairKey)) {
      addIssue(
        ctx,
        ["barcodeAssociations", index, "observationId"],
        "duplicates an existing observation-to-line association",
      );
    } else {
      associationPairs.add(pairKey);
    }
    const receipt = receipts.get(association.receiptId);
    if (!receipt) {
      addIssue(
        ctx,
        ["barcodeAssociations", index, "receiptId"],
        "references an unknown receipt",
      );
    } else if (receipt.projectId !== association.projectId) {
      addIssue(
        ctx,
        ["barcodeAssociations", index, "projectId"],
        "must match the receipt project",
      );
    }
    const observation = observationsById.get(association.observationId);
    if (!observation) {
      addIssue(
        ctx,
        ["barcodeAssociations", index, "observationId"],
        "references an unknown barcode observation",
      );
    } else if (
      observation.ownerType !== "receipt" ||
      observation.ownerId !== association.receiptId
    ) {
      addIssue(
        ctx,
        ["barcodeAssociations", index, "observationId"],
        "must reference an observation owned by the same receipt",
      );
    } else if (observation.projectId !== association.projectId) {
      addIssue(
        ctx,
        ["barcodeAssociations", index, "projectId"],
        "must match the observation project",
      );
    }
    const targetLine = receiptLines.get(association.targetId);
    if (!targetLine) {
      addIssue(
        ctx,
        ["barcodeAssociations", index, "targetId"],
        "references an unknown receipt line",
      );
    } else {
      if (targetLine.type !== association.targetType) {
        addIssue(
          ctx,
          ["barcodeAssociations", index, "targetType"],
          "must match the referenced receipt line type",
        );
      }
      if (targetLine.receiptId !== association.receiptId) {
        addIssue(
          ctx,
          ["barcodeAssociations", index, "targetId"],
          "must reference a line on the same receipt",
        );
      }
      if (targetLine.projectId !== association.projectId) {
        addIssue(
          ctx,
          ["barcodeAssociations", index, "projectId"],
          "must match the referenced receipt line project",
        );
      }
    }
  });

  dataset.tombstones.forEach((tombstone, index) => {
    if (
      tombstone.targetType === "category" && tombstone.replacementCategoryId &&
      !categories.has(tombstone.replacementCategoryId)
    ) {
      addIssue(
        ctx,
        ["tombstones", index, "replacementCategoryId"],
        "must reference an existing replacement category",
      );
    }
  });
}

// A compact history can reference one purchase thousands of times. Parse
// each table entry through the very same record schema as a full dataset.
// The table is private to one decode, never keyed by a user or change ID.
function parseTableRecord(value: unknown) {
  const type = (value as { type?: unknown } | null)?.type;
  if (type === "portable-settings") return PortableSettingsSchema.parse(value);
  if (
    typeof type !== "string" ||
    !Object.hasOwn(DATASET_RECORD_TYPE_TO_GROUP, type)
  ) {
    throw new Error("Unknown historical record");
  }
  const group = DATASET_RECORD_TYPE_TO_GROUP[
    type as keyof typeof DATASET_RECORD_TYPE_TO_GROUP
  ];
  const field = PortableDatasetSchema.shape[group];
  const array = "element" in field ? field : field.unwrap();
  return array.element.parse(value);
}

function freezeRecord(value: unknown): void {
  if (value === null || typeof value !== "object") return;
  for (const child of Object.values(value)) freezeRecord(child);
  Object.freeze(value);
}

// A caller cannot opt out of validation by freezing its own input. Only
// internally parsed, deeply immutable historical values carry this identity.
// structuredClone, JSON, IndexedDB and worker messages drop the identity.
const validatedHistory = new WeakSet<object>();

export function isValidatedHistoryDataset(
  value: unknown,
): value is PortableDataset {
  return typeof value === "object" && value !== null &&
    validatedHistory.has(value);
}

export function createHistoryDatasetReader(records: readonly unknown[]) {
  const cache = new Map<number, ReturnType<typeof parseTableRecord>>();
  const invalid = (): never => {
    throw new Error("Invalid historical dataset");
  };
  return (references: unknown): PortableDataset => {
    if (!Array.isArray(references)) return invalid();
    const values = [];
    let settingsCount = 0;
    for (const index of references) {
      if (
        !Number.isSafeInteger(index) || index < 0 || index >= records.length
      ) {
        return invalid();
      }
      let record = cache.get(index);
      if (record === undefined) {
        record = parseTableRecord(records[index]);
        freezeRecord(record);
        cache.set(index, record);
      }
      if (record.type === "portable-settings") settingsCount++;
      values.push(record);
    }
    const { groups, settings } = groupRecordValuesIntoDataset(values);
    // No implicit defaults or repairs when decoding a complete history.
    if (settingsCount !== 1 || !settings) return invalid();
    const dataset = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      format: DATASET_FORMAT,
      ...groups,
      settings,
    } as PortableDataset;
    // Even when all the individual records are valid, each historical
    // combination must satisfy uniqueness, category, receipt and barcode rules.
    validateDatasetInvariants(dataset, { addIssue: invalid });
    for (const group of Object.values(groups)) Object.freeze(group);
    Object.freeze(dataset);
    validatedHistory.add(dataset);
    return dataset;
  };
}

export function parseCurrentDataset(input: unknown): PortableDataset {
  return PortableDatasetSchema.parse(input);
}

function compareCodeUnits(left: string, right: string): number {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const difference = left.charCodeAt(index) - right.charCodeAt(index);
    if (difference !== 0) return difference;
  }
  return left.length - right.length;
}

function sortRecords<T extends { id: string }>(records: readonly T[]): T[] {
  return [...records].sort((left, right) =>
    compareCodeUnits(left.id, right.id)
  );
}

function sortObjectKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortObjectKeys);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => compareCodeUnits(left, right))
      .map(([key, entry]) => [key, sortObjectKeys(entry)]),
  );
}

export function canonicalizeDataset(dataset: PortableDataset): PortableDataset {
  return {
    ...dataset,
    projects: sortRecords(dataset.projects),
    categories: sortRecords(dataset.categories),
    expenses: sortRecords(dataset.expenses),
    receipts: sortRecords(dataset.receipts),
    receiptPurchaseLines: sortRecords(dataset.receiptPurchaseLines),
    receiptAdjustments: sortRecords(dataset.receiptAdjustments),
    barcodeObservations: sortRecords(dataset.barcodeObservations ?? []),
    barcodeAssociations: sortRecords(dataset.barcodeAssociations ?? []),
    productIdentifiers: sortRecords(dataset.productIdentifiers ?? []),
    products: sortRecords(dataset.products ?? []),
    devices: sortRecords(dataset.devices),
    tombstones: sortRecords(dataset.tombstones),
    retirementMarkers: sortRecords(dataset.retirementMarkers),
    revisions: sortRecords(dataset.revisions),
  };
}

export function exportDataset(dataset: PortableDataset): string {
  const parsed = parseCurrentDataset(dataset);
  return JSON.stringify(sortObjectKeys(canonicalizeDataset(parsed))) + "\n";
}

export function formatValidationError(error: z.ZodError): string {
  return error.issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.join(".") : "dataset";
    return `${path}: ${issue.message}`;
  }).join("\n");
}
