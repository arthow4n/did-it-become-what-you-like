import { useLayoutEffect, useRef } from "react";

// Android can request a close even with no previous page. Other browser
// history traversals are handled by the app router using the same top sheet.
const openSheets: (() => void)[] = [];

export function dismissTopDialog(): boolean {
  const close = openSheets.at(-1);
  if (!close) return false;
  close();
  return true;
}

type CloseWatcherWindow = Window & {
  CloseWatcher?: new () => EventTarget & { destroy(): void };
};

export function useDialogDismissal(opened: boolean, close?: () => void) {
  const latest = useRef(close);
  latest.current = close;
  useLayoutEffect(() => {
    if (!opened) return;
    const dismiss = () => latest.current?.();
    openSheets.push(dismiss);
    const Watcher = (window as CloseWatcherWindow).CloseWatcher;
    const watcher = Watcher && new Watcher();
    watcher?.addEventListener("close", () => {
      if (openSheets.at(-1) === dismiss) dismiss();
    });
    return () => {
      watcher?.destroy();
      openSheets.splice(openSheets.indexOf(dismiss), 1);
    };
  }, [opened]);
}
