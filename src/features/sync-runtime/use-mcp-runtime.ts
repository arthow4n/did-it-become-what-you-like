import {
  type ComponentProps,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { DriveAdapter } from "../../adapters/drive/index.ts";
import type { LocalRepository } from "../../adapters/local/index.ts";
import {
  markMcpActivityRead,
  type McpServerClient,
  publishMcpSnapshotIfChanged,
  readMcpActivityLog,
  reconcileMcpInboxOnSync,
  writeMcpSnapshotHash,
} from "../../adapters/mcp/index.ts";
import type {
  McpActivityEntry,
  McpGeneratedKey,
  McpKeyStatus,
} from "../../domain/mcp/index.ts";
import type { McpSettingsScreen } from "../mcp-ui/index.ts";
import type { AiActivityStatus } from "../sync-ui/index.ts";

export type UseMcpRuntimeInput = {
  readonly repository: LocalRepository;
  readonly driveAdapter: DriveAdapter | null;
  readonly driveAuthorized: boolean;
  readonly mcpClient: McpServerClient | null;
  readonly mcpEndpoint: string;
  readonly persistedDriveReady: boolean;
  readonly awaitingFirstPull?: boolean;
  readonly isMcpScreen: boolean;
  readonly syncLastSyncedAt: string | null;
  readonly existingExpenseIds: ReadonlySet<string>;
  readonly existingReceiptIds: ReadonlySet<string>;
  readonly onSyncCompleted?: () => void;
  readonly onRequestFollowUpSync: () => void;
  readonly onSyncNow: () => void;
  readonly onNotice: (message: string) => void;
  readonly onMcpSummary?: (summary: string) => void;
};

const FOREGROUND_RECONCILE_THROTTLE_MS = 5_000;

export type UseMcpRuntimeResult = {
  readonly aiActivity: AiActivityStatus;
  readonly mcpScreenProps: Omit<
    ComponentProps<typeof McpSettingsScreen>,
    "onBack" | "onOpenSyncSettings"
  >;
  readonly handleReplaceImportCompleted: () => void;
  readonly handleDeleteEverywhereCleanup: () => Promise<void>;
};

export function useMcpRuntime({
  repository,
  driveAdapter,
  driveAuthorized,
  mcpClient,
  mcpEndpoint,
  persistedDriveReady,
  awaitingFirstPull = false,
  isMcpScreen,
  syncLastSyncedAt,
  existingExpenseIds,
  existingReceiptIds,
  onSyncCompleted,
  onRequestFollowUpSync,
  onSyncNow,
  onNotice,
  onMcpSummary,
}: UseMcpRuntimeInput): UseMcpRuntimeResult {
  const [activityEntries, setActivityEntries] = useState<
    readonly McpActivityEntry[]
  >([]);
  const [keyStatus, setKeyStatus] = useState<McpKeyStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [generatedKey, setGeneratedKey] = useState<McpGeneratedKey | null>(
    null,
  );
  const ackedLocallyRef = useRef<Set<string>>(new Set());
  const handledSyncRef = useRef<string | null>(null);
  const loadedOnceRef = useRef(false);
  const mountedRef = useRef(true);
  const reconcilingRef = useRef(false);
  const pendingReconcileRef = useRef(false);
  const lastForegroundCheckAtRef = useRef(0);

  const onSyncCompletedRef = useRef(onSyncCompleted);
  const onRequestFollowUpSyncRef = useRef(onRequestFollowUpSync);
  const onNoticeRef = useRef(onNotice);
  const isMcpScreenRef = useRef(isMcpScreen);
  onSyncCompletedRef.current = onSyncCompleted;
  onRequestFollowUpSyncRef.current = onRequestFollowUpSync;
  onNoticeRef.current = onNotice;
  isMcpScreenRef.current = isMcpScreen;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    void readMcpActivityLog(repository)
      .then((log) => {
        if (active) setActivityEntries(log.entries);
      })
      .catch(() => {
        if (active) setActivityEntries([]);
      });
    return () => {
      active = false;
    };
  }, [repository]);

  const unreadEntries = useMemo(
    () => activityEntries.filter((entry) => !entry.read),
    [activityEntries],
  );

  useEffect(() => {
    if (!onMcpSummary) return;
    if (unreadEntries.length > 0) {
      onMcpSummary(
        keyStatus?.configured
          ? `Active · ${unreadEntries.length} new`
          : `${unreadEntries.length} new AI entries`,
      );
      return;
    }
    if (!persistedDriveReady) {
      onMcpSummary("Needs server sync");
      return;
    }
    if (keyStatus?.configured) {
      onMcpSummary(
        keyStatus.pendingInboxCount > 0
          ? `Active · ${keyStatus.pendingInboxCount} pending`
          : "Active",
      );
      return;
    }
    onMcpSummary("Not configured");
  }, [keyStatus, onMcpSummary, persistedDriveReady, unreadEntries.length]);

  const loadKeyStatus = useCallback(async () => {
    if (!mcpClient || !persistedDriveReady) return;
    setLoading(true);
    setError(null);
    try {
      const status = await mcpClient.getKeyStatus();
      setKeyStatus(status);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not load MCP status.",
      );
    } finally {
      setLoading(false);
    }
  }, [mcpClient, persistedDriveReady]);

  useEffect(() => {
    if (isMcpScreen && persistedDriveReady && mcpClient) {
      loadedOnceRef.current = true;
      void loadKeyStatus();
    } else if (!persistedDriveReady && loadedOnceRef.current) {
      loadedOnceRef.current = false;
      setKeyStatus(null);
      setGeneratedKey(null);
      setError(null);
    }
  }, [isMcpScreen, loadKeyStatus, mcpClient, persistedDriveReady]);

  const handleGenerateKey = useCallback(async () => {
    if (!mcpClient || !persistedDriveReady) return;
    setBusy(true);
    setError(null);
    try {
      const created = await mcpClient.generateKey();
      setGeneratedKey(created);
      setKeyStatus((current) => ({
        configured: true,
        keyPrefix: created.keyPrefix,
        createdAt: created.createdAt,
        lastUsedAt: null,
        mcpEndpoint: created.mcpEndpoint,
        pendingInboxCount: current?.pendingInboxCount ?? 0,
      }));
      if (!awaitingFirstPull && driveAdapter?.status() === "authorized") {
        await publishMcpSnapshotIfChanged(repository, driveAdapter, {
          force: true,
        });
      }
      onNotice("MCP API key created. Save it now.");
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not generate MCP API key.",
      );
    } finally {
      setBusy(false);
    }
  }, [
    awaitingFirstPull,
    driveAdapter,
    mcpClient,
    onNotice,
    persistedDriveReady,
    repository,
  ]);

  const handleRevokeKey = useCallback(async () => {
    if (!mcpClient || !persistedDriveReady) return;
    setBusy(true);
    setError(null);
    try {
      await mcpClient.revokeKey();
      setGeneratedKey(null);
      setKeyStatus((current) => ({
        configured: false,
        mcpEndpoint: current?.mcpEndpoint ?? mcpEndpoint,
        pendingInboxCount: current?.pendingInboxCount ?? 0,
      }));
      await writeMcpSnapshotHash(repository, null).catch(() => undefined);
      onNotice("MCP API key revoked.");
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not revoke MCP API key.",
      );
    } finally {
      setBusy(false);
    }
  }, [mcpClient, mcpEndpoint, onNotice, persistedDriveReady, repository]);

  const handleMarkRead = useCallback(
    (opIds?: readonly string[]) => {
      void markMcpActivityRead(repository, opIds)
        .then((nextLog) => setActivityEntries(nextLog.entries))
        .catch(() => {
          onNotice("Could not update AI activity status.");
        });
    },
    [onNotice, repository],
  );

  const runInboxReconcile = useCallback(
    async (surfaceErrorNotice: boolean) => {
      if (
        awaitingFirstPull ||
        !mcpClient ||
        !driveAdapter ||
        !driveAuthorized ||
        driveAdapter.status() !== "authorized"
      ) {
        return;
      }
      if (reconcilingRef.current) {
        pendingReconcileRef.current = true;
        return;
      }
      reconcilingRef.current = true;
      try {
        const result = await reconcileMcpInboxOnSync({
          local: repository,
          drive: driveAdapter,
          mcpClient,
          ackedLocally: ackedLocallyRef.current,
          operationOptions: { origin: "sync" },
        });
        if (!mountedRef.current) return;
        if (result.ingestedCount > 0 || result.shouldFollowUpSync) {
          if (result.ingestedCount > 0) {
            const nextLog = await readMcpActivityLog(repository);
            if (mountedRef.current) setActivityEntries(nextLog.entries);
          }
          onSyncCompletedRef.current?.();
          setKeyStatus((current) =>
            current === null ? current : { ...current, pendingInboxCount: 0 }
          );
        }
        if (result.skippedWarnings.length > 0) {
          onNoticeRef.current(result.skippedWarnings[0]!);
        } else if (result.ackError) {
          onNoticeRef.current(`AI inbox warning: ${result.ackError}`);
        }
        if (result.shouldFollowUpSync) {
          onRequestFollowUpSyncRef.current();
        }
      } catch (err: unknown) {
        if (!mountedRef.current) return;
        const message = err instanceof Error
          ? err.message
          : "Could not reconcile AI inbox.";
        if (isMcpScreenRef.current) {
          setError(message);
        } else if (
          surfaceErrorNotice && globalThis.navigator?.onLine !== false
        ) {
          onNoticeRef.current(`AI inbox sync failed: ${message}`);
        }
      } finally {
        reconcilingRef.current = false;
        if (pendingReconcileRef.current && mountedRef.current) {
          pendingReconcileRef.current = false;
          void runInboxReconcile(false);
        }
      }
    },
    [awaitingFirstPull, driveAdapter, driveAuthorized, mcpClient, repository],
  );

  // Reconcile after every completed Google Drive sync.
  useEffect(() => {
    if (
      syncLastSyncedAt === null ||
      syncLastSyncedAt === handledSyncRef.current ||
      !driveAuthorized ||
      !mcpClient ||
      !driveAdapter
    ) {
      return;
    }
    handledSyncRef.current = syncLastSyncedAt;
    void runInboxReconcile(true);
  }, [
    driveAdapter,
    driveAuthorized,
    mcpClient,
    runInboxReconcile,
    syncLastSyncedAt,
  ]);

  // Also check the lightweight Worker inbox on app launch / Drive authorization
  // and whenever the user returns to the app tab (e.g. switching back from
  // ChatGPT or Gemini), without waiting for the 1-hour Drive sync cooldown.
  useEffect(() => {
    if (
      !persistedDriveReady || !driveAuthorized || !mcpClient || !driveAdapter
    ) {
      return;
    }
    lastForegroundCheckAtRef.current = Date.now();
    void runInboxReconcile(false);

    const handleForegroundReturn = () => {
      if (
        typeof globalThis.document !== "undefined" &&
        globalThis.document.visibilityState === "hidden"
      ) {
        return;
      }
      if (globalThis.navigator?.onLine === false) return;
      const now = Date.now();
      if (
        now - lastForegroundCheckAtRef.current <
          FOREGROUND_RECONCILE_THROTTLE_MS
      ) {
        return;
      }
      lastForegroundCheckAtRef.current = now;
      void runInboxReconcile(false);
    };

    const doc = globalThis.document;
    doc?.addEventListener("visibilitychange", handleForegroundReturn);
    globalThis.addEventListener?.("focus", handleForegroundReturn);
    return () => {
      doc?.removeEventListener("visibilitychange", handleForegroundReturn);
      globalThis.removeEventListener?.("focus", handleForegroundReturn);
    };
  }, [
    driveAdapter,
    driveAuthorized,
    mcpClient,
    persistedDriveReady,
    runInboxReconcile,
  ]);

  const handleReplaceImportCompleted = useCallback(() => {
    void writeMcpSnapshotHash(repository, null).catch(() => undefined);
    if (mcpClient && persistedDriveReady) {
      void mcpClient.clearInbox().catch(() => {
        onNotice(
          "Imported dataset replaced, but pending AI inbox items could not be cleared.",
        );
      });
    }
  }, [mcpClient, onNotice, persistedDriveReady, repository]);

  const handleDeleteEverywhereCleanup = useCallback(async () => {
    if (!mcpClient || !persistedDriveReady) return;
    await mcpClient.clearInbox().catch(() => undefined);
    await mcpClient.revokeKey().catch(() => undefined);
  }, [mcpClient, persistedDriveReady]);

  const aiActivity = useMemo<AiActivityStatus>(
    () => ({
      unreadEntries,
      onDismiss: (opIds) => handleMarkRead(opIds),
    }),
    [handleMarkRead, unreadEntries],
  );

  const mcpScreenProps = useMemo(
    () => ({
      persistedDriveReady,
      mcpEndpoint,
      keyStatus,
      loading,
      busy,
      error,
      generatedKey,
      activityEntries,
      existingExpenseIds,
      existingReceiptIds,
      onRetryLoad: () => void loadKeyStatus(),
      onGenerateKey: () => void handleGenerateKey(),
      onRevokeKey: () => void handleRevokeKey(),
      onSyncNow,
      onOpenReceipt: () => undefined,
      onOpenExpense: () => undefined,
      onMarkAllRead: () => handleMarkRead(),
      onNotice,
    }),
    [
      activityEntries,
      busy,
      error,
      existingExpenseIds,
      existingReceiptIds,
      generatedKey,
      handleGenerateKey,
      handleMarkRead,
      handleRevokeKey,
      keyStatus,
      loadKeyStatus,
      loading,
      mcpEndpoint,
      onNotice,
      onSyncNow,
      persistedDriveReady,
    ],
  );

  return {
    aiActivity,
    mcpScreenProps,
    handleReplaceImportCompleted,
    handleDeleteEverywhereCleanup,
  };
}
