import { HISTORY_NAME } from "../drive/transfer/protocol.ts";
import * as Automerge from "@automerge/automerge";
import {
  adapterError,
  type CausalApplyResult,
  type CausalChange,
  type CausalSnapshot,
  type CausalSyncPacket,
  type CausalSyncPort,
  type CausalSyncRecoveryPort,
  cloneJson,
  type DriveFile,
  type DriveTransportPort,
  type JsonValue,
  type LocalPort,
  type OperationOptions,
} from "../ports/index.ts";
import {
  createHistoryDatasetReader,
  CURRENT_SCHEMA_VERSION,
  DATASET_FORMAT,
  datasetRecordValues,
  exportDataset,
  groupRecordValuesIntoDataset,
  isValidatedHistoryDataset,
  parseCurrentDataset,
  type PortableDataset,
  type StableId,
  StableIdSchema,
  UNCATEGORIZED_CATEGORY_ID,
} from "../../domain/index.ts";

export const CAUSAL_SYNC_SCHEMA_VERSION = 1 as const;
export const CAUSAL_SYNC_FILE_NAME = HISTORY_NAME;

const EMPTY_DATASET = {
  schemaVersion: CURRENT_SCHEMA_VERSION,
  format: DATASET_FORMAT,
  projects: [],
  categories: [{
    schemaVersion: CURRENT_SCHEMA_VERSION,
    type: "category",
    id: UNCATEGORIZED_CATEGORY_ID,
    name: "Uncategorized",
    sortOrder: 0,
    archived: false,
    system: true,
  }],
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
  settings: {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    type: "portable-settings",
    id: "settings-portable",
    expenseDayBoundary: "03:00",
  },
} satisfies PortableDataset;

export type CausalDatasetPayload = {
  readonly type: "causal-dataset";
  readonly schemaVersion: typeof CAUSAL_SYNC_SCHEMA_VERSION;
  readonly dataset: PortableDataset;
};

export type CausalConflict = {
  readonly conflict: {
    readonly id: StableId;
    readonly recordType: string;
    readonly recordId: StableId;
    readonly local: JsonValue;
    readonly remote: JsonValue;
    readonly relatedChangeIds: readonly StableId[];
  };
  readonly field: string;
};

export type CausalMergeResult = {
  readonly snapshot: CausalSnapshot;
  readonly appliedChangeIds: readonly StableId[];
  readonly conflicts: readonly CausalConflict["conflict"][];
};

export type RetirementReader = {
  readonly readRetirementMarker: (
    options?: OperationOptions,
  ) => Promise<unknown | undefined>;
};

export type DriveCausalSyncOptions = {
  readonly drive: DriveTransportPort & RetirementReader;
  readonly fileName?: string;
  readonly initialSnapshot?: CausalSnapshot;
};

export type DriveCausalSyncPort = CausalSyncPort & CausalSyncRecoveryPort;

export type InMemoryCausalSyncOptions = {
  readonly initialSnapshot?: CausalSnapshot;
  readonly beforeOperation?: (
    operation: "read" | "apply",
    options?: OperationOptions,
  ) => Promise<void>;
};

type JsonRecord = { readonly [key: string]: JsonValue };

function asJsonValue(value: unknown): JsonValue {
  return value as JsonValue;
}

function asJsonRecord(value: unknown): JsonRecord | undefined {
  return value !== null && typeof value === "object" &&
      !Array.isArray(value)
    ? value as JsonRecord
    : undefined;
}

function equalJson(left: unknown, right: unknown): boolean {
  return left === right || JSON.stringify(left) === JSON.stringify(right);
}

function compareCodeUnits(left: string, right: string): number {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const difference = left.charCodeAt(index) - right.charCodeAt(index);
    if (difference !== 0) return difference;
  }
  return left.length - right.length;
}

function safeId(value: unknown, operation: string): StableId {
  try {
    return StableIdSchema.parse(value);
  } catch {
    throw adapterError("corrupt-data", operation);
  }
}

export function cloneCausalChange(change: CausalChange): CausalChange {
  const payload = asJsonRecord(change.payload);
  if (!payload || !isValidatedHistoryDataset(payload.dataset)) {
    return structuredClone(change);
  }
  const { dataset, ...rest } = payload;
  return {
    ...change,
    parents: [...change.parents],
    payload: { ...structuredClone(rest), dataset },
  };
}

function cloneSnapshot(snapshot: CausalSnapshot): CausalSnapshot {
  return {
    generation: snapshot.generation,
    heads: [...snapshot.heads],
    changes: snapshot.changes.map(cloneCausalChange),
    dataset: cloneJson(snapshot.dataset),
  };
}

export function emptyPortableDataset(): PortableDataset {
  return structuredClone(EMPTY_DATASET);
}

