import { IDBKeyRange, indexedDB } from "fake-indexeddb";
import { fireEvent, within } from "@testing-library/dom";
import { createElement } from "react";
import { expect, test, vi } from "vitest";
import type { DriveAdapter } from "../../adapters/drive/index.ts";
import {
  deleteLocalRepositoryDatabase,
  openLocalRepository,
} from "../../adapters/local/index.ts";
import {
  type McpServerClient,
  readMcpActivityLog,
} from "../../adapters/mcp/index.ts";
import { createInMemoryCausalSyncPort } from "../../adapters/sync/causal.ts";
import { createDeviceRegistry } from "../../adapters/sync/device-registry.ts";
import type {
  McpActivityEntry,
  McpInboxOperation,
} from "../../domain/mcp/index.ts";
import {
  CURRENT_SCHEMA_VERSION,
  UNCATEGORIZED_CATEGORY_ID,
} from "../../domain/schema/index.ts";
import { settle } from "../../test-support/async.ts";
import {
  withAriaGlobals,
  withComponentHarness,
} from "../../test-support/component-harness.tsx";
import {
  createFakeDrivePorts,
  createFakeSecretStoragePort,
} from "../../test-support/fakes/ports.ts";
import {
  SYNC_RUNTIME_BOUNDARY_KEY,
  SyncPortabilityRuntime,
} from "../sync-portability-runtime.tsx";
import { useAiActivityStatus } from "../sync-ui/index.ts";
import {
  AiActivityBanner,
  AiActivityEntryRow,
  McpSettingsScreen,
} from "./index.ts";

function makeEntry(
  overrides: Partial<McpActivityEntry> = {},
): McpActivityEntry {
  return {
    opId: "mcp-op-1",
    kind: "receipt",
    recordId: "receipt-1",
    projectId: "proj-1",
    projectName: "Sweden",
    date: "2026-12-10",
    merchant: "ICA Maxi",
    description: "Milk",
    amount: "-120",
    currency: "SEK",
    categoryName: "Food",
    lineCount: 2,
    addedAt: "2026-12-10T10:00:00.000Z",
    syncedAt: "2026-12-10T12:00:00.000Z",
    read: false,
    ...overrides,
  };
}

test("AiActivityBanner is hidden when empty, shows the latest purchase and links to the inbox, handles deleted items, and hides the preview without marking a batch reviewed", async () => {
  const onOpenReceipt = vi.fn();
  const onOpenExpense = vi.fn();
  const onMarkReviewed = vi.fn();
  const onHidePreview = vi.fn();
  const onReview = vi.fn();

  await withComponentHarness(async ({ render, window }) => {
    await withAriaGlobals(
      window as unknown as Record<string, unknown>,
      async () => {
        const empty = render(
          createElement(AiActivityBanner, {
            onReview,
            entries: [],
            existingExpenseIds: new Set<string>(),
            existingReceiptIds: new Set<string>(),
            onOpenReceipt,
            onOpenExpense,
            onHidePreview,
            onMarkReviewed,
          }),
        );
        expect(within(document.body).queryByRole("status")).toBeNull();
        expect(within(document.body).queryByText(/added by AI/i)).toBeNull();
        empty.unmount();

        const entries: McpActivityEntry[] = [
          makeEntry({
            opId: "op-rec",
            kind: "receipt",
            recordId: "receipt-live",
            merchant: "Coop",
            lineCount: 3,
          }),
          makeEntry({
            opId: "op-exp",
            kind: "expense",
            recordId: "exp-live",
            merchant: "Drop Coffee",
            description: "Espresso",
            amount: "-42",
            lineCount: undefined,
            categoryRedirected: true,
          }),
          makeEntry({
            opId: "op-del",
            kind: "expense",
            recordId: "exp-deleted",
            merchant: "Gone Shop",
            description: "Removed",
            amount: "-15",
            lineCount: undefined,
          }),
        ];

        render(
          createElement(AiActivityBanner, {
            onReview,
            entries,
            existingExpenseIds: new Set(["exp-live"]),
            existingReceiptIds: new Set(["receipt-live"]),
            onOpenReceipt,
            onOpenExpense,
            onHidePreview,
            onMarkReviewed,
          }),
        );

        const view = within(document.body);
        expect(view.getByText("3 entries added by AI")).toBeTruthy();
        expect(view.getByText("Category redirected")).toBeTruthy();
        expect(view.getByText("Coop")).toBeTruthy();
        fireEvent.click(
          view.getByRole("button", { name: /3 entries added by AI/ }),
        );
        expect(onReview).toHaveBeenCalledOnce();
        render(
          createElement(
            "ul",
            {},
            entries.map((entry) =>
              createElement(AiActivityEntryRow, {
                entry,
                key: entry.opId,
                exists: entry.opId !== "op-del",
                onOpenExpense,
                onOpenReceipt,
              })
            ),
          ),
        );
        expect(view.getByText("Deleted")).toBeTruthy();
        fireEvent.click(view.getByRole("button", { name: /Open receipt/ }));
        expect(onOpenReceipt).toHaveBeenCalledWith("receipt-live");
        fireEvent.click(view.getByRole("button", { name: /Edit expense/ }));
        expect(onOpenExpense).toHaveBeenCalledWith("exp-live");

        fireEvent.click(view.getByRole("button", { name: "Hide preview" }));
        await settle();
        expect(onHidePreview).toHaveBeenCalledOnce();
        expect(onMarkReviewed).not.toHaveBeenCalled();
      },
    );
  });
});

