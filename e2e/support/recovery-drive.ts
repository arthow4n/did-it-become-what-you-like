import type { Page } from "@playwright/test";
import {
  CAUSAL_SYNC_FILE_NAME,
  compactCausalSnapshot,
  createDatasetChange,
  emptyPortableDataset,
} from "../../src/adapters/sync/causal.ts";
import type {
  McpInboxAddExpense,
  McpInboxOperation,
} from "../../src/domain/mcp/index.ts";

export async function installRecoveryDrive(
  page: Page,
  stallStorage = false,
  autoConnect = false,
) {
  const dataset = emptyPortableDataset();
  dataset.projects.push({
    type: "project",
    schemaVersion: 1,
    id: "project-se",
    name: "Åland 交通",
    archived: false,
    defaultCurrency: "SEK",
  });
  dataset.categories.push({
    schemaVersion: 1,
    type: "category",
    id: "cat-coffee",
    name: "Coffee 咖啡",
    archived: false,
    sortOrder: 1,
    system: false,
  });
  dataset.expenses.push({
    schemaVersion: 1,
    type: "expense",
    id: "expense-1",
    categoryId: dataset.categories[0].id,
    projectId: "project-se",
    currency: "SEK",
    date: "2026-12-27",
    description: "Bröd",
    amount: "-14.5",
    source: "manual",
  });
  const change = createDatasetChange({
    actorId: "device-1",
    sequence: 1,
    id: "change-1",
    parents: [],
    dataset,
  });
  const body = JSON.stringify({
    schemaVersion: 2,
    type: "causal-sync-envelope",
    snapshot: compactCausalSnapshot({
      generation: 1,
      heads: [change.id],
      dataset,
      changes: [change],
    }),
  });
  await page.addInitScript(({ name, body, stallStorage, autoConnect }) => {
    if (stallStorage) {
      IDBFactory.prototype.open = () => new EventTarget() as IDBOpenDBRequest;
    }
    localStorage.setItem("did_it_drive_connection_mode", "direct");
    // IndexedDB was removed, but localStorage still has the old cooldown.
    localStorage.setItem(
      "did_it_automatic_sync_state",
      JSON.stringify({
        lastSuccessfulSyncAt: new Date().toISOString(),
        pendingLocalChanges: false,
      }),
    );
    const root = globalThis as unknown as Record<string, unknown>;
    const uploads: number[] = [];
    root.uploads = uploads;
    let pending: McpInboxOperation[] = [];
    root.queueAi = (ops: McpInboxOperation[]) => {
      pending = ops;
    };
    root.acknowledged = [];
    root.inboxReads = 0;
    let authorized = false;
    let hold = !stallStorage && !autoConnect;
    let file = {
      id: "drive-1",
      name,
      body,
      etag: "1",
      updatedAt: new Date().toISOString(),
    };
    root.__DID_IT_BECAME_WHAT_YOU_LIKE_SYNC_BOUNDARY__ = {
      mcpClient: {
        fetchInbox: async () => {
          root.inboxReads = Number(root.inboxReads) + 1;
          if (root.failInbox) throw Error("Connection interrupted");
          return { operations: pending, hasMcpKey: true };
        },
        acknowledgeInbox: async (ids: string[]) => {
          pending = pending.filter((o) => !ids.includes(o.opId));
          (root.acknowledged as string[]).push(...ids);
        },
        getKeyStatus: async () => ({
          configured: true,
          lastUsedAt: Date.now(),
          keyPrefix: "test",
          pendingInboxCount: pending.length,
        }),
      },
      drive: {
        status: () => authorized ? "authorized" : "signed-out",
        authorize: async () => {
          authorized = true;
          return { accountId: "test@example.com", scopes: ["appDataFolder"] };
        },
        readRetirementMarker: async () => undefined,
        readAppData: async (fileName: string) => {
          if (fileName !== name) return undefined;
          if (hold) {
            hold = false;
            await new Promise<void>((resolve) => {
              root.finishSync = resolve;
            });
          }
          return file;
        },
        writeAppData: async (request: { name: string; body: string }) => {
          if (request.name === name) {
            file = { ...file, ...request, etag: "2" };
            root.publishedBody = request.body;
            uploads.push(-1);
            return file;
          }
          const projection = JSON.parse(request.body);
          if (projection.type === "mcp-read-snapshot") {
            if (root.failChat) throw Error("Chat update interrupted");
            root.publishedChat = projection;
          }
          uploads.push(projection.projects.length);
          return { ...file, ...request };
        },
      },
    };
  }, { name: CAUSAL_SYNC_FILE_NAME, body, stallStorage, autoConnect });
}

// The ledger and browser clock in this scenario both use 27 December 2026.
export async function returnFromChat(page: Page) {
  // A fast switch from ChatGPT may happen inside the focus debounce period.
  const entries: McpInboxAddExpense[] = Array.from({ length: 6 }, (_, i) => ({
    opType: "add_expense",
    opId: "op-" + i,
    generation: 1,
    createdAt: "2026-12-27T09:0" + i + ":00.000Z",
    expense: {
      type: "expense",
      schemaVersion: 1,
      id: "e-" + i,
      categoryId: "category-uncategorized",
      projectId: "project-se",
      date: "2026-12-27",
      currency: "SEK",
      merchant: i === 5 ? "星巴克" : "Hemköp " + i,
      description: i === 5 ? "冰咖啡" : "Kaffe",
      amount: "-35",
      source: "manual",
    },
  }));
  await page.evaluate((ops) => {
    Reflect.get(window, "queueAi")(ops);
    document.dispatchEvent(new Event("visibilitychange"));
  }, entries as unknown);
}
