import { test } from "vitest";
import { IDBKeyRange, indexedDB } from "fake-indexeddb";
import { shallowEqual, useSelector } from "@xstate/react";
import { createActor } from "xstate";
import { createLocalShellMachine } from "../actors/local-shell.ts";
import { selectLocalShellView } from "./local-ui/shell-view.ts";
import { within } from "@testing-library/dom";
import { createElement, useState } from "react";
import {
  CategoryManager,
  DirtyExitGuard,
  ExpensesScreen,
  firstUseRedirectPath,
  FirstUseScreen,
  LoadingScreen,
  type LocalUiPath,
  LocalUiRuntime,
  ManualExpenseRecoveryScreen,
  ManualExpenseScreen,
  OrganizeScreen,
  ProjectManager,
  SavedExpenseCompletionScreen,
  scrollToTopOnNavigationChange,
  selectedNavigationForPath,
  SettingsScreen,
} from "./local-ui.tsx";
import {
  deleteLocalRepositoryDatabase,
  openLocalRepository,
} from "../adapters/local/index.ts";
import { createProjectCategoryService } from "../domain/organization.ts";
import type {
  CategoryOrganizationCommand,
  ProjectCategoryService,
  ProjectCategoryState,
} from "../domain/organization.ts";
import { OrganizationError } from "../domain/organization.ts";
import type { Expense } from "../domain/index.ts";
import { createFakeLocalPort } from "../test-support/fakes/ports.ts";
import {
  ImportExportScreen,
  type ImportViewModel,
} from "./conflict-import-ui/index.ts";
import {
  withAriaGlobals as withAriaDomGlobals,
  withComponentHarness,
} from "../test-support/component-harness.tsx";
import {
  type SyncStatusContextValue,
  SyncStatusProvider,
} from "./sync-ui/index.ts";
import { DefaultNavigation } from "../design-system/index.ts";

function assert(
  condition: unknown,
  message = "Expected condition",
): asserts condition {
  if (!condition) throw new Error(message);
}

function assertEquals<T>(actual: T, expected: T): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

function createTestService(
  initialState: ProjectCategoryState,
  getState: () => Promise<ProjectCategoryState> = () =>
    Promise.resolve(initialState),
): {
  service: ProjectCategoryService;
  commits: () => number;
  categoryCommands: CategoryOrganizationCommand[];
} {
  let commitCount = 0;
  const categoryCommands: CategoryOrganizationCommand[] = [];
  const output = () => ({
    projects: initialState.projects,
    categories: initialState.categories,
    selectedProjectId: initialState.selectedProjectId,
    state: initialState,
  });
  return {
    service: {
      getState,
      commitProject: () => {
        commitCount += 1;
        return Promise.resolve(output());
      },
      setProjectDefaultCurrency: () => {
        commitCount += 1;
        return Promise.resolve(output());
      },
      commitCategory: (command) => {
        commitCount += 1;
        categoryCommands.push(command);
        return Promise.resolve(output());
      },
      resolveCategoryReference: (categoryId) => Promise.resolve(categoryId),
    },
    commits: () => commitCount,
    categoryCommands,
  };
}

function FirstUseRestoreHarness() {
  const [path, setPath] = useState("/first-use");
  return path === "/settings/import-export"
    ? createElement(ImportExportScreen, {
      exportModel: { phase: "idle", shareAvailability: "unavailable" },
      importModel: {
        phase: "choosing",
        connectivity: "online",
        drive: "not-configured",
        preview: null,
        mode: null,
        safetyExport: "not-started",
        replacementConfirmation: "unconfirmed",
        conflictCount: 0,
      } satisfies ImportViewModel,
      onBack: () => setPath("/first-use"),
      onExport: () => undefined,
      onRetryExport: () => undefined,
      onCancelExport: () => undefined,
      onFileSelected: () => undefined,
      onModeChange: () => undefined,
      onSafetyExport: () => undefined,
      onSafetyExportRetry: () => undefined,
      onReplacementConfirmationChange: () => undefined,
      onCommit: () => undefined,
      onRetryImport: () => undefined,
      onReviewConflicts: () => undefined,
      onCancelImport: () => undefined,
    })
    : createElement(FirstUseScreen, {
      onCreateProject: () => undefined,
      onRestoreBackup: () => setPath("/settings/import-export"),
      onConnectDrive: () => undefined,
    });
}

function DirtyNavigationHarness({ workflow }: { workflow: string }) {
  const [route, setRoute] = useState(`${workflow} workflow`);
  const [guardOpen, setGuardOpen] = useState(false);
  return createElement(
    "div",
    null,
    createElement(
      "button",
      { onClick: () => setGuardOpen(true) },
      `Leave ${workflow} workflow`,
    ),
    createElement("p", null, route),
    createElement(DirtyExitGuard, {
      isOpen: guardOpen,
      onKeepEditing: () => setGuardOpen(false),
      onDiscard: () => {
        setRoute("settings");
        setGuardOpen(false);
      },
    }),
  );
}

const project = {
  schemaVersion: 1 as const,
  type: "project" as const,
  id: "project-local-ui",
  name: "Sweden project",
  defaultCurrency: "SEK" as const,
  archived: false,
};

const category = {
  schemaVersion: 1 as const,
  type: "category" as const,
  id: "category-uncategorized" as const,
  name: "Uncategorized",
  sortOrder: 0,
  archived: false,
  system: true,
};

const state: ProjectCategoryState = {
  projects: [project],
  categories: [category],
  expenses: [],
  receipts: [],
  receiptPurchaseLines: [],
  receiptAdjustments: [],
  tombstones: [],
  projectOrder: [project.id],
  selectedProjectId: project.id,
  firstProjectId: project.id,
  defaultProjectId: project.id,
};

const otherProject = {
  ...project,
  id: "project-other",
  name: "Other project",
};

const thirdProject = {
  ...project,
  id: "project-third",
  name: "Third project",
};

const archivedProject = {
  ...project,
  id: "project-archived",
  name: "Archived project",
  archived: true,
};

const organizedState: ProjectCategoryState = {
  ...state,
  projects: [project, otherProject, thirdProject, archivedProject],
  projectOrder: [project.id, otherProject.id, thirdProject.id],
};

const populatedOrganizedState: ProjectCategoryState = {
  ...organizedState,
  expenses: [{
    schemaVersion: 1,
    type: "expense",
    id: "expense-project-delete",
    projectId: otherProject.id,
    categoryId: category.id,
    date: "2026-08-24",
    amount: "-12",
    currency: "SEK",
    description: "Trip expense",
    source: "manual",
  }],
};

const customCategory = {
  schemaVersion: 1 as const,
  type: "category" as const,
  id: "category-food",
  name: "Food",
  sortOrder: 1,
  archived: false,
  system: false,
};

const categoryState: ProjectCategoryState = {
  ...state,
  categories: [category, customCategory],
};

test("local UI first-use screen exposes the three approved entry paths", async () => {
  await withComponentHarness(async ({ window, render, fireEvent }) => {
    await withAriaDomGlobals(window, () => {
      render(createElement(FirstUseRestoreHarness));
      const view = within(document.body);
      assert(view.getByRole("heading", { name: "Start tracking expenses" }));
      assert(view.getByRole("button", { name: /Create first project/ }));
      assert(view.getByRole("button", { name: /Restore JSON backup/ }));
      assert(view.getByRole("button", { name: /Connect Google Drive/ }));
      fireEvent.click(
        view.getByRole("button", { name: /Restore JSON backup/ }),
      );
      assert(view.getByRole("heading", { name: "Import & export" }));
      assert(view.getByLabelText("Choose JSON backup"));
    });
  });
});

test("local UI first-use route redirects once a project exists", () => {
  assertEquals(firstUseRedirectPath("/first-use", 0), undefined);
  assertEquals(firstUseRedirectPath("/first-use", 1), "/expenses");
  assertEquals(firstUseRedirectPath("/expenses", 1), undefined);
});

for (const workflow of ["manual", "receipt"] as const) {
  test(
    `local UI ${workflow} dirty navigation offers keep or discard`,
    async () => {
      await withComponentHarness(
        async ({ window, render, fireEvent, waitFor }) => {
          await withAriaDomGlobals(window, async () => {
            const mounted = render(
              createElement(DirtyNavigationHarness, { workflow }),
            );
            const view = within(document.body);
            fireEvent.click(
              view.getByRole("button", {
                name: `Leave ${workflow} workflow`,
              }),
            );
            assert(view.getByRole("dialog", { name: "Unsaved changes" }));
            fireEvent.click(view.getByRole("button", { name: "Keep editing" }));
            assert(view.getByText(`${workflow} workflow`));
            fireEvent.click(
              view.getByRole("button", {
                name: `Leave ${workflow} workflow`,
              }),
            );
            fireEvent.click(
              view.getByRole("button", { name: "Discard changes" }),
            );
            await waitFor(() => assert(view.getByText("settings")));
            assert(!view.queryByText(`${workflow} workflow`));
            mounted.unmount();
          });
        },
      );
    },
  );
}

test("local UI manual deletion reports a deleted completion status", async () => {
  await withComponentHarness(async ({ window, render, fireEvent, waitFor }) => {
    await withAriaDomGlobals(window, async () => {
      const expense: Expense = {
        schemaVersion: 1,
        type: "expense",
        id: "expense-delete-feedback",
        projectId: project.id,
        categoryId: category.id,
        date: "2026-08-30",
        amount: "-8",
        currency: "SEK",
        description: "Expense to remove",
        source: "manual",
      };
      const local = createFakeLocalPort();
      await local.transaction(
        "readwrite",
        (transaction) => transaction.put("records", expense.id, expense),
      );
      const deletionState = { ...state, expenses: [expense] };
      const { service } = createTestService(deletionState);
      let completion: string | undefined;
      render(
        createElement(ManualExpenseScreen, {
          repository: local,
          service,
          state: deletionState,
          request: { expense },
          onSaved: () => undefined,
          onDirtyChange: () => undefined,
          onClosed: (status) => completion = status,
        }),
      );
      const view = within(document.body);
      await waitFor(() =>
        assert(view.getByRole("button", { name: "Delete this expense" }))
      );
      fireEvent.click(
        view.getByRole("button", { name: "Delete this expense" }),
      );
      await waitFor(() =>
        assert(view.getByRole("button", { name: "Delete expense" }))
      );
      local.failNext("quota");
      fireEvent.click(view.getByRole("button", { name: "Delete expense" }));
      await waitFor(() => assert(view.getByText("Expense deletion failed")));
      assert(view.getByRole("button", { name: "Retry deletion" }));
      assert(view.getByRole("button", { name: "Keep expense" }));
      local.clearFailures();
      fireEvent.click(view.getByRole("button", { name: "Retry deletion" }));
      await waitFor(() =>
        assert(completion === "deleted", "Deletion should report its status")
      );
    });
  });
});