test("McpSettingsScreen covers disconnected gate, key generation, rotate/revoke dialogs, errors, and recent activity", async () => {
  const onOpenSyncSettings = vi.fn();
  const onGenerateKey = vi.fn();
  const onRevokeKey = vi.fn();
  const onRetryLoad = vi.fn();
  const onSyncNow = vi.fn();
  const onOpenReceipt = vi.fn();
  const onOpenExpense = vi.fn();
  const onMarkAllRead = vi.fn();
  const onNotice = vi.fn();

  const baseProps = {
    mcpEndpoint: "https://sync.example.workers.dev/mcp",
    loading: false,
    busy: false,
    error: null,
    generatedKey: null,
    activityEntries: [],
    existingExpenseIds: new Set<string>(),
    existingReceiptIds: new Set<string>(),
    onBack: () => undefined,
    onOpenSyncSettings,
    onRetryLoad,
    onGenerateKey,
    onRevokeKey,
    onSyncNow,
    onOpenReceipt,
    onOpenExpense,
    onMarkAllRead,
    onNotice,
  };

  await withComponentHarness(async ({ render, window }) => {
    await withAriaGlobals(
      window as unknown as Record<string, unknown>,
      async () => {
        const disconnected = render(
          createElement(McpSettingsScreen, {
            ...baseProps,
            persistedDriveReady: false,
            keyStatus: null,
          }),
        );
        const disconnectedView = within(document.body);
        expect(
          disconnectedView.getByText("Connect Google Drive via server first"),
        ).toBeTruthy();
        fireEvent.click(
          disconnectedView.getByRole("button", {
            name: "Open Google Drive sync",
          }),
        );
        expect(onOpenSyncSettings).toHaveBeenCalledTimes(1);
        disconnected.unmount();

        const unconfigured = render(
          createElement(McpSettingsScreen, {
            ...baseProps,
            persistedDriveReady: true,
            keyStatus: {
              configured: false,
              mcpEndpoint: "https://sync.example.workers.dev/mcp",
              pendingInboxCount: 0,
            },
            generatedKey: {
              apiKey: "mcpk_secret_once",
              keyPrefix: "mcpk_secret_",
              createdAt: 1_700_000_000_000,
              mcpEndpoint: "https://sync.example.workers.dev/mcp",
            },
          }),
        );
        const unconfiguredView = within(document.body);
        expect(unconfiguredView.getByText("Save this key now")).toBeTruthy();
        const keyInput = unconfiguredView.getByLabelText(
          "New MCP API key",
        ) as HTMLInputElement;
        expect(keyInput.value).toBe("mcpk_secret_once");
        expect(keyInput.readOnly).toBe(true);
        fireEvent.click(
          unconfiguredView.getByRole("button", { name: "Generate MCP key" }),
        );
        expect(onGenerateKey).toHaveBeenCalledTimes(1);
        unconfigured.unmount();

        render(
          createElement(McpSettingsScreen, {
            ...baseProps,
            persistedDriveReady: true,
            error: "Server offline",
            keyStatus: {
              configured: true,
              keyPrefix: "mcpk_active1",
              createdAt: 1_700_000_000_000,
              lastUsedAt: 1_700_000_060_000,
              mcpEndpoint: "https://sync.example.workers.dev/mcp",
              pendingInboxCount: 2,
            },
            activityEntries: [
              makeEntry({
                opId: "act-1",
                kind: "receipt",
                recordId: "receipt-1",
                merchant: "Hemköp",
                read: false,
              }),
              makeEntry({
                opId: "act-2",
                kind: "expense",
                recordId: "exp-missing",
                merchant: "Old Cafe",
                amount: "-55",
                lineCount: undefined,
                read: true,
              }),
            ],
            existingReceiptIds: new Set(["receipt-1"]),
          }),
        );

        const view = within(document.body);
        expect(view.getByText("Server offline")).toBeTruthy();
        fireEvent.click(view.getByRole("button", { name: "Retry" }));
        expect(onRetryLoad).toHaveBeenCalledTimes(1);

        fireEvent.click(view.getByRole("button", { name: "Sync now" }));
        expect(onSyncNow).toHaveBeenCalledTimes(1);

        fireEvent.click(
          view.getByRole("button", { name: "Mark all reviewed" }),
        );
        expect(onMarkAllRead).toHaveBeenCalledTimes(1);

        fireEvent.click(view.getByRole("button", { name: /Open receipt/ }));
        expect(onOpenReceipt).toHaveBeenCalledWith("receipt-1");
        expect(view.getByText("Deleted")).toBeTruthy();

        // Rotate key requires ConfirmDialog confirmation
        expect(view.queryByRole("button", { name: "Revoke key" })).toBeNull();
        fireEvent.click(
          view.getByRole("button", { name: "Connection and key" }),
        );
        await settle();
        fireEvent.click(view.getByRole("button", { name: "Rotate key" }));
        await settle();
        const rotateDialog = within(view.getByRole("dialog"));
        expect(rotateDialog.getByText("Rotate MCP API key?")).toBeTruthy();
        expect(
          rotateDialog.getByRole("button", { name: "Cancel" }),
        ).toBeTruthy();
        fireEvent.click(
          rotateDialog.getByRole("button", { name: "Rotate key" }),
        );
        await settle();
        expect(onGenerateKey).toHaveBeenCalledTimes(2);

        // Revoke key requires ConfirmDialog confirmation
        fireEvent.click(view.getByRole("button", { name: "Revoke key" }));
        await settle();
        const revokeDialog = within(view.getByRole("dialog"));
        expect(revokeDialog.getByText("Revoke MCP API key?")).toBeTruthy();
        expect(
          revokeDialog.getByRole("button", { name: "Cancel" }),
        ).toBeTruthy();
        fireEvent.click(
          revokeDialog.getByRole("button", { name: "Revoke key" }),
        );
        await settle();
        expect(onRevokeKey).toHaveBeenCalledTimes(1);
      },
    );
  });
});

