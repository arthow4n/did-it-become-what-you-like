import {
  adapterError,
  type CausalSnapshot,
  type CausalSyncPort,
  type IdPort,
  type JsonValue,
  type LocalEntry,
  type LocalPort,
  type LocalTransaction,
  type OperationOptions,
  type SyncConflict,
} from "../ports/index.ts";
import type { Device, PortableDataset, StableId } from "../../domain/index.ts";
import {
  CAUSAL_STATE_KEY,
  CAUSAL_STATE_VERSION,
  cloneCausalChange,
  compactCausalSnapshot,
  datasetEntries,
  datasetFromEntries,
  expandCausalSnapshot,
  initialCausalSnapshot,
  mergeCausalSnapshots,
  parseCausalSnapshot,
  type PersistedCausalState,
  readLocalDataset,
} from "./causal.ts";
import { appendLocalChange, readLedgerWithHistory } from "./local-change.ts";

export type SyncProgress =
  | {
    readonly step:
      | "preparing"
      | "downloading"
      | "checking"
      | "merging"
      | "committing"
      | "uploading"
      | "finishing";
  }
  | {
    readonly step: "saving";
    readonly completed: number;
    readonly total: number;
  };

export type CausalExchangeOptions = {
  readonly onProgress?: (progress: SyncProgress) => void;
  readonly local: LocalPort;
  readonly remote: CausalSyncPort;
  readonly deviceId: StableId;
  readonly ids: Pick<IdPort, "next">;
  readonly now: () => string;
  readonly deviceRecords?: () => readonly Device[];
};

export type CausalExchangeResult = {
  readonly snapshot: CausalSnapshot;
  readonly lastSyncedAt: string;
  readonly pendingChangeCount: number;
  readonly conflicts: readonly SyncConflict[];
  readonly pulledChangeIds: readonly StableId[];
  readonly pushedChangeIds: readonly StableId[];
};

export type CausalExchangeStatus =
  & Pick<
    CausalExchangeResult,
    "lastSyncedAt" | "pendingChangeCount" | "conflicts"
  >
  & { readonly devices: readonly Device[] };

export function causalExchangeStatus(
  result: CausalExchangeResult,
): CausalExchangeStatus {
  return {
    lastSyncedAt: result.lastSyncedAt,
    pendingChangeCount: result.pendingChangeCount,
    conflicts: result.conflicts,
    devices: result.snapshot.dataset.devices,
  };
}