export function datasetFingerprint(dataset: PortableDataset): string {
  try {
    return exportDataset(dataset);
  } catch {
    return JSON.stringify(dataset);
  }
}

function recordKey(value: unknown): string | undefined {
  const object = asJsonRecord(value);
  if (typeof object?.type !== "string" || typeof object.id !== "string") {
    return undefined;
  }
  return `${object.type}:${object.id}`;
}

function datasetValues(dataset: PortableDataset): readonly JsonValue[] {
  return datasetRecordValues(dataset) as readonly JsonValue[];
}

export function datasetFromEntries(
  entries: readonly { readonly key: string; readonly value: JsonValue }[],
): PortableDataset {
  const { groups, settings } = groupRecordValuesIntoDataset(
    entries.map((entry) => entry.value),
  );
  if (
    !groups.categories.some((value) =>
      asJsonRecord(value)?.id === UNCATEGORIZED_CATEGORY_ID
    )
  ) {
    groups.categories.push(EMPTY_DATASET.categories[0]);
  }
  const candidate = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    format: DATASET_FORMAT,
    ...groups,
    settings: settings ?? EMPTY_DATASET.settings,
  };
  try {
    return parseCurrentDataset(candidate);
  } catch {
    throw adapterError("corrupt-data", "sync.local-dataset");
  }
}

export function datasetEntries(
  dataset: PortableDataset,
): readonly { readonly key: string; readonly value: JsonValue }[] {
  return datasetValues(dataset).map((value) => {
    const object = asJsonRecord(value);
    if (typeof object?.id !== "string") {
      throw adapterError("invalid-request", "sync.dataset-entry");
    }
    return { key: object.id, value };
  });
}

export const CAUSAL_STATE_KEY = "s402:causal-snapshot";
export const CAUSAL_STATE_VERSION = 2 as const;

export type PersistedCausalState = {
  readonly type: "s402-causal-state";
  readonly version: typeof CAUSAL_STATE_VERSION;
  readonly snapshot: JsonValue;
};

export function initialCausalSnapshot(
  dataset: PortableDataset = emptyPortableDataset(),
): CausalSnapshot {
  return {
    generation: 1,
    heads: [],
    changes: [],
    dataset: cloneJson(dataset),
  };
}

export async function readLocalDataset(
  local: LocalPort,
  options?: OperationOptions,
): Promise<PortableDataset> {
  const entries = await local.query<JsonValue>("records", {}, options);
  return datasetFromEntries(entries);
}

export async function writeLocalDataset(
  local: LocalPort,
  dataset: PortableDataset,
  options?: OperationOptions,
): Promise<void> {
  const entries = datasetEntries(dataset);
  await local.transaction("readwrite", async (transaction) => {
    const existing = await transaction.query<JsonValue>("records", {}, options);
    for (const entry of existing) {
      await transaction.delete("records", entry.key, options);
    }
    for (const entry of entries) {
      await transaction.put("records", entry.key, entry.value, options);
    }
  }, options);
}

export function createDatasetChange(input: {
  readonly id: StableId;
  readonly actorId: StableId;
  readonly sequence: number;
  readonly parents: readonly StableId[];
  readonly dataset: PortableDataset;
}): CausalChange {
  const payload: CausalDatasetPayload = {
    type: "causal-dataset",
    schemaVersion: CAUSAL_SYNC_SCHEMA_VERSION,
    dataset: input.dataset,
  };
  return {
    id: input.id,
    actorId: input.actorId,
    sequence: input.sequence,
    parents: [...input.parents],
    payload: asJsonValue(payload),
  };
}

function datasetPayload(
  change: CausalChange,
  operation: string,
): CausalDatasetPayload {
  const object = asJsonRecord(change.payload);
  if (
    object?.type !== "causal-dataset" ||
    object.schemaVersion !== CAUSAL_SYNC_SCHEMA_VERSION ||
    object.dataset === null || typeof object.dataset !== "object" ||
    Array.isArray(object.dataset)
  ) {
    throw adapterError("corrupt-data", operation);
  }
  try {
    return {
      type: "causal-dataset",
      schemaVersion: CAUSAL_SYNC_SCHEMA_VERSION,
      dataset: isValidatedHistoryDataset(object.dataset)
        ? object.dataset
        : parseCurrentDataset(object.dataset),
    };
  } catch {
    throw adapterError("corrupt-data", operation);
  }
}