test(
  "local UI manual form does not render a draft status banner on input and guards close when modified",
  async () => {
    await withComponentHarness(
      async ({ window, render, fireEvent, waitFor }) => {
        await withAriaDomGlobals(window, async () => {
          const expense: Expense = {
            schemaVersion: 1,
            type: "expense",
            id: "expense-close-discard",
            projectId: project.id,
            categoryId: category.id,
            date: "2026-08-30",
            amount: "-8",
            currency: "SEK",
            description: "Original description",
            source: "manual",
          };
          const local = createFakeLocalPort();
          const editState = { ...state, expenses: [expense] };
          const { service } = createTestService(editState);
          let closed = false;
          let dirty = false;
          render(
            createElement(ManualExpenseScreen, {
              repository: local,
              service,
              state: editState,
              request: { expense },
              onSaved: () => undefined,
              onDirtyChange: (nextDirty) => dirty = nextDirty,
              onClosed: () => closed = true,
            }),
          );
          const view = within(document.body);
          await waitFor(() =>
            assert(view.getByRole("textbox", { name: "Amount" }))
          );
          fireEvent.input(view.getByRole("textbox", { name: "Amount" }), {
            target: { value: "14" },
          });
          assert(dirty, "Modified form should report dirty state");
          assertEquals(
            view.queryByText("Unsaved changes"),
            null,
          );
          assertEquals(
            view.queryByRole("button", { name: "Discard draft" }),
            null,
          );
          fireEvent.click(view.getByRole("button", { name: "Close" }));
          await waitFor(() =>
            assert(view.getByText("Discard unsaved changes?"))
          );
          assert(
            dirty,
            "The form must remain guarded while discard is pending",
          );
          const confirmation = within(view.getByRole("dialog", {
            name: "Discard unsaved changes?",
          }));
          fireEvent.click(
            confirmation.getByRole("button", { name: "Keep editing" }),
          );
          await waitFor(() => assertEquals(view.queryByRole("dialog"), null));
          assertEquals(
            (view.getByRole("textbox", { name: "Amount" }) as HTMLInputElement)
              .value,
            "14",
          );
          fireEvent.click(view.getByRole("button", { name: "Close" }));
          fireEvent.click(
            await view.findByRole("button", { name: "Discard changes" }),
          );
          await waitFor(() => assert(closed));
        });
      },
    );
  },
);

test("local UI manual form completes discard requested while opening", async () => {
  await withComponentHarness(async ({ window, render, waitFor }) => {
    await withAriaDomGlobals(window, async () => {
      const local = createFakeLocalPort();
      let resolveOrganizationState!: (value: ProjectCategoryState) => void;
      const organizationState = new Promise<ProjectCategoryState>((resolve) => {
        resolveOrganizationState = resolve;
      });
      const { service } = createTestService(state, () => organizationState);
      let closed = false;
      const dirtyChanges: boolean[] = [];
      const renderForm = (discardRequest: number) =>
        createElement(ManualExpenseScreen, {
          repository: local,
          service,
          state,
          request: { projectId: project.id },
          onSaved: () => undefined,
          onDirtyChange: (dirty) => dirtyChanges.push(dirty),
          discardRequest,
          onClosed: () => closed = true,
        });
      const mounted = render(renderForm(0));
      const view = within(document.body);
      assert(view.getByRole("heading", { name: "New expense" }));
      assert(
        dirtyChanges.includes(false),
        "Opening an untouched manual form must not count as dirty",
      );

      mounted.rerender(renderForm(1));
      await waitFor(() => assert(closed));
      resolveOrganizationState(state);
      mounted.unmount();
    });
  });
});

test("local UI opens a blank manual form after empty draft hydration", async () => {
  await withComponentHarness(async ({ window, render, waitFor }) => {
    await withAriaDomGlobals(window, async () => {
      const local = createFakeLocalPort();
      const { service } = createTestService(state);
      render(
        createElement(ManualExpenseScreen, {
          repository: local,
          service,
          state,
          request: { projectId: project.id },
          onSaved: () => undefined,
          onClosed: () => undefined,
        }),
      );
      const view = within(document.body);
      await waitFor(() =>
        assert(view.getByRole("textbox", { name: "Amount" }))
      );
    });
  });
});

test("local UI manual form offers manual receipt entry", async () => {
  await withComponentHarness(async ({ window, render, fireEvent, waitFor }) => {
    await withAriaDomGlobals(window, async () => {
      const local = createFakeLocalPort();
      const { service } = createTestService(state);
      let opened = 0;
      render(
        createElement(ManualExpenseScreen, {
          repository: local,
          service,
          state,
          request: { projectId: project.id },
          onSaved: () => undefined,
          onManualReceipt: () => opened++,
          onClosed: () => undefined,
        }),
      );
      const view = within(document.body);
      await waitFor(() =>
        assert(view.getByRole("button", { name: "Enter receipt manually" }))
      );
      fireEvent.click(
        view.getByRole("button", { name: "Enter receipt manually" }),
      );
      assertEquals(opened, 1);
    });
  });
});

test("local UI isolates edit drafts from the new-expense draft key", async () => {
  await withComponentHarness(async ({ window, render, waitFor }) => {
    await withAriaDomGlobals(window, async () => {
      const local = createFakeLocalPort();
      await local.transaction(
        "readwrite",
        (transaction) =>
          transaction.put("workflow-snapshots", "workflow:manual-expense", {
            version: 1,
            kind: "manual-expense-draft",
            revision: 1,
            draft: {
              projectId: project.id,
              categoryId: category.id,
              date: "2026-08-30",
              amount: "4",
              currency: "SEK",
              description: "New expense draft only",
              direction: "spent",
            },
          } as never),
      );
      const expense: Expense = {
        schemaVersion: 1,
        type: "expense",
        id: "expense-isolated-edit-draft",
        projectId: project.id,
        categoryId: category.id,
        date: "2026-08-30",
        amount: "-8",
        currency: "SEK",
        description: "Existing expense description",
        source: "manual",
      };
      const { service } = createTestService({ ...state, expenses: [expense] });
      render(
        createElement(ManualExpenseScreen, {
          repository: local,
          service,
          state: { ...state, expenses: [expense] },
          request: { expense },
          onSaved: () => undefined,
          onClosed: () => undefined,
        }),
      );
      const view = within(document.body);
      await waitFor(() =>
        assert(view.getByRole("textbox", { name: "Description (optional)" }))
      );
      const merchant = view.getByRole("searchbox", { name: "Merchant" });
      const description = view.getByRole("textbox", {
        name: "Description (optional)",
      }) as HTMLTextAreaElement;
      assertEquals(description.value, "Existing expense description");
      assert(
        Boolean(
          merchant.compareDocumentPosition(description) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ),
        "Description input field should follow Merchant input field",
      );
    });
  });
});

test("local UI manual expense edit accepts fluent immediate input without blocking or reverting", async () => {
  await withComponentHarness(async ({ window, render, fireEvent }) => {
    await withAriaDomGlobals(window, () => {
      const local = createFakeLocalPort();
      const expense: Expense = {
        schemaVersion: 1,
        type: "expense",
        id: "expense-fluent-edit",
        projectId: project.id,
        categoryId: category.id,
        date: "2026-08-30",
        amount: "-25",
        currency: "SEK",
        merchant: "Initial Fluent Merchant",
        description: "Initial description",
        source: "manual",
      };
      const { service } = createTestService({ ...state, expenses: [expense] });
      render(
        createElement(ManualExpenseScreen, {
          repository: local,
          service,
          state: { ...state, expenses: [expense] },
          request: { expense },
          onSaved: () => undefined,
          onClosed: () => undefined,
        }),
      );
      const view = within(document.body);
      const merchantInput = view.getByRole("searchbox", {
        name: "Merchant",
      }) as HTMLInputElement;
      assertEquals(merchantInput.value, "Initial Fluent Merchant");

      // Immediate fluent typing without delay
      fireEvent.input(merchantInput, {
        target: { value: "Nordic Corner Store" },
      });
      assertEquals(merchantInput.value, "Nordic Corner Store");

      const descriptionInput = view.getByRole("textbox", {
        name: "Description (optional)",
      }) as HTMLTextAreaElement;
      fireEvent.input(descriptionInput, {
        target: { value: "Updated groceries description" },
      });
      assertEquals(descriptionInput.value, "Updated groceries description");
    });
  });
});

test("local UI manual new expense accepts fluent immediate typing without blocking or dropping input", async () => {
  await withComponentHarness(async ({ window, render, fireEvent }) => {
    await withAriaDomGlobals(window, () => {
      const local = createFakeLocalPort();
      const { service } = createTestService(state);
      render(
        createElement(ManualExpenseScreen, {
          repository: local,
          service,
          state,
          request: { projectId: project.id },
          onSaved: () => undefined,
          onClosed: () => undefined,
        }),
      );
      const view = within(document.body);
      const amountInput = view.getByRole("textbox", {
        name: "Amount",
      }) as HTMLInputElement;
      assertEquals(amountInput.value, "");

      fireEvent.input(amountInput, { target: { value: "49.50" } });
      assertEquals(amountInput.value, "49.50");

      const merchantInput = view.getByRole("searchbox", {
        name: "Merchant",
      }) as HTMLInputElement;
      fireEvent.input(merchantInput, {
        target: { value: "Quick Espresso Bar" },
      });
      assertEquals(merchantInput.value, "Quick Espresso Bar");

      const descInput = view.getByRole("textbox", {
        name: "Description (optional)",
      }) as HTMLTextAreaElement;
      fireEvent.input(descInput, { target: { value: "Morning coffee" } });
      assertEquals(descInput.value, "Morning coffee");
    });
  });
});

