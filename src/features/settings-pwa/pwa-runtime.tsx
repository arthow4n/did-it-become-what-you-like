import { useActor } from "@xstate/react";
import { fromPromise } from "xstate";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { RefreshCw, X } from "lucide-react";
import {
  Button,
  FormActions,
  IconButton,
  Inline,
  Stack,
  StatusMessage,
  Text,
} from "../../design-system/index.ts";
import {
  type BrowserUpdateInstallPort,
  createBrowserUpdateInstallPort,
} from "../../app/pwa.ts";
import { updateInstallMachine } from "../../actors/contracts/update-install.ts";

export type PwaStatus =
  | "checking"
  | "current"
  | "update-ready"
  | "installing"
  | "offline"
  | "unsupported"
  | "error";

export type PwaInstallKind = "app" | "update" | null;

const AUTOMATIC_UPDATE_CHECK_INTERVAL_MS = 5 * 60_000;

export function PwaNotice({
  title,
  children,
  onDismiss,
}: {
  readonly title: string;
  readonly children: ReactNode;
  readonly onDismiss: () => void;
}) {
  return (
    <StatusMessage className="settings-pwa-toast" tone="info">
      <Stack gap={2}>
        <Inline justify="space-between" gap={2}>
          <strong>{title}</strong>
          <IconButton
            icon={<X />}
            aria-label="Dismiss notification"
            variant="quiet"
            onPress={onDismiss}
          />
        </Inline>
        {children}
      </Stack>
    </StatusMessage>
  );
}

export type PwaController = {
  readonly status: PwaStatus;
  readonly installKind: PwaInstallKind;
  readonly version: string | null;
  readonly error: string | null;
  readonly canInstall: boolean;
  readonly installOfferVisible: boolean;
  readonly showUpdateOffer: boolean;
  readonly canReloadToUpdate: boolean;
  readonly deferUpdate: () => void;
  readonly install: () => void;
  readonly dismissInstall: () => void;
  readonly laterInstall: () => void;
  readonly checkForUpdates: () => void;
  readonly reloadToUpdate: () => void;
};

const defaultPwaController: PwaController = {
  status: "unsupported",
  installKind: null,
  version: null,
  error: null,
  canInstall: false,
  installOfferVisible: false,
  showUpdateOffer: false,
  canReloadToUpdate: false,
  deferUpdate: () => undefined,
  install: () => undefined,
  dismissInstall: () => undefined,
  laterInstall: () => undefined,
  checkForUpdates: () => undefined,
  reloadToUpdate: () => undefined,
};

const PwaContext = createContext<PwaController>(defaultPwaController);

export function usePwaController(): PwaController {
  return useContext(PwaContext);
}

/** This banner belongs to the expense overview, not the editor or app shell. */
export function PwaUpdateNotice() {
  const pwa = usePwaController();
  if (!pwa.showUpdateOffer) return null;
  const updating = pwa.status === "installing";
  const failed = pwa.status === "error";
  return (
    <StatusMessage
      className="settings-pwa-update"
      tone={failed ? "warning" : "info"}
    >
      <div className="settings-pwa-update__row">
        <Stack gap={1}>
          <strong>
            {updating
              ? "Applying update…"
              : failed
              ? "Update couldn’t be applied"
              : "Update available"}
          </strong>
          <Text size="caption" tone="secondary">
            {updating
              ? "Dibwyl will reload shortly."
              : failed
              ? "Keep using this version or check again."
              : "Dibwyl will reload to apply the update."}
          </Text>
        </Stack>
        {!updating
          ? (
            <Inline gap={2} className="settings-pwa-update__actions">
              <Button
                type="button"
                onPress={failed ? pwa.checkForUpdates : pwa.reloadToUpdate}
              >
                <RefreshCw size={16} aria-hidden="true" />
                {failed ? "Check again" : "Update now"}
              </Button>
              <Button
                type="button"
                variant="secondary"
                onPress={pwa.deferUpdate}
              >
                Later
              </Button>
            </Inline>
          )
          : null}
      </div>
    </StatusMessage>
  );
}