function replacementDatasetFromPacket(
  packet: CausalSyncPacket,
): PortableDataset {
  const changes = new Map(packet.changes.map((change) => [change.id, change]));
  const parentIds = new Set(packet.changes.flatMap((change) => change.parents));
  const headIds = packet.heads.length > 0 ? packet.heads : packet.changes
    .map((change) => change.id)
    .filter((id) => !parentIds.has(id));
  const headChanges = headIds.map((id) => changes.get(id));
  if (
    headChanges.length === 0 ||
    headChanges.some((change) => change === undefined)
  ) {
    throw adapterError("corrupt-data", "sync.replacement-payload");
  }
  const payloads = headChanges.map((change) =>
    datasetPayload(change!, "sync.replacement-payload")
  );
  const fingerprint = datasetFingerprint(payloads[0].dataset);
  if (
    payloads.some((payload) =>
      datasetFingerprint(payload.dataset) !== fingerprint
    )
  ) {
    throw adapterError("corrupt-data", "sync.replacement-payload");
  }
  return cloneJson(payloads[0].dataset);
}

function snapshotFromPacket(
  current: CausalSnapshot,
  packet: CausalSyncPacket,
): CausalSnapshot {
  return {
    generation: packet.generation,
    heads: packet.heads,
    changes: packet.changes,
    dataset: packet.generation > current.generation
      ? replacementDatasetFromPacket(packet)
      : current.dataset,
  };
}

function recordMap(dataset: PortableDataset): Map<string, JsonValue> {
  const result = new Map<string, JsonValue>();
  for (const value of datasetValues(dataset)) {
    const key = recordKey(value);
    if (key !== undefined) result.set(key, value);
  }
  return result;
}

function datasetFromMap(values: Map<string, JsonValue>): PortableDataset {
  const sortedValues = [...values.values()].sort((left, right) =>
    compareCodeUnits(recordKey(left) ?? "", recordKey(right) ?? "")
  );
  const { groups, settings } = groupRecordValuesIntoDataset(sortedValues);
  if (
    !groups.categories.some((value) =>
      asJsonRecord(value)?.id === UNCATEGORIZED_CATEGORY_ID
    )
  ) groups.categories.push(EMPTY_DATASET.categories[0]);
  const candidate = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    format: DATASET_FORMAT,
    ...groups,
    settings:
      (settings ?? EMPTY_DATASET.settings) as PortableDataset["settings"],
  };
  try {
    return parseCurrentDataset(candidate);
  } catch {
    throw adapterError("corrupt-data", "sync.dataset-merge");
  }
}

function conflictId(
  changeId: StableId,
  recordId: StableId,
  field: string,
): StableId {
  return StableIdSchema.parse(`conflict-${changeId}-${recordId}-${field}`);
}

function automergeActorId(seed: string): string {
  const encoded = [...seed].map((character) =>
    character.codePointAt(0)!.toString(16).padStart(2, "0")
  ).join("");
  return (encoded + "0".repeat(32)).slice(0, 32);
}

type RecordEntries = Iterable<readonly [string, JsonValue]>;
type AutomergeRecords = { records: Record<string, JsonValue> };

function applyAutomergeRecords(
  base: Automerge.Doc<AutomergeRecords>,
  records: RecordEntries,
  actor: string,
): Automerge.Doc<AutomergeRecords> {
  const nextRecords = Object.fromEntries(
    [...records].map(([key, value]) => [
      key,
      cloneJson(value),
    ]),
  );
  const document = Automerge.clone(base, { actor: automergeActorId(actor) });
  return Automerge.change(document, {
    message: "apply causal dataset projection",
  }, (mutable) => {
    for (const key of Object.keys(mutable.records)) {
      if (!(key in nextRecords)) delete mutable.records[key];
    }
    for (const [key, value] of Object.entries(nextRecords)) {
      const existing = asJsonRecord(mutable.records[key]);
      if (existing === undefined) {
        mutable.records[key] = value;
        continue;
      }
      const mutableRecord = existing as Record<string, JsonValue>;
      for (const field of Object.keys(mutableRecord)) {
        delete mutableRecord[field];
      }
      for (const [field, fieldValue] of Object.entries(value as JsonRecord)) {
        mutableRecord[field] = cloneJson(fieldValue);
      }
    }
  });
}

function automergeRecordMerge(
  current: RecordEntries,
  incoming: RecordEntries,
  base: RecordEntries,
): Automerge.Doc<AutomergeRecords> {
  const baseDocument = Automerge.from<AutomergeRecords>({
    records: Object.fromEntries(
      [...base].map(([key, value]) => [
        key,
        cloneJson(value),
      ]),
    ),
  }, { actor: automergeActorId("causal-base") });
  const currentDocument = applyAutomergeRecords(
    baseDocument,
    current,
    "causal-current",
  );
  const incomingDocument = applyAutomergeRecords(
    baseDocument,
    incoming,
    "causal-incoming",
  );
  return Automerge.merge(currentDocument, incomingDocument);
}

function hasAutomergeFieldConflict(
  record: unknown,
  field: string,
): boolean {
  if (record === null || typeof record !== "object" || Array.isArray(record)) {
    return false;
  }
  const conflicts = Automerge.getConflicts(
    record as Record<string, JsonValue>,
    field,
  );
  return conflicts !== undefined && Object.keys(conflicts).length > 1;
}