test("local UI expenses exposes shared filters, empty state, and add event", async () => {
  await withComponentHarness(({ render, fireEvent }) => {
    let addCount = 0;
    render(
      createElement(ExpensesScreen, {
        state,
        expenseDayBoundary: "03:00",
        offline: true,
        onAdd: () => addCount++,
        onEdit: () => undefined,
        onViewReceipt: () => undefined,
        onProjectChange: () => undefined,
      }),
    );
    const view = within(document.body);
    assert(view.getByRole("heading", { name: "Expenses" }));
    assert(view.getByRole("button", { name: /Filters/ }));
    assert(
      (view.getByRole("button", { name: "Today" }) as HTMLButtonElement)
        .disabled,
      "the stable current-period control should remain present and disabled at today",
    );
    const searchRow = document.querySelector(
      ".local-ui-expenses-filter-bar__search-row",
    );
    assert(searchRow, "Find and Filters should be grouped in search-row");
    assert(
      searchRow.querySelector(".local-ui-expenses-filter-bar__trigger"),
      "Filters button should be inside search-row",
    );
    assert(view.getByText("No expenses in this period"));
    assert(
      view.queryByRole("button", { name: "Add expense" }) === null,
      "Expenses header should not contain an Add expense action button",
    );
    fireEvent.click(view.getByRole("button", { name: "Add an expense" }));
    assert(
      addCount === 1,
      "Add an expense in empty state should dispatch the callback",
    );
  });
});

test("local UI expenses renders offline banner with check connection action", async () => {
  await withComponentHarness(({ render, fireEvent }) => {
    let checkCount = 0;
    render(
      createElement(ExpensesScreen, {
        state,
        expenseDayBoundary: "03:00",
        offline: true,
        onCheckConnection: () => checkCount++,
        onAdd: () => undefined,
        onEdit: () => undefined,
        onViewReceipt: () => undefined,
        onProjectChange: () => undefined,
      }),
    );
    const view = within(document.body);
    assert(view.getByText("Offline"));
    const checkBtn = view.getByRole("button", { name: "Check connection" });
    assert(checkBtn);
    fireEvent.click(checkBtn);
    assert(checkCount === 1);
  });
});

test("local UI expenses keeps project and sync status compact", async () => {
  await withComponentHarness(({ render, fireEvent }) => {
    let reconnected = 0;
    const syncStatus: SyncStatusContextValue = {
      view: {
        mode: "configured",
        accountEmail: "owner@example.com",
        network: "online",
        sync: "authorization-error",
        lastSyncedAt: null,
        pendingChangeCount: 1,
        unresolvedConflictCount: 0,
      },
      onOpenSync: () => undefined,
      onReconnect: () => reconnected++,
      notifyLocalMutation: () => undefined,
    };
    render(
      createElement(
        SyncStatusProvider,
        { value: syncStatus },
        createElement(ExpensesScreen, {
          state,
          expenseDayBoundary: "03:00",
          offline: false,
          onAdd: () => undefined,
          onEdit: () => undefined,
          onViewReceipt: () => undefined,
          onProjectChange: () => undefined,
        }),
      ),
    );
    const view = within(document.body);
    assert(view.getByRole("heading", { name: "Expenses" }));
    assert(view.getByText("Reconnect"));
    assert(document.querySelector(".local-ui-expenses-toolbar"));
    assert(document.querySelector(".ds-page-header") === null);
    assert(document.querySelector(".sync-ui-shell-status") === null);
    fireEvent.click(
      view.getByRole("button", { name: "Reconnect Google Drive" }),
    );
    assert(reconnected === 1);
  });
});

async function seededManualRepository() {
  const repository = createFakeLocalPort();
  await repository.transaction("readwrite", async (tx) => {
    await tx.put("records", project.id, project);
    await tx.put("records", category.id, category);
  });
  return repository;
}

test("local UI manual saves notify when Drive authorization has expired", async () => {
  await withComponentHarness(async ({ window, render, fireEvent, waitFor }) => {
    await withAriaDomGlobals(window, async () => {
      const local = await seededManualRepository();
      const { service } = createTestService(state);
      let notices = 0;
      let closed = 0;
      let saved: Expense | undefined;
      const syncStatus: SyncStatusContextValue = {
        view: {
          mode: "configured",
          accountEmail: "owner@example.com",
          network: "online",
          sync: "authorization-error",
          lastSyncedAt: null,
          pendingChangeCount: 0,
          unresolvedConflictCount: 0,
        },
        onOpenSync: () => undefined,
        onReconnect: () => undefined,
        notifyLocalMutation: () => notices++,
      };
      render(
        createElement(
          SyncStatusProvider,
          { value: syncStatus },
          createElement(ManualExpenseScreen, {
            repository: local,
            service,
            state,
            request: { projectId: project.id },
            onSaved: (expense) => saved = expense,
            onClosed: () => closed++,
          }),
        ),
      );
      const view = within(document.body);
      await waitFor(() =>
        assert(view.getByRole("textbox", { name: "Amount" }))
      );
      fireEvent.input(view.getByRole("textbox", { name: "Amount" }), {
        target: { value: "4" },
      });
      fireEvent.click(view.getByRole("button", { name: "Save expense" }));
      await waitFor(() => assert(saved?.categoryId === category.id));
      assert(notices === 1, "A successful local save should notify once");
      assert(closed === 1, "The form should close immediately upon saving");
    });
  });
});

test("local UI locks manual controls while a save is in flight", async () => {
  await withComponentHarness(async ({ window, render, fireEvent, waitFor }) => {
    await withAriaDomGlobals(window, async () => {
      const local = await seededManualRepository();
      let releaseCommit!: () => void;
      const pendingCommit = new Promise<void>((resolve) => {
        releaseCommit = resolve;
      });
      const repository: typeof local = {
        ...local,
        transaction: async (mode, work, options) => {
          if (mode === "readwrite") await pendingCommit;
          return local.transaction(mode, work, options);
        },
      };
      const { service } = createTestService(state);
      let savedExpense: Expense | undefined;
      let closed = 0;
      render(
        createElement(ManualExpenseScreen, {
          repository,
          service,
          state,
          request: { projectId: project.id },
          onSaved: (expense) => savedExpense = expense,
          onClosed: () => closed++,
        }),
      );
      const view = within(document.body);
      await waitFor(() =>
        assert(view.getByRole("textbox", { name: "Amount" }))
      );
      fireEvent.input(view.getByRole("textbox", { name: "Amount" }), {
        target: { value: "4" },
      });
      fireEvent.click(view.getByRole("button", { name: "Save expense" }));
      await waitFor(() =>
        assert(
          (view.getByRole("button", {
            name: "Save expense",
          }) as HTMLButtonElement).disabled,
        )
      );
      assert(
        (view.getByRole("textbox", { name: "Amount" }) as HTMLInputElement)
          .disabled,
      );
      const closeButton = view.queryByRole("button", { name: "Close" });
      if (closeButton) {
        assert((closeButton as HTMLButtonElement).disabled);
      }
      releaseCommit();
      await waitFor(() => assert(savedExpense !== undefined && closed === 1));
    });
  });
});

test("local UI exposes save failure retry without discarding input", async () => {
  await withComponentHarness(async ({ window, render, fireEvent, waitFor }) => {
    await withAriaDomGlobals(window, async () => {
      const local = await seededManualRepository();
      const { service } = createTestService(state);
      let savedExpense: Expense | undefined;
      let closed = 0;
      render(
        createElement(ManualExpenseScreen, {
          repository: local,
          service,
          state,
          request: { projectId: project.id },
          onSaved: (expense) => savedExpense = expense,
          onClosed: () => closed++,
        }),
      );
      const view = within(document.body);
      await waitFor(() =>
        assert(view.getByRole("textbox", { name: "Amount" }))
      );
      fireEvent.input(view.getByRole("textbox", { name: "Amount" }), {
        target: { value: "4" },
      });
      local.failNext("quota");
      fireEvent.click(view.getByRole("button", { name: "Save expense" }));
      await waitFor(() =>
        assert(view.getByRole("button", { name: "Retry save" }))
      );
      fireEvent.click(view.getByRole("button", { name: "Retry save" }));
      await waitFor(() => assert(savedExpense !== undefined && closed === 1));
    });
  });
});

test("local UI defaults to spending and records money back once when selected", async () => {
  await withComponentHarness(async ({ window, render, fireEvent, waitFor }) => {
    await withAriaDomGlobals(window, async () => {
      const local = await seededManualRepository();
      const { service } = createTestService(state);
      let notices = 0;
      let savedExpense: Expense | undefined;
      const syncStatus: SyncStatusContextValue = {
        view: {
          mode: "configured",
          accountEmail: "owner@example.com",
          network: "online",
          sync: "authorization-error",
          lastSyncedAt: null,
          pendingChangeCount: 0,
          unresolvedConflictCount: 0,
        },
        onOpenSync: () => undefined,
        onReconnect: () => undefined,
        notifyLocalMutation: () => notices++,
      };
      render(
        createElement(
          SyncStatusProvider,
          { value: syncStatus },
          createElement(ManualExpenseScreen, {
            repository: local,
            service,
            state,
            request: { projectId: project.id },
            onSaved: (expense) => savedExpense = expense,
            onClosed: () => undefined,
          }),
        ),
      );
      const view = within(document.body);
      await waitFor(() =>
        assert(view.getByRole("textbox", { name: "Amount" }))
      );
      fireEvent.input(view.getByRole("textbox", { name: "Amount" }), {
        target: { value: "4" },
      });
      assert(view.getByRole("button", { name: "Save + next" }));
      assertEquals(
        view.getAllByRole("button", { name: "Save expense" }).length,
        1,
      );
      const moneyBack = view.getByRole("radio", { name: "Money back" });
      assert(
        (view.getByRole("radio", { name: "Spent" }) as HTMLInputElement)
          .checked,
      );
      assert(!(moneyBack as HTMLInputElement).checked);
      fireEvent.click(moneyBack);
      fireEvent.click(view.getByRole("button", { name: "Save expense" }));
      await waitFor(() => assert(savedExpense !== undefined));
      assertEquals(notices, 1);
      assertEquals(savedExpense?.amount, "4");
    });
  });
});

