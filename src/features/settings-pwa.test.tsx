import { test } from "vitest";
import { within } from "@testing-library/dom";
import { createElement } from "react";
import {
  PwaUpdateNotice,
  usePwaController,
} from "./settings-pwa/pwa-runtime.tsx";
import { AboutScreen, PreferencesScreen, PwaRuntime } from "./settings-pwa.tsx";
import {
  createFakeLocalPort,
  createFakeUpdateInstallPort,
} from "../test-support/fakes/ports.ts";
import {
  withAriaGlobals,
  withComponentHarness,
} from "../test-support/component-harness.tsx";

test("settings: preference screen shows a live day-boundary example", async () => {
  await withComponentHarness(async ({ window, render, fireEvent, waitFor }) => {
    await withAriaGlobals(window, async () => {
      const local = createFakeLocalPort();
      let savedBoundary = "";
      render(
        createElement(PreferencesScreen, {
          local,
          onClose: () => undefined,
          onSaved: (boundary) => savedBoundary = boundary,
        }),
      );
      const view = within(document.body);
      await waitFor(() => {
        const input = view.getByLabelText(/^Expense-day boundary/);
        if ((input as HTMLInputElement).value !== "03:00") {
          throw new Error("default boundary has not loaded");
        }
      });
      assert(view.getByRole("heading", { name: "Preferences" }));
      assert(view.getByText(/Suggested date:/));
      const input = view.getByLabelText(/^Expense-day boundary/);
      fireEvent.change(input, { target: { value: "04:30" } });
      fireEvent.click(view.getByRole("button", { name: "Save preferences" }));
      await waitFor(() => {
        if (savedBoundary !== "04:30") throw new Error("boundary not saved");
      });
      assert(local.operations.includes("put:records:settings-portable"));
    });
  });
});

test("settings: preferences discard restores the saved boundary", async () => {
  await withComponentHarness(async ({ window, render, fireEvent, waitFor }) => {
    await withAriaGlobals(window, async () => {
      const local = createFakeLocalPort();
      let discardCount = 0;
      let dirty = false;
      const renderPreferences = (discardRequest: number) =>
        createElement(PreferencesScreen, {
          local,
          onClose: () => undefined,
          onDirtyChange: (value) => dirty = value,
          discardRequest,
          onDiscarded: () => discardCount++,
        });
      const mounted = render(renderPreferences(0));
      const view = within(document.body);
      await waitFor(() => {
        if (
          (view.getByLabelText(/^Expense-day boundary/) as HTMLInputElement)
            .value !== "03:00"
        ) {
          throw new Error("default boundary has not loaded");
        }
      });
      const input = view.getByLabelText(/^Expense-day boundary/);
      fireEvent.change(input, { target: { value: "04:30" } });
      await waitFor(() =>
        assert(dirty, "changing the boundary should be dirty")
      );

      mounted.rerender(renderPreferences(1));
      await waitFor(() => {
        assert(discardCount === 1, "discard should notify the host once");
        assert(!dirty, "discard should clear the shared dirty state");
        assert(
          (view.getByLabelText(/^Expense-day boundary/) as HTMLInputElement)
            .value === "03:00",
          "discard should restore the saved boundary",
        );
      });
      assert(
        !local.operations.some((operation) => operation.startsWith("put:")),
        "discard should not persist the unsaved boundary",
      );
      mounted.unmount();
    });
  });
});

test("settings: preferences discard completes immediately when already clean", async () => {
  await withComponentHarness(async ({ window, render, waitFor }) => {
    await withAriaGlobals(window, async () => {
      const local = createFakeLocalPort();
      let discardCount = 0;
      const renderPreferences = (discardRequest: number) =>
        createElement(PreferencesScreen, {
          local,
          onClose: () => undefined,
          discardRequest,
          onDiscarded: () => discardCount++,
        });
      const mounted = render(renderPreferences(0));
      const view = within(document.body);
      await waitFor(() => {
        if (
          (view.getByLabelText(/^Expense-day boundary/) as HTMLInputElement)
            .value !== "03:00"
        ) {
          throw new Error("default boundary has not loaded");
        }
      });

      mounted.rerender(renderPreferences(1));
      await waitFor(() => {
        assert(
          discardCount === 1,
          "discard should complete immediately when preferences are already clean",
        );
      });
      mounted.unmount();
    });
  });
});