function recordConflict(
  change: CausalChange,
  current: JsonValue | undefined,
  incoming: JsonValue | undefined,
  field: string,
  relatedChangeIds: readonly StableId[],
  currentRecord: JsonValue | undefined = current,
  incomingRecord: JsonValue | undefined = incoming,
): CausalConflict["conflict"] {
  const currentObject = asJsonRecord(currentRecord);
  const incomingObject = asJsonRecord(incomingRecord);
  const recordId = safeId(
    currentObject?.id ?? incomingObject?.id,
    "sync.conflict.id",
  );
  return {
    id: conflictId(change.id, recordId, field),
    recordType: String(
      currentObject?.type ?? incomingObject?.type ?? "unknown",
    ),
    recordId,
    local: current === undefined ? null : current,
    remote: incoming === undefined ? null : incoming,
    relatedChangeIds: [...new Set([...relatedChangeIds, change.id])].sort(
      compareCodeUnits,
    ),
  };
}

function mergeRecords(
  current: JsonRecord,
  incoming: JsonRecord,
  base: JsonRecord | undefined,
  resolveContestedFields: () => JsonRecord,
  change: CausalChange,
  relatedChangeIds: readonly StableId[],
): {
  readonly value: JsonRecord;
  readonly conflicts: readonly CausalConflict["conflict"][];
} {
  const keys = new Set<string>([
    ...Object.keys(current),
    ...Object.keys(incoming),
    ...(base === undefined ? [] : Object.keys(base)),
  ]);
  const merged: Record<string, JsonValue> = {};
  let automerged: JsonRecord | undefined;
  const conflicts: CausalConflict["conflict"][] = [];
  for (const key of [...keys].sort(compareCodeUnits)) {
    const currentValue = current[key];
    const incomingValue = incoming[key];
    const baseValue = base?.[key];
    if (equalJson(currentValue, incomingValue)) {
      if (currentValue !== undefined) merged[key] = currentValue;
      continue;
    }
    if (equalJson(currentValue, baseValue)) {
      if (incomingValue !== undefined) merged[key] = incomingValue;
      continue;
    }
    if (equalJson(incomingValue, baseValue)) {
      if (currentValue !== undefined) merged[key] = currentValue;
      continue;
    }
    automerged ??= resolveContestedFields();
    if (hasAutomergeFieldConflict(automerged, key)) {
      if (currentValue !== undefined) merged[key] = currentValue;
      conflicts.push(
        recordConflict(
          change,
          currentValue,
          incomingValue,
          key,
          relatedChangeIds,
          current,
          incoming,
        ),
      );
      continue;
    }
    const mergedValue = automerged[key];
    if (mergedValue !== undefined) merged[key] = mergedValue;
    else if (currentValue !== undefined) merged[key] = currentValue;
  }
  return { value: merged, conflicts };
}

function mergeDatasets(
  current: PortableDataset,
  incoming: PortableDataset,
  base: PortableDataset,
  change: CausalChange,
  relatedChangeIds: readonly StableId[],
): {
  readonly dataset: PortableDataset;
  readonly conflicts: readonly CausalConflict["conflict"][];
} {
  const currentMap = recordMap(current);
  const incomingMap = recordMap(incoming);
  const baseMap = recordMap(base);
  const merged = new Map<string, JsonValue>();
  let concurrentAdditions: Record<string, JsonValue> | undefined;
  const conflicts: CausalConflict["conflict"][] = [];
  const keys = new Set<string>([
    ...currentMap.keys(),
    ...incomingMap.keys(),
    ...baseMap.keys(),
  ]);
  for (const key of [...keys].sort(compareCodeUnits)) {
    const currentValue = currentMap.get(key);
    const incomingValue = incomingMap.get(key);
    const baseValue = baseMap.get(key);
    if (incomingValue === baseValue || equalJson(currentValue, incomingValue)) {
      if (currentValue !== undefined) merged.set(key, currentValue);
      continue;
    }
    if (currentValue === undefined && baseValue === undefined) {
      if (incomingValue !== undefined) merged.set(key, incomingValue);
      continue;
    }
    if (incomingValue === undefined && baseValue === undefined) {
      if (currentValue !== undefined) merged.set(key, currentValue);
      continue;
    }
    if (equalJson(currentValue, baseValue)) {
      if (incomingValue !== undefined) merged.set(key, incomingValue);
      continue;
    }
    if (equalJson(incomingValue, baseValue)) {
      if (currentValue !== undefined) merged.set(key, currentValue);
      continue;
    }
    const currentObject = asJsonRecord(currentValue);
    const incomingObject = asJsonRecord(incomingValue);
    const baseObject = asJsonRecord(baseValue);
    if (currentObject && incomingObject) {
      const result = mergeRecords(
        currentObject,
        incomingObject,
        baseObject,
        () => {
          if (baseObject !== undefined) {
            // Fields of an existing map have their own conflicts. No other
            // row needs to be projected to read the competing field values.
            const result = automergeRecordMerge(
              [[key, currentObject]],
              [[key, incomingObject]],
              [[key, baseObject]],
            );
            return asJsonRecord(result.records[key]) ?? {};
          }
          // Independent additions of the same stable ID compete at map
          // creation. Automerge's winner depends on operation counters from
          // earlier rows. Preserve the full projection in this rare case.
          concurrentAdditions ??= automergeRecordMerge(
            currentMap,
            incomingMap,
            baseMap,
          ).records;
          return asJsonRecord(concurrentAdditions[key]) ?? {};
        },
        change,
        relatedChangeIds,
      );
      merged.set(key, result.value as JsonValue);
      conflicts.push(...result.conflicts);
      continue;
    }
    if (currentValue !== undefined) merged.set(key, currentValue);
    conflicts.push(
      recordConflict(
        change,
        currentValue,
        incomingValue,
        "__record",
        relatedChangeIds,
      ),
    );
  }
  return { dataset: datasetFromMap(merged), conflicts };
}