function AiBannerConsumer() {
  const aiActivity = useAiActivityStatus();
  if (!aiActivity) return null;
  return createElement(AiActivityBanner, {
    onReview: () => undefined,
    entries: aiActivity.unreadEntries,
    existingExpenseIds: new Set<string>(),
    existingReceiptIds: new Set(["receipt-e2e-1"]),
    onOpenReceipt: () => undefined,
    onOpenExpense: () => undefined,
    onHidePreview: aiActivity.onHidePreview,
    onMarkReviewed: aiActivity.onMarkReviewed,
  });
}

test("SyncPortabilityRuntime ingests pending MCP receipt on sync, acknowledges it, persists activity, and marks the single entry reviewed", async () => {
  const databaseName = `did-it-become-what-you-like-mcp-rt-${Date.now()}-${
    Math.floor(Math.random() * 1_000_000)
  }`;
  await deleteLocalRepositoryDatabase(databaseName, indexedDB).catch(
    () => undefined,
  );
  const repository = await openLocalRepository({
    databaseName,
    deviceId: "device-mcp-rt",
    indexedDB,
    keyRange: IDBKeyRange,
    now: () => "2026-12-10T12:00:00.000Z",
  });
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
    await tx.put("records", "settings-portable", {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      type: "portable-settings",
      id: "settings-portable",
      expenseDayBoundary: "03:00",
    });
  });

  const seededRegistry = createDeviceRegistry({
    local: repository,
    deviceId: repository.deviceId,
    clock: { now: () => "2026-12-10T12:00:00.000Z" },
  });
  await seededRegistry.hydrate();
  await seededRegistry.configureAccount("owner@example.test", true);

  const drive: DriveAdapter = createFakeDrivePorts();
  await drive.authorize();
  const causal = createInMemoryCausalSyncPort();

  const pendingOps: McpInboxOperation[] = [
    {
      opId: "mcp-op-e2e-1",
      generation: 1,
      opType: "add_receipt",
      createdAt: "2026-12-10T11:30:00.000Z",
      receipt: {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "receipt",
        id: "receipt-e2e-1",
        projectId: "proj-1",
        date: "2026-12-10",
        merchant: "Lidl",
        currency: "SEK",
        printedTotal: "-89.5",
      },
      purchaseLines: [
        {
          schemaVersion: CURRENT_SCHEMA_VERSION,
          type: "receipt-purchase-line",
          id: "line-e2e-1",
          receiptId: "receipt-e2e-1",
          projectId: "proj-1",
          categoryId: UNCATEGORIZED_CATEGORY_ID,
          description: "Pasta",
          lineTotal: "-89.5",
        },
      ],
      adjustments: [],
    },
  ];
  const acknowledgeInbox = vi.fn(async (opIds: readonly string[]) => {
    const idSet = new Set(opIds);
    for (let i = pendingOps.length - 1; i >= 0; i -= 1) {
      if (idSet.has(pendingOps[i]!.opId)) pendingOps.splice(i, 1);
    }
    return { status: "ok" as const, clearedCount: opIds.length };
  });
  const mcpClient: McpServerClient = {
    getKeyStatus: vi.fn(async () => ({
      configured: true,
      keyPrefix: "mcpk_test123",
      createdAt: 1000,
      lastUsedAt: null,
      mcpEndpoint: "https://sync.example.workers.dev/mcp",
      pendingInboxCount: pendingOps.length,
    })),
    generateKey: vi.fn(async () => ({
      apiKey: "mcpk_new",
      keyPrefix: "mcpk_new",
      createdAt: 1000,
      mcpEndpoint: "https://sync.example.workers.dev/mcp",
    })),
    revokeKey: vi.fn(async () => undefined),
    fetchInbox: vi.fn(async () => ({
      hasMcpKey: true,
      operations: [...pendingOps],
    })),
    acknowledgeInbox,
    clearInbox: vi.fn(async () => ({ status: "ok" as const, clearedCount: 0 })),
  };

  const globalRecord = globalThis as unknown as Record<string, unknown>;
  const previousBoundary = globalRecord[SYNC_RUNTIME_BOUNDARY_KEY];
  globalRecord[SYNC_RUNTIME_BOUNDARY_KEY] = { drive, causal, mcpClient };

  try {
    await withComponentHarness(async ({ render, waitFor, window }) => {
      await withAriaGlobals(
        window as unknown as Record<string, unknown>,
        async () => {
          const mounted = render(
            createElement(SyncPortabilityRuntime, {
              repository,
              screen: "none",
              onNavigate: () => undefined,
              onNotice: () => undefined,
              secretStorage: createFakeSecretStoragePort(),
              children: createElement(AiBannerConsumer),
            }),
          );

          const view = within(document.body);
          await waitFor(() => {
            expect(acknowledgeInbox).toHaveBeenCalledWith(["mcp-op-e2e-1"]);
            expect(view.getByText("1 entry added by AI")).toBeTruthy();
          });

          const savedReceipt = await repository.transaction(
            "readonly",
            (tx) => tx.get("records", "receipt-e2e-1"),
          );
          expect(savedReceipt).toMatchObject({
            id: "receipt-e2e-1",
            merchant: "Lidl",
          });

          const logBeforeReview = await readMcpActivityLog(repository);
          expect(logBeforeReview.entries).toHaveLength(1);
          expect(logBeforeReview.entries[0]?.read).toBe(false);

          fireEvent.click(
            view.getByRole("button", { name: /Mark .* reviewed/ }),
          );
          await waitFor(async () => {
            const logAfterReview = await readMcpActivityLog(repository);
            expect(logAfterReview.entries[0]?.read).toBe(true);
            expect(view.queryByText("1 entry added by AI")).toBeNull();
          });

          mounted.unmount();
        },
      );
    });
  } finally {
    globalRecord[SYNC_RUNTIME_BOUNDARY_KEY] = previousBoundary;
    repository.close();
    await deleteLocalRepositoryDatabase(databaseName, indexedDB).catch(
      () => undefined,
    );
  }
});