function asJsonValue(value: unknown): JsonValue {
  return value as JsonValue;
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function parsePersistedState(value: unknown): CausalSnapshot {
  const object = asObject(value);
  if (
    object?.type !== "s402-causal-state" ||
    (object.version !== 1 && object.version !== 2) ||
    object.snapshot === undefined
  ) {
    throw adapterError("corrupt-data", "sync.causal-state");
  }
  return object.version === 2
    ? expandCausalSnapshot(object.snapshot)
    : parseCausalSnapshot(object.snapshot);
}

async function persistSnapshot(
  transaction: LocalTransaction,
  snapshot: CausalSnapshot,
  options?: OperationOptions,
): Promise<void> {
  const value: PersistedCausalState = {
    type: "s402-causal-state",
    version: CAUSAL_STATE_VERSION,
    snapshot: compactCausalSnapshot(snapshot),
  };
  await transaction.put(
    "sync-metadata",
    CAUSAL_STATE_KEY,
    asJsonValue(value),
    options,
  );
}

export type CausalStateRecoveryOptions = {
  readonly local: LocalPort;
  readonly deviceRecords?: () => readonly Device[];
};

/**
 * Rebuild the local causal metadata without touching the user's records.
 *
 * This is intentionally separate from an ordinary exchange: an exchange must
 * parse the previous snapshot first, while explicit corrupt-data recovery
 * needs a clean starting point.
 */
export async function rebuildPersistedCausalState(
  options: CausalStateRecoveryOptions,
  operationOptions?: OperationOptions,
): Promise<void> {
  const dataset = withDeviceRecords(
    await readLocalDataset(options.local, operationOptions),
    options.deviceRecords?.(),
  );
  const snapshot = initialCausalSnapshot(dataset);
  await options.local.transaction(
    "readwrite",
    (transaction) => persistSnapshot(transaction, snapshot, operationOptions),
    operationOptions,
  );
}

function pendingCount(
  snapshot: CausalSnapshot,
  remote: CausalSnapshot,
): number {
  const remoteIds = new Set(remote.changes.map((change) => change.id));
  return snapshot.changes.filter((change) => !remoteIds.has(change.id)).length;
}

function withDeviceRecords(
  dataset: PortableDataset,
  deviceRecords: readonly Device[] | undefined,
): PortableDataset {
  if (deviceRecords === undefined) return dataset;
  const devices = new Map<StableId, Device>();
  for (const device of dataset.devices) devices.set(device.id, device);
  for (const device of deviceRecords) {
    devices.set(device.id, structuredClone(device));
  }
  return { ...dataset, devices: [...devices.values()] };
}

type LocalCheckpoint = {
  readonly snapshot: CausalSnapshot;
  readonly recordsVersion?: string;
  readonly records: PortableDataset;
  readonly entries: readonly LocalEntry[];
  readonly reconciled: boolean;
};

function prepareExchange(
  options: CausalExchangeOptions,
  operationOptions: OperationOptions,
): Promise<LocalCheckpoint> {
  // Read records and their causal base atomically. Persist dirty edits before
  // touching the network so a failed exchange retries the very same IDs.
  return options.local.transaction("readwrite", async (tx) => {
    const [{ entries, stored }, recordsVersion] = await Promise.all([
      readLedgerWithHistory(tx, operationOptions),
      tx.recordsVersion?.(),
    ]);
    const previous = stored === undefined
      ? initialCausalSnapshot()
      : parsePersistedState(stored);
    const records = datasetFromEntries(entries);
    const snapshot = appendLocalChange(
      previous,
      withDeviceRecords(records, options.deviceRecords?.()),
      options,
    );
    if (
      previous !== snapshot ||
      asObject(stored)?.version !== CAUSAL_STATE_VERSION
    ) {
      await persistSnapshot(tx, snapshot, operationOptions);
    }
    return { snapshot, recordsVersion, records, entries, reconciled: false };
  }, operationOptions);
}

function reconcileLocalTransaction(
  options: CausalExchangeOptions,
  previous: LocalCheckpoint,
  remoteSnapshot: CausalSnapshot,
  operationOptions: OperationOptions,
): Promise<LocalCheckpoint> {
  return options.local.transaction("readwrite", async (transaction) => {
    // Recheck inside each committing transaction, including after upload.
    // Other tabs can write during either network wait. Older stores and
    // unversioned ports always take the full read path.
    const version = await transaction.recordsVersion?.();
    const unchanged = version !== undefined &&
      version === previous.recordsVersion;
    // A peer may already have published this edit. Reusing the stale
    // ancestry would mint a second change ID for the same purchase.
    const { entries, stored } = unchanged
      ? { entries: previous.entries, stored: undefined }
      : await readLedgerWithHistory(transaction, operationOptions);
    const base = stored === undefined
      ? previous.snapshot
      : parsePersistedState(stored);
    if (
      (!unchanged && stored === undefined) ||
      base.generation !== previous.snapshot.generation
    ) {
      // A replacement or local reset invalidates this exchange. A retry
      // starts from the replacement instead of uploading the previous data.
      throw adapterError("unavailable", "sync.local-history-replaced");
    }
    const records = unchanged ? previous.records : datasetFromEntries(entries);
    const currentDataset = withDeviceRecords(
      records,
      options.deviceRecords?.(),
    );
    const currentSnapshot = unchanged &&
        JSON.stringify(currentDataset.devices) ===
          JSON.stringify(base.dataset.devices)
      ? base
      : appendLocalChange(base, currentDataset, options);
    const merged = mergeCausalSnapshots(currentSnapshot, remoteSnapshot);
    const reconciled = merged.snapshot;
    // Without a new local change, adoption or incoming change, merge keeps
    // the current dataset and every payload. It can still normalize ordering.
    const historyChanged = currentSnapshot !== base ||
      reconciled.generation !== base.generation ||
      merged.appliedChangeIds.length > 0 ||
      reconciled.changes.length !== base.changes.length ||
      reconciled.changes.some((change, i) =>
        change.id !== base.changes[i].id
      ) ||
      JSON.stringify(reconciled.heads) !== JSON.stringify(base.heads);
    if (unchanged && previous.reconciled && !historyChanged) return previous;

    const nextEntries = datasetEntries(reconciled.dataset);
    const nextKeys = new Set(nextEntries.map((entry) => entry.key));
    const existing = new Map(entries.map((entry) => [entry.key, entry.value]));
    for (const entry of entries) {
      if (!nextKeys.has(entry.key)) {
        await transaction.delete("records", entry.key, operationOptions);
      }
    }
    const updates = nextEntries.filter((entry) =>
      JSON.stringify(existing.get(entry.key)) !== JSON.stringify(entry.value)
    );
    // Keep a bounded number of independent requests in the same transaction.
    // Avoid a separate browser round trip for every field of every record.
    // Never race two revisions of the same key.
    const batchSize = nextKeys.size === nextEntries.length ? 32 : 1;
    for (let i = 0; i < updates.length; i += batchSize) {
      options.onProgress?.({
        step: "saving",
        completed: i,
        total: updates.length,
      });
      await Promise.all(
        updates.slice(i, i + batchSize).map((entry) =>
          transaction.put(
            "records",
            entry.key,
            entry.value,
            operationOptions,
          )
        ),
      );
    }
    if (updates.length) options.onProgress?.({ step: "committing" });
    if (historyChanged) {
      await persistSnapshot(transaction, reconciled, operationOptions);
    }
    return {
      snapshot: reconciled,
      recordsVersion: await transaction.recordsVersion?.(),
      records: reconciled.dataset,
      entries: nextEntries,
      reconciled: true,
    };
  }, operationOptions);
}

export async function runCausalExchange(
  options: CausalExchangeOptions,
  operationOptions?: OperationOptions,
): Promise<CausalExchangeResult> {
  operationOptions = { ...operationOptions, origin: "sync" };
  options.onProgress?.({ step: "preparing" });
  const prepared = await prepareExchange(options, operationOptions);

  // This is deliberately a separate read from the upload. The remote state
  // is always observed before a packet containing local changes is pushed.
  options.onProgress?.({ step: "downloading" });
  const remoteBefore = await options.remote.read(operationOptions);
  options.onProgress?.({ step: "merging" });
  const knownIds = new Set(
    prepared.snapshot.changes.map((change) => change.id),
  );
  const pulled = remoteBefore.changes
    .filter((change) => !knownIds.has(change.id))
    .map((change) => change.id);
  const pulledLocal = await reconcileLocalTransaction(
    options,
    prepared,
    remoteBefore,
    operationOptions,
  );
  options.onProgress?.({ step: "uploading" });
  const upload = await options.remote.applyPacket(
    {
      generation: pulledLocal.snapshot.generation,
      heads: pulledLocal.snapshot.heads,
      changes: pulledLocal.snapshot.changes.map(cloneCausalChange),
    },
    operationOptions,
  );
  options.onProgress?.({ step: "finishing" });
  const { snapshot: finalSnapshot } = await reconcileLocalTransaction(
    options,
    pulledLocal,
    upload.snapshot,
    operationOptions,
  );
  const conflicts = [
    ...upload.conflicts,
  ];
  return {
    snapshot: finalSnapshot,
    lastSyncedAt: options.now(),
    pendingChangeCount: pendingCount(finalSnapshot, upload.snapshot),
    conflicts,
    pulledChangeIds: pulled,
    pushedChangeIds: upload.appliedChangeIds,
  };
}
