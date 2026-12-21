import { IDBKeyRange, indexedDB } from "fake-indexeddb";
import { expect, test, vi } from "vitest";
import {
  MCP_SNAPSHOT_FILE_NAME,
  type McpInboxOperation,
  parseMcpSnapshot,
} from "../../domain/mcp/index.ts";
import {
  CURRENT_SCHEMA_VERSION,
  UNCATEGORIZED_CATEGORY_ID,
} from "../../domain/schema/index.ts";
import { createFakeDrivePorts } from "../../test-support/fakes/ports.ts";
import {
  deleteLocalRepositoryDatabase,
  openLocalRepository,
} from "../local/index.ts";
import {
  markMcpActivityRead,
  type McpServerClient,
  publishMcpSnapshotIfChanged,
  readMcpActivityLog,
  reconcileMcpInboxOnSync,
} from "./index.ts";

async function withRepo(
  run: (
    repository: Awaited<ReturnType<typeof openLocalRepository>>,
  ) => Promise<void>,
) {
  const databaseName = `did-it-become-what-you-like-mcp-${Date.now()}-${
    Math.floor(Math.random() * 1_000_000)
  }`;
  await deleteLocalRepositoryDatabase(databaseName, indexedDB).catch(
    () => undefined,
  );
  const repository = await openLocalRepository({
    databaseName,
    deviceId: "device-mcp-test",
    indexedDB,
    keyRange: IDBKeyRange,
    now: () => "2026-12-10T12:00:00.000Z",
  });
  try {
    await repository.transaction("readwrite", async (tx) => {
      await tx.put("records", "proj-1", {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "project",
        id: "proj-1",
        name: "Sweden",
        defaultCurrency: "SEK",
        archived: false,
      });
      await tx.put("records", UNCATEGORIZED_CATEGORY_ID, {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "category",
        id: UNCATEGORIZED_CATEGORY_ID,
        name: "Uncategorized",
        sortOrder: 0,
        archived: false,
        system: true,
      });
      await tx.put("records", "cat-food", {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "category",
        id: "cat-food",
        name: "Food",
        sortOrder: 1,
        archived: false,
        system: false,
      });
      await tx.put("records", "settings-portable", {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "portable-settings",
        id: "settings-portable",
        expenseDayBoundary: "03:00",
      });
    });
    await run(repository);
  } finally {
    repository.close();
    await deleteLocalRepositoryDatabase(databaseName, indexedDB).catch(
      () => undefined,
    );
  }
}

function makeFakeMcpClient(
  overrides: Partial<McpServerClient> = {},
): McpServerClient {
  return {
    getKeyStatus: vi.fn(async () => ({
      configured: true,
      keyPrefix: "mcpk_abc1234",
      createdAt: 1000,
      lastUsedAt: null,
      mcpEndpoint: "https://sync.example.workers.dev/mcp",
      pendingInboxCount: 0,
    })),
    generateKey: vi.fn(async () => ({
      apiKey: "mcpk_generated",
      keyPrefix: "mcpk_generat",
      createdAt: 1000,
      mcpEndpoint: "https://sync.example.workers.dev/mcp",
    })),
    revokeKey: vi.fn(async () => undefined),
    fetchInbox: vi.fn(async () => ({ hasMcpKey: true, operations: [] })),
    acknowledgeInbox: vi.fn(async (opIds) => ({
      status: "ok" as const,
      clearedCount: opIds.length,
    })),
    clearInbox: vi.fn(async () => ({ status: "ok" as const, clearedCount: 0 })),
    ...overrides,
  };
}

test("publishMcpSnapshotIfChanged skips redundant uploads when dataset fingerprint is unchanged", async () => {
  await withRepo(async (repository) => {
    const drive = createFakeDrivePorts();
    await drive.authorize();

    const first = await publishMcpSnapshotIfChanged(repository, drive, {
      now: () => "2026-12-10T12:00:00.000Z",
    });
    expect(first.published).toBe(true);

    const file = await drive.readAppData(MCP_SNAPSHOT_FILE_NAME);
    expect(file).toBeDefined();
    const snapshot = parseMcpSnapshot(file!.body);
    expect(snapshot.projects.map((p) => p.id)).toEqual(["proj-1"]);

    const second = await publishMcpSnapshotIfChanged(repository, drive, {
      now: () => "2026-12-10T13:00:00.000Z",
    });
    expect(second.published).toBe(false);

    const forced = await publishMcpSnapshotIfChanged(repository, drive, {
      force: true,
      now: () => "2026-12-10T14:00:00.000Z",
    });
    expect(forced.published).toBe(true);
  });
});

