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
  readonly mcpClient: McpServerClient | null;
  readonly mcpEndpoint: string;
  readonly persistedDriveReady: boolean;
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
  mcpClient,
  mcpEndpoint,
  persistedDriveReady,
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
      if (driveAdapter?.status() === "authorized") {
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
  }, [driveAdapter, mcpClient, onNotice, persistedDriveReady, repository]);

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

  useEffect(() => {
    if (
      syncLastSyncedAt === null ||
      syncLastSyncedAt === handledSyncRef.current ||
      !mcpClient ||
      !driveAdapter ||
      driveAdapter.status() !== "authorized"
    ) {
      return;
    }
    handledSyncRef.current = syncLastSyncedAt;
    let active = true;
    void reconcileMcpInboxOnSync({
      local: repository,
      drive: driveAdapter,
      mcpClient,
      ackedLocally: ackedLocallyRef.current,
      operationOptions: { origin: "sync" },
    }).then(async (result) => {
      if (!active) return;
      if (result.ingestedCount > 0) {
        const nextLog = await readMcpActivityLog(repository);
        if (active) setActivityEntries(nextLog.entries);
        onSyncCompleted?.();
        setKeyStatus((current) =>
          current === null ? current : { ...current, pendingInboxCount: 0 }
        );
      }
      if (result.skippedWarnings.length > 0) {
        onNotice(result.skippedWarnings[0]!);
      } else if (result.ackError) {
        onNotice(`AI inbox warning: ${result.ackError}`);
      }
      if (result.shouldFollowUpSync) {
        onRequestFollowUpSync();
      }
    }).catch((err: unknown) => {
      if (!active) return;
      if (isMcpScreen) {
        setError(
          err instanceof Error ? err.message : "Could not reconcile AI inbox.",
        );
      }
    });
    return () => {
      active = false;
    };
  }, [
    driveAdapter,
    isMcpScreen,
    mcpClient,
    onNotice,
    onRequestFollowUpSync,
    onSyncCompleted,
    repository,
    syncLastSyncedAt,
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