function changeDepth(
  change: CausalChange,
  changes: ReadonlyMap<StableId, CausalChange>,
  visiting = new Set<StableId>(),
  depths = new Map<StableId, number>(),
): number {
  const cached = depths.get(change.id);
  if (cached !== undefined) return cached;
  if (visiting.has(change.id)) return 0;
  visiting.add(change.id);
  const parentDepth = change.parents.reduce((maximum, parentId) => {
    const parent = changes.get(parentId);
    return parent === undefined
      ? maximum
      : Math.max(maximum, changeDepth(parent, changes, visiting, depths));
  }, 0);
  visiting.delete(change.id);
  depths.set(change.id, parentDepth + 1);
  return parentDepth + 1;
}

function parentDataset(
  change: CausalChange,
  changes: ReadonlyMap<StableId, CausalChange>,
): PortableDataset {
  const parent = change.parents
    .map((parentId) => changes.get(parentId))
    .find((candidate) => candidate !== undefined);
  return parent === undefined
    ? emptyPortableDataset()
    : datasetPayload(parent, "sync.parent-payload").dataset;
}

function mergeConflictList(
  conflicts: readonly CausalConflict["conflict"][],
): readonly CausalConflict["conflict"][] {
  const unique = new Map<StableId, CausalConflict["conflict"]>();
  for (const conflict of conflicts) unique.set(conflict.id, conflict);
  return [...unique.values()].sort((left, right) =>
    compareCodeUnits(left.id, right.id)
  );
}

function headsFor(changes: readonly CausalChange[]): readonly StableId[] {
  const parentIds = new Set(changes.flatMap((change) => change.parents));
  return changes.map((change) => change.id)
    .filter((id) => !parentIds.has(id))
    .sort(compareCodeUnits);
}

/**
 * A fresh phone can already have its own device row. With no other edits,
 * replaying a single root-to-tip chain leaves exactly the tip plus that row.
 * Only use this for individually validated revisions and disjoint IDs.
 * In particular, never infer a merged value from the envelope's current data.
 */
function canAdoptInitialChain(
  current: CausalSnapshot,
  ordered: readonly CausalChange[],
): boolean {
  if (
    ordered.length < 2 || current.changes.length > 1 ||
    current.dataset.expenses.length > 0 ||
    !equalJson({ ...current.dataset, devices: [] }, EMPTY_DATASET)
  ) return false;
  const localIds = new Set(current.dataset.devices.map((device) => device.id));
  const seen = new Set<StableId>();
  let parent: StableId | undefined;
  for (const change of ordered) {
    if (
      seen.has(change.id) ||
      change.parents.length !== (parent === undefined ? 0 : 1) ||
      change.parents[0] !== parent
    ) return false;
    const payload = asJsonRecord(change.payload);
    if (!isValidatedHistoryDataset(payload?.dataset)) return false;
    const { dataset } = datasetPayload(change, "sync.change-payload");
    if (localIds.size) {
      // An intermediate collision can change the merge result even if the
      // incoming record has subsequently been deleted.
      for (const record of datasetValues(dataset)) {
        const id = asJsonRecord(record)?.id;
        if (typeof id !== "string" || localIds.has(id)) return false;
      }
    }
    parent = change.id;
    seen.add(change.id);
  }
  return true;
}