test("reconcileMcpInboxOnSync atomically commits pending receipt, records unread activity, and acknowledges ops", async () => {
  await withRepo(async (repository) => {
    const drive = createFakeDrivePorts();
    await drive.authorize();
    const pendingOp: McpInboxOperation = {
      opId: "mcp-op-rec-1",
      generation: 1,
      opType: "add_receipt",
      createdAt: "2026-12-10T11:00:00.000Z",
      receipt: {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "receipt",
        id: "receipt-ai-1",
        projectId: "proj-1",
        date: "2026-12-10",
        merchant: "Coop",
        currency: "SEK",
        printedTotal: "-75",
      },
      purchaseLines: [
        {
          schemaVersion: CURRENT_SCHEMA_VERSION,
          type: "receipt-purchase-line",
          id: "line-ai-1",
          receiptId: "receipt-ai-1",
          projectId: "proj-1",
          categoryId: "cat-food",
          description: "Cheese",
          lineTotal: "-75",
        },
      ],
      adjustments: [],
    };
    const mcpClient = makeFakeMcpClient({
      fetchInbox: vi.fn(async () => ({
        hasMcpKey: true,
        operations: [pendingOp],
      })),
    });
    const ackedLocally = new Set<string>();

    const result = await reconcileMcpInboxOnSync({
      local: repository,
      drive,
      mcpClient,
      now: () => "2026-12-10T12:00:00.000Z",
      ackedLocally,
    });

    expect(result.ingestedCount).toBe(1);
    expect(result.shouldFollowUpSync).toBe(true);
    expect(mcpClient.acknowledgeInbox).toHaveBeenCalledWith(["mcp-op-rec-1"]);
    expect(ackedLocally.has("mcp-op-rec-1")).toBe(true);

    const savedReceipt = await repository.transaction(
      "readonly",
      (tx) => tx.get("records", "receipt-ai-1"),
    );
    expect(savedReceipt).toMatchObject({
      id: "receipt-ai-1",
      merchant: "Coop",
    });

    const log = await readMcpActivityLog(repository);
    expect(log.entries).toHaveLength(1);
    expect(log.entries[0]).toMatchObject({
      opId: "mcp-op-rec-1",
      kind: "receipt",
      recordId: "receipt-ai-1",
      read: false,
      amount: "-75",
      lineCount: 1,
    });

    const updatedLog = await markMcpActivityRead(repository, ["mcp-op-rec-1"]);
    expect(updatedLog.entries[0]?.read).toBe(true);
  });
});

test("reconcileMcpInboxOnSync surfaces ack errors without looping inside the same session", async () => {
  await withRepo(async (repository) => {
    const drive = createFakeDrivePorts();
    await drive.authorize();
    const pendingOp: McpInboxOperation = {
      opId: "mcp-op-exp-1",
      generation: 1,
      opType: "add_expense",
      createdAt: "2026-12-10T11:00:00.000Z",
      expense: {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "expense",
        id: "exp-ai-1",
        projectId: "proj-1",
        categoryId: "cat-food",
        date: "2026-12-10",
        amount: "-25",
        currency: "SEK",
        description: "Tea",
        source: "manual",
      },
    };
    const mcpClient = makeFakeMcpClient({
      fetchInbox: vi.fn(async () => ({
        hasMcpKey: true,
        operations: [pendingOp],
      })),
      acknowledgeInbox: vi.fn(async () => {
        throw new Error("ack failed");
      }),
    });
    const ackedLocally = new Set<string>();

    const first = await reconcileMcpInboxOnSync({
      local: repository,
      drive,
      mcpClient,
      ackedLocally,
    });
    expect(first.ingestedCount).toBe(1);
    expect(first.ackError).toBe("ack failed");

    const second = await reconcileMcpInboxOnSync({
      local: repository,
      drive,
      mcpClient,
      ackedLocally,
    });
    expect(second.ingestedCount).toBe(0);
    expect(mcpClient.acknowledgeInbox).toHaveBeenCalledTimes(1);
  });
});