export function statusFromSnapshot(
  snapshot: {
    matches: (
      value:
        | "blocked"
        | "checking"
        | "dismissed"
        | "failed"
        | "idle"
        | "installAvailable"
        | "installed"
        | "installing"
        | "offline"
        | "reloaded"
        | "reloading"
        | "upToDate"
        | "updateReady",
    ) => boolean;
    context: {
      error: { readonly code: string } | null;
    };
  },
  portState: string,
): PwaStatus {
  if (snapshot.matches("checking")) return "checking";
  if (snapshot.matches("updateReady") || snapshot.matches("blocked")) {
    return "update-ready";
  }
  if (snapshot.matches("installing") || snapshot.matches("reloading")) {
    return "installing";
  }
  if (snapshot.matches("offline")) return "offline";
  if (snapshot.matches("failed")) {
    return snapshot.context.error?.code === "unsupported"
      ? "unsupported"
      : "error";
  }
  if (portState === "installing") return "installing";
  if (portState === "unsupported") return "unsupported";
  return "current";
}

export function installKindFromSnapshot(
  snapshot: {
    matches: (
      value: "installing" | "reloading",
    ) => boolean;
  },
  portState: string,
): PwaInstallKind {
  if (snapshot.matches("installing")) return "app";
  if (snapshot.matches("reloading") || portState === "installing") {
    return "update";
  }
  return null;
}

