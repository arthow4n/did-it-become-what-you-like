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
import { currentActivity } from "../mcp-ui/current-activity.ts";
import type { ProjectCategoryState } from "../../domain/organization.ts";
import type { McpSettingsScreen } from "../mcp-ui/index.ts";
import type { AiActivityStatus } from "../sync-ui/index.ts";

export type SyncNotice = (
  message: string,
  problem?: "error" | "inbox-error",
) => void;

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
  readonly onNotice: SyncNotice;
  readonly onMcpSummary?: (summary: string) => void;
  readonly onUnreadChange?: (count: number) => void;
  readonly ledger?: ProjectCategoryState;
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
  onUnreadChange,
  ledger,
}: UseMcpRuntimeInput): UseMcpRuntimeResult {
  const [logEntries, setActivityEntries] = useState<
    readonly McpActivityEntry[]
  >([]);
  const activityEntries = useMemo(() => currentActivity(logEntries, ledger), [
    logEntries,
    ledger,
  ]);
  // Hiding the preview is temporary. Keep the inbox badge and review state
  // intact across navigation and resurface the preview on the next arrival.
  const [hiddenPreview, setHiddenPreview] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [checking, setChecking] = useState(false);
  const [chatUpdate, setChatUpdate] = useState<
    AiActivityStatus["chatUpdate"]
  >();
  const retryPublishRef = useRef(false);
  const [checkedAt, setCheckedAt] = useState<Date>();
  const [inboxError, setInboxError] = useState<string>();
  const [inboxConfigured, setInboxConfigured] = useState<boolean>();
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

  const configured = keyStatus?.configured ?? inboxConfigured;
  useEffect(() => {
    onUnreadChange?.(unreadEntries.length);
  }, [onUnreadChange, unreadEntries.length]);
  useEffect(() => {
    if (!onMcpSummary) return;
    if (unreadEntries.length > 0) {
      onMcpSummary(
        configured
          ? `Active · ${unreadEntries.length} new`
          : `${unreadEntries.length} new AI entries`,
      );
      return;
    }
    if (!persistedDriveReady) {
      onMcpSummary("Needs server sync");
      return;
    }
    if (configured) {
      onMcpSummary(
        keyStatus && keyStatus.pendingInboxCount > 0
          ? `Active · ${keyStatus.pendingInboxCount} pending`
          : "Active",
      );
      return;
    }
    onMcpSummary(
      configured === undefined ? "Check connection" : "Not configured",
    );
  }, [
    configured,
    keyStatus,
    onMcpSummary,
    persistedDriveReady,
    unreadEntries.length,
  ]);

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
          onNotice("Could not update AI activity status.", "error");
        });
    },
    [onNotice, repository],
  );

  const runInboxReconcile = useCallback(
    async (surfaceErrorNotice: boolean, inboxOnly = false) => {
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
      setChecking(true);
      // A completed Drive upload can still be followed by a failed ChatGPT
      // projection. An empty inbox alone cannot clear that failure.
      const justCheck = inboxOnly && !retryPublishRef.current;
      try {
        const result = await reconcileMcpInboxOnSync({
          local: repository,
          drive: driveAdapter,
          mcpClient,
          ackedLocally: ackedLocallyRef.current,
          inboxOnly: justCheck,
          operationOptions: { origin: "sync" },
        });
        if (!mountedRef.current) return;
        retryPublishRef.current = false;
        setChatUpdate(result.snapshotPublished ? "published" : undefined);
        setInboxConfigured(result.hasMcpKey);
        setInboxError(result.ackError);
        setCheckedAt(new Date());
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
          onNoticeRef.current(result.skippedWarnings[0]!, "error");
        } else if (result.ackError) {
          onNoticeRef.current(
            `AI inbox warning: ${result.ackError}`,
            "inbox-error",
          );
        }
        if (result.shouldFollowUpSync) {
          onRequestFollowUpSyncRef.current();
        }
      } catch (err: unknown) {
        if (!mountedRef.current) return;
        const message = err instanceof Error
          ? err.message
          : "Could not reconcile AI inbox.";
        if (!justCheck) {
          retryPublishRef.current = true;
          setChatUpdate("failed");
        }
        setInboxError(message);
        if (isMcpScreenRef.current) {
          setError(message);
        } else if (
          surfaceErrorNotice && globalThis.navigator?.onLine !== false
        ) {
          onNoticeRef.current(
            `AI inbox sync failed: ${message}`,
            "inbox-error",
          );
        }
      } finally {
        reconcilingRef.current = false;
        if (mountedRef.current) setChecking(false);
        if (pendingReconcileRef.current && mountedRef.current) {
          pendingReconcileRef.current = false;
          void runInboxReconcile(false);
        }
      }
    },
    [awaitingFirstPull, driveAdapter, driveAuthorized, mcpClient, repository],
  );

  // The first pull can enable the inbox and complete a Drive sync in the
  // same render. One full check covers both signals. Later syncs still queue
  // behind an in-flight check, as do real returns from ChatGPT.
  const launchCheckRef = useRef<typeof runInboxReconcile | null>(null);
  useEffect(() => {
    const ready = !awaitingFirstPull && driveAuthorized && mcpClient &&
      driveAdapter;
    const launch = ready && persistedDriveReady ? runInboxReconcile : null;
    const newSession = launch !== null && launch !== launchCheckRef.current;
    launchCheckRef.current = launch;
    if (!ready) return;
    const completed = syncLastSyncedAt !== null &&
      syncLastSyncedAt !== handledSyncRef.current;
    if (completed) handledSyncRef.current = syncLastSyncedAt;
    if (newSession || completed) void runInboxReconcile(completed);
  }, [
    awaitingFirstPull,
    driveAdapter,
    driveAuthorized,
    mcpClient,
    persistedDriveReady,
    runInboxReconcile,
    syncLastSyncedAt,
  ]);

  // Check on return without waiting for the one-hour Drive sync cooldown.
  useEffect(() => {
    if (
      !persistedDriveReady || !driveAuthorized || !mcpClient || !driveAdapter
    ) {
      return;
    }
    lastForegroundCheckAtRef.current = Date.now();

    const handleForegroundReturn = (event: Event) => {
      if (
        typeof globalThis.document !== "undefined" &&
        globalThis.document.visibilityState === "hidden"
      ) {
        return;
      }
      if (globalThis.navigator?.onLine === false) return;
      const now = Date.now();
      if (
        // Visibility is the actual Android app switch. Debounce only the
        // synthetic focus event that often follows it immediately.
        event.type === "focus" && now - lastForegroundCheckAtRef.current <
          FOREGROUND_RECONCILE_THROTTLE_MS
      ) {
        return;
      }
      lastForegroundCheckAtRef.current = now;
      void runInboxReconcile(false, true);
    };

    const doc = globalThis.document;
    doc?.addEventListener("visibilitychange", handleForegroundReturn);
    globalThis.addEventListener?.("focus", handleForegroundReturn);
    globalThis.addEventListener?.("online", handleForegroundReturn);
    return () => {
      doc?.removeEventListener("visibilitychange", handleForegroundReturn);
      globalThis.removeEventListener?.("focus", handleForegroundReturn);
      globalThis.removeEventListener?.("online", handleForegroundReturn);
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
      entries: activityEntries,
      onSyncNow,
      chatUpdate,
      unreadEntries,
      onCheck: persistedDriveReady && driveAuthorized && mcpClient &&
          !awaitingFirstPull
        ? () => void runInboxReconcile(false, true)
        : undefined,
      checking,
      checkedAt,
      error: inboxError,
      configured,
      onMarkReviewed: handleMarkRead,
      previewHidden: unreadEntries.every((entry) =>
        hiddenPreview.has(entry.opId)
      ),
      onHidePreview: () =>
        setHiddenPreview(
          new Set(unreadEntries.map((entry) => entry.opId)),
        ),
    }),
    [
      handleMarkRead,
      hiddenPreview,
      onSyncNow,
      chatUpdate,
      unreadEntries,
      activityEntries,
      checking,
      checkedAt,
      inboxError,
      configured,
      persistedDriveReady,
      driveAuthorized,
      mcpClient,
      awaitingFirstPull,
      runInboxReconcile,
    ],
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