test("local UI expenses interleaves receipt groups and shows every category", async () => {
  await withComponentHarness(async ({ render, fireEvent, waitFor }) => {
    const categories = [
      category,
      {
        ...customCategory,
        id: "category-travel",
        name: "Travel",
        sortOrder: 2,
      },
      { ...customCategory, id: "category-home", name: "Home", sortOrder: 3 },
      { ...customCategory, id: "category-work", name: "Work", sortOrder: 4 },
    ];
    const receiptId = "receipt-feed";
    const timelineState: ProjectCategoryState = {
      ...state,
      categories,
      expenses: [
        {
          schemaVersion: 1,
          type: "expense",
          id: "expense-feed-before",
          projectId: project.id,
          categoryId: "category-travel",
          date: "2026-08-30",
          time: "19:00",
          amount: "-2",
          currency: "SEK",
          description: "Manual before receipt",
          source: "manual",
        },
        ...[
          ["category-home", "Home expense"],
          ["category-work", "Work expense"],
        ].map(([categoryId, description], index) => ({
          schemaVersion: 1 as const,
          type: "expense" as const,
          id: `expense-feed-${index}`,
          projectId: project.id,
          categoryId,
          date: "2026-08-30",
          time: "18:00",
          amount: "-1",
          currency: "SEK" as const,
          description,
          source: "manual" as const,
        })),
      ],
      receipts: [{
        schemaVersion: 1,
        type: "receipt" as const,
        id: receiptId,
        projectId: project.id,
        date: "2026-08-30",
        time: "20:00",
        merchant: "Receipt after manual",
        currency: "SEK" as const,
        printedTotal: "-3",
      }],
      receiptPurchaseLines: [{
        schemaVersion: 1,
        type: "receipt-purchase-line" as const,
        id: "line-feed",
        receiptId,
        projectId: project.id,
        categoryId: category.id,
        description: "Receipt item",
        lineTotal: "-3",
      }],
      receiptAdjustments: [],
    };
    render(
      createElement(ExpensesScreen, {
        state: timelineState,
        expenseDayBoundary: "03:00",
        offline: false,
        onAdd: () => undefined,
        onEdit: () => undefined,
        onViewReceipt: () => undefined,
        onProjectChange: () => undefined,
      }),
    );
    const view = within(document.body);
    const periodGroup = view.getByRole("radiogroup", { name: "Period" });
    const dayRadio = within(periodGroup).getByRole("radio", { name: "Day" });
    assert(
      (dayRadio as HTMLInputElement).checked,
      "the expenses screen should initially filter to the current day",
    );
    assert(view.getByRole("button", { name: /Choose date/ }));
    const customDate = view.getByLabelText("Custom calendar date");
    fireEvent.change(customDate, { target: { value: "2026-08-30" } });
    await waitFor(() =>
      assert(view.getByRole("button", { name: /Receipt after manual/ }))
    );
    fireEvent.click(view.getByRole("button", { name: "Previous day" }));
    await waitFor(() => assert(view.getByText("August 29, 2026")));
    assert(!view.queryByRole("button", { name: /Receipt after manual/ }));
    fireEvent.click(view.getByRole("button", { name: "Next day" }));
    await waitFor(() =>
      assert(view.getByRole("button", { name: /Receipt after manual/ }))
    );
    const feed = document.querySelector<HTMLElement>(
      "[data-expenses-feed=\"true\"]",
    );
    assert(feed);
    const feedText = feed.textContent ?? "";
    assert(
      view.getByRole("button", { name: /Receipt after manual/ }).getAttribute(
        "aria-expanded",
      ) === "true",
      "receipt groups in the expenses list should be expanded initially",
    );
    assert(
      view.getByText("Receipt item"),
      "expanded receipt groups should show their expense lines immediately",
    );
    assert(
      feedText.indexOf("Receipt after manual") <
        feedText.indexOf("Manual before receipt"),
      "receipt groups and standalone expenses should share chronological order",
    );
    fireEvent.click(view.getByRole("button", { name: "Breakdown" }));
    const categoryTotals = await waitFor(() =>
      view.getByRole("list", { name: "Category totals" })
    );
    assert(
      within(categoryTotals).getAllByRole("button").length === 4,
      "category breakdown should show every category with spending",
    );
    fireEvent.change(customDate, { target: { value: "2025-08-30" } });
    fireEvent.click(within(periodGroup).getByRole("radio", { name: "Month" }));
    await waitFor(() => assert(view.getByText("August 2025")));
    fireEvent.click(within(periodGroup).getByRole("radio", { name: "Year" }));
    await waitFor(() => assert(view.getByText("2025")));
  });
});

test("history totals include the entire date across the page boundary and rank signed categories", async () => {
  await withComponentHarness(async ({ render, fireEvent }) => {
    const expenses: Expense[] = Array.from({ length: 62 }, (_, index) => ({
      ...populatedOrganizedState.expenses[0],
      projectId: project.id,
      id: `expense-history-${index}`,
      date: "2025-11-15",
      amount: index === 61 ? "1.05" : "-0.1",
      categoryId: index === 61 ? category.id : customCategory.id,
      description: "Ticket " + index,
    }));
    const view = render(
      <ExpensesScreen
        state={{ ...categoryState, expenses }}
        expenseDayBoundary="03:00"
        offline={false}
        onProjectChange={() => undefined}
        initialDate="2025-11-15"
      />,
    );
    fireEvent.click(view.getByRole("radio", { name: "All" }));
    const list = within(view.getByRole("list", { name: "Expenses" }));
    assertEquals(list.getAllByRole("listitem").length, 60);
    assert(list.getByText("SEK -5.05"));
    fireEvent.click(view.getByRole("button", { name: "Breakdown" }));
    const categories = within(
      view.getByRole("list", { name: "Category totals" }),
    ).getAllByRole("button");
    assertEquals(categories.length, 2);
    assert(within(categories[0]).getByText("Food"));
    assert(within(categories[1]).getByText("Uncategorized"));
    assert(categories[0].textContent?.includes("SEK -6.10"));
    assert(categories[1].textContent?.includes("SEK +1.05"));
    fireEvent.click(view.getByRole("button", { name: /Show 2 more/ }));
    assertEquals(list.getAllByRole("heading").length, 1);
    assert(list.getByText("SEK -5.05"));
  });
});

test(
  "local UI expenses opens directly to initialDate so newly saved historical receipts are visible",
  async () => {
    await withComponentHarness(async ({ render, waitFor }) => {
      const receiptId = "receipt-past-date";
      const pastReceiptState: ProjectCategoryState = {
        ...state,
        receipts: [{
          schemaVersion: 1,
          type: "receipt" as const,
          id: receiptId,
          projectId: project.id,
          date: "2026-08-15",
          merchant: "Past Date Market",
          currency: "SEK" as const,
          printedTotal: "-25",
        }],
        receiptPurchaseLines: [{
          schemaVersion: 1,
          type: "receipt-purchase-line" as const,
          id: "line-past-date",
          receiptId,
          projectId: project.id,
          categoryId: category.id,
          description: "Past receipt item",
          lineTotal: "-25",
        }],
        receiptAdjustments: [],
      };
      render(
        createElement(ExpensesScreen, {
          state: pastReceiptState,
          expenseDayBoundary: "03:00",
          offline: false,
          initialDate: "2026-08-15",
          onAdd: () => undefined,
          onEdit: () => undefined,
          onViewReceipt: () => undefined,
          onProjectChange: () => undefined,
        }),
      );
      const view = within(document.body);
      await waitFor(() => {
        assert(view.getByText("August 15, 2026"));
        assert(view.getByRole("button", { name: /Past Date Market/ }));
        assert(view.getByText("Past receipt item"));
      });
    });
  },
);

test("local UI shell navigation routes directly to entry and AI review", async () => {
  await withComponentHarness(async ({ window, render, fireEvent }) => {
    await withAriaDomGlobals(window, () => {
      let selectedTab: string = "";
      render(
        createElement(DefaultNavigation, {
          selected: "expenses",
          onSelect: (id: string) => {
            selectedTab = id;
          },
        }),
      );
      const view = within(document.body);
      assert(view.getByRole("button", { name: "Expenses" }));
      assert(view.getByRole("button", { name: "Add" }));
      assert(view.getByRole("button", { name: "AI inbox" }));
      assert(view.getByRole("button", { name: "Organize" }));
      assert(view.getByRole("button", { name: "Settings" }));
      fireEvent.click(view.getByRole("button", { name: "Add" }));
      assertEquals(selectedTab, "manual");
      fireEvent.click(view.getByRole("button", { name: "AI inbox" }));
      assertEquals(selectedTab, "inbox");
    });
  });
});

test("local UI associates receipt detail with expenses navigation", () => {
  const editPath: LocalUiPath = "/expense/edit/expense-typed";
  assertEquals(selectedNavigationForPath(editPath), "manual");
  assertEquals(selectedNavigationForPath("/receipt/manual"), "manual");
  assertEquals(
    selectedNavigationForPath("/receipt/detail/receipt-123?line=line-456"),
    "expenses",
  );
});

test("local UI scrolls to the top when the main navigation tab changes", () => {
  const calls: ScrollToOptions[] = [];
  const viewport = {
    scrollTo: (options: ScrollToOptions) => calls.push(options),
  };
  let previous = scrollToTopOnNavigationChange(
    "expenses",
    "/settings",
    viewport,
  );
  assertEquals(previous, "settings");
  assertEquals(calls, [{ top: 0, left: 0, behavior: "auto" }]);

  previous = scrollToTopOnNavigationChange(
    previous,
    "/settings/preferences",
    viewport,
  );
  assertEquals(previous, "settings");
  assertEquals(calls.length, 1);
});