test("settings: preferences retry preserves a failed save draft", async () => {
  await withComponentHarness(async ({ window, render, fireEvent, waitFor }) => {
    await withAriaGlobals(window, async () => {
      const local = createFakeLocalPort();
      render(
        createElement(PreferencesScreen, {
          local,
          onClose: () => undefined,
          onSaved: () => undefined,
        }),
      );
      const view = within(document.body);
      await waitFor(() => {
        assert(
          (view.getByLabelText(/^Expense-day boundary/) as HTMLInputElement)
            .value === "03:00",
        );
      });
      const input = view.getByLabelText(/^Expense-day boundary/);
      fireEvent.change(input, { target: { value: "04:30" } });
      local.failNext("unavailable");
      fireEvent.click(view.getByRole("button", { name: "Save preferences" }));
      await waitFor(() => assert(view.getByRole("button", { name: "Retry" })));
      assert(
        (view.getByLabelText(/^Expense-day boundary/) as HTMLInputElement)
          .value === "04:30",
        "a failed save must keep the edited boundary visible",
      );
      fireEvent.click(view.getByRole("button", { name: "Retry" }));
      await waitFor(() =>
        assert(!view.queryByRole("button", { name: "Retry" }))
      );
    });
  });
});

test(
  "settings: failed preference saves remain dirty and support discard",
  async () => {
    await withComponentHarness(
      async ({ window, render, fireEvent, waitFor }) => {
        await withAriaGlobals(window, async () => {
          const local = createFakeLocalPort();
          let dirty = false;
          let discarded = 0;
          const renderPreferences = (discardRequest: number) =>
            createElement(PreferencesScreen, {
              local,
              onClose: () => undefined,
              onDirtyChange: (value) => dirty = value,
              discardRequest,
              onDiscarded: () => discarded++,
            });
          const mounted = render(renderPreferences(0));
          const view = within(document.body);
          await waitFor(() => {
            assert(
              (view.getByLabelText(/^Expense-day boundary/) as HTMLInputElement)
                .value === "03:00",
            );
          });
          fireEvent.change(view.getByLabelText(/^Expense-day boundary/), {
            target: { value: "04:30" },
          });
          local.failNext("unavailable");
          fireEvent.click(
            view.getByRole("button", { name: "Save preferences" }),
          );
          await waitFor(() => {
            assert(view.getByRole("button", { name: "Retry" }));
            assert(dirty, "a failed save must retain dirty protection");
            assert(
              !(view.getByRole("button", {
                name: "Save preferences",
              }) as HTMLButtonElement).disabled,
              "a failed save must leave the draft saveable",
            );
          });
          mounted.rerender(renderPreferences(1));
          await waitFor(() => {
            assert(
              discarded === 1,
              "discard should complete after save failure",
            );
            assert(!dirty, "discard should clear failed-save dirty state");
            assert(
              (view.getByLabelText(/^Expense-day boundary/) as HTMLInputElement)
                .value === "03:00",
            );
          });
          mounted.unmount();
        });
      },
    );
  },
);

test("settings: preferences reset CTA restores and saves 03:00", async () => {
  await withComponentHarness(async ({ window, render, fireEvent, waitFor }) => {
    await withAriaGlobals(window, async () => {
      const local = createFakeLocalPort();
      let savedBoundary = "";
      render(
        createElement(PreferencesScreen, {
          local,
          onClose: () => undefined,
          onSaved: (boundary) => savedBoundary = boundary,
        }),
      );
      const view = within(document.body);
      await waitFor(() => {
        if (
          (view.getByLabelText(/^Expense-day boundary/) as HTMLInputElement)
            .value !== "03:00"
        ) throw new Error("default boundary has not loaded");
      });
      fireEvent.change(view.getByLabelText(/^Expense-day boundary/), {
        target: { value: "04:30" },
      });
      await waitFor(() => {
        assert(view.getByRole("button", { name: "Reset to default (03:00)" }));
      });
      fireEvent.click(
        view.getByRole("button", { name: "Reset to default (03:00)" }),
      );
      await waitFor(() => {
        assert(savedBoundary === "03:00", "default boundary was not saved");
        assert(
          (view.getByLabelText(/^Expense-day boundary/) as HTMLInputElement)
            .value === "03:00",
          "reset should restore the default boundary",
        );
      });
    });
  });
});

