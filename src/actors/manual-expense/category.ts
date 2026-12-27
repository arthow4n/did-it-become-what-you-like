import { fromPromise, setup } from "xstate";
import { adapterError, type LocalPort } from "../../adapters/ports/index.ts";
import {
  CategorySchema,
  type Expense,
  ProjectSchema,
} from "../../domain/index.ts";
import { asJsonValue, expenseFromValue } from "./operations.ts";

type CategoryChange = {
  type: "expense.categorize";
  expense: Expense;
  categoryId: string;
};

// A quick correction must never resubmit a form built from a stale row. Read
// the current record in the write transaction and change just its category.
export function createExpenseCategoryMachine(
  local: LocalPort,
  onSaved: (expense: Expense) => void,
  onError: () => void,
) {
  return setup({
    types: { events: {} as CategoryChange },
    actors: {
      commit: fromPromise<Expense, CategoryChange>(({ input }) =>
        local.transaction("readwrite", async (tx) => {
          const expense = expenseFromValue(
            await tx.get("records", input.expense.id),
          );
          if (
            !expense || expense.id !== input.expense.id ||
            expense.source !== "manual" ||
            expense.projectId !== input.expense.projectId ||
            expense.categoryId !== input.expense.categoryId
          ) {
            throw adapterError("conflict", "manual-expense.category");
          }
          const category = CategorySchema.safeParse(
            await tx.get("records", input.categoryId),
          );
          const project = ProjectSchema.safeParse(
            await tx.get("records", expense.projectId),
          );
          if (
            !category.success || category.data.archived ||
            category.data.id !== input.categoryId ||
            !project.success || project.data.archived ||
            project.data.id !== expense.projectId
          ) {
            throw adapterError("invalid-request", "manual-expense.category");
          }
          const updated = { ...expense, categoryId: category.data.id };
          await tx.put("records", expense.id, asJsonValue(updated));
          return updated;
        })
      ),
    },
  }).createMachine({
    initial: "ready",
    states: {
      ready: { on: { "expense.categorize": "saving" } },
      saving: {
        invoke: {
          src: "commit",
          input: ({ event }) => event,
          onDone: {
            target: "ready",
            actions: ({ event }) => onSaved(event.output),
          },
          onError: { target: "ready", actions: onError },
        },
      },
    },
  });
}
