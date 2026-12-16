import { test } from "vitest";
import { within } from "@testing-library/dom";
import { createElement, useState } from "react";
import {
  DataPrivacyScreen,
  type DataPrivacyScreenProps,
} from "./destruction-ui.tsx";
import {
  withAriaGlobals,
  withComponentHarness,
} from "../test-support/component-harness.tsx";

function assert(
  condition: unknown,
  message = "Expected condition",
): asserts condition {
  if (!condition) throw new Error(message);
}

function callbacks() {
  const events: string[] = [];
  return {
    events,
    onBack: () => events.push("back"),
    onDisconnect: () => events.push("disconnect"),
    onOpenLocalErase: () => events.push("open-local"),
    onLocalEraseChoice: (remove: boolean) => events.push(`choice:${remove}`),
    onConfirmLocalErase: () => events.push("confirm-local"),
    onRetryLocalErase: () => events.push("retry-local"),
    onCancelLocalErase: () => events.push("cancel-local"),
    onOpenDeleteEverywhere: () => events.push("open-everywhere"),
    onSafetyExport: () => events.push("export"),
    onDeclineSafetyExport: () => events.push("decline"),
    onConfirmDecline: () => events.push("confirm-decline"),
    onConfirmDeleteEverywhere: () => events.push("confirm-everywhere"),
    onForceFinalize: () => events.push("force"),
    onRetryDeleteEverywhere: () => events.push("retry-everywhere"),
    onRetryFinalization: () => events.push("retry-finalization"),
    onCancelDeleteEverywhere: () => events.push("cancel-everywhere"),
  };
}

function props(
  overrides: Partial<DataPrivacyScreenProps> = {},
): DataPrivacyScreenProps {
  const actions = callbacks();
  return {
    connected: true,
    localErase: {
      phase: "idle",
      removeReceiptAiKeys: true,
    },
    deleteEverywhere: {
      phase: "idle",
      safetyExported: false,
      safetyDeclined: false,
      declineConfirmed: false,
      generation: 4,
      knownDeviceCount: 2,
      acknowledgedDeviceCount: 1,
      forcedDeviceCount: 0,
      cancelable: true,
      revoking: false,
    },
    devices: [],
    ...actions,
    ...overrides,
  };
}

function LocalEraseFocusHarness() {
  const [open, setOpen] = useState(false);
  return createElement(
    DataPrivacyScreen,
    props({
      localErase: {
        phase: open ? "reviewing" : "idle",
        removeReceiptAiKeys: false,
      },
      onOpenLocalErase: () => setOpen(true),
    }),
  );
}

test(
  "destructive-flow component separates keep-local, local-only, and everywhere scopes",
  async () => {
    await withComponentHarness(
      async ({ window, render, fireEvent, waitFor }) => {
        await withAriaGlobals(window, async () => {
          const result = callbacks();
          const mounted = render(
            createElement(
              DataPrivacyScreen,
              props({
                onLocalEraseChoice: result.onLocalEraseChoice,
              }),
            ),
          );
          const view = within(document.body);
          assert(view.getByRole("heading", { name: "Data and privacy" }));
          assert(view.getByRole("button", { name: "Disconnect this device" }));
          assert(
            view.getByRole("button", { name: "Delete data in this browser" }),
          );
          assert(view.getByRole("button", { name: "Review deletion" }));
          assert(
            view.getByText(/Disconnecting keeps your data here and on Drive/),
          );
          assert(
            view.getByText(
              /Other devices keep their copies until they reconnect/,
            ),
          );
          mounted.rerender(
            createElement(
              DataPrivacyScreen,
              props({
                localErase: {
                  phase: "reviewing",
                  removeReceiptAiKeys: true,
                },
                onLocalEraseChoice: result.onLocalEraseChoice,
              }),
            ),
          );
          const checkbox = view.getByRole("checkbox", {
            name: "Remove receipt-AI API keys from this device",
          });
          assert(
            (checkbox as HTMLInputElement).checked,
            "local erase must default to removing the receipt-AI keys",
          );
          fireEvent.click(checkbox);
          assert(
            result.events.includes("choice:false"),
            "the persisted key choice must be wired to the checkbox",
          );
          await waitFor(() =>
            assert(view.getByRole("dialog", {
              name: "Delete data in this browser?",
            }))
          );
        });
      },
    );
  },
);

test("destructive-flow component keeps focus in the local erase dialog", async () => {
  await withComponentHarness(async ({ window, render, fireEvent, waitFor }) => {
    await withAriaGlobals(window, async () => {
      render(createElement(LocalEraseFocusHarness));
      const view = within(document.body);
      fireEvent.click(
        view.getByRole("button", { name: "Delete data in this browser" }),
      );
      const close = await waitFor(() =>
        view.getByRole("button", { name: "Close" })
      );
      await waitFor(() =>
        assert(
          document.activeElement === close,
          "dialog should focus its close action",
        )
      );
      const dialog = view.getByRole("dialog", {
        name: "Delete data in this browser?",
      });
      const checkbox = view.getByRole("checkbox", {
        name: "Remove receipt-AI API keys from this device",
      });
      assert(
        dialog.contains(close) && dialog.contains(checkbox) &&
          close.tabIndex === 0 && checkbox.tabIndex === 0,
        "destructive dialog focus targets must remain keyboard reachable inside the dialog",
      );
    });
  });
});