test("local UI null-draft recovery exposes retry and back actions", async () => {
  await withComponentHarness(async ({ window, render, fireEvent }) => {
    await withAriaDomGlobals(window, () => {
      let retries = 0;
      let closes = 0;
      render(
        createElement(ManualExpenseRecoveryScreen, {
          message: "Unable to restore the expense draft.",
          onRetry: () => retries++,
          onClose: () => closes++,
        }),
      );
      const view = within(document.body);
      assert(view.getByText("The expense form could not be opened"));
      fireEvent.click(
        view.getByRole("button", { name: "Retry opening expense" }),
      );
      fireEvent.click(view.getByRole("button", { name: "Back to expenses" }));
      assert(retries === 1, "Recovery should dispatch retry");
      assert(closes === 1, "Recovery should offer a safe exit");
    });
  });
});

test("local UI expense loading state exposes a level-one heading", async () => {
  await withComponentHarness(({ render }) => {
    render(createElement(LoadingScreen));
    const view = within(document.body);
    assert(view.getByRole("heading", { name: "Loading local data" }));
  });
});

test("local UI saved completion exposes undo and continue actions", async () => {
  await withComponentHarness(async ({ window, render, fireEvent }) => {
    await withAriaDomGlobals(window, () => {
      let undoCount = 0;
      let continueCount = 0;
      render(
        createElement(SavedExpenseCompletionScreen, {
          expense: {
            schemaVersion: 1,
            type: "expense",
            id: "expense-saved",
            projectId: "project-main",
            categoryId: "category-uncategorized",
            amount: "12.50",
            currency: "SEK",
            date: "2026-08-24",
            description: "Saved expense",
            source: "manual",
          },
          isUndoing: false,
          onUndo: () => undoCount++,
          onRetry: () => undefined,
          onContinue: () => continueCount++,
        }),
      );
      const view = within(document.body);
      assert(view.getByRole("heading", { name: "Expense saved" }));
      fireEvent.click(
        view.getByRole("button", { name: "Undo saved expense" }),
      );
      fireEvent.click(
        view.getByRole("button", { name: "Continue to expenses" }),
      );
      assert(undoCount === 1, "Undo should dispatch the saved-expense action");
      assert(continueCount === 1, "Continue should close the completion view");
    });
  });
});

test("local UI organize and settings screens expose labeled destinations", async () => {
  await withComponentHarness(({ render }) => {
    render(
      createElement(
        "div",
        null,
        createElement(OrganizeScreen, {
          state,
          onProjects: () => undefined,
          onCategories: () => undefined,
          onNewProject: () => undefined,
          onNewCategory: () => undefined,
        }),
        createElement(SettingsScreen, {
          expenseDayBoundary: "03:00",
          syncSummary: "Synced · 2 minutes ago",
          receiptSummary: "Key and model saved",
          onSync: () => undefined,
          onReceipt: () => undefined,
          onPreferences: () => undefined,
          onImport: () => undefined,
          onPrivacy: () => undefined,
          onAbout: () => undefined,
        }),
      ),
    );
    const view = within(document.body);
    assert(view.getByRole("heading", { name: "Organize" }));
    assert(view.getByRole("button", { name: "Manage projects" }));
    assert(view.getByRole("button", { name: "Manage categories" }));
    assert(view.getByRole("heading", { name: "Settings" }));
    assert(view.getByText("Expense day starts at 03:00"));
    assert(view.getByText("Synced · 2 minutes ago"));
    assert(view.getByText("Key and model saved"));
    assert(view.getByRole("button", { name: "Open Receipt scanning" }));
    assert(
      view.getByRole("button", { name: "Open Google Drive and sync" }),
    );
    assert(view.queryByText("Conflict review") === null);
  });
});

test("local UI organize screen displays all active categories and projects without truncation", async () => {
  await withComponentHarness(({ render }) => {
    const p1 = {
      ...project,
      id: "p1",
      name: "Project 1",
      defaultCurrency: "SEK",
    };
    const p2 = {
      ...project,
      id: "p2",
      name: "Project 2",
      defaultCurrency: "USD",
    };
    const p3 = {
      ...project,
      id: "p3",
      name: "Project 3",
      defaultCurrency: "EUR",
    };
    const p4 = {
      ...project,
      id: "p4",
      name: "Project 4",
      defaultCurrency: "GBP",
    };
    const c1 = { ...category, id: "c1", name: "Groceries", system: false };
    const c2 = { ...category, id: "c2", name: "Utilities", system: false };
    const c3 = { ...category, id: "c3", name: "Transport", system: false };
    const c4 = { ...category, id: "c4", name: "Entertainment", system: false };
    const multiCategoryState: ProjectCategoryState = {
      ...state,
      projects: [p1, p2, p3, p4],
      categories: [category, c1, c2, c3, c4],
    };
    render(
      createElement(OrganizeScreen, {
        state: multiCategoryState,
        onProjects: () => undefined,
        onCategories: () => undefined,
        onNewProject: () => undefined,
        onNewCategory: () => undefined,
      }),
    );
    const view = within(document.body);
    assert(view.getByText("Project 1"));
    assert(view.getByText("Project 2"));
    assert(view.getByText("Project 3"));
    assert(view.getByText("Project 4"));
    assert(view.getByText("Uncategorized"));
    assert(view.getByText("Groceries"));
    assert(view.getByText("Utilities"));
    assert(view.getByText("Transport"));
    assert(view.getByText("Entertainment"));
  });
});

test("local UI unified organize screen toggles between projects and categories via segmented control", async () => {
  await withComponentHarness(async ({ window, render, fireEvent, waitFor }) => {
    const { service } = createTestService(populatedOrganizedState);
    const repository = {
      deviceId: "0123456789abcdef0123456789abcdef",
    } as never;
    let navigatedPath: string | null = null;
    await withAriaDomGlobals(window, async () => {
      render(
        createElement(OrganizeScreen, {
          state: populatedOrganizedState,
          service,
          repository,
          onNavigate: (path) => {
            navigatedPath = path;
          },
        }),
      );
      const view = within(document.body);
      assert(view.getByRole("heading", { name: "Organize", level: 1 }));
      await waitFor(() =>
        assert(view.getByRole("heading", { name: "Current project" }))
      );
      assert(view.getByRole("button", { name: "Create project" }));

      const categoriesRadio = view.getByRole("radio", { name: "Categories" });
      fireEvent.click(categoriesRadio);
      await waitFor(() =>
        assert(view.getByRole("searchbox", { name: "Search categories" }))
      );
      assert(view.getByRole("button", { name: "Create category" }));
      assertEquals(navigatedPath, "/categories");

      const projectsRadio = view.getByRole("radio", { name: "Projects" });
      fireEvent.click(projectsRadio);
      await waitFor(() =>
        assert(view.getByRole("heading", { name: "Current project" }))
      );
      assertEquals(navigatedPath, "/projects");
    });
  });
});

test("Organize keeps category drafts mounted across create, cancel, edit and save", async () => {
  await withComponentHarness(async ({ window, render, fireEvent, waitFor }) => {
    const { service, categoryCommands } = createTestService(categoryState);
    await withAriaDomGlobals(window, async () => {
      render(createElement(OrganizeScreen, {
        state: categoryState,
        service,
        initialSection: "categories",
      }));
      const view = within(document.body);
      const openCreate = async () => {
        fireEvent.click(view.getByRole("button", { name: "Create category" }));
        await waitFor(() =>
          assert(view.getByRole("heading", { name: "Create category" }))
        );
        assertEquals(
          view.queryByRole("radiogroup", { name: "Organize view" }),
          null,
        );
      };
      await openCreate();
      fireEvent.click(view.getByRole("button", { name: "Cancel" }));
      await openCreate();
      fireEvent.click(view.getByRole("button", { name: "Back" }));
      await openCreate();
      fireEvent.change(view.getByRole("textbox", { name: "Category name" }), {
        target: { value: "Travel supplies" },
      });
      fireEvent.click(view.getByRole("button", { name: "Save category" }));
      await waitFor(() => assertEquals(categoryCommands.length, 1));
      assertEquals(categoryCommands[0].type, "create");
      await waitFor(() =>
        assert(view.getByRole("radiogroup", { name: "Organize view" }))
      );
      fireEvent.click(view.getByRole("button", { name: "Edit Food" }));
      await waitFor(() =>
        assert(view.getByRole("heading", { name: "Edit category" }))
      );
      const input = view.getByRole("textbox", {
        name: "Category name",
      }) as HTMLInputElement;
      assertEquals(input.value, "Food");
      fireEvent.change(input, { target: { value: "Food and groceries" } });
      fireEvent.click(view.getByRole("button", { name: "Save category" }));
      await waitFor(() => assertEquals(categoryCommands.length, 2));
      assertEquals(categoryCommands[1].type, "rename");
    });
  });
});

test("local UI project editor and manager expose safe ordering and confirmations", async () => {
  await withComponentHarness(async ({ window, render, fireEvent, waitFor }) => {
    const { service, commits } = createTestService(organizedState);
    await withAriaDomGlobals(window, async () => {
      render(
        createElement(ProjectManager, {
          service,
          state: organizedState,
          initialCreate: false,
          onStateChange: () => undefined,
          onNavigate: () => undefined,
        }),
      );
      const view = within(document.body);
      await waitFor(() =>
        assert(
          view.getAllByRole("button", { name: /^Use (Other|Third) project$/ })
            .length === 2,
        )
      );
      assert(
        view.getByRole("heading", {
          name: "Manage projects",
          level: 1,
        }),
      );
      assert(
        !view.queryByRole("button", {
          name: "More actions for Sweden project",
        }),
      );
      fireEvent.click(
        view.getByRole("button", { name: "Edit Sweden project" }),
      );
      assert(
        view.getByText(
          "Switch to another project before archiving Sweden project.",
        ),
      );
      fireEvent.click(view.getByRole("button", { name: "Cancel" }));
      fireEvent.click(
        view.getByRole("button", { name: "Archived projects (1)" }),
      );
      assert(view.getByRole("button", { name: "Restore" }));
      const otherProjects = within(
        view.getByRole("region", { name: "Other projects" }),
      );
      assert(!otherProjects.queryByRole("button", { name: "Archive" }));
      for (const project of ["Other project", "Third project"]) {
        fireEvent.click(
          otherProjects.getByRole("button", {
            name: "More actions for " + project,
          }),
        );
      }
      const moveButtons = view.getAllByRole("button", {
        name: /Move .+ (up|down)/,
      });
      assert(
        moveButtons.length === 4,
        "Both non-current projects need move controls",
      );
      assert((moveButtons[0] as HTMLButtonElement).disabled);
      assert(!(moveButtons[1] as HTMLButtonElement).disabled);

      fireEvent.click(
        otherProjects.getAllByRole("button", { name: "Archive" })[0],
      );
      await waitFor(() =>
        assert(view.getByRole("dialog", { name: "Archive Other project?" }))
      );
      fireEvent.click(view.getByRole("button", { name: "Archive project" }));
      await waitFor(() => assert(commits() === 1));

      await waitFor(() =>
        assert(
          within(view.getByRole("region", { name: "Other projects" }))
            .getAllByRole("button", {
              name: "Delete empty",
            }).length === 2,
        )
      );
      fireEvent.click(
        within(view.getByRole("region", { name: "Other projects" }))
          .getAllByRole("button", {
            name: "Delete empty",
          })[0],
      );
      await waitFor(() =>
        assert(view.getByRole("dialog", { name: "Delete Other project?" }))
      );
      fireEvent.click(view.getByRole("button", { name: "Delete project" }));
      await waitFor(() => assert(commits() === 2));
    });
  });
});