export function mergeCausalSnapshots(
  current: CausalSnapshot,
  incoming: CausalSnapshot,
): CausalMergeResult {
  if (incoming.generation > current.generation) {
    return {
      snapshot: cloneSnapshot(incoming),
      appliedChangeIds: incoming.changes
        .filter((change) =>
          !current.changes.some((known) => known.id === change.id)
        )
        .map((change) => change.id),
      conflicts: [],
    };
  }
  if (incoming.generation < current.generation) {
    return {
      snapshot: cloneSnapshot(current),
      appliedChangeIds: [],
      conflicts: [],
    };
  }
  const allChanges = new Map<StableId, CausalChange>();
  for (const change of [...current.changes, ...incoming.changes]) {
    if (!allChanges.has(change.id)) {
      allChanges.set(change.id, cloneCausalChange(change));
    }
  }
  const knownIds = new Set(current.changes.map((change) => change.id));
  const depths = new Map<StableId, number>();
  const orderedIncoming = incoming.changes
    .filter((change) => !knownIds.has(change.id))
    .sort((left, right) => {
      const depth = changeDepth(left, allChanges, new Set(), depths) -
        changeDepth(right, allChanges, new Set(), depths);
      return depth === 0 ? compareCodeUnits(left.id, right.id) : depth;
    });
  let dataset = current.dataset;
  const conflicts: CausalConflict["conflict"][] = [];
  const related = [...current.heads];
  const initialChain = canAdoptInitialChain(current, orderedIncoming);
  for (
    const change of initialChain ? orderedIncoming.slice(-1) : orderedIncoming
  ) {
    const payload = datasetPayload(change, "sync.change-payload");
    const base = initialChain
      ? emptyPortableDataset()
      : parentDataset(change, allChanges);
    const merged = mergeDatasets(
      dataset,
      payload.dataset,
      base,
      change,
      related,
    );
    dataset = merged.dataset;
    conflicts.push(...merged.conflicts);
    related.push(change.id);
  }
  const changes = [...allChanges.values()].sort((left, right) =>
    compareCodeUnits(left.id, right.id)
  );
  return {
    snapshot: {
      generation: Math.max(current.generation, incoming.generation),
      heads: headsFor(changes),
      changes,
      dataset,
    },
    appliedChangeIds: orderedIncoming.map((change) => change.id),
    conflicts: mergeConflictList(conflicts),
  };
}

function parseChange(value: unknown, operation: string): CausalChange {
  const object = asJsonRecord(value);
  if (
    object === undefined ||
    typeof object.actorId !== "string" ||
    !Array.isArray(object.parents) ||
    !object.parents.every((parent) => typeof parent === "string") ||
    typeof object.sequence !== "number" ||
    !Number.isSafeInteger(object.sequence) || object.sequence < 1 ||
    object.payload === null || typeof object.payload !== "object" ||
    Array.isArray(object.payload)
  ) {
    throw adapterError("corrupt-data", operation);
  }
  return {
    id: safeId(object.id, operation),
    actorId: safeId(object.actorId, operation),
    sequence: object.sequence,
    parents: object.parents.map((parent) => safeId(parent, operation)),
    payload: object.payload as JsonValue,
  };
}

export function parseCausalSnapshot(value: unknown): CausalSnapshot {
  const object = asJsonRecord(value);
  if (
    object === undefined || typeof object.generation !== "number" ||
    !Number.isSafeInteger(object.generation) || object.generation < 1 ||
    !Array.isArray(object.heads) ||
    !object.heads.every((head) => typeof head === "string") ||
    !Array.isArray(object.changes) || object.dataset === null ||
    typeof object.dataset !== "object" || Array.isArray(object.dataset)
  ) {
    throw adapterError("corrupt-data", "sync.snapshot");
  }
  try {
    return {
      generation: object.generation,
      heads: object.heads.map((head) => safeId(head, "sync.snapshot")),
      changes: object.changes.map((change) =>
        parseChange(change, "sync.snapshot")
      ),
      dataset: isValidatedHistoryDataset(object.dataset)
        ? cloneJson(object.dataset)
        : parseCurrentDataset(object.dataset),
    };
  } catch (error) {
    if (error instanceof Error && error.name === "AdapterError") throw error;
    throw adapterError("corrupt-data", "sync.snapshot");
  }
}

function initialSnapshot(
  snapshot: CausalSnapshot | undefined,
): CausalSnapshot {
  return snapshot === undefined
    ? {
      generation: 1,
      heads: [],
      changes: [],
      dataset: emptyPortableDataset(),
    }
    : cloneSnapshot(snapshot);
}

/** Version 2 stores each distinct record value once, retaining all ancestry. */
export function compactCausalSnapshot(snapshot: CausalSnapshot): JsonValue {
  const records: JsonValue[] = [];
  const indexes = new Map<string, number>();
  const shared = new WeakMap<object, number>();
  const pack = (dataset: PortableDataset): number[] =>
    datasetValues(dataset).map((record) => {
      if (record === null || typeof record !== "object") {
        throw adapterError("corrupt-data", "sync.pack");
      }
      const cached = shared.get(record);
      if (cached !== undefined) return cached;
      const key = JSON.stringify(record);
      let index = indexes.get(key);
      if (index === undefined) {
        index = records.length;
        indexes.set(key, index);
        records.push(record);
      }
      shared.set(record, index);
      return index;
    });
  const changes = snapshot.changes.map((change) => ({
    id: change.id,
    actorId: change.actorId,
    sequence: change.sequence,
    parents: change.parents,
    records: pack(datasetPayload(change, "sync.pack").dataset),
  }));
  const dataset = pack(snapshot.dataset);
  return asJsonValue({
    generation: snapshot.generation,
    heads: snapshot.heads,
    records,
    changes,
    dataset,
  });
}

