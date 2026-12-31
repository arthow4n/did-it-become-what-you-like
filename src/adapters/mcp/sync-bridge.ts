import {
  buildMcpSnapshot,
  MCP_SNAPSHOT_FILE_NAME,
  type McpActivityEntry,
  mcpSnapshotContentFingerprint,
  planMcpInboxIngestion,
} from "../../domain/mcp/index.ts";
import {
  isAdapterError,
  type JsonValue,
  type LocalPort,
  type OperationOptions,
} from "../ports/index.ts";
import type { DriveAdapter } from "../drive/index.ts";
import { datasetFromEntries } from "../sync/causal.ts";
import { readLedgerWithHistory } from "../sync/local-change.ts";
import {
  appendMcpActivityEntriesInTransaction,
  MCP_SNAPSHOT_HASH_KEY,
  writeMcpSnapshotHash,
} from "./activity-store.ts";
import type { McpServerClient } from "./client.ts";

function generationOf(raw: JsonValue | undefined): number {
  if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
    const snapshot = (raw as Record<string, unknown>).snapshot;
    if (
      snapshot !== null && typeof snapshot === "object" &&
      !Array.isArray(snapshot)
    ) {
      const generation = (snapshot as Record<string, unknown>).generation;
      if (
        typeof generation === "number" && Number.isSafeInteger(generation) &&
        generation >= 1
      ) {
        return generation;
      }
    }
  }
  return 1;
}

// Never project records from one generation under another one if a
// replacement or a write commits between reads in a different tab.
async function readProjectionSource(
  local: LocalPort,
  options?: OperationOptions,
  includeHash = false,
) {
  const [{ entries, stored }, previousHash] = await local.transaction(
    "readonly",
    (tx) =>
      Promise.all([
        readLedgerWithHistory(tx, options),
        includeHash
          ? tx.get("sync-metadata", MCP_SNAPSHOT_HASH_KEY, options)
          : undefined,
      ]),
    options,
  );
  return {
    dataset: datasetFromEntries(entries),
    generation: generationOf(stored),
    previousHash,
  };
}
export async function publishMcpSnapshotIfChanged(
  local: LocalPort,
  drive: Pick<DriveAdapter, "listAppData" | "writeAppData" | "deleteAppData">,
  options?: {
    readonly force?: boolean;
    readonly now?: () => string;
    readonly operationOptions?: OperationOptions;
  },
): Promise<{ readonly published: boolean; readonly hash: string }> {
  const opOptions = options?.operationOptions;
  const { dataset, generation, previousHash } = await readProjectionSource(
    local,
    opOptions,
    true,
  );
  const snapshot = buildMcpSnapshot(
    dataset,
    generation,
    (options?.now ?? (() => new Date().toISOString()))(),
  );
  const hash = mcpSnapshotContentFingerprint(snapshot);
  if (!options?.force && previousHash === hash) {
    return { published: false, hash };
  }

  const body = JSON.stringify(snapshot);
  try {
    await drive.writeAppData({
      name: MCP_SNAPSHOT_FILE_NAME,
      body,
      ...(options?.force ? {} : { transferGeneration: generation }),
    }, opOptions);
  } catch (error) {
    if (isAdapterError(error) && error.code === "corrupt-data") {
      // Remove duplicate derived snapshot files and write one clean copy.
      const files = (await drive.listAppData(opOptions)).filter((file) =>
        file.name === MCP_SNAPSHOT_FILE_NAME
      );
      if (files.length < 2) throw error;
      for (const file of files) {
        await drive.deleteAppData(file.name, file.etag, opOptions);
      }
      await drive.writeAppData(
        { name: MCP_SNAPSHOT_FILE_NAME, body },
        opOptions,
      );
    } else {
      throw error;
    }
  }

  await writeMcpSnapshotHash(local, hash, opOptions);
  return { published: true, hash };
}