test("local UI archived empty projects can be deleted directly", async () => {
  await withComponentHarness(async ({ window, render, fireEvent, waitFor }) => {
    const { service, commits } = createTestService(organizedState);
    await withAriaDomGlobals(window, async () => {
      render(
        createElement(ProjectManager, {
          service,
          state: organizedState,
          onStateChange: () => undefined,
          onNavigate: () => undefined,
        }),
      );
      const view = within(document.body);
      fireEvent.click(
        view.getByRole("button", { name: "Archived projects (1)" }),
      );
      const archivedRow = view.getByText("Archived project").closest("li");
      assert(archivedRow);
      fireEvent.click(
        within(archivedRow).getByRole("button", {
          name: "More actions for Archived project",
        }),
      );
      fireEvent.click(
        within(archivedRow).getByRole("button", { name: "Delete empty" }),
      );
      const dialog = await waitFor(() =>
        view.getByRole("dialog", { name: "Delete Archived project?" })
      );
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Delete project" }),
      );
      await waitFor(() => assert(commits() === 1));
    });
  });
});

test("local UI category editor keeps built-in Uncategorized protected", async () => {
  await withComponentHarness(async ({ window, render, waitFor }) => {
    const { service } = createTestService(categoryState);
    await withAriaDomGlobals(window, async () => {
      render(
        createElement(CategoryManager, {
          service,
          state: categoryState,
          initialCreate: true,
          onStateChange: () => undefined,
          onNavigate: () => undefined,
        }),
      );
      const view = within(document.body);
      await waitFor(() =>
        assert(view.getByRole("heading", { name: "Create category" }))
      );
      assert(view.getByRole("textbox", { name: "Category name" }));
      assert(
        view.getByRole("textbox", {
          name: "AI matching description (optional)",
        }),
      );
      assert(view.getByRole("group", { name: "Category color (optional)" }));
      assert(
        view.getByLabelText("Choose custom Category color (optional)"),
        "category color should expose a custom value control",
      );
    });
  });
});

test("local UI category manager creates and updates category with AI matching description", async () => {
  await withComponentHarness(async ({ window, render, fireEvent, waitFor }) => {
    let committedCommand: CategoryOrganizationCommand | null = null;
    let completed = false;
    let currentDirty = false;
    const { service } = createTestService(categoryState);
    const trackingService: ProjectCategoryService = {
      ...service,
      commitCategory: (command) => {
        committedCommand = command;
        return service.commitCategory(command);
      },
    };
    await withAriaDomGlobals(window, async () => {
      render(
        createElement(CategoryManager, {
          service: trackingService,
          state: categoryState,
          initialCreate: true,
          onStateChange: () => undefined,
          onNavigate: () => undefined,
          onComplete: () => {
            completed = true;
          },
          onDirtyChange: (dirty) => {
            currentDirty = dirty;
          },
        }),
      );
      const view = within(document.body);
      await waitFor(() =>
        assert(view.getByRole("heading", { name: "Create category" }))
      );
      const nameInput = view.getByRole("textbox", { name: "Category name" });
      const descInput = view.getByRole("textbox", {
        name: "AI matching description (optional)",
      });
      fireEvent.change(nameInput, { target: { value: "Groceries" } });
      fireEvent.change(descInput, {
        target: { value: "Food, snacks, and household essentials" },
      });
      assertEquals(currentDirty, true);
      fireEvent.click(view.getByRole("button", { name: "Save category" }));
      await waitFor(() => assert(committedCommand !== null));
      assert(committedCommand !== null);
      assertEquals(
        (committedCommand as Extract<
          CategoryOrganizationCommand,
          { type: "create" }
        >)
          .category
          .name,
        "Groceries",
      );
      assertEquals(
        (committedCommand as Extract<
          CategoryOrganizationCommand,
          { type: "create" }
        >)
          .category
          .description,
        "Food, snacks, and household essentials",
      );
      await waitFor(() => assert(completed));
      await waitFor(() =>
        assert(
          view.getByRole("heading", {
            name: "Manage categories",
            level: 1,
          }),
        )
      );
      assertEquals(currentDirty, false);
    });
  });
});

test("local UI category conflict is anchored to the category name field", async () => {
  await withComponentHarness(async ({ window, render, fireEvent, waitFor }) => {
    const { service } = createTestService(categoryState);
    const conflictService: ProjectCategoryService = {
      ...service,
      commitCategory: async (command) => {
        if (command.type === "create" && command.category.name === "Food") {
          throw new OrganizationError(
            "conflict",
            "Active category names must be unique.",
          );
        }
        return await service.commitCategory(command);
      },
    };
    await withAriaDomGlobals(window, async () => {
      render(
        createElement(CategoryManager, {
          service: conflictService,
          state: categoryState,
          initialCreate: true,
          onStateChange: () => undefined,
          onNavigate: () => undefined,
        }),
      );
      const view = within(document.body);
      await waitFor(() =>
        assert(view.getByRole("heading", { name: "Create category" }))
      );
      const input = view.getByRole("textbox", { name: "Category name" });
      fireEvent.change(input, { target: { value: "Food" } });
      fireEvent.click(view.getByRole("button", { name: "Save category" }));
      await waitFor(() => {
        const currentInput = view.getByRole("textbox", {
          name: "Category name",
        });
        assert(
          currentInput.getAttribute("aria-invalid") === "true",
          "conflict should mark the category name field invalid",
        );
      });
      assert(
        view.getAllByText("Active category names must be unique.").length === 2,
        "the conflict should be exposed by both the field and summary",
      );
      fireEvent.change(input, { target: { value: "Different category" } });
      fireEvent.click(view.getByRole("button", { name: "Save category" }));
      await waitFor(() =>
        assert(view.getByRole("heading", { name: "Manage categories" }))
      );
    });
  });
});

test("category manager keeps editing direct and groups secondary actions", async () => {
  await withComponentHarness(async ({ window, render, fireEvent, waitFor }) => {
    const state = {
      ...categoryState,
      categories: [...categoryState.categories, {
        ...customCategory,
        id: "category-books",
        name: "Books",
        sortOrder: 2,
      }],
    };
    const { service } = createTestService(state);
    await withAriaDomGlobals(window, async () => {
      render(
        createElement(CategoryManager, {
          service,
          state,
          onStateChange: () => undefined,
          onNavigate: () => undefined,
        }),
      );
      const view = within(document.body);
      await waitFor(() =>
        assert(
          view.getByRole("heading", {
            name: "Manage categories",
            level: 1,
          }),
        )
      );
      const foodActions = view.getByRole("group", {
        name: "Actions for Food",
      });
      assert(
        !within(foodActions).queryByRole("button", { name: "Delete Food" }),
      );
      fireEvent.click(
        within(foodActions).getByRole("button", {
          name: "More actions for Food",
        }),
      );
      assert(within(foodActions).getByRole("button", { name: "Move Food up" }));
      assert(
        within(foodActions).getByRole("button", { name: "Move Food down" }),
      );
      assert(within(foodActions).getByRole("button", { name: "Edit Food" }));
      assert(
        within(foodActions).getByRole("button", { name: "Archive Food" }),
      );
      assert(within(foodActions).getByRole("button", { name: "Delete Food" }));
    });
  });
});

test("local UI project editor uses level-one heading and ISO currency picker", async () => {
  await withComponentHarness(async ({ window, render, fireEvent, waitFor }) => {
    const { service } = createTestService(organizedState);
    await withAriaDomGlobals(window, async () => {
      render(
        createElement(ProjectManager, {
          service,
          state: organizedState,
          initialCreate: true,
          onStateChange: () => undefined,
          onNavigate: () => undefined,
        }),
      );
      const view = within(document.body);
      await waitFor(() =>
        assert(
          view.getByRole("heading", {
            name: "Create project",
            level: 1,
          }),
        )
      );
      assert(view.getByRole("combobox", { name: "Default currency" }));
      fireEvent.click(view.getByRole("button", { name: "Cancel" }));
      await waitFor(() =>
        assert(
          view.getByRole("heading", {
            name: "Manage projects",
            level: 1,
          }),
        )
      );
    });
  });
});

test("local UI project editor reports unsaved changes", async () => {
  await withComponentHarness(async ({ window, render, fireEvent, waitFor }) => {
    const { service } = createTestService(organizedState);
    const dirtyStates: boolean[] = [];
    await withAriaDomGlobals(window, async () => {
      render(
        createElement(ProjectManager, {
          service,
          state: organizedState,
          initialCreate: true,
          onStateChange: () => undefined,
          onNavigate: () => undefined,
          onDirtyChange: (dirty) => dirtyStates.push(dirty),
        }),
      );
      const view = within(document.body);
      await waitFor(() =>
        assert(view.getByRole("heading", { name: "Create project" }))
      );
      fireEvent.change(view.getByRole("textbox", { name: "Project name" }), {
        target: { value: "Holiday" },
      });
      await waitFor(() => assert(dirtyStates[dirtyStates.length - 1] === true));
      fireEvent.click(view.getByRole("button", { name: "Cancel" }));
      await waitFor(() =>
        assert(dirtyStates[dirtyStates.length - 1] === false)
      );
    });
  });
});