test("settings: About exposes build metadata and license links", async () => {
  await withComponentHarness(({ render }) => {
    render(
      createElement(AboutScreen, {
        onClose: () => undefined,
        onPrivacy: () => undefined,
      }),
    );
    const view = within(document.body);
    assert(view.getByText("0.1.0"));
    assert(view.getByText("development"));
    assert(view.getByText("Dibwyl"));
    assert(
      !viewText().includes("App installation is not offered by this browser"),
      "About should not describe an unavailable install prompt as browser incompatibility",
    );
    assert(view.getByRole("link", { name: "View source on GitHub" }));
    const license = view.getByRole("link", {
      name: "Application license (MIT)",
    });
    assert(
      license.getAttribute("href") ===
        "https://github.com/arthow4n/did-it-become-what-you-like/blob/master/LICENSE",
      "About must link directly to the repository license",
    );
    const notices = view.getByRole("link", {
      name: "Third-party licenses and notices",
    });
    assert(
      notices.getAttribute("href") ===
        "https://github.com/arthow4n/did-it-become-what-you-like/blob/master/THIRD_PARTY_NOTICES.md",
      "About must retain the third-party notices link",
    );
  });
});

test("settings: install offer defers startup checks and supports later", async () => {
  await withComponentHarness(async ({ window, render, fireEvent, waitFor }) => {
    await withAriaGlobals(window, async () => {
      const basePort = createFakeUpdateInstallPort();
      basePort.setInstallAvailable(true);
      basePort.setUpdate();
      let checks = 0;
      const port = {
        ...basePort,
        check: async (options?: Parameters<typeof basePort.check>[0]) => {
          checks++;
          return await basePort.check(options);
        },
      };
      render(
        createElement(
          PwaRuntime,
          {
            usefulActionVersion: 1,
            dirty: false,
            port,
            children: createElement("div", null, "content"),
          },
        ),
      );
      const view = within(document.body);
      await waitFor(() => assert(view.getByRole("button", { name: "Later" })));
      fireEvent.click(view.getByRole("button", { name: "Later" }));
      await waitFor(() => {
        if (view.queryByRole("button", { name: "Later" })) {
          throw new Error("later should hide the install offer");
        }
      });
      assert(checks === 0, "the install offer should defer automatic checks");
      window.dispatchEvent(new window.Event("focus"));
      await waitFor(() => assert(checks === 1));
    });
  });
});

for (
  const { mode, expectedText, description } of [
    {
      mode: "installing" as const,
      expectedText: "Installing update…",
      description: "labels service-worker installation as an update",
    },
    {
      mode: "unsupported" as const,
      expectedText: "Updates are unavailable in this browser",
      description: "unsupported browser explains the update limitation",
    },
  ]
) {
  test(`settings: ${description}`, async () => {
    await withComponentHarness(async ({ window, render, waitFor }) => {
      await withAriaGlobals(window, async () => {
        render(
          createElement(
            PwaRuntime,
            {
              usefulActionVersion: 0,
              dirty: false,
              port: createFakeUpdateInstallPort(mode),
              children: createElement(AboutScreen, {
                onClose: () => undefined,
                onPrivacy: () => undefined,
              }),
            },
          ),
        );
        await waitFor(() => assert(viewText().includes(expectedText)));
      });
    });
  });
}

test("settings: labels native app installation separately", async () => {
  await withComponentHarness(async ({ window, render, fireEvent, waitFor }) => {
    await withAriaGlobals(window, async () => {
      const port = createFakeUpdateInstallPort();
      port.setInstallAvailable(true);
      let finishInstall: (() => void) | undefined;
      const pendingPort = {
        ...port,
        install: () =>
          new Promise<void>((resolve) => {
            finishInstall = resolve;
          }),
      };
      render(
        createElement(
          PwaRuntime,
          {
            usefulActionVersion: 1,
            dirty: false,
            port: pendingPort,
            children: createElement(AboutScreen, {
              onClose: () => undefined,
              onPrivacy: () => undefined,
            }),
          },
        ),
      );
      const view = within(document.body);
      await waitFor(() => assert(view.getByRole("button", { name: "Later" })));
      fireEvent.click(view.getAllByRole("button", { name: "Install app" })[0]);
      await waitFor(() => assert(viewText().includes("Installing app…")));
      assert(!viewText().includes("Installing update…"));
      finishInstall?.();
      await waitFor(() => assert(!viewText().includes("Installing app…")));
    });
  });
});