export type ReconcileMcpInboxResult = {
  readonly hasMcpKey: boolean;
  readonly ingestedCount: number;
  readonly entries: readonly McpActivityEntry[];
  readonly skippedWarnings: readonly string[];
  readonly ackError?: string;
  readonly shouldFollowUpSync: boolean;
  readonly snapshotPublished: boolean;
};

export async function reconcileMcpInboxOnSync(input: {
  readonly local: LocalPort;
  readonly drive: Pick<
    DriveAdapter,
    "listAppData" | "writeAppData" | "deleteAppData"
  >;
  readonly mcpClient: McpServerClient;
  readonly now?: () => string;
  readonly ackedLocally?: Set<string>;
  /** A foreground inbox check can skip projecting the ledger when nothing arrived. */
  readonly inboxOnly?: boolean;
  readonly operationOptions?: OperationOptions;
}): Promise<ReconcileMcpInboxResult> {
  const now = input.now ?? (() => new Date().toISOString());
  const ackedLocally = input.ackedLocally ?? new Set<string>();
  const opOptions = input.operationOptions;

  const inbox = await input.mcpClient.fetchInbox();
  const pendingOps = inbox.operations.filter((op) =>
    !ackedLocally.has(op.opId)
  );

  if (pendingOps.length === 0) {
    if (!inbox.hasMcpKey || input.inboxOnly) {
      return {
        hasMcpKey: inbox.hasMcpKey,
        ingestedCount: 0,
        entries: [],
        skippedWarnings: [],
        shouldFollowUpSync: false,
        snapshotPublished: false,
      };
    }
    const snapshotResult = await publishMcpSnapshotIfChanged(
      input.local,
      input.drive,
      { now, operationOptions: opOptions },
    );
    return {
      hasMcpKey: inbox.hasMcpKey,
      ingestedCount: 0,
      entries: [],
      skippedWarnings: [],
      shouldFollowUpSync: false,
      snapshotPublished: snapshotResult.published,
    };
  }

  const { dataset, generation } = await readProjectionSource(
    input.local,
    opOptions,
  );
  const plan = planMcpInboxIngestion(dataset, generation, pendingOps, now());

  const hasRecordMutations = plan.recordsToPut.length > 0 ||
    plan.recordsToDelete.length > 0;

  if (hasRecordMutations || plan.activityEntries.length > 0) {
    await input.local.transaction("readwrite", async (transaction) => {
      for (const item of plan.recordsToDelete) {
        await transaction.delete("records", item.key, opOptions);
      }
      for (const item of plan.recordsToPut) {
        await transaction.put(
          "records",
          item.key,
          item.value as unknown as JsonValue,
          opOptions,
        );
      }
      if (plan.activityEntries.length > 0) {
        await appendMcpActivityEntriesInTransaction(
          transaction,
          plan.activityEntries,
          opOptions,
        );
      }
    }, opOptions);
  }

  let ackError: string | undefined;
  if (plan.acknowledgeOpIds.length > 0) {
    try {
      await input.mcpClient.acknowledgeInbox(plan.acknowledgeOpIds);
      for (const opId of plan.acknowledgeOpIds) ackedLocally.add(opId);
    } catch (error) {
      // Prevent repeated ingestion/ack loops during this session while keeping
      // idempotency safe across reloads via deterministic StableIds.
      for (const opId of plan.acknowledgeOpIds) ackedLocally.add(opId);
      ackError = error instanceof Error
        ? error.message
        : "Could not clear synced AI inbox entries.";
    }
  }

  let snapshotPublished = false;
  if (!hasRecordMutations && inbox.hasMcpKey) {
    const snapshotResult = await publishMcpSnapshotIfChanged(
      input.local,
      input.drive,
      { now, operationOptions: opOptions },
    );
    snapshotPublished = snapshotResult.published;
  }

  return {
    hasMcpKey: inbox.hasMcpKey,
    ingestedCount: plan.activityEntries.length,
    entries: plan.activityEntries,
    skippedWarnings: plan.skippedWarnings,
    ...(ackError === undefined ? {} : { ackError }),
    shouldFollowUpSync: hasRecordMutations,
    snapshotPublished,
  };
}