for (
  const {
    entityName,
    initialState,
    fieldName,
    editButtonName,
    headingName,
    draftValue,
    makeManager,
    makeRefreshState,
    makeSecondRefreshState,
    expectedRefreshedValue,
  } of [
    {
      entityName: "project",
      initialState: organizedState,
      fieldName: "Project name",
      editButtonName: "Edit Sweden project",
      headingName: "Edit project",
      draftValue: "My draft",
      makeManager: (s: ProjectCategoryState, service: ProjectCategoryService) =>
        createElement(ProjectManager, {
          service,
          state: s,
          onStateChange: () => undefined,
          onNavigate: () => undefined,
        }),
      makeRefreshState: (s: ProjectCategoryState) => ({
        ...s,
        projects: [
          { ...project, name: "Fresh project name" },
          otherProject,
          thirdProject,
          archivedProject,
        ],
      }),
      makeSecondRefreshState: (s: ProjectCategoryState) => ({
        ...s,
        projects: [
          { ...project, name: "Another remote name" },
          otherProject,
          thirdProject,
          archivedProject,
        ],
      }),
      expectedRefreshedValue: "Fresh project name",
    },
    {
      entityName: "category",
      initialState: categoryState,
      fieldName: "Category name",
      editButtonName: "Edit Food",
      headingName: "Edit category",
      draftValue: "My category draft",
      makeManager: (s: ProjectCategoryState, service: ProjectCategoryService) =>
        createElement(CategoryManager, {
          service,
          state: s,
          onStateChange: () => undefined,
          onNavigate: () => undefined,
        }),
      makeRefreshState: (s: ProjectCategoryState) => ({
        ...s,
        categories: [category, { ...customCategory, name: "Fresh category" }],
      }),
      makeSecondRefreshState: (s: ProjectCategoryState) => ({
        ...s,
        categories: [
          category,
          { ...customCategory, name: "Another remote category" },
        ],
      }),
      expectedRefreshedValue: "Fresh category",
    },
  ]
) {
  test(
    `local UI ${entityName} editor reconciles an external refresh without losing drafts`,
    async () => {
      await withComponentHarness(
        async ({ window, render, fireEvent, waitFor }) => {
          const { service } = createTestService(initialState);
          const mounted = await withAriaDomGlobals(
            window,
            () => render(makeManager(initialState, service)),
          );
          const view = within(document.body);
          await waitFor(() =>
            assert(view.getAllByRole("button", { name: editButtonName }))
          );
          fireEvent.click(
            view.getAllByRole("button", { name: editButtonName })[0],
          );
          await waitFor(() =>
            assert(view.getByRole("heading", { name: headingName }))
          );
          const refreshedState = makeRefreshState(initialState);
          mounted.rerender(makeManager(refreshedState, service));
          await waitFor(() =>
            assert(
              (view.getByRole("textbox", {
                name: fieldName,
              }) as HTMLInputElement).value === expectedRefreshedValue,
            )
          );
          fireEvent.change(view.getByRole("textbox", { name: fieldName }), {
            target: { value: draftValue },
          });
          const secondRefresh = makeSecondRefreshState(refreshedState);
          mounted.rerender(makeManager(secondRefresh, service));
          await waitFor(() =>
            assert(
              (view.getByRole("textbox", {
                name: fieldName,
              }) as HTMLInputElement).value === draftValue,
              `an external refresh must not overwrite a dirty ${entityName} draft`,
            )
          );
          mounted.unmount();
        },
      );
    },
  );
}

for (
  const { action, description } of [
    {
      action: "Cancel",
      description: "cancel button exits back to category list",
    },
    {
      action: "Back",
      description: "back button exits back to category list when clean",
    },
  ]
) {
  test(
    `local UI category editor ${description}`,
    async () => {
      await withComponentHarness(
        async ({ window, render, fireEvent, waitFor }) => {
          const { service } = createTestService(categoryState);
          await withAriaDomGlobals(window, async () => {
            render(
              createElement(CategoryManager, {
                service,
                state: categoryState,
                initialCreate: true,
                onStateChange: () => undefined,
                onNavigate: () => undefined,
              }),
            );
            const view = within(document.body);
            await waitFor(() =>
              assert(view.getByRole("heading", { name: "Create category" }))
            );
            fireEvent.click(view.getByRole("button", { name: action }));
            await waitFor(() =>
              assert(
                view.getByRole("heading", {
                  name: "Manage categories",
                  level: 1,
                }),
              )
            );
          });
        },
      );
    },
  );
}

test("local UI category editor submits the selected replacement color", async () => {
  await withComponentHarness(async ({ window, render, fireEvent, waitFor }) => {
    const editableCategory = { ...customCategory, color: "#78DCCA" };
    const editableState = {
      ...categoryState,
      categories: [category, editableCategory],
    };
    const { service, categoryCommands } = createTestService(editableState);
    await withAriaDomGlobals(window, async () => {
      render(
        createElement(CategoryManager, {
          service,
          state: editableState,
          onStateChange: () => undefined,
          onNavigate: () => undefined,
        }),
      );
      const view = within(document.body);
      await waitFor(() =>
        assert(view.getByRole("button", { name: "Edit Food" }))
      );
      fireEvent.click(view.getByRole("button", { name: "Edit Food" }));
      await waitFor(() =>
        assert(view.getByRole("heading", { name: "Edit category" }))
      );
      fireEvent.click(view.getByRole("button", { name: "Choose #8FC8F8" }));
      fireEvent.click(view.getByRole("button", { name: "Save category" }));
      await waitFor(() => assert(categoryCommands.length === 1));
      assertEquals(categoryCommands[0], {
        type: "rename",
        categoryId: editableCategory.id,
        name: editableCategory.name,
        color: "#8FC8F8",
      });
    });
  });
});

test("local UI category deletion exposes replacement selection and affected count", async () => {
  await withComponentHarness(async ({ window, render, fireEvent, waitFor }) => {
    const { service, commits } = createTestService(categoryState);
    await withAriaDomGlobals(window, async () => {
      render(
        createElement(CategoryManager, {
          service,
          state: categoryState,
          onStateChange: () => undefined,
          onNavigate: () => undefined,
        }),
      );
      const view = within(document.body);
      fireEvent.click(
        view.getByRole("button", { name: "More actions for Food" }),
      );
      await waitFor(() =>
        assert(view.getByRole("button", { name: "Delete Food" }))
      );
      fireEvent.click(view.getByRole("button", { name: "Delete Food" }));
      const dialog = await waitFor(() =>
        view.getByRole("dialog", { name: "Delete Food?" })
      );
      assert(dialog.textContent?.includes("0 expenses"));
      assert(
        within(dialog).getByRole("combobox", { name: /Replacement category/ }),
      );
      assert(commits() === 0);
      fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    });
  });
});

for (
  const { name, setupState, openDelete } of [
    {
      name: "populated-project-delete",
      setupState: populatedOrganizedState,
      openDelete: (
        view: ReturnType<typeof within>,
        fireEvent: { click: (el: Element) => void },
      ) => {
        fireEvent.click(
          view.getByRole("button", { name: "More actions for Other project" }),
        );
        fireEvent.click(view.getByRole("button", { name: "Delete project" }));
      },
    },
    {
      name: "archived populated-project-delete",
      setupState: {
        ...populatedOrganizedState,
        projects: [
          project,
          thirdProject,
          { ...otherProject, archived: true },
        ],
        projectOrder: [project.id, thirdProject.id],
      },
      openDelete: (
        view: ReturnType<typeof within>,
        fireEvent: { click: (el: Element) => void },
      ) => {
        fireEvent.click(
          view.getByRole("button", { name: "Archived projects (1)" }),
        );
        const row = view.getByText("Other project").closest("li");
        assert(row);
        fireEvent.click(
          within(row).getByRole("button", {
            name: "More actions for Other project",
          }),
        );
        fireEvent.click(
          within(row).getByRole("button", { name: "Delete project" }),
        );
      },
    },
  ]
) {
  test(
    `local UI ${name} opens the actor-driven Screen 7A review`,
    async () => {
      await withComponentHarness(
        async ({ window, render, fireEvent, waitFor }) => {
          const { service } = createTestService(setupState);
          const repository = {
            deviceId: "0123456789abcdef0123456789abcdef",
          } as never;
          await withAriaDomGlobals(window, async () => {
            render(
              createElement(ProjectManager, {
                repository,
                service,
                state: setupState,
                onStateChange: () => undefined,
                onNavigate: () => undefined,
              }),
            );
            const view = within(document.body);
            openDelete(view, fireEvent);
            const dialog = await waitFor(() =>
              view.getByRole("dialog", { name: "Delete Other project?" })
            );
            assert(dialog.textContent?.includes("Expenses"));
            assert(dialog.textContent?.includes("Receipts"));
            assert(
              dialog.textContent?.includes(
                "Deletes this project and its expenses across devices",
              ),
            );
            assert(
              within(dialog).getByRole("button", {
                name: "Export safety copy",
              }),
              "the safety export must precede typed confirmation",
            );
          });
        },
      );
    },
  );
}

test("expense sync status updates do not render the expense screen data", async () => {
  await withComponentHarness(({ render }) => {
    let projectReads = 0;
    const projects = state.projects.map((project) =>
      new Proxy(project, {
        get(target, property, receiver) {
          if (property === "id") projectReads++;
          return Reflect.get(target, property, receiver);
        },
      })
    );
    const value: SyncStatusContextValue = {
      view: { mode: "disconnected" },
      onOpenSync: () => undefined,
      onReconnect: () => undefined,
      notifyLocalMutation: () => undefined,
    };
    const content = createElement(ExpensesScreen, {
      state: { ...state, projects },
      expenseDayBoundary: "03:00",
      offline: false,
      onAdd: () => undefined,
      onEdit: () => undefined,
      onViewReceipt: () => undefined,
      onProjectChange: () => undefined,
    });
    const mounted = render(
      createElement(SyncStatusProvider, { value }, content),
    );
    const before = projectReads;
    assert(before > 0);
    mounted.rerender(
      createElement(SyncStatusProvider, {
        value: { ...value, view: { mode: "connecting" } },
      }, content),
    );
    assert(
      projectReads === before,
      "Sync status rerendered the unrelated expense data",
    );
    assert(mounted.getByText("Connecting"));
    mounted.unmount();
  });
});