test("settings: update protects dirty input and exposes offline status", async () => {
  await withComponentHarness(async ({ window, render, fireEvent, waitFor }) => {
    await withAriaGlobals(window, async () => {
      const port = createFakeUpdateInstallPort();
      port.setUpdate();
      render(
        createElement(
          PwaRuntime,
          {
            usefulActionVersion: 0,
            dirty: true,
            port,
            children: createElement(AboutScreen, {
              onClose: () => undefined,
              onPrivacy: () => undefined,
            }),
          },
        ),
      );
      const view = within(document.body);
      await waitFor(() =>
        assert(
          view.getAllByRole("button", { name: "Update now" }).length,
        )
      );
      assert(
        view.getByText("Save or discard unsaved changes before reloading."),
      );
      const reload = view.getAllByRole("button", { name: "Update now" })[0];
      assert((reload as HTMLButtonElement).disabled);
      fireEvent.click(reload);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      assert(port.reloadCount === 0, "dirty input must not start a reload");
    });
  });
});

test("settings: checks for updates when the app becomes active", async () => {
  await withComponentHarness(async ({ window, render, waitFor }) => {
    await withAriaGlobals(window, async () => {
      const basePort = createFakeUpdateInstallPort();
      let checks = 0;
      const port = {
        ...basePort,
        check: async (options?: Parameters<typeof basePort.check>[0]) => {
          checks++;
          return await basePort.check(options);
        },
      };
      render(
        createElement(
          PwaRuntime,
          {
            usefulActionVersion: 0,
            dirty: false,
            port,
            children: createElement("div", null, "content"),
          },
        ),
      );
      await waitFor(() => assert(checks === 1));
      window.dispatchEvent(new window.Event("focus"));
      await waitFor(() => assert(checks === 2));
    });
  });
});

test("settings: the overview can defer an update without losing the About action", async () => {
  await withComponentHarness(async ({ window, render, fireEvent, waitFor }) => {
    await withAriaGlobals(window, async () => {
      const port = createFakeUpdateInstallPort();
      port.setUpdate();
      const mounted = render(createElement(PwaRuntime, {
        usefulActionVersion: 0,
        dirty: false,
        port,
        children: createElement(
          "div",
          null,
          createElement(PwaUpdateNotice),
          createElement(AboutScreen, {
            onClose: () => undefined,
            onPrivacy: () => undefined,
          }),
        ),
      }));
      const view = within(document.body);
      await waitFor(() => assert(view.getByRole("button", { name: "Later" })));
      const banner = document.querySelector(".settings-pwa-update");
      assert(banner !== null);
      assert(within(banner as HTMLElement).getByText("Update available"));
      fireEvent.click(view.getByRole("button", { name: "Later" }));
      assert(document.querySelector(".settings-pwa-update") === null);
      assert(port.reloadCount === 0);
      fireEvent.click(view.getByRole("button", { name: "Update now" }));
      await waitFor(() => assert(port.reloadCount === 1));
      mounted.unmount();
    });
  });
});

test("settings: update progress and failure stay visible on the overview", async () => {
  await withComponentHarness(async ({ window, render, fireEvent, waitFor }) => {
    await withAriaGlobals(window, async () => {
      const fixture = createFakeUpdateInstallPort();
      fixture.setUpdate();
      let rejectReload: (error: Error) => void = () => undefined;
      const port = {
        ...fixture,
        reload: () =>
          new Promise<void>((_, reject) => {
            rejectReload = reject;
          }),
      };
      const mounted = render(createElement(PwaRuntime, {
        usefulActionVersion: 0,
        dirty: false,
        port,
        children: createElement(PwaUpdateNotice),
      }));
      const view = within(document.body);
      await waitFor(() =>
        assert(view.getByRole("button", { name: "Update now" }))
      );
      fireEvent.click(view.getByRole("button", { name: "Update now" }));
      await waitFor(() => assert(view.getByText("Applying update…")));
      rejectReload(new Error("Fixture reload failed"));
      await waitFor(() => assert(view.getByText("Update couldn’t be applied")));
      fireEvent.click(view.getByRole("button", { name: "Check again" }));
      await waitFor(() =>
        assert(view.getByRole("button", { name: "Update now" }))
      );
      mounted.unmount();
    });
  });
});