export function expandCausalSnapshot(value: unknown): CausalSnapshot {
  const object = asJsonRecord(value);
  if (
    !object || !Array.isArray(object.records) || !Array.isArray(object.changes)
  ) {
    throw adapterError("corrupt-data", "sync.compact-snapshot");
  }
  const readDataset = createHistoryDatasetReader(object.records);
  const unpack = (references: unknown): PortableDataset => {
    try {
      return readDataset(references);
    } catch {
      throw adapterError("corrupt-data", "sync.compact-snapshot");
    }
  };
  return parseCausalSnapshot({
    generation: object.generation,
    heads: object.heads,
    dataset: unpack(object.dataset),
    changes: object.changes.map((raw) => {
      const change = asJsonRecord(raw);
      if (!change) throw adapterError("corrupt-data", "sync.compact-snapshot");
      return {
        id: change.id,
        actorId: change.actorId,
        sequence: change.sequence,
        parents: change.parents,
        payload: {
          type: "causal-dataset",
          schemaVersion: CAUSAL_SYNC_SCHEMA_VERSION,
          dataset: unpack(change.records),
        },
      };
    }),
  });
}

function envelopeBody(
  snapshot: CausalSnapshot,
  previous: CausalSnapshot,
): string {
  // Preserve the Drive tables when a randomly generated ID sorts first.
  // Wire order has no causal meaning. Local merge and export ordering stay
  // unchanged. The previous prefix enables verified partial downloads.
  let ordered = snapshot;
  if (previous.generation === snapshot.generation && previous.changes.length) {
    const known = new Set(previous.changes.map((change) => change.id));
    if (known.size === previous.changes.length) {
      ordered = {
        ...snapshot,
        changes: [
          ...previous.changes,
          ...snapshot.changes.filter((change) => !known.has(change.id)),
        ],
      };
    }
  }
  return JSON.stringify({
    schemaVersion: 2,
    type: "causal-sync-envelope",
    snapshot: compactCausalSnapshot(ordered),
  });
}

// Recovery must stay available even when validating or replaying the
// history would stall. Decode and validate the materialized dataset only.
// This view must never be used as input to synchronization.
export function readDriveRecoveryDataset(
  body: string,
): { dataset: PortableDataset; generation: number } {
  const { snapshot } = parseEnvelope(body, true);
  return { dataset: snapshot.dataset, generation: snapshot.generation };
}

function parseEnvelope(body: string, datasetOnly = false) {
  try {
    const parsed = JSON.parse(body) as unknown;
    const object = asJsonRecord(parsed);
    if (
      (object?.schemaVersion !== 1 && object?.schemaVersion !== 2) ||
      object.type !== "causal-sync-envelope"
    ) throw new Error("invalid envelope");
    const value = datasetOnly
      ? { ...asJsonRecord(object.snapshot), changes: [] }
      : object.snapshot;
    return {
      compact: object.schemaVersion === 2,
      snapshot: object.schemaVersion === 2
        ? expandCausalSnapshot(value)
        : parseCausalSnapshot(value),
    };
  } catch (error) {
    if (error instanceof Error && error.name === "AdapterError") throw error;
    throw adapterError("corrupt-data", "sync.remote-envelope");
  }
}