export function PwaRuntime({
  children,
  usefulActionVersion,
  dirty,
  port: providedPort,
  suppressed = false,
}: {
  readonly children: ReactNode;
  readonly usefulActionVersion: number;
  readonly dirty: boolean;
  readonly port?: BrowserUpdateInstallPort;
  readonly suppressed?: boolean;
}) {
  const port = useMemo(
    () => providedPort ?? createBrowserUpdateInstallPort(),
    [providedPort],
  );
  const machine = useMemo(
    () =>
      updateInstallMachine.provide({
        actors: {
          installApp: fromPromise(async () => await port.install()),
          checkForUpdate: fromPromise(async () => await port.check()),
          reloadApp: fromPromise(async () => await port.reload()),
        },
      }),
    [port],
  );
  const [snapshot, send] = useActor(machine);
  const [canInstall, setCanInstall] = useState(port.canInstall());
  const [installRequested, setInstallRequested] = useState(false);
  const [updateNoticeDismissed, setUpdateNoticeDismissed] = useState(false);
  const [reloadRequested, setReloadRequested] = useState(false);
  const latestUsefulAction = useRef(0);
  const latestSnapshot = useRef(snapshot);
  latestSnapshot.current = snapshot;

  useEffect(() => {
    if (!snapshot.matches("reloading") && !snapshot.matches("failed")) {
      setReloadRequested(false);
    }
  }, [snapshot]);

  useEffect(() => {
    const eventTarget = typeof window === "undefined" ? globalThis : window;
    if (globalThis.navigator?.onLine === false) {
      send({ type: "network.offline" });
    }
    const onOffline = () => send({ type: "network.offline" });
    const onOnline = () => send({ type: "network.online" });
    eventTarget.addEventListener("offline", onOffline);
    eventTarget.addEventListener("online", onOnline);
    return () => {
      eventTarget.removeEventListener("offline", onOffline);
      eventTarget.removeEventListener("online", onOnline);
    };
  }, [send]);

  useEffect(() => {
    const isVisible = () =>
      typeof document === "undefined" || document.visibilityState !== "hidden";
    const checkAutomatically = () => {
      if (globalThis.navigator?.onLine === false || !isVisible()) return;
      if (
        port.state() === "unsupported" ||
        port.state() === "installing" ||
        (port.canInstall() &&
          (latestSnapshot.current.matches("idle") ||
            latestSnapshot.current.matches("installAvailable"))) ||
        latestSnapshot.current.matches("installAvailable") ||
        latestSnapshot.current.matches("installing") ||
        latestSnapshot.current.matches("reloading")
      ) return;
      send({ type: "update.check" });
    };
    const eventTarget = typeof window === "undefined" ? globalThis : window;
    const onFocus = () => checkAutomatically();
    const onOnline = () => checkAutomatically();
    const onVisibilityChange = () => {
      if (isVisible()) checkAutomatically();
    };

    checkAutomatically();
    eventTarget.addEventListener("focus", onFocus);
    eventTarget.addEventListener("online", onOnline);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    const interval = import.meta.env?.PROD
      ? globalThis.setInterval(
        checkAutomatically,
        AUTOMATIC_UPDATE_CHECK_INTERVAL_MS,
      )
      : undefined;
    return () => {
      eventTarget.removeEventListener("focus", onFocus);
      eventTarget.removeEventListener("online", onOnline);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      if (interval !== undefined) globalThis.clearInterval(interval);
    };
  }, [port, send]);

  useEffect(() => {
    const unsubscribe = port.subscribeInstall((available) => {
      setCanInstall(available);
      if (
        available &&
        latestUsefulAction.current > 0 &&
        (latestSnapshot.current.matches("idle") ||
          latestSnapshot.current.matches("dismissed"))
      ) {
        send({ type: "install.available" });
      }
    });
    return unsubscribe;
  }, [port, send]);

  useEffect(() => {
    if (usefulActionVersion <= latestUsefulAction.current) return;
    latestUsefulAction.current = usefulActionVersion;
    if (port.canInstall()) send({ type: "install.available" });
  }, [port, send, usefulActionVersion]);

  useEffect(() => {
    if (!installRequested || !snapshot.matches("installAvailable")) return;
    setInstallRequested(false);
    send({ type: "install.request" });
  }, [installRequested, send, snapshot]);

  useEffect(() => {
    const unsubscribe = port.subscribe((state) => {
      if (
        state === "update-available" &&
        !latestSnapshot.current.matches("checking") &&
        !latestSnapshot.current.matches("updateReady") &&
        !latestSnapshot.current.matches("blocked")
      ) {
        send({ type: "update.check" });
      }
    });
    return unsubscribe;
  }, [port, send]);

  const status = statusFromSnapshot(snapshot, port.state());
  const installKind = installKindFromSnapshot(snapshot, port.state());
  const requestInstall = useCallback(() => {
    if (!port.canInstall()) return;
    if (latestSnapshot.current.matches("installAvailable")) {
      send({ type: "install.request" });
      return;
    }
    setInstallRequested(true);
    if (
      latestSnapshot.current.matches("idle") ||
      latestSnapshot.current.matches("dismissed")
    ) {
      send({ type: "install.available" });
    }
  }, [port, send]);
  const checkForUpdates = useCallback(() => {
    if (
      latestSnapshot.current.matches("offline") ||
      latestSnapshot.current.matches("failed")
    ) {
      send({ type: "update.retry" });
    } else if (
      !latestSnapshot.current.matches("checking") &&
      !latestSnapshot.current.matches("reloading")
    ) {
      send({ type: "update.check" });
    }
  }, [send]);
  const reloadToUpdate = useCallback(() => {
    if (
      !latestSnapshot.current.matches("updateReady") &&
      !latestSnapshot.current.matches("blocked")
    ) {
      return;
    }
    if (!dirty) setReloadRequested(true);
    send({
      type: dirty ? "update.blocked-by-dirty" : "update.reload",
    });
  }, [dirty, send]);
  const version = snapshot.context.version;
  const error = snapshot.context.error?.message ?? null;
  const installOfferVisible = snapshot.matches("installAvailable") &&
    latestUsefulAction.current > 0;
  const canReloadToUpdate = status === "update-ready" && !dirty;
  const showUpdateOffer = !dirty && !updateNoticeDismissed && !suppressed &&
    (canReloadToUpdate || (reloadRequested &&
      (installKind === "update" || status === "error")));
  const controller = useMemo<PwaController>(() => ({
    status,
    installKind,
    version,
    error,
    canInstall,
    installOfferVisible,
    showUpdateOffer,
    canReloadToUpdate,
    deferUpdate: () => setUpdateNoticeDismissed(true),
    install: requestInstall,
    dismissInstall: () => send({ type: "install.dismiss" }),
    laterInstall: () => send({ type: "install.later" }),
    checkForUpdates,
    reloadToUpdate,
  }), [
    status,
    installKind,
    version,
    error,
    canInstall,
    installOfferVisible,
    showUpdateOffer,
    canReloadToUpdate,
    requestInstall,
    checkForUpdates,
    reloadToUpdate,
    send,
  ]);

  return (
    <PwaContext.Provider value={controller}>
      {controller.installOfferVisible && !suppressed
        ? (
          <PwaNotice
            title="Install app"
            onDismiss={controller.dismissInstall}
          >
            <Text>
              Add Dibwyl to your home screen.
            </Text>
            <FormActions>
              <Button variant="quiet" onPress={controller.dismissInstall}>
                Dismiss
              </Button>
              <Button variant="quiet" onPress={controller.laterInstall}>
                Later
              </Button>
              <Button onPress={controller.install}>Install app</Button>
            </FormActions>
          </PwaNotice>
        )
        : null}
      {children}
    </PwaContext.Provider>
  );
}