test("settings: the overview does not show the update offer while dirty or suppressed", async () => {
  await withComponentHarness(async ({ window, render, waitFor }) => {
    await withAriaGlobals(window, async () => {
      for (
        const flags of [{ dirty: true }, { dirty: false, suppressed: true }]
      ) {
        const port = createFakeUpdateInstallPort();
        port.setUpdate();
        function CurrentStatus() {
          return createElement("p", null, usePwaController().status);
        }
        const mounted = render(createElement(PwaRuntime, {
          usefulActionVersion: 0,
          ...flags,
          port,
          children: createElement(
            "div",
            null,
            createElement(PwaUpdateNotice),
            createElement(CurrentStatus),
          ),
        }));
        const view = within(document.body);
        await waitFor(() => assert(view.getByText("update-ready")));
        assert(document.querySelector(".settings-pwa-update") === null);
        assert(port.reloadCount === 0);
        mounted.unmount();
      }
    });
  });
});

test("settings: offline update status explains reconnecting", async () => {
  await withComponentHarness(async ({ window, render, waitFor }) => {
    await withAriaGlobals(window, async () => {
      Object.defineProperty(window.navigator, "onLine", {
        configurable: true,
        value: false,
      });
      render(
        createElement(
          PwaRuntime,
          {
            usefulActionVersion: 0,
            dirty: false,
            port: createFakeUpdateInstallPort(),
            children: createElement(AboutScreen, {
              onClose: () => undefined,
              onPrivacy: () => undefined,
            }),
          },
        ),
      );
      window.dispatchEvent(new window.Event("offline"));
      await waitFor(() =>
        assert(viewText().includes("Update check unavailable offline"))
      );
    });
  });
});

function viewText(): string {
  return document.body.textContent ?? "";
}

function assert(
  condition: unknown,
  message = "Expected condition",
): asserts condition {
  if (!condition) throw new Error(message);
}

test("settings: PWA subscriptions survive actor updates and clean up once", async () => {
  await withComponentHarness(async ({ render, waitFor, window }) => {
    const fake = createFakeUpdateInstallPort();
    let updateSubscriptions = 0;
    let installSubscriptions = 0;
    let cleanups = 0;
    const port = {
      ...fake,
      subscribe: (listener: Parameters<typeof fake.subscribe>[0]) => {
        updateSubscriptions++;
        const unsubscribe = fake.subscribe(listener);
        return () => {
          cleanups++;
          unsubscribe();
        };
      },
      subscribeInstall: (
        listener: Parameters<typeof fake.subscribeInstall>[0],
      ) => {
        installSubscriptions++;
        const unsubscribe = fake.subscribeInstall(listener);
        return () => {
          cleanups++;
          unsubscribe();
        };
      },
    };
    const mounted = render(
      createElement(PwaRuntime, {
        port,
        usefulActionVersion: 0,
        dirty: false,
        children: createElement(AboutScreen, {
          onClose: () => undefined,
          onPrivacy: () => undefined,
        }),
      }),
    );
    await waitFor(() => assert(viewText().includes("Up to date")));
    const baseline = [updateSubscriptions, installSubscriptions, cleanups];
    fake.setUpdate();
    await waitFor(() => assert(viewText().includes("Update available")));
    window.dispatchEvent(new window.Event("offline"));
    await waitFor(() =>
      assert(viewText().includes("Update check unavailable offline"))
    );
    assert(
      updateSubscriptions === baseline[0] &&
        installSubscriptions === baseline[1] && cleanups === baseline[2],
      "Actor transitions reattached PWA listeners",
    );
    mounted.unmount();
    assert(cleanups === baseline[2] + 2, "PWA listeners were not cleaned up");
  });
});

test("settings: PWA notice visibility does not broadcast unchanged controller state", async () => {
  await withComponentHarness(async ({ render, waitFor }) => {
    const port = createFakeUpdateInstallPort();
    let renders = 0;
    function Consumer() {
      renders++;
      return createElement("p", null, usePwaController().status);
    }
    const child = createElement(Consumer);
    const mounted = render(
      createElement(PwaRuntime, {
        port,
        usefulActionVersion: 0,
        dirty: false,
        suppressed: false,
        children: child,
      }),
    );
    await waitFor(() => assert(mounted.getByText("current")));
    const baseline = renders;
    mounted.rerender(
      createElement(PwaRuntime, {
        port,
        usefulActionVersion: 0,
        dirty: false,
        suppressed: true,
        children: child,
      }),
    );
    assert(
      renders === baseline,
      "Notice visibility broadcast unchanged PWA state",
    );
    port.setUpdate();
    await waitFor(() => assert(mounted.getByText("update-ready")));
    assert(renders > baseline, "PWA controller hid a status update");
    mounted.unmount();
  });
});