export function createDriveCausalSyncPort(
  options: DriveCausalSyncOptions,
): DriveCausalSyncPort {
  const fileName = options.fileName ?? CAUSAL_SYNC_FILE_NAME;
  let knownFile: DriveFile | undefined;
  let knownSnapshot: CausalSnapshot | undefined;
  let compact = false;

  const readRemote = async (
    operationOptions?: OperationOptions,
  ): Promise<CausalSnapshot> => {
    const marker = await options.drive.readRetirementMarker(operationOptions);
    if (marker !== undefined) throw adapterError("retired", "sync.remote-read");
    const file = await options.drive.readAppData(fileName, operationOptions);
    knownFile = undefined;
    knownSnapshot = undefined;
    const parsed = file === undefined
      ? { snapshot: initialSnapshot(options.initialSnapshot), compact: false }
      : parseEnvelope(file.body);
    knownFile = file;
    compact = parsed.compact;
    knownSnapshot = parsed.snapshot;
    return cloneSnapshot(parsed.snapshot);
  };

  return {
    read: readRemote,
    exportPacket: async (operationOptions) => {
      const snapshot = await readRemote(operationOptions);
      return {
        generation: snapshot.generation,
        heads: [...snapshot.heads],
        changes: snapshot.changes.map(cloneCausalChange),
      };
    },
    applyPacket: async (
      packet,
      operationOptions,
    ): Promise<CausalApplyResult> => {
      const remote = knownSnapshot !== undefined
        ? cloneSnapshot(knownSnapshot)
        : await readRemote(operationOptions);
      knownSnapshot = undefined;
      const incoming = snapshotFromPacket(remote, packet);
      const merged = mergeCausalSnapshots(remote, incoming);
      try {
        if (
          knownFile !== undefined &&
          merged.snapshot.generation === remote.generation &&
          merged.appliedChangeIds.length === 0
        ) {
          return {
            snapshot: cloneSnapshot(merged.snapshot),
            appliedChangeIds: [],
            conflicts: merged.conflicts,
          };
        }
        const written = await options.drive.writeAppData({
          name: fileName,
          body: envelopeBody(merged.snapshot, remote),
          ...(knownFile === undefined ? { createOnly: true } : {
            expectedId: knownFile.id,
            expectedEtag: knownFile.etag,
            ...(merged.snapshot.generation === remote.generation && compact
              ? { transferGeneration: remote.generation }
              : {}),
          }),
        }, operationOptions);
        knownFile = written;
        return {
          snapshot: cloneSnapshot(merged.snapshot),
          appliedChangeIds: merged.appliedChangeIds,
          conflicts: merged.conflicts,
        };
      } catch (error) {
        knownFile = undefined;
        knownSnapshot = undefined;
        throw error;
      }
    },
    resetRemoteSyncFile: async (operationOptions) => {
      const marker = await options.drive.readRetirementMarker(operationOptions);
      if (marker !== undefined) {
        throw adapterError("retired", "sync.remote-reset");
      }
      // List raw app-data files so recovery can remove duplicate sync files.
      // Ordinary reads intentionally reject duplicate names, which otherwise
      // makes the explicit recovery action unable to reach either copy.
      const files = (await options.drive.listAppData(operationOptions)).filter(
        (file) => file.name === fileName,
      );
      if (files.length === 0) {
        knownFile = undefined;
        knownSnapshot = undefined;
        // Another authorized device may have removed the malformed file
        // between the visible error and this explicit recovery action. The
        // desired postcondition already holds, so continue with a fresh sync.
        return;
      }
      for (const file of files) {
        await options.drive.deleteAppData(
          fileName,
          file.etag,
          operationOptions,
        );
      }
      knownFile = undefined;
      knownSnapshot = undefined;
    },
  };
}

export type InMemoryCausalSyncPort = CausalSyncPort & CausalSyncRecoveryPort & {
  readonly setSnapshot: (snapshot: CausalSnapshot) => void;
  readonly retire: () => void;
};

export function createInMemoryCausalSyncPort(
  options: InMemoryCausalSyncOptions = {},
): InMemoryCausalSyncPort {
  let snapshot = initialSnapshot(options.initialSnapshot);
  let retired = false;
  const before = async (
    operation: "read" | "apply",
    operationOptions?: OperationOptions,
  ): Promise<void> => {
    if (operationOptions?.signal?.aborted) {
      throw adapterError("aborted", `sync.in-memory.${operation}`);
    }
    await options.beforeOperation?.(operation, operationOptions);
  };
  return {
    read: async (operationOptions) => {
      await before("read", operationOptions);
      if (retired) throw adapterError("retired", "sync.in-memory.read");
      return cloneSnapshot(snapshot);
    },
    exportPacket: async (operationOptions) => {
      const current = await before("read", operationOptions).then(() => {
        if (retired) throw adapterError("retired", "sync.in-memory.export");
        return cloneSnapshot(snapshot);
      });
      return {
        generation: current.generation,
        heads: [...current.heads],
        changes: current.changes.map(cloneCausalChange),
      };
    },
    applyPacket: async (packet, operationOptions) => {
      await before("apply", operationOptions);
      if (retired) throw adapterError("retired", "sync.in-memory.apply");
      const merged = mergeCausalSnapshots(
        snapshot,
        snapshotFromPacket(snapshot, packet),
      );
      snapshot = merged.snapshot;
      return {
        snapshot: cloneSnapshot(snapshot),
        appliedChangeIds: merged.appliedChangeIds,
        conflicts: merged.conflicts,
      };
    },
    resetRemoteSyncFile: async (operationOptions) => {
      await before("read", operationOptions);
      if (retired) throw adapterError("retired", "sync.in-memory.reset");
      snapshot = initialSnapshot(undefined);
    },
    setSnapshot: (next) => snapshot = cloneSnapshot(next),
    retire: () => retired = true,
  };
}