test("shell rendering ignores bookkeeping but observes network and repository updates", async () => {
  await withComponentHarness(async ({ render, fireEvent, waitFor }) => {
    let currentState = state;
    const { service } = createTestService(
      state,
      () => Promise.resolve(currentState),
    );
    const actor = createActor(
      createLocalShellMachine({ organization: service }),
    ).start();
    let renders = 0;
    function ShellConsumer() {
      const view = useSelector(actor, selectLocalShellView, shallowEqual);
      renders++;
      return (
        <p>
          {view.ready ? "Ready" : "Loading"}{" "}
          {view.offline ? "offline" : "online"}{" "}
          {view.projectState?.projects[0]?.name}
        </p>
      );
    }
    try {
      const mounted = render(
        <>
          <ShellConsumer />
          <button
            type="button"
            onClick={() =>
              actor.send({ type: "shell.navigate", route: "settings" })}
          >
            Route
          </button>
          <button
            type="button"
            onClick={() =>
              actor.send({
                type: "shell.workflow.open",
                workflow: "receipt-scan",
              })}
          >
            Workflow
          </button>
          <button
            type="button"
            onClick={() => actor.send({ type: "shell.network.offline" })}
          >
            Offline
          </button>
          <button
            type="button"
            onClick={() => actor.send({ type: "shell.repository.refresh" })}
          >
            Refresh
          </button>
        </>,
      );
      await waitFor(() => assert(mounted.getByText(/Ready online/)));
      const before = renders;
      fireEvent.click(mounted.getByRole("button", { name: "Route" }));
      fireEvent.click(mounted.getByRole("button", { name: "Workflow" }));
      assert(actor.getSnapshot().context.route === "settings");
      assert(actor.getSnapshot().context.activeWorkflow === "receipt-scan");
      assert(
        renders === before,
        "Unused shell bookkeeping rerendered the application",
      );
      fireEvent.click(mounted.getByRole("button", { name: "Offline" }));
      assert(mounted.getByText(/Ready offline/));
      assert(renders > before, "Network change was hidden from the shell");
      currentState = {
        ...state,
        projects: state.projects.map((project) => ({
          ...project,
          name: "Refreshed project",
        })),
      };
      fireEvent.click(mounted.getByRole("button", { name: "Refresh" }));
      await waitFor(() => assert(mounted.getByText(/Refreshed project/)));
      mounted.unmount();
    } finally {
      actor.stop();
    }
  });
});

test("category search reuses reference counts instead of rescanning expenses per row", async () => {
  await withComponentHarness(({ render, fireEvent }) => {
    let reads = 0;
    const categories = Array.from({ length: 20 }, (_, index) => ({
      ...customCategory,
      id: `category-cost-${index}`,
      name: `Cost category ${index}`,
    }));
    const expenses: Expense[] = Array.from({ length: 80 }, (_, index) => ({
      ...populatedOrganizedState.expenses[0],
      id: `expense-cost-${index}`,
      get categoryId() {
        reads += 1;
        return categories[index % categories.length].id;
      },
    }));
    const costState = {
      ...categoryState,
      categories: [
        ...categoryState.categories.filter((entry) => entry.system),
        ...categories,
      ],
      expenses,
    };
    const { service } = createTestService(costState);
    const mounted = render(
      <CategoryManager
        service={service}
        state={costState}
        onStateChange={() => undefined}
        onNavigate={() => undefined}
      />,
    );
    assert(
      reads > 0 && reads <= expenses.length * 2,
      `Expected one counting pass, observed ${reads} reads`,
    );
    const beforeSearch = reads;
    fireEvent.change(
      mounted.getByRole("searchbox", { name: "Search categories" }),
      { target: { value: "Cost category 1" } },
    );
    assertEquals(reads, beforeSearch);
    fireEvent.click(
      mounted.getByRole("button", { name: "More actions for Cost category 1" }),
    );
    fireEvent.click(
      mounted.getByRole("button", {
        name: "Delete Cost category 1",
      }),
    );
    const dialog = mounted.getByRole("dialog", {
      name: "Delete Cost category 1?",
    });
    assert(dialog.textContent?.includes("4 expenses"));
    mounted.unmount();
  });
});

test("project list indexes occupancy once instead of rescanning records per project", async () => {
  await withComponentHarness(({ render, fireEvent }) => {
    let reads = 0;
    const projects = Array.from({ length: 20 }, (_, index) => ({
      ...project,
      id: `project-cost-${index}`,
      name: `Project ${index}`,
    }));
    const expenses: Expense[] = Array.from({ length: 80 }, (_, index) => ({
      ...populatedOrganizedState.expenses[0],
      id: `expense-project-cost-${index}`,
      get projectId() {
        reads += 1;
        return projects[1].id;
      },
    }));
    const costState = {
      ...state,
      projects,
      expenses,
      projectOrder: projects.map((entry) => entry.id),
      selectedProjectId: projects[0].id,
      firstProjectId: projects[0].id,
      defaultProjectId: projects[0].id,
    };
    const { service } = createTestService(costState);
    const mounted = render(
      <ProjectManager
        service={service}
        state={costState}
        onStateChange={() => undefined}
        onNavigate={() => undefined}
      />,
    );
    assert(
      reads > 0 && reads <= expenses.length,
      `Expected one occupancy pass, observed ${reads} reads`,
    );
    for (
      const action of mounted.getAllByRole("button", {
        name: /More actions for Project /,
      })
    ) fireEvent.click(action);
    // The 18 empty other projects keep their deletion action; the populated one does not.
    assertEquals(
      mounted.getAllByRole("button", { name: "Delete empty" }).length,
      18,
    );
    const beforeEdit = reads;
    fireEvent.click(mounted.getByRole("button", { name: "Create project" }));
    assertEquals(reads, beforeEdit);
    mounted.unmount();
  });
});

test("LocalUiRuntime discards a dirty new manual expense and clears dirty state across page jumps", async () => {
  await withComponentHarness(async ({ window, render, fireEvent, waitFor }) => {
    await withAriaDomGlobals(window, async () => {
      const databaseName =
        `did-it-become-what-you-like-runtime-discard-${Date.now()}`;
      const repository = await openLocalRepository({
        databaseName,
        indexedDB,
        keyRange: IDBKeyRange,
      });
      try {
        const organization = createProjectCategoryService(repository);
        await organization.commitProject({
          type: "create",
          project,
        });
        window.location.hash = "#/expense/new";
        const mounted = render(createElement(LocalUiRuntime, { repository }));
        const view = within(document.body);
        await waitFor(() =>
          assert(view.getByRole("heading", { name: "New expense" }))
        );
        const amountInput = view.getByLabelText(/^Amount/);
        fireEvent.change(amountInput, { target: { value: "19.50" } });

        // Jump to Settings via navigation: should show the Unsaved changes guard.
        fireEvent.click(view.getAllByRole("button", { name: "Settings" })[0]);
        await waitFor(() =>
          assert(view.getByRole("dialog", { name: "Unsaved changes" }))
        );
        fireEvent.click(
          view.getByRole("button", { name: "Discard changes" }),
        );
        await waitFor(() =>
          assert(view.getByRole("heading", { name: "Settings" }))
        );
        assertEquals(
          view.queryByRole("dialog", { name: "Unsaved changes" }),
          null,
        );

        // Jumping between clean pages afterwards must not show any unsaved guard.
        fireEvent.click(view.getAllByRole("button", { name: "Expenses" })[0]);
        await waitFor(() =>
          assert(view.getByRole("heading", { name: "Expenses" }))
        );
        assertEquals(
          view.queryByRole("dialog", { name: "Unsaved changes" }),
          null,
        );
        mounted.unmount();
      } finally {
        repository.close();
        await deleteLocalRepositoryDatabase(databaseName, indexedDB);
      }
    });
  });
});

test("LocalUiRuntime clears dirty state when leaving Scan for Settings via Open settings", async () => {
  await withComponentHarness(async ({ window, render, fireEvent, waitFor }) => {
    await withAriaDomGlobals(window, async () => {
      const databaseName =
        `did-it-become-what-you-like-scan-settings-${Date.now()}`;
      const repository = await openLocalRepository({
        databaseName,
        indexedDB,
        keyRange: IDBKeyRange,
      });
      try {
        const organization = createProjectCategoryService(repository);
        await organization.commitProject({
          type: "create",
          project,
        });
        window.location.hash = "#/receipt/scan";
        const mounted = render(createElement(LocalUiRuntime, { repository }));
        const view = within(document.body);
        await waitFor(() =>
          assert(view.getByRole("heading", { name: "Scan receipt" }))
        );
        // Open Scan options and leave for Receipt scanning settings via direct navigate().
        const optionsButton = view.queryByRole("button", {
          name: /Scan options|Options/i,
        });
        if (optionsButton) {
          fireEvent.click(optionsButton);
        }
        const openSettingsButton = view.queryByRole("button", {
          name: "Open receipt scanning settings",
        });
        if (openSettingsButton) {
          fireEvent.click(openSettingsButton);
          await waitFor(() =>
            assert(
              view.getByRole("heading", { name: "Receipt scanning settings" }),
            )
          );
        }
        // Navigating to Expenses must not be blocked by a stale undiscardable guard.
        fireEvent.click(view.getAllByRole("button", { name: "Expenses" })[0]);
        await waitFor(() =>
          assert(view.getByRole("heading", { name: "Expenses" }))
        );
        assertEquals(
          view.queryByRole("dialog", { name: "Unsaved changes" }),
          null,
        );
        mounted.unmount();
      } finally {
        repository.close();
        await deleteLocalRepositoryDatabase(databaseName, indexedDB);
      }
    });
  });
});
