import {
  MCP_ACTIVITY_LOG_LIMIT,
  MCP_ACTIVITY_LOG_VERSION,
  type McpActivityEntry,
  type McpActivityLog,
  McpActivityLogSchema,
} from "../../domain/mcp/index.ts";
import type {
  JsonValue,
  LocalPort,
  LocalTransaction,
  OperationOptions,
} from "../ports/index.ts";

export const MCP_ACTIVITY_LOG_KEY = "mcp:activity-log";
export const MCP_SNAPSHOT_HASH_KEY = "mcp:snapshot-hash";

function emptyLog(): McpActivityLog {
  return { version: MCP_ACTIVITY_LOG_VERSION, entries: [] };
}

function parseLog(raw: unknown): McpActivityLog {
  const parsed = McpActivityLogSchema.safeParse(raw);
  return parsed.success ? parsed.data : emptyLog();
}

function mergeEntries(
  existing: readonly McpActivityEntry[],
  incoming: readonly McpActivityEntry[],
): McpActivityEntry[] {
  const byOpId = new Map<string, McpActivityEntry>();
  for (const entry of existing) byOpId.set(entry.opId, entry);
  for (const entry of incoming) {
    if (!byOpId.has(entry.opId)) byOpId.set(entry.opId, entry);
  }
  return [...byOpId.values()]
    .sort((left, right) =>
      right.syncedAt < left.syncedAt
        ? -1
        : right.syncedAt > left.syncedAt
        ? 1
        : right.addedAt < left.addedAt
        ? -1
        : right.addedAt > left.addedAt
        ? 1
        : left.opId < right.opId
        ? -1
        : left.opId > right.opId
        ? 1
        : 0
    )
    .slice(0, MCP_ACTIVITY_LOG_LIMIT);
}

export async function readMcpActivityLogFromTransaction(
  transaction: LocalTransaction,
  options?: OperationOptions,
): Promise<McpActivityLog> {
  const raw = await transaction.get<JsonValue>(
    "sync-metadata",
    MCP_ACTIVITY_LOG_KEY,
    options,
  );
  return parseLog(raw);
}

export async function appendMcpActivityEntriesInTransaction(
  transaction: LocalTransaction,
  incoming: readonly McpActivityEntry[],
  options?: OperationOptions,
): Promise<McpActivityLog> {
  const current = await readMcpActivityLogFromTransaction(transaction, options);
  const next: McpActivityLog = {
    version: MCP_ACTIVITY_LOG_VERSION,
    entries: mergeEntries(current.entries, incoming),
  };
  await transaction.put(
    "sync-metadata",
    MCP_ACTIVITY_LOG_KEY,
    next as unknown as JsonValue,
    options,
  );
  return next;
}

export async function readMcpActivityLog(
  local: LocalPort,
  options?: OperationOptions,
): Promise<McpActivityLog> {
  return await local.transaction(
    "readonly",
    (transaction) => readMcpActivityLogFromTransaction(transaction, options),
    options,
  );
}

export async function appendMcpActivityEntries(
  local: LocalPort,
  incoming: readonly McpActivityEntry[],
  options?: OperationOptions,
): Promise<McpActivityLog> {
  if (incoming.length === 0) return await readMcpActivityLog(local, options);
  return await local.transaction(
    "readwrite",
    (transaction) =>
      appendMcpActivityEntriesInTransaction(transaction, incoming, options),
    options,
  );
}

export async function markMcpActivityRead(
  local: LocalPort,
  opIds?: readonly string[],
  options?: OperationOptions,
): Promise<McpActivityLog> {
  const targetIds = opIds === undefined ? undefined : new Set(opIds);
  return await local.transaction("readwrite", async (transaction) => {
    const current = await readMcpActivityLogFromTransaction(
      transaction,
      options,
    );
    const next: McpActivityLog = {
      version: MCP_ACTIVITY_LOG_VERSION,
      entries: current.entries.map((entry) =>
        targetIds === undefined || targetIds.has(entry.opId)
          ? { ...entry, read: true }
          : entry
      ),
    };
    await transaction.put(
      "sync-metadata",
      MCP_ACTIVITY_LOG_KEY,
      next as unknown as JsonValue,
      options,
    );
    return next;
  }, options);
}

export async function readMcpSnapshotHash(
  local: LocalPort,
  options?: OperationOptions,
): Promise<string | null> {
  const raw = await local.transaction(
    "readonly",
    (transaction) =>
      transaction.get<JsonValue>(
        "sync-metadata",
        MCP_SNAPSHOT_HASH_KEY,
        options,
      ),
    options,
  );
  return typeof raw === "string" ? raw : null;
}

export async function writeMcpSnapshotHash(
  local: LocalPort,
  hash: string | null,
  options?: OperationOptions,
): Promise<void> {
  await local.transaction("readwrite", async (transaction) => {
    if (hash === null) {
      await transaction.delete("sync-metadata", MCP_SNAPSHOT_HASH_KEY, options);
    } else {
      await transaction.put(
        "sync-metadata",
        MCP_SNAPSHOT_HASH_KEY,
        hash,
        options,
      );
    }
  }, options);
}