test("SyncPortabilityRuntime ingests AI inbox within the 1-hour Drive cooldown, survives in-flight re-renders, and refreshes on foreground return", async () => {
  const databaseName = `did-it-become-what-you-like-mcp-fg-${Date.now()}-${
    Math.floor(Math.random() * 1_000_000)
  }`;
  await deleteLocalRepositoryDatabase(databaseName, indexedDB).catch(
    () => undefined,
  );
  const repository = await openLocalRepository({
    databaseName,
    deviceId: "device-mcp-fg",
    indexedDB,
    keyRange: IDBKeyRange,
    now: () => "2026-12-10T12:00:00.000Z",
  });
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
    await tx.put("records", "settings-portable", {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      type: "portable-settings",
      id: "settings-portable",
      expenseDayBoundary: "03:00",
    });
  });

  const seededRegistry = createDeviceRegistry({
    local: repository,
    deviceId: repository.deviceId,
    clock: { now: () => "2026-12-10T12:00:00.000Z" },
  });
  await seededRegistry.hydrate();
  await seededRegistry.configureAccount("owner@example.test", true);

  const drive: DriveAdapter = createFakeDrivePorts();
  await drive.authorize();
  const causal = createInMemoryCausalSyncPort();

  const pendingOps: McpInboxOperation[] = [
    {
      opId: "mcp-op-cooldown-1",
      generation: 1,
      opType: "add_expense",
      createdAt: "2026-12-10T11:45:00.000Z",
      expense: {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        type: "expense",
        id: "expense-cooldown-1",
        projectId: "proj-1",
        categoryId: UNCATEGORIZED_CATEGORY_ID,
        date: "2026-12-10",
        amount: "-55",
        currency: "SEK",
        merchant: "Espresso House",
        description: "Latte",
        source: "manual",
      },
    },
  ];
  let releaseFirstFetch: (() => void) | null = null;
  let fetchCount = 0;
  const acknowledgeInbox = vi.fn(async (opIds: readonly string[]) => {
    const idSet = new Set(opIds);
    for (let i = pendingOps.length - 1; i >= 0; i -= 1) {
      if (idSet.has(pendingOps[i]!.opId)) pendingOps.splice(i, 1);
    }
    return { status: "ok" as const, clearedCount: opIds.length };
  });
  const mcpClient: McpServerClient = {
    getKeyStatus: vi.fn(async () => ({
      configured: true,
      keyPrefix: "mcpk_test123",
      createdAt: 1000,
      lastUsedAt: null,
      mcpEndpoint: "https://sync.example.workers.dev/mcp",
      pendingInboxCount: pendingOps.length,
    })),
    generateKey: vi.fn(async () => ({
      apiKey: "mcpk_new",
      keyPrefix: "mcpk_new",
      createdAt: 1000,
      mcpEndpoint: "https://sync.example.workers.dev/mcp",
    })),
    revokeKey: vi.fn(async () => undefined),
    fetchInbox: vi.fn(async () => {
      fetchCount += 1;
      if (fetchCount === 1) {
        await new Promise<void>((resolve) => {
          releaseFirstFetch = resolve;
        });
      }
      return {
        hasMcpKey: true,
        operations: [...pendingOps],
      };
    }),
    acknowledgeInbox,
    clearInbox: vi.fn(async () => ({ status: "ok" as const, clearedCount: 0 })),
  };

  function AiBannerConsumer() {
    const activity = useAiActivityStatus();
    if (!activity) return null;
    return createElement(AiActivityBanner, {
      onReview: () => undefined,
      entries: activity.unreadEntries,
      existingExpenseIds: new Set(["expense-cooldown-1", "expense-fg-2"]),
      existingReceiptIds: new Set<string>(),
      onOpenReceipt: () => undefined,
      onOpenExpense: () => undefined,
      onHidePreview: activity.onHidePreview,
      onMarkReviewed: activity.onMarkReviewed,
    });
  }

  const globalRecord = globalThis as unknown as Record<string, unknown>;
  const previousBoundary = globalRecord[SYNC_RUNTIME_BOUNDARY_KEY];
  globalRecord[SYNC_RUNTIME_BOUNDARY_KEY] = { drive, causal, mcpClient };

  const onSyncCompleted = vi.fn();
  const secretStorage = createFakeSecretStoragePort();
  const nowSpy = vi.spyOn(Date, "now");
  let fakeNow = Date.parse("2026-12-10T12:00:00.000Z");
  nowSpy.mockImplementation(() => fakeNow);

  try {
    await withComponentHarness(async ({ render, waitFor, window }) => {
      await withAriaGlobals(
        window as unknown as Record<string, unknown>,
        async () => {
          // Simulate a recent Drive sync so the 1-hour Drive cooldown is active.
          window.localStorage.setItem(
            "did_it_automatic_sync_state",
            JSON.stringify({
              lastSuccessfulSyncAt: "2026-12-10T11:59:00.000Z",
              pendingLocalChanges: false,
            }),
          );

          const mounted = render(
            createElement(SyncPortabilityRuntime, {
              repository,
              screen: "none",
              onNavigate: () => undefined,
              onNotice: () => undefined,
              onSyncCompleted: () => onSyncCompleted(),
              secretStorage,
              children: createElement(AiBannerConsumer),
            }),
          );

          // Wait for launch inbox check to start, then re-render with a fresh
          // inline onSyncCompleted function while fetchInbox is in-flight.
          await waitFor(() => {
            expect(releaseFirstFetch).not.toBeNull();
          });
          mounted.rerender(
            createElement(SyncPortabilityRuntime, {
              repository,
              screen: "none",
              onNavigate: () => undefined,
              onNotice: () => undefined,
              onSyncCompleted: () => onSyncCompleted(),
              secretStorage,
              children: createElement(AiBannerConsumer),
            }),
          );

          releaseFirstFetch!();

          const view = within(document.body);
          await waitFor(() => {
            expect(acknowledgeInbox).toHaveBeenCalledWith([
              "mcp-op-cooldown-1",
            ]);
            expect(onSyncCompleted).toHaveBeenCalled();
            expect(view.getByText("1 entry added by AI")).toBeTruthy();
          });

          const savedExpense = await repository.transaction(
            "readonly",
            (tx) => tx.get("records", "expense-cooldown-1"),
          );
          expect(savedExpense).toMatchObject({
            id: "expense-cooldown-1",
            merchant: "Espresso House",
          });

          // Queue a second expense and simulate returning to the app tab.
          pendingOps.push({
            opId: "mcp-op-fg-2",
            generation: 1,
            opType: "add_expense",
            createdAt: "2026-12-10T12:05:00.000Z",
            expense: {
              schemaVersion: CURRENT_SCHEMA_VERSION,
              type: "expense",
              id: "expense-fg-2",
              projectId: "proj-1",
              categoryId: UNCATEGORIZED_CATEGORY_ID,
              date: "2026-12-10",
              amount: "-35",
              currency: "SEK",
              merchant: "7-Eleven",
              description: "Bun",
              source: "manual",
            },
          });
          fakeNow += 10_000;
          window.dispatchEvent(new window.Event("focus"));

          await waitFor(() => {
            expect(acknowledgeInbox).toHaveBeenCalledWith(["mcp-op-fg-2"]);
            expect(view.getByText("2 entries added by AI")).toBeTruthy();
          });

          mounted.unmount();
        },
      );
    });
  } finally {
    nowSpy.mockRestore();
    globalRecord[SYNC_RUNTIME_BOUNDARY_KEY] = previousBoundary;
    repository.close();
    await deleteLocalRepositoryDatabase(databaseName, indexedDB).catch(
      () => undefined,
    );
  }
});
