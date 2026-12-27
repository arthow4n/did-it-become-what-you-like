import { shallowEqual, useActorRef, useSelector } from "@xstate/react";
import {
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  createProjectCategoryService,
  type ProjectCategoryState,
} from "../../domain/organization.ts";
import {
  createReceiptManagementService,
  DEFAULT_DEVICE_LOCAL_SETTINGS,
  type DeviceLocalSettings,
  PortableSettingsSchema,
} from "../../domain/index.ts";
import type {
  ReceiptCommitResult,
  ReceiptReviewDraft,
} from "../../domain/receipt.ts";
import {
  createLocalShellMachine,
  type LocalShellEvent,
} from "../../actors/local-shell.ts";
import { createExpenseCategoryMachine } from "../../actors/manual-expense/category.ts";
import type { ManualExpenseOpenRequest } from "../../actors/manual-expense.ts";
import type {} from "../../actors/contracts/index.ts";
import {
  type LocalOpenStage,
  type LocalRepository,
  openLocalRepository,
  readDeviceLocalSettings,
  writeDeviceLocalSettings,
} from "../../adapters/local/index.ts";
import {
  type AdapterErrorCode,
  mapAdapterError,
  probeIsOnline,
} from "../../adapters/ports/index.ts";
import type {} from "../../adapters/ports/local.ts";
import { hashForRoute } from "../../app/routing.ts";
import { isSupportedBrowser } from "../../app/pwa.ts";
import {
  AppFrame,
  Button,
  ContentContainer,
  DefaultNavigation,
  dismissTopDialog,
  EmptyState,
  Heading,
  Stack,
  Toast,
} from "../../design-system/index.ts";
import {
  createDefaultReceiptUiDependencies,
  ReceiptImageStore,
  type ReceiptReviewMode,
  ReceiptReviewScreen,
  ReceiptScanScreen,
  ReceiptSettingsScreen,
  type ReceiptUiDependencies,
} from "../receipt-ui.tsx";
import {
  SyncPortabilityRuntime,
  type SyncPortabilityScreen,
} from "../sync-portability-runtime.tsx";
import {} from "../sync-ui/index.ts";
import { ReceiptDetailScreen } from "../receipt-detail-ui.tsx";
import {
  AboutScreen,
  PreferencesScreen,
  PwaRuntime,
  UnsupportedBrowserScreen,
} from "../settings-pwa.tsx";
import {
  firstUseRedirectPath,
  historyEntryForLocation,
  historyStateFor,
  type LocalUiHistoryEntry,
  type LocalUiHistoryTransition,
  type LocalUiNavigation,
  type LocalUiPath,
  type LocalUiPendingNavigation,
  manualReceiptReviewForState,
  pathFromHash,
  readLocalUiHistoryState,
  receiptDetailForPath,
  sameHistoryEntry,
  scrollToTopOnNavigationChange,
  selectedNavigationForPath,
  shellRouteForPath,
} from "./types.ts";
import { DirtyExitGuard, FirstUseScreen } from "./navigation.tsx";
import { Startup } from "./startup.tsx";
import { ExpensesScreen, type ExpenseView } from "./expenses-screen.tsx";
import { ExpenseDrafts } from "./expense-drafts.tsx";
import { OrganizeScreen } from "./organize-screen.tsx";
import { SettingsScreen } from "./settings-screen.tsx";
import { createManualExpenseCommitter } from "./manual-save.ts";
import { AiInboxScreen } from "../mcp-ui/index.ts";
import { ManualExpenseScreen } from "./manual-expense-screen.tsx";
import { selectLocalShellView } from "./shell-view.ts";
function FoundationExpensesPlaceholder() {
  return (
    <ContentContainer size="readable">
      <Stack gap={5}>
        <Heading level={1} size="lg">Expenses</Heading>
        <EmptyState title="No expenses yet">
          Create a project to add expenses.
        </EmptyState>
      </Stack>
    </ContentContainer>
  );
}
export function LocalUiRuntime(
  { repository, receiptDependencies }: {
    repository: LocalRepository;
    receiptDependencies?: ReceiptUiDependencies;
  },
) {
  const organization = useMemo(
    () => createProjectCategoryService(repository),
    [repository],
  );
  const manualCommitter = useMemo(
    () => createManualExpenseCommitter(repository),
    [repository],
  );
  useEffect(() => () => manualCommitter.dispose(), [manualCommitter]);
  const receiptManagement = useMemo(
    () => createReceiptManagementService(repository),
    [repository],
  );
  const shellMachine = useMemo(
    () =>
      createLocalShellMachine({
        organization,
        initialNetwork: globalThis.navigator?.onLine === false
          ? "offline"
          : "online",
      }),
    [organization],
  );
  const shellActor = useActorRef(shellMachine);
  const shellView = useSelector(shellActor, selectLocalShellView, shallowEqual);
  const sendShell = shellActor.send;
  const [state, setState] = useState<ProjectCategoryState | null>(null);
  const [expenseDayBoundary, setExpenseDayBoundary] = useState("03:00");
  const initialPath = pathFromHash();
  const [path, setPath] = useState(initialPath);
  const [projectEditorOpen, setProjectEditorOpen] = useState(false);
  const [categoryEditorOpen, setCategoryEditorOpen] = useState(false);
  const [appNotice, showNotice] = useState<
    { message: string; tone: "positive" | "danger" } | null
  >(null);
  // Keep the browse context while a child editor or a different tab is open.
  // Search text stays in memory. Persisting it in the URL leaks merchant names.
  const expenseView = useRef<ExpenseView | undefined>(undefined);
  const rememberExpenseView = useCallback((view: ExpenseView) => {
    expenseView.current = view;
  }, []);
  const [expensesInitialDate, setExpensesInitialDate] = useState<string>();
  const [usefulActionVersion, setUsefulActionVersion] = useState(0);
  const [dirtyPath, setDirtyPath] = useState<string | null>(null);
  const [dirtyExitOpen, setDirtyExitOpen] = useState(false);
  const [discardRequest, setDiscardRequest] = useState(0);
  const [dirtyDiscardDisabled, setDirtyDiscardDisabled] = useState(false);
  const pendingNavigationRef = useRef<LocalUiPendingNavigation | null>(null);
  const previousNavigationRef = useRef<LocalUiNavigation | null>(
    selectedNavigationForPath(initialPath),
  );
  const currentHistoryRef = useRef<LocalUiHistoryEntry | null>(null);
  const historyTransitionRef = useRef<LocalUiHistoryTransition | null>(null);
  const inboxReturnFocus = useRef<string | null>(null);
  const expenseReturnFocusRef = useRef<
    | {
      readonly kind: "receipt";
      readonly receiptId: string;
      readonly focusedLineId?: string;
      readonly scroll?: number;
    }
    | {
      readonly kind: "expense";
      readonly expenseId: string;
      readonly scroll?: number;
    }
    | { readonly kind: "expenses" }
    | { readonly kind: "expenses-add" }
    | null
  >(null);
  const freshDevice = state?.projects.length === 0;
  const activePath = freshDevice &&
      (path === "/expenses" || path === "/add" || path === "/expense/new")
    ? "/first-use"
    : path === "/add"
    ? "/expense/new"
    : (path || (state?.projects.length ? "/expenses" : "/first-use"));
  const activePathRef = useRef<string>(activePath);
  const setAppNotice = useCallback(
    (message: string | null, problem?: "inbox-error" | "error") => {
      // On the inbox the failure already appears next to its retry action.
      showNotice(
        !message ||
          (problem === "inbox-error" && activePathRef.current === "/inbox")
          ? null
          : { message, tone: problem ? "danger" : "positive" },
      );
    },
    [],
  );
  const dismissNotice = useCallback(() => showNotice(null), []);
  activePathRef.current = activePath;
  const currentRouteDirty = dirtyPath !== null && dirtyPath === activePath;
  const dirtyNavigationRef = useRef(false);
  dirtyNavigationRef.current = currentRouteDirty;
  const reportRouteDirty = useCallback(
    (routePath: string, dirty: boolean) => {
      if (dirty) {
        if (activePathRef.current !== routePath) return;
        setDirtyPath(routePath);
        return;
      }
      setDirtyPath((current) => (current === routePath ? null : current));
    },
    [],
  );
  if (currentHistoryRef.current === null) {
    currentHistoryRef.current = historyEntryForLocation();
  }
  const [deviceSettings, setDeviceSettings] = useState<DeviceLocalSettings>(
    DEFAULT_DEVICE_LOCAL_SETTINGS,
  );
  const [syncSummary, setSyncSummary] = useState("Not connected");
  const [aiUnread, setAiUnread] = useState(0);
  const [mcpSummary, setMcpSummary] = useState("Not configured");
  const [receiptSummary, setReceiptSummary] = useState("Not configured");
  const [receiptReview, setReceiptReview] = useState<ReceiptReviewDraft>();
  const [receiptReviewMode, setReceiptReviewMode] = useState<ReceiptReviewMode>(
    "scanned",
  );
  const imageStore = useMemo(() => new ReceiptImageStore(), []);
  const deviceSettingsRef = useRef(DEFAULT_DEVICE_LOCAL_SETTINGS);
  deviceSettingsRef.current = deviceSettings;
  const defaultReceipt = useMemo(
    () =>
      createDefaultReceiptUiDependencies(
        imageStore,
        () => ({
          preferredProviderTag: deviceSettingsRef.current.preferredProviderTag,
          requireZdr: deviceSettingsRef.current.requireZdr,
          denyProviderDataCollection:
            deviceSettingsRef.current.denyProviderDataCollection,
        }),
        () => deviceSettingsRef.current.geminiThinkingLevel,
      ),
    [imageStore],
  );
  const receipt = receiptDependencies ?? defaultReceipt.dependencies;
  const secretStorage = defaultReceipt.secretStorage;
  const shellReady = shellView.ready;
  useEffect(() => {
    void repository.transaction(
      "readonly",
      (transaction) => transaction.get("records", "settings-portable"),
    ).then((value) => {
      const parsed = PortableSettingsSchema.safeParse(value);
      if (parsed.success) setExpenseDayBoundary(parsed.data.expenseDayBoundary);
    });
  }, [repository]);
  useEffect(() => {
    let active = true;
    void readDeviceLocalSettings(repository).then((settings) => {
      if (active) setDeviceSettings(settings);
    }).catch(() => {
      if (active) {
        setAppNotice(
          "Scan settings could not be opened.",
          "error",
        );
      }
    });
    return () => {
      active = false;
    };
  }, [repository]);
  useEffect(() => {
    let active = true;
    const provider = deviceSettings.activeProvider === "gemini"
      ? receipt.gemini
      : receipt.openrouter;
    void provider.getApiKey().then((key) => {
      if (!active) return;
      const selectedModel = deviceSettings.activeProvider === "gemini"
        ? deviceSettings.selectedGeminiModel
        : deviceSettings.selectedOpenRouterModel;
      setReceiptSummary(
        key === undefined
          ? "Not configured"
          : selectedModel
          ? "Key and model saved"
          : "Choose a model",
      );
    }).catch(() => {
      if (active) setReceiptSummary("Configuration status unavailable");
    });
    return () => {
      active = false;
    };
  }, [
    deviceSettings.activeProvider,
    deviceSettings.selectedGeminiModel,
    deviceSettings.selectedOpenRouterModel,
    receipt,
  ]);
  useEffect(() => {
    const onOffline = () => sendShell({ type: "shell.network.offline" });
    const onOnline = () => sendShell({ type: "shell.network.online" });
    const checkStatus = () => {
      void probeIsOnline().then((online) => {
        if (online) {
          onOnline();
        }
      });
    };
    const onVisibilityChange = () => {
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "visible"
      ) {
        checkStatus();
      }
    };
    globalThis.addEventListener("offline", onOffline);
    globalThis.addEventListener("online", onOnline);
    globalThis.addEventListener("focus", checkStatus);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    return () => {
      globalThis.removeEventListener("offline", onOffline);
      globalThis.removeEventListener("online", onOnline);
      globalThis.removeEventListener("focus", checkStatus);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    };
  }, [sendShell]);
  useEffect(() => {
    setDirtyDiscardDisabled(false);
    if (path !== "/projects") setProjectEditorOpen(false);
  }, [path]);
  useEffect(() => {
    previousNavigationRef.current = scrollToTopOnNavigationChange(
      previousNavigationRef.current,
      path,
    );
  }, [path]);
  useEffect(() => {
    const nextState = shellView.projectState;
    // A newer refresh can start after this render, including after a local save.
    const latest = shellActor.getSnapshot();
    if (
      nextState && latest.context.projectState === nextState &&
      !latest.hasTag("refreshing")
    ) {
      setState(nextState);
    }
  }, [shellActor, shellView.projectState]);
  useEffect(() => {
    if (!shellReady || state === null || path !== "") {
      return;
    }
    setPath(state.projects.length === 0 ? "/first-use" : "/expenses");
  }, [path, shellReady, state]);
  useEffect(() => {
    if (!shellReady || path === "") return;
    sendShell(
      {
        type: "shell.navigate",
        route: shellRouteForPath(path),
      } satisfies LocalShellEvent,
    );
  }, [path, sendShell, shellReady]);
  useEffect(() => {
    if (
      path.startsWith("/expense/edit/") || path.startsWith("/receipt/detail/")
    ) return;
    const record = inboxReturnFocus.current;
    inboxReturnFocus.current = null;
    if (path !== "/inbox" || !record) return;
    expenseReturnFocusRef.current = null;
    // Keep native history scroll restoration, including for a long batch.
    const trigger = Array.from(
      document.querySelectorAll<HTMLButtonElement>("[data-inbox-record]"),
    )
      .find((button) => button.dataset.inboxRecord === record);
    trigger?.focus({ preventScroll: true });
  }, [path]);
  useEffect(() => {
    if (path !== "/expenses") return;
    const request = expenseReturnFocusRef.current;
    if (!request) return;
    const parent = request.kind === "receipt"
      ? Array.from(
        document.querySelectorAll<HTMLElement>("[data-receipt-group-id]"),
      ).find((element) => element.dataset.receiptGroupId === request.receiptId)
      : request.kind === "expense"
      ? Array.from(document.querySelectorAll<HTMLElement>("[data-expense-id]"))
        .find((element) => element.dataset.expenseId === request.expenseId)
      : undefined;
    const add = document.querySelector<HTMLElement>(
      "[data-expenses-add], [data-expenses-clear]",
    );
    const heading = document.querySelector<HTMLElement>(
      "[data-expenses-list-heading]",
    );
    const line = request.kind === "receipt" && request.focusedLineId && parent
      ? Array.from(parent.querySelectorAll<HTMLElement>("[data-expense-id]"))
        .find((element) => element.dataset.expenseId === request.focusedLineId)
      : undefined;
    const target = line?.querySelector<HTMLElement>("button") ??
      parent?.querySelector<HTMLElement>("button") ??
      (request.kind === "expenses-add" ? add ?? heading : heading ?? add);
    if (!target) return;
    expenseReturnFocusRef.current = null;
    queueMicrotask(() => {
      if (!target.isConnected) return;
      if ("scroll" in request && request.scroll !== undefined) {
        globalThis.scrollTo?.({ top: request.scroll, behavior: "instant" });
      }
      target.focus({ preventScroll: true });
      const rect = target.getBoundingClientRect();
      if (rect.top < 0 || rect.bottom > globalThis.innerHeight - 72) {
        target.scrollIntoView?.({ block: "center", behavior: "instant" });
      }
    });
  }, [path, state]);
  const rememberDraftKey = useCallback((draftKey: string) => {
    const current = currentHistoryRef.current;
    if (
      !current || current.draftKey === draftKey ||
      current.hash !== globalThis.location.hash
    ) return;
    const updated = { ...current, draftKey };
    currentHistoryRef.current = updated;
    globalThis.history.replaceState(historyStateFor(updated), "", updated.hash);
  }, []);
  const navigate = (nextPath: LocalUiPath, draftKey?: string) => {
    const current = currentHistoryRef.current;
    if (!current || historyTransitionRef.current?.phase === "returning") return;
    const source = activePathRef.current;
    const editing = source.startsWith("/expense/") ||
      source.startsWith("/receipt/");
    const returning = (editing &&
      (nextPath === "/expenses" || nextPath === current.returnTo)) ||
      (source.startsWith("/settings/") && current.previousPath === nextPath) ||
      (source === "/projects" && nextPath === "/first-use");
    // Finishing an edit must not put a stale editor one Back away. Only
    // traverse a known parent, including after reload of a saved draft.
    if (returning && current.previousPath === nextPath && current.index > 0) {
      historyTransitionRef.current = { phase: "returning" };
      globalThis.history.back();
      return;
    }
    if (nextPath !== activePathRef.current) {
      if (nextPath !== "/expenses" && nextPath !== current.returnTo) {
        setAppNotice(null);
      }
      activePathRef.current = nextPath;
      setDirtyPath(null);
      setDirtyExitOpen(false);
      pendingNavigationRef.current = null;
      historyTransitionRef.current = null;
    }
    const hash = hashForRoute(nextPath);
    if (globalThis.location.hash !== hash) {
      const replace = returning ||
        (editing && nextPath.startsWith("/receipt/")) ||
        (current.path === "/first-use" && nextPath === "/expenses") ||
        (source === "/projects" && current.previousPath === "/first-use" &&
          nextPath === "/expenses");
      const nextEntry: LocalUiHistoryEntry = {
        path: nextPath,
        previousPath: replace ? current.previousPath : source,
        returnTo:
          (current.path === "/inbox" || current.path === "/settings/mcp") &&
            (nextPath.startsWith("/expense/edit/") ||
              nextPath.startsWith("/receipt/detail/"))
            ? current.path
            : undefined,
        draftKey,
        hash,
        index: replace ? current.index : current.index + 1,
      };
      if (replace) {
        globalThis.history.replaceState(historyStateFor(nextEntry), "", hash);
      } else globalThis.history.pushState(historyStateFor(nextEntry), "", hash);
      currentHistoryRef.current = nextEntry;
    } else {
      const nextEntry = { ...current, path: nextPath };
      globalThis.history.replaceState(
        historyStateFor(nextEntry),
        "",
        hash,
      );
      currentHistoryRef.current = nextEntry;
    }
    setPath(nextPath);
  };
  useEffect(() => {
    if (!shellReady || state === null) return;
    const redirect = firstUseRedirectPath(path, state.projects.length);
    if (redirect !== undefined) navigate(redirect);
  }, [navigate, path, shellReady, state]);
  const requestNavigation = (nextPath: LocalUiPath) => {
    // Embedded organization editors close to their own route.
    if (
      nextPath === activePathRef.current &&
      !(dirtyNavigationRef.current &&
        (nextPath === "/categories" || nextPath === "/projects"))
    ) return;
    if (dirtyNavigationRef.current) {
      pendingNavigationRef.current = { kind: "route", path: nextPath };
      setDirtyExitOpen(true);
      return;
    }
    // A clean navigation may mount a large control tree. Let React yield
    // during that render instead of doing it synchronously inside the click.
    // Guard decisions, field values, history traversal, and save completion
    // retain their existing immediate ordering.
    startTransition(() => navigate(nextPath));
  };
  const commitHistoryNavigation = (target: LocalUiHistoryEntry) => {
    const current = currentHistoryRef.current;
    if (!current) return;
    const delta = target.index - current.index;
    if (delta === 0) {
      globalThis.history.replaceState(historyStateFor(target), "", target.hash);
      currentHistoryRef.current = target;
      historyTransitionRef.current = null;
      activePathRef.current = target.path;
      setDirtyPath(null);
      setDirtyExitOpen(false);
      setPath(target.path);
      return;
    }
    historyTransitionRef.current = { phase: "committing", target };
    globalThis.history.go(delta);
  };
  const finishDirtyNavigation = (fallback: LocalUiPath) => {
    const pending = pendingNavigationRef.current;
    pendingNavigationRef.current = null;
    setDirtyExitOpen(false);
    setDirtyPath(null);
    if (pending?.kind === "history") {
      commitHistoryNavigation(pending.target);
      return;
    }
    navigate(pending?.path ?? fallback);
  };
  useEffect(() => {
    const current = currentHistoryRef.current;
    if (!current) return;
    const state = readLocalUiHistoryState(globalThis.history.state);
    if (
      !state || state.index !== current.index || state.path !== current.path
    ) {
      globalThis.history.replaceState(
        historyStateFor(current),
        "",
        current.hash,
      );
    }
  }, []);
  useEffect(() => {
    const onHistoryChange = () => {
      const current = currentHistoryRef.current;
      if (!current) return;
      const targetPath = pathFromHash();
      const state = readLocalUiHistoryState(globalThis.history.state);
      const target: LocalUiHistoryEntry = state?.path === targetPath
        ? {
          ...state,
          hash: globalThis.location.hash,
        }
        : {
          path: targetPath,
          hash: globalThis.location.hash,
          index: current.index + 1,
        };
      if (!state || state.path !== targetPath) {
        globalThis.history.replaceState(
          historyStateFor(target),
          "",
          target.hash,
        );
      }
      const transition = historyTransitionRef.current;
      if (transition?.phase === "dismissing") {
        if (sameHistoryEntry(target, transition.source)) {
          historyTransitionRef.current = null;
        }
        return;
      }
      if (
        transition?.phase === "committing" || transition?.phase === "returning"
      ) {
        if (
          transition.phase === "returning" ||
          sameHistoryEntry(target, transition.target)
        ) {
          historyTransitionRef.current = null;
          currentHistoryRef.current = target;
          activePathRef.current = target.path;
          setDirtyPath(null);
          setDirtyExitOpen(false);
          setPath(target.path);
        }
        return;
      }
      if (transition?.phase === "restoring") {
        if (!sameHistoryEntry(target, transition.source)) return;
        if (!dirtyNavigationRef.current) {
          commitHistoryNavigation(transition.target);
          return;
        }
        historyTransitionRef.current = {
          phase: "waiting",
          source: transition.source,
          target: transition.target,
        };
        pendingNavigationRef.current = {
          kind: "history",
          source: transition.source,
          target: transition.target,
        };
        setDirtyExitOpen(true);
        return;
      }
      if (sameHistoryEntry(target, current)) return;
      if (target.index !== current.index && dismissTopDialog()) {
        // Stays on this page even if the sheet has to confirm its own edits.
        historyTransitionRef.current = { phase: "dismissing", source: current };
        globalThis.history.go(current.index - target.index);
        return;
      }
      if (transition?.phase === "waiting") {
        const delta = transition.source.index - target.index;
        if (delta !== 0) globalThis.history.go(delta);
        return;
      }
      if (dirtyNavigationRef.current) {
        const delta = target.index - current.index;
        if (delta === 0) return;
        historyTransitionRef.current = {
          phase: "restoring",
          source: current,
          target,
        };
        pendingNavigationRef.current = {
          kind: "history",
          source: current,
          target,
        };
        globalThis.history.go(-delta);
        return;
      }
      currentHistoryRef.current = target;
      activePathRef.current = target.path;
      setAppNotice(null);
      setDirtyPath(null);
      setDirtyExitOpen(false);
      setPath(target.path);
    };
    globalThis.addEventListener("hashchange", onHistoryChange);
    globalThis.addEventListener("popstate", onHistoryChange);
    return () => {
      globalThis.removeEventListener("hashchange", onHistoryChange);
      globalThis.removeEventListener("popstate", onHistoryChange);
    };
  }, []);
  const updateDeviceSettings = async (next: DeviceLocalSettings) => {
    // Keep adapter routing reads synchronous with the UI event. React state is
    // batched, while an immediate model/endpoint refresh must already observe
    // the newly selected ZDR and data-collection policy.
    deviceSettingsRef.current = next;
    setDeviceSettings(next);
    try {
      await writeDeviceLocalSettings(repository, next);
    } catch {
      setAppNotice(
        "Scan settings could not be saved.",
        "error",
      );
    }
  };
  const handleCheckConnection = useCallback(async () => {
    const online = await probeIsOnline();
    if (online) {
      sendShell({ type: "shell.network.online" });
      setAppNotice("Back online.");
    } else {
      setAppNotice("Still offline.", "error");
    }
  }, [sendShell]);
  const selectedExpenseId = path.startsWith("/expense/edit/")
    ? path.slice("/expense/edit/".length)
    : undefined;
  const selectedExpense = selectedExpenseId && state
    ? state.expenses.find((expense) => expense.id === selectedExpenseId)
    : undefined;
  const manualRequest = useMemo<ManualExpenseOpenRequest>(
    () =>
      selectedExpense
        ? { expense: selectedExpense }
        : { projectId: state?.selectedProjectId },
    [selectedExpense, state?.selectedProjectId],
  );
  const manualReceiptReview = useMemo(
    () =>
      state === null
        ? undefined
        : manualReceiptReviewForState(state, expenseDayBoundary),
    [expenseDayBoundary, state],
  );
  const applyManualSave = useCallback((
    expense: Parameters<
      NonNullable<typeof organization.acceptCommittedExpense>
    >[0],
    change?: Parameters<
      NonNullable<typeof organization.acceptCommittedExpense>
    >[1],
  ) => {
    if (change) organization.acceptCommittedExpense?.(expense, change);
    setState((current) => {
      if (current === null) return current;
      const existingIndex = current.expenses.findIndex((entry) =>
        entry.id === expense.id
      );
      const expenses = existingIndex === -1
        ? [...current.expenses, expense]
        : current.expenses.map((entry, index) =>
          index === existingIndex ? expense : entry
        );
      return { ...current, expenses };
    });
    sendShell({ type: "shell.repository.refresh" });
  }, [organization, sendShell]);
  const categorize = useActorRef(useMemo(() =>
    createExpenseCategoryMachine(
      repository,
      applyManualSave,
      () => {
        setAppNotice(
          "Couldn’t change the category. Check the latest entry and try again.",
          "error",
        );
        sendShell({ type: "shell.repository.refresh" });
      },
    ), [applyManualSave, repository, sendShell, setAppNotice]));
  const categorizing = useSelector(
    categorize,
    (snapshot) => snapshot.matches("saving"),
  );
  const commitNewExpense = useCallback(async (
    input: Parameters<typeof manualCommitter.commit>[0],
  ) => {
    const saved = await manualCommitter.commit(input);
    expenseView.current = undefined;
    setExpensesInitialDate(saved.expense.date);
    expenseReturnFocusRef.current = null;
    applyManualSave(saved.expense, saved.recordsChange);
    return saved;
  }, [manualCommitter, applyManualSave]);
  const existingExpenseIds = useMemo(
    () => new Set(state?.expenses.map((expense) => expense.id) ?? []),
    [state?.expenses],
  );
  const existingReceiptIds = useMemo(
    () => new Set(state?.receipts.map((receipt) => receipt.id) ?? []),
    [state?.receipts],
  );
  // Initial restore can fail before the first project state exists.
  if (shellView.failed || shellView.booting || state === null) {
    return (
      <Startup
        key={shellView.failed ? "failed" : "loading"}
        stage="records"
        failure={shellView.failed ? shellView.error : null}
        onRetry={() => sendShell({ type: "shell.retry" })}
      />
    );
  }
  const receiptDetail = receiptDetailForPath(activePath);
  const contentPath = activePath;
  const returnTo = currentHistoryRef.current?.returnTo;
  const selectedNavigation = selectedNavigationForPath(returnTo ?? activePath);
  const portabilityScreen: SyncPortabilityScreen =
    activePath === "/settings/sync"
      ? "sync"
      : activePath === "/settings/devices"
      ? "devices"
      : activePath === "/settings/conflicts"
      ? "conflicts"
      : activePath === "/settings/import-export"
      ? "import-export"
      : activePath === "/settings/privacy"
      ? "privacy"
      : activePath === "/settings/mcp"
      ? "mcp"
      : null;
  const selectNavigation = (id: string) => {
    if (id === "manual") return requestNavigation("/expense/new");
    if (id === "inbox") return requestNavigation("/inbox");
    if (
      id === "organize" && selectedNavigation !== "organize" &&
      state.projects.filter((project) => !project.archived).length === 1
    ) {
      return requestNavigation("/categories");
    }
    if (id === "organize" || id === "settings" || id === "expenses") {
      requestNavigation(`/${id}` as LocalUiPath);
    }
  };
  const completeReceiptDetail = (output: {
    status: string;
    destination?: string;
    deletedLineId?: string;
  }) => {
    setDirtyPath(null);
    if (output.status === "deleted") {
      expenseReturnFocusRef.current = { kind: "expenses-add" };
      void organization.getState().then(setState);
      setAppNotice(
        output.deletedLineId === undefined
          ? "Receipt deleted."
          : "Last item and receipt deleted.",
      );
      navigate(returnTo ?? "/expenses");
      return;
    }
    if (output.status === "navigated" || output.status === "discarded") {
      if (
        !returnTo && output.destination === "/expenses" &&
        receiptDetail !== undefined &&
        expenseReturnFocusRef.current?.kind !== "receipt"
      ) {
        expenseReturnFocusRef.current = {
          kind: "receipt",
          receiptId: receiptDetail.receiptId,
        };
      }
      void organization.getState().then(setState);
      navigate(returnTo ?? (output.destination ?? "/expenses") as LocalUiPath);
    }
  };
  const handleReceiptSaved = (result: ReceiptCommitResult) => {
    setDirtyPath(null);
    setUsefulActionVersion((value) => value + 1);
    expenseView.current = undefined;
    setExpensesInitialDate(result.receipt.date);
    expenseReturnFocusRef.current = {
      kind: "receipt",
      receiptId: result.receipt.id,
    };
    setState((current) => {
      if (current === null) return current;
      const receipts = [
        ...current.receipts.filter((r) => r.id !== result.receipt.id),
        result.receipt,
      ];
      const receiptPurchaseLines = [
        ...current.receiptPurchaseLines.filter((l) =>
          l.receiptId !== result.receipt.id
        ),
        ...result.purchaseLines,
      ];
      const receiptAdjustments = [
        ...current.receiptAdjustments.filter((a) =>
          a.receiptId !== result.receipt.id
        ),
        ...result.adjustments,
      ];
      return {
        ...current,
        receipts,
        receiptPurchaseLines,
        receiptAdjustments,
      };
    });
    sendShell({ type: "shell.repository.refresh" });
    setAppNotice(`${result.receipt.merchant ?? "Receipt"} saved.`);
  };
  return (
    <AppFrame
      navigation={(!freshDevice ||
        !(contentPath === "/first-use" || contentPath === "/projects" ||
          contentPath === "/settings/sync" ||
          contentPath === "/settings/import-export")) && (
        <DefaultNavigation
          selected={selectedNavigation}
          unread={aiUnread}
          onSelect={selectNavigation}
        />
      )}
    >
      <PwaRuntime
        usefulActionVersion={usefulActionVersion}
        dirty={currentRouteDirty}
        suppressed={contentPath === "/receipt/scan"}
      >
        <SyncPortabilityRuntime
          repository={repository}
          screen={portabilityScreen}
          onNavigate={(nextPath) => {
            // Connections have shortcuts in addition to the Settings list.
            const previous = currentHistoryRef.current?.previousPath;
            if (nextPath === "/settings") {
              if (
                portabilityScreen === "privacy" &&
                previous === "/settings/about"
              ) return navigate(previous);
              if (
                portabilityScreen === "import-export" &&
                previous === "/settings/privacy"
              ) return navigate(previous);
              if (portabilityScreen === "mcp" && previous === "/inbox") {
                return navigate(previous);
              }
              if (portabilityScreen === "sync") {
                if (
                  previous === "/expenses" || previous === "/settings/mcp" ||
                  previous === "/inbox"
                ) {
                  return navigate(previous);
                }
                if (previous === "/first-use" || state.projects.length === 0) {
                  return navigate(
                    state.projects.length ? "/expenses" : "/first-use",
                  );
                }
              }
            }
            if (
              portabilityScreen === "import-export" && nextPath === "/expenses"
            ) {
              // "View expenses" should show the restored ledger, even when
              // the backup is from an earlier date or old filters were active.
              let latest = "";
              for (const entries of [state.expenses, state.receipts]) {
                for (const entry of entries) {
                  if (
                    entry.projectId === state.selectedProjectId &&
                    entry.date > latest
                  ) latest = entry.date;
                }
              }
              expenseView.current = undefined;
              setExpensesInitialDate(latest || undefined);
            }
            navigate(nextPath as LocalUiPath);
          }}
          onNotice={setAppNotice}
          secretStorage={secretStorage}
          onSyncSummary={setSyncSummary}
          ledger={state}
          onUnreadChange={setAiUnread}
          onMcpSummary={setMcpSummary}
          hasProjects={state.projects.length > 0}
          existingExpenseIds={existingExpenseIds}
          existingReceiptIds={existingReceiptIds}
          onSyncCompleted={() =>
            sendShell({ type: "shell.repository.refresh" })}
          onLocalErased={(scope) => {
            void scope;
            if (typeof globalThis.location?.reload === "function") {
              globalThis.location.reload();
            }
          }}
        >
          {contentPath === "/first-use"
            ? (
              <FirstUseScreen
                onCreateProject={() => {
                  setProjectEditorOpen(true);
                  navigate("/projects");
                }}
                onRestoreBackup={() => navigate("/settings/import-export")}
                onConnectDrive={() => navigate("/settings/sync")}
              />
            )
            : contentPath === "/inbox"
            ? (
              <AiInboxScreen
                ledger={state}
                savingCategory={categorizing}
                onCategorize={(expense, categoryId) =>
                  categorize.send({
                    type: "expense.categorize",
                    expense,
                    categoryId,
                  })}
                existingExpenseIds={existingExpenseIds}
                existingReceiptIds={existingReceiptIds}
                offline={shellView.offline}
                onOpenExpense={(id) => {
                  inboxReturnFocus.current = id;
                  navigate(`/expense/edit/${id}`);
                }}
                onOpenReceipt={(id) => {
                  inboxReturnFocus.current = id;
                  navigate(`/receipt/detail/${id}`);
                }}
                onSettings={() => navigate("/settings/mcp")}
              />
            )
            : contentPath === "/expenses"
            ? (
              <ExpensesScreen
                state={state}
                expenseDayBoundary={expenseDayBoundary}
                offline={shellView.offline}
                initialDate={expensesInitialDate}
                initialView={expenseView.current}
                onViewChange={rememberExpenseView}
                drafts={
                  <ExpenseDrafts
                    repository={repository}
                    projectId={state.selectedProjectId}
                    onResume={(key, expenseId) =>
                      navigate(
                        expenseId
                          ? `/expense/edit/${expenseId}`
                          : "/expense/new",
                        key,
                      )}
                  />
                }
                onCheckConnection={handleCheckConnection}
                onReviewAI={() => navigate("/inbox")}
                onAdd={() => navigate("/expense/new")}
                onEdit={(expense) => {
                  expenseReturnFocusRef.current = {
                    kind: "expense",
                    expenseId: expense.id,
                    scroll: globalThis.scrollY,
                  };
                  navigate(`/expense/edit/${expense.id}`);
                }}
                onViewReceipt={(receiptId, focusedLineId) => {
                  expenseReturnFocusRef.current = {
                    kind: "receipt",
                    receiptId,
                    focusedLineId,
                    scroll: globalThis.scrollY,
                  };
                  navigate(
                    `/receipt/detail/${receiptId}${
                      focusedLineId ? `?line=${focusedLineId}` : ""
                    }` as LocalUiPath,
                  );
                }}
                onProjectChange={(projectId) =>
                  sendShell({ type: "shell.project.select", projectId })}
              />
            )
            : receiptDetail
            ? (
              <ReceiptDetailScreen
                key={receiptDetail.receiptId}
                service={receiptManagement}
                receiptId={receiptDetail.receiptId}
                focusedLineId={receiptDetail.focusedLineId}
                backLabel={returnTo === "/inbox"
                  ? "Back to AI inbox"
                  : returnTo
                  ? "Back to AI settings"
                  : undefined}
                categories={state.categories}
                discardRequest={discardRequest}
                onDirtyChange={(dirty) => reportRouteDirty(contentPath, dirty)}
                onDirtyDiscarded={() =>
                  finishDirtyNavigation(returnTo ?? "/expenses")}
                onBack={() => {
                  expenseReturnFocusRef.current = {
                    kind: "receipt",
                    receiptId: receiptDetail.receiptId,
                  };
                  setDirtyPath(null);
                  navigate(returnTo ?? "/expenses");
                }}
                onComplete={completeReceiptDetail}
              />
            )
            : contentPath === "/receipt/scan"
            ? (
              <ReceiptScanScreen
                dependencies={receipt}
                imageStore={imageStore}
                state={state}
                settings={deviceSettings}
                offline={shellView.offline}
                onCheckConnection={handleCheckConnection}
                onSettingsChange={updateDeviceSettings}
                onDirtyChange={(dirty) => reportRouteDirty(contentPath, dirty)}
                onDiscardDisabledChange={setDirtyDiscardDisabled}
                discardRequest={discardRequest}
                onDirtyDiscarded={() => finishDirtyNavigation("/expenses")}
                onReview={(review, mode) => {
                  setReceiptReview(review);
                  setReceiptReviewMode(mode ?? "scanned");
                  navigate("/receipt/review");
                }}
                onClose={() => {
                  imageStore.clear();
                  setDirtyPath(null);
                  navigate("/expenses");
                }}
                onOpenSettings={() => navigate("/settings/gemini")}
              />
            )
            : contentPath === "/receipt/manual"
            ? (
              <ReceiptReviewScreen
                local={repository}
                state={state}
                mode="manual"
                persistenceKey="workflow:manual-receipt"
                initialReview={manualReceiptReview}
                onDirtyChange={(dirty) => reportRouteDirty(contentPath, dirty)}
                onDiscardDisabledChange={setDirtyDiscardDisabled}
                discardRequest={discardRequest}
                onSaved={handleReceiptSaved}
                onClose={() => {
                  sendShell({ type: "shell.repository.refresh" });
                  setDirtyPath(null);
                  finishDirtyNavigation("/expenses");
                }}
              />
            )
            : contentPath === "/receipt/review"
            ? (
              <ReceiptReviewScreen
                local={repository}
                state={state}
                mode={receiptReviewMode}
                initialReview={receiptReview}
                onDirtyChange={(dirty) => reportRouteDirty(contentPath, dirty)}
                onDiscardDisabledChange={setDirtyDiscardDisabled}
                discardRequest={discardRequest}
                onSaved={handleReceiptSaved}
                onClose={() => {
                  sendShell({ type: "shell.repository.refresh" });
                  setReceiptReview(undefined);
                  setReceiptReviewMode("scanned");
                  setDirtyPath(null);
                  finishDirtyNavigation("/expenses");
                }}
              />
            )
            : selectedExpenseId !== undefined && !selectedExpense
            ? (
              <ContentContainer size="form">
                <EmptyState
                  title="Expense no longer available"
                  action={
                    <Button onPress={() => navigate("/expenses")}>
                      Back to expenses
                    </Button>
                  }
                >
                  This expense may have been deleted. Check the expense list
                  before creating a new one.
                </EmptyState>
              </ContentContainer>
            )
            : contentPath === "/expense/new" ||
                contentPath.startsWith("/expense/edit/")
            ? (
              <ManualExpenseScreen
                key={contentPath}
                repository={repository}
                service={organization}
                commitNewExpense={commitNewExpense}
                state={state}
                request={manualRequest}
                resumeKey={currentHistoryRef.current?.draftKey}
                onDraftKey={rememberDraftKey}
                onDiscardDisabledChange={setDirtyDiscardDisabled}
                expenseDayBoundary={expenseDayBoundary}
                onSaved={(expense, change) => {
                  if (manualRequest.expense) applyManualSave(expense, change);
                  const target = state.projects.find((project) =>
                    project.id === expense.projectId
                  );
                  setAppNotice(
                    target && target.id !== state.selectedProjectId
                      ? `Saved to ${target.name}.`
                      : `${expense.merchant ?? "Expense"} saved.`,
                  );
                  setDirtyPath(null);
                }}
                onScan={() => requestNavigation("/receipt/scan")}
                onManualReceipt={() => requestNavigation("/receipt/manual")}
                onUsefulAction={() =>
                  setUsefulActionVersion((value) => value + 1)}
                onDirtyChange={(dirty) => reportRouteDirty(contentPath, dirty)}
                discardRequest={discardRequest}
                onClosed={(status) => {
                  if (
                    status === "deleted" || (
                      status === undefined && contentPath === "/expense/new"
                    )
                  ) {
                    sendShell({ type: "shell.repository.refresh" });
                  }
                  if (status === "deleted") setAppNotice("Expense deleted.");
                  setDirtyPath(null);
                  finishDirtyNavigation(returnTo ?? "/expenses");
                }}
              />
            )
            : contentPath === "/organize" || contentPath === "/projects" ||
                contentPath === "/categories"
            ? (
              <OrganizeScreen
                state={state}
                service={organization}
                repository={repository}
                initialSection={contentPath === "/categories"
                  ? "categories"
                  : "projects"}
                projectEditorOpen={projectEditorOpen}
                categoryEditorOpen={categoryEditorOpen}
                onStateChange={setState}
                onNavigate={(target) =>
                  requestNavigation(
                    projectEditorOpen && freshDevice && target === "/projects"
                      ? "/first-use"
                      : target,
                  )}
                onDirtyChange={(dirty) => reportRouteDirty(contentPath, dirty)}
                discardRequest={discardRequest}
                onDirtyDiscarded={() =>
                  finishDirtyNavigation(
                    projectEditorOpen && freshDevice
                      ? "/first-use"
                      : contentPath as LocalUiPath,
                  )}
                onCompleteProject={(outcome) => {
                  if (projectEditorOpen) {
                    setProjectEditorOpen(false);
                    setDirtyPath(null);
                    navigate(
                      outcome === "cancelled" && freshDevice
                        ? "/first-use"
                        : "/expenses",
                    );
                  }
                }}
                onCompleteCategory={() => {
                  setCategoryEditorOpen(false);
                  setDirtyPath(null);
                }}
              />
            )
            : contentPath === "/settings/gemini"
            ? (
              <ReceiptSettingsScreen
                gemini={receipt.gemini}
                openrouter={receipt.openrouter}
                settings={deviceSettings}
                onSettingsChange={updateDeviceSettings}
                onClose={() => navigate("/settings")}
              />
            )
            : contentPath === "/settings/preferences"
            ? (
              <PreferencesScreen
                local={repository}
                onClose={() => requestNavigation("/settings")}
                onSaved={setExpenseDayBoundary}
                onDirtyChange={(dirty) => reportRouteDirty(contentPath, dirty)}
                discardRequest={discardRequest}
                onDiscarded={() => finishDirtyNavigation("/settings")}
              />
            )
            : contentPath === "/settings/about"
            ? (
              <AboutScreen
                onClose={() => navigate("/settings")}
                onPrivacy={() => navigate("/settings/privacy")}
              />
            )
            : contentPath === "/settings"
            ? (
              <SettingsScreen
                expenseDayBoundary={expenseDayBoundary}
                syncSummary={syncSummary}
                mcpSummary={mcpSummary}
                receiptSummary={receiptSummary}
                onReceipt={() => navigate("/settings/gemini")}
                onSync={() => navigate("/settings/sync")}
                onMcp={() => navigate("/settings/mcp")}
                onImport={() => navigate("/settings/import-export")}
                onPrivacy={() => navigate("/settings/privacy")}
                onPreferences={() => navigate("/settings/preferences")}
                onAbout={() => navigate("/settings/about")}
              />
            )
            : <FoundationExpensesPlaceholder />}
        </SyncPortabilityRuntime>
        {appNotice
          ? (
            <Toast tone={appNotice.tone} onDismiss={dismissNotice}>
              {appNotice.message}
            </Toast>
          )
          : null}
        <DirtyExitGuard
          isOpen={dirtyExitOpen}
          discardDisabled={dirtyDiscardDisabled}
          onKeepEditing={() => {
            pendingNavigationRef.current = null;
            historyTransitionRef.current = null;
            setDirtyExitOpen(false);
          }}
          onDiscard={() => {
            if (pendingNavigationRef.current === null) {
              setDirtyExitOpen(false);
              return;
            }
            // A receipt image is memory-only. Leaving the scan immediately is
            // both safe and more reliable than waiting for an effect in the
            // soon-to-be-unmounted scan screen to observe a discard counter.
            // Its teardown cancels an active request before releasing bytes.
            if (contentPath === "/receipt/scan") {
              imageStore.clear();
              finishDirtyNavigation("/expenses");
              return;
            }
            const routeHandlesDiscard = receiptDetail !== undefined ||
              contentPath === "/expense/new" ||
              contentPath === "/receipt/manual" ||
              contentPath === "/receipt/review" ||
              contentPath.startsWith("/expense/edit/") ||
              contentPath === "/organize" ||
              contentPath === "/projects" ||
              contentPath === "/categories" ||
              contentPath === "/settings/preferences";
            if (!routeHandlesDiscard) {
              finishDirtyNavigation("/expenses");
              return;
            }
            setDiscardRequest((request) => request + 1);
          }}
        />
      </PwaRuntime>
    </AppFrame>
  );
}
export function LocalApp() {
  const [repository, setRepository] = useState<LocalRepository | null>(null);
  const [error, setError] = useState<{ code: AdapterErrorCode } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [stage, setStage] = useState<LocalOpenStage>("connect");
  const supported = isSupportedBrowser();
  useEffect(() => {
    if (!supported) return;
    let connection: LocalRepository | undefined;
    const opening = new AbortController();
    const { signal } = opening;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A mobile browser can leave an IDB request pending indefinitely on
    // resume. Retry once in the same page. A late result must never replace
    // the new connection. A large but healthy ledger may still take longer.
    void openLocalRepository({
      openSignal: signal,
      onOpenStage: (step) => {
        if (signal.aborted) return;
        setStage(step);
        clearTimeout(timer);
        if (attempt === 0 && (step === "connect" || step === "read")) {
          timer = setTimeout(() => {
            opening.abort();
            setAttempt(1);
          }, 8000);
        }
      },
    }).then((opened) => {
      if (!signal.aborted) {
        connection = opened;
        setRepository(opened);
      } else opened.close();
    }).catch((failure: unknown) => {
      if (!signal.aborted) {
        setError({
          code: mapAdapterError(failure, "local.database.open").code,
        });
      }
    }).finally(() => clearTimeout(timer));
    return () => {
      clearTimeout(timer);
      opening.abort();
      connection?.close();
    };
  }, [supported, attempt]);
  if (!supported) return <UnsupportedBrowserScreen />;
  if (!repository) {
    return (
      <Startup
        stage={stage}
        failure={error}
        onRetry={() => {
          setError(null);
          setAttempt((current) => current + 1);
        }}
      />
    );
  }
  return <LocalUiRuntime repository={repository} />;
}