test("destructive-flow component exposes partial local erase honestly", async () => {
  await withComponentHarness(async ({ window, render, fireEvent }) => {
    await withAriaGlobals(window, () => {
      const result = callbacks();
      render(
        createElement(
          DataPrivacyScreen,
          props({
            localErase: {
              phase: "partial",
              removeReceiptAiKeys: true,
              error:
                "Local data was erased, but the receipt-AI API keys still need removal. Retry to finish.",
            },
            onOpenLocalErase: result.onOpenLocalErase,
          }),
        ),
      );
      const view = within(document.body);
      assert(view.getByText("Local data was erased"));
      assert(view.getByText(/receipt-AI API keys still need removal/));
      fireEvent.click(view.getByRole("button", { name: "Retry key removal" }));
      assert(result.events.includes("open-local"));
    });
  });
});

test("destructive-flow component requires the separate decline confirmation", async () => {
  await withComponentHarness(async ({ window, render, fireEvent }) => {
    await withAriaGlobals(window, () => {
      const result = callbacks();
      render(
        createElement(
          DataPrivacyScreen,
          props({
            deleteEverywhere: {
              phase: "confirming-decline",
              safetyExported: false,
              safetyDeclined: true,
              declineConfirmed: false,
              generation: 4,
              knownDeviceCount: 2,
              acknowledgedDeviceCount: 1,
              forcedDeviceCount: 0,
              cancelable: true,
              revoking: false,
            },
            onConfirmDecline: result.onConfirmDecline,
          }),
        ),
      );
      const view = within(document.body);
      assert(view.getByText(/No recovery copy will be created/));
      assert(view.getByRole("button", {
        name: "Delete permanently",
      }));
      assert(
        !view.queryByRole("button", { name: "Export complete safety copy" }),
      );
      fireEvent.click(view.getByRole("button", {
        name: "Delete permanently",
      }));
      assert(result.events.join(",") === "confirm-decline");
    });
  });
});

test("destructive-flow component explains inaccessible devices and exposes per-device acknowledgement state", async () => {
  await withComponentHarness(async ({ window, render, fireEvent }) => {
    await withAriaGlobals(window, () => {
      const result = callbacks();
      render(
        createElement(
          DataPrivacyScreen,
          props({
            deleteEverywhere: {
              phase: "awaiting-devices",
              safetyExported: true,
              safetyDeclined: false,
              declineConfirmed: false,
              generation: 4,
              knownDeviceCount: 2,
              acknowledgedDeviceCount: 1,
              forcedDeviceCount: 0,
              cancelable: true,
              revoking: false,
            },
            devices: [
              {
                stableKey: "current",
                label: "Current browser",
                lastSeenAt: "This device",
                current: true,
                acknowledged: true,
              },
              {
                stableKey: "lost",
                label: "Lost laptop",
                lastSeenAt: "Last seen yesterday",
                current: false,
                acknowledged: false,
              },
            ],
            onForceFinalize: result.onForceFinalize,
          }),
        ),
      );
      const view = within(document.body);
      assert(
        view.getByText(
          /Offline devices will be erased next time they reconnect/,
        ),
      );
      assert(view.getByText("Current browser"));
      assert(view.getByText("Lost laptop"));
      const acknowledgements = view.getByRole("list", {
        name: "Delete Everywhere device acknowledgements",
      });
      assert(within(acknowledgements).getByText("Acknowledged"));
      assert(within(acknowledgements).getByText("Waiting"));
      fireEvent.click(view.getByRole("button", {
        name: "Finish without waiting for offline devices",
      }));
      assert(result.events.join(",") === "force");
    });
  });
});

test("destructive-flow forced finalization exposes a pause action", async () => {
  await withComponentHarness(async ({ window, render, fireEvent }) => {
    await withAriaGlobals(window, () => {
      const result = callbacks();
      render(
        createElement(
          DataPrivacyScreen,
          props({
            deleteEverywhere: {
              phase: "forced-finalization",
              safetyExported: true,
              safetyDeclined: false,
              declineConfirmed: false,
              generation: 4,
              knownDeviceCount: 2,
              acknowledgedDeviceCount: 1,
              forcedDeviceCount: 1,
              cancelable: true,
              revoking: false,
            },
            onConfirmDeleteEverywhere: result.onConfirmDeleteEverywhere,
            onCancelDeleteEverywhere: result.onCancelDeleteEverywhere,
          }),
        ),
      );
      const view = within(document.body);
      fireEvent.click(view.getByRole("button", {
        name: "Revoke access and finish",
      }));
      fireEvent.click(view.getByRole("button", { name: "Cancel" }));
      assert(
        result.events.join(",") === "confirm-everywhere,cancel-everywhere",
        "forced finalization must expose its pause callback",
      );
    });
  });
});

test("destructive-flow component exposes finalization failure and retry", async () => {
  await withComponentHarness(async ({ window, render, fireEvent }) => {
    await withAriaGlobals(window, () => {
      const result = callbacks();
      render(
        createElement(
          DataPrivacyScreen,
          props({
            deleteEverywhere: {
              phase: "completed",
              safetyExported: true,
              safetyDeclined: false,
              declineConfirmed: false,
              generation: 4,
              knownDeviceCount: 2,
              acknowledgedDeviceCount: 2,
              forcedDeviceCount: 0,
              error: "Do not reconnect this account until it is revoked.",
              cancelable: false,
              revoking: false,
            },
            onRetryFinalization: result.onRetryFinalization,
          }),
        ),
      );
      const view = within(document.body);
      assert(view.getByText(/Do not reconnect this account/));
      fireEvent.click(view.getByRole("button", {
        name: "Retry authorization cleanup",
      }));
      assert(result.events.join(",") === "retry-finalization");
      assert(
        !view.queryByText("Dataset retirement completed"),
        "a revocation failure must not render a positive completion notice",
      );
    });
  });
});
