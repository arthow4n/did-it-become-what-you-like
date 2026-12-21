import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import type { ReactNode } from "react";
import { shallowEqual } from "@xstate/react";
import type { McpActivityEntry } from "../../domain/mcp/index.ts";
import type { SyncConnectionViewModel } from "./types.ts";

export type AiActivityStatus = {
  readonly unreadEntries: readonly McpActivityEntry[];
  readonly onDismiss: (opIds: readonly string[]) => void;
};

export type SyncStatusContextValue = {
  readonly view: SyncConnectionViewModel;
  readonly onOpenSync: () => void;
  readonly onReconnect: () => void;
  readonly notifyLocalMutation: () => void;
  readonly onCheckConnection?: () => void;
  readonly aiActivity?: AiActivityStatus;
};

const SyncStatusContext = createContext<SyncStatusContextValue | null>(null);
const SyncMutationContext = createContext<(() => void) | null>(null);
const AiActivityContext = createContext<AiActivityStatus | null>(null);

export function SyncStatusProvider({
  value,
  children,
}: {
  readonly value: SyncStatusContextValue;
  readonly children?: ReactNode;
}) {
  const actions = useRef(value);
  useLayoutEffect(() => {
    actions.current = value;
  }, [value]);
  const notifyLocalMutation = useCallback(
    () => actions.current.notifyLocalMutation(),
    [],
  );
  const onOpenSync = useCallback(() => actions.current.onOpenSync(), []);
  const onReconnect = useCallback(() => actions.current.onReconnect(), []);
  const onCheckConnection = useCallback(
    () => actions.current.onCheckConnection?.(),
    [],
  );
  const onDismissAiActivity = useCallback(
    (opIds: readonly string[]) => actions.current.aiActivity?.onDismiss(opIds),
    [],
  );
  // Runtime forms and device projections can update without changing sync status.
  const previousView = useRef(value.view);
  if (!shallowEqual(previousView.current, value.view)) {
    previousView.current = value.view;
  }
  const view = previousView.current;
  const hasCheckConnection = value.onCheckConnection !== undefined;
  const unreadEntries = value.aiActivity?.unreadEntries;
  const aiActivity = useMemo<AiActivityStatus | null>(
    () =>
      unreadEntries === undefined
        ? null
        : { unreadEntries, onDismiss: onDismissAiActivity },
    [unreadEntries, onDismissAiActivity],
  );
  const status = useMemo<SyncStatusContextValue>(() => ({
    view,
    onOpenSync,
    onReconnect,
    notifyLocalMutation,
    onCheckConnection: hasCheckConnection ? onCheckConnection : undefined,
  }), [
    view,
    onOpenSync,
    onReconnect,
    notifyLocalMutation,
    hasCheckConnection,
    onCheckConnection,
  ]);
  return (
    <SyncMutationContext.Provider value={notifyLocalMutation}>
      <AiActivityContext.Provider value={aiActivity}>
        <SyncStatusContext.Provider value={status}>
          {children}
        </SyncStatusContext.Provider>
      </AiActivityContext.Provider>
    </SyncMutationContext.Provider>
  );
}

export function useSyncStatus(): SyncStatusContextValue | null {
  return useContext(SyncStatusContext);
}

// Save effects need the current action, but do not render synchronization status.
export function useNotifyLocalMutation(): (() => void) | null {
  return useContext(SyncMutationContext);
}

// AI activity banner subscribes independently from ordinary sync status churn.
export function useAiActivityStatus(): AiActivityStatus | null {
  return useContext(AiActivityContext);
}
