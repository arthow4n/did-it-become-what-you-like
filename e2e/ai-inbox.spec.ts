import { expect, test } from "./playwright.ts";
import { installRecoveryDrive } from "./support/recovery-drive.ts";
import type { McpInboxAddExpense } from "../src/domain/mcp/index.ts";

test.use({
  viewport: { width: 360, height: 740 },
  hasTouch: true,
  isMobile: true,
});
test("returning from chat, correcting AI entries and reviewing them on the phone", async ({ isolatedContext }) => {
  test.setTimeout(55000);
  const page = await isolatedContext.newPage();
  const button = (name: string | RegExp) =>
    page.getByRole("button", { name, exact: typeof name === "string" });
  const heading = (name: string) =>
    page.getByRole("heading", { name, exact: true });
  await page.clock.setFixedTime(new Date(2026, 11, 27, 12));
  await installRecoveryDrive(page, false, true);
  await page.goto("./");
  await button("Connect Google Drive").tap();
  await expect(heading("Google Drive sync")).toBeVisible();
  await button("Connect Google Drive").tap();
  await expect(page.getByText("Synced", { exact: true })).toBeVisible();
  await button("Expenses").tap();
  await expect(heading("Expenses")).toBeVisible();
  await page.waitForFunction(() => Reflect.get(window, "inboxReads") > 0);
  // A fast switch from ChatGPT may happen inside the focus debounce period.
  const entries: McpInboxAddExpense[] = Array.from({ length: 6 }, (_, i) => ({
    opType: "add_expense",
    opId: "op-" + i,
    generation: 1,
    createdAt: "2026-12-27T09:0" + i + ":00.000Z",
    expense: {
      type: "expense",
      schemaVersion: 1,
      id: "e-" + i,
      categoryId: "category-uncategorized",
      projectId: "project-se",
      date: "2026-12-27",
      currency: "SEK",
      merchant: i === 5 ? "星巴克" : "Hemköp " + i,
      description: i === 5 ? "冰咖啡" : "Kaffe",
      amount: "-35",
      source: "manual",
    },
  }));
  await page.evaluate((ops) => {
    Reflect.get(window, "queueAi")(ops);
    document.dispatchEvent(new Event("visibilitychange"));
  }, entries as unknown);
  const summary = button(/6 entries added by AI/);
  await expect(summary).toBeVisible({ timeout: 8000 });
  await expect(summary).toContainText("星巴克");
  expect((await summary.boundingBox())!.height).toBeLessThan(110);
  await summary.tap();
  await expect(heading("AI inbox")).toBeVisible();
  const rows = page.getByRole("list", { name: "Recent AI activity" });
  await expect(rows.getByRole("listitem")).toHaveCount(6);
  await expect(rows.getByText("Hemköp 2", { exact: true })).toBeInViewport();
  const chatAmount = () =>
    page.evaluate(() =>
      Reflect.get(window, "publishedChat")?.expenses.find((e: { id: string }) =>
        e.id === "e-5"
      )?.amount
    );
  await expect.poll(chatAmount).toBe("-35");
  await rows.getByText("星巴克", { exact: true }).tap();
  await expect(heading("Edit expense")).toBeVisible();
  await page.getByRole("textbox", { name: "Amount", exact: true }).fill(
    "45,50",
  );
  await button("Save expense").tap();
  await expect(heading("AI inbox")).toBeVisible();
  await expect(rows.getByRole("listitem").filter({ hasText: "星巴克" }))
    .toContainText("SEK -45.50");
  await expect(
    rows.getByRole("button", { name: /Edit expense/ }).filter({
      hasText: "星巴克",
    }),
  ).toBeFocused();
  await expect(button("Sync now")).toBeInViewport({ ratio: 1 });
  expect(await chatAmount()).toBe("-35");
  await page.evaluate(() => Reflect.set(window, "failChat", true));
  await button("Sync now").tap();
  await expect(page.getByText(/Chat update interrupted/)).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, "publishedBody")))
    .toContain("-45.5");
  expect(await chatAmount()).toBe("-35");
  await page.evaluate(() => Reflect.set(window, "failChat", false));
  await button("Retry update").tap();
  await expect.poll(chatAmount).toBe("-45.5");
  await expect(page.getByText(/ChatGPT updated/)).toBeVisible();
  // Correcting one suggestion takes a category tap and a choice. The
  // review state is independent, and only the category changes.
  const row = rows.getByRole("listitem").filter({ hasText: "星巴克" });
  const chip = row.getByRole("button", { name: /Category: Uncategorized/ });
  expect((await chip.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await chip.tap();
  const picker = page.getByRole("dialog", { name: "Change category" });
  await expect(picker).toContainText("星巴克");
  await page.goBack();
  await expect(picker).toHaveCount(0);
  await expect(heading("AI inbox")).toBeVisible();
  await chip.tap();
  await picker.getByRole("button", { name: "Coffee 咖啡" }).tap();
  await expect(row.getByRole("button", { name: /Category: Coffee/ }))
    .toBeVisible();
  await expect(row).toContainText("New");
  await button("Sync now").tap();
  await expect.poll(() =>
    page.evaluate(() =>
      Reflect.get(window, "publishedChat")?.expenses.find((e: { id: string }) =>
        e.id === "e-5"
      )
    )
  ).toMatchObject({
    id: "e-5",
    categoryId: "cat-coffee",
    amount: "-45.5",
    currency: "SEK",
    merchant: "星巴克",
    description: "冰咖啡",
    date: "2026-12-27",
    projectId: "project-se",
  });
  await expect(page.getByText(/ChatGPT updated/)).toBeVisible();
  await button("Mark all reviewed").tap();
  await button("Expenses").tap();
  await expect(summary).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Money summary" }))
    .toContainText("-235");
  await button("AI inbox").tap();
  await page.evaluate(() => Reflect.set(window, "failInbox", true));
  await button("Check inbox").tap();
  await expect(page.getByText(/Connection interrupted/)).toBeVisible();
  await page.evaluate(() => Reflect.set(window, "failInbox", false));
  await button("Check inbox").tap();
  await expect(page.getByText(/Connection interrupted/)).toHaveCount(0);
  expect(await page.evaluate(() => Reflect.get(window, "acknowledged")))
    .toHaveLength(6);
  await page.reload();
  await expect(heading("AI inbox")).toBeVisible();
  await expect(rows).toContainText("SEK -45.50");
  await expect(row).toContainText("Coffee 咖啡");
  await expect(button("Mark all reviewed")).toHaveCount(0);
});

test("the chat receipt, inbox and ledger agree after changing an item and adding a discount", async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  const button = (name: string | RegExp) =>
    page.getByRole("button", { name, exact: typeof name === "string" });
  await page.clock.setFixedTime(new Date(2026, 11, 27, 12));
  await installRecoveryDrive(page, false, true);
  await page.goto("./");
  await button("Connect Google Drive").tap();
  await page.getByRole("heading", { name: "Google Drive sync" })
    .waitFor();
  await button("Connect Google Drive").tap();
  await page.getByText("Synced", { exact: true }).waitFor();
  await button("AI inbox").tap();
  const receipt = {
    opType: "add_receipt",
    opId: "op-r1",
    generation: 1,
    createdAt: "2026-12-27T09:00:00.000Z",
    receipt: {
      schemaVersion: 1,
      type: "receipt",
      id: "r1",
      merchant: "ICA Nära",
      projectId: "project-se",
      currency: "SEK",
      date: "2026-12-27",
      printedTotal: "-192",
    },
    purchaseLines: ["Bröd", "蛋糕", "Kaffe", "Te", "Mjölk", "Ägg"].map((
      description,
      i,
    ) => ({
      schemaVersion: 1,
      type: "receipt-purchase-line",
      id: "line-" + i,
      projectId: "project-se",
      categoryId: "category-uncategorized",
      receiptId: "r1",
      description,
      lineTotal: "-32",
    })),
    adjustments: [],
  };
  await page.evaluate((op) => Reflect.get(window, "queueAi")([op]), receipt);
  await button("Check inbox").tap();
  const rows = page.getByRole("list", { name: "Recent AI activity" });
  await rows.getByText("ICA Nära", { exact: true }).tap();
  const firstItem = page.locator("[data-receipt-line-id]").first();
  const dialog = page.getByRole("dialog");
  await expect(page.getByText("Te", { exact: true })).toBeInViewport();
  const category = firstItem.getByRole("button", { name: /Category/ });
  expect((await category.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await firstItem.getByRole("button", { name: /Edit/ }).tap();
  const amount = dialog.getByRole("textbox", { name: /Line total/ });
  await amount.fill("25,50");
  await page.setViewportSize({ width: 360, height: 420 });
  await expect(button("Save changes")).toBeInViewport({ ratio: 1 });
  await button("Save changes").tap();
  await page.setViewportSize({ width: 360, height: 720 });
  await expect(firstItem).toContainText("SEK -25.50");
  await page.getByRole("button", { name: /Back to/ }).tap();
  await expect(rows).toContainText("SEK -185.50");
  await rows.getByText("ICA Nära", { exact: true }).tap();
  await button("Add adjustment").tap();
  await dialog.getByRole("textbox", { name: /Description/ }).fill("Rabatt");
  await dialog.getByRole("textbox", { name: /Adjustment amount/ }).fill("4,50");
  await expect(dialog.getByRole("radio", { name: "Discount / refund" }))
    .toBeChecked();
  await button("Add line").tap();
  await expect(page.getByText("Rabatt", { exact: true })).toBeVisible();
  await button("Back to AI inbox").tap();
  await expect(rows).toContainText("SEK -181");
  await button("Sync now").tap();
  await expect.poll(() =>
    page.evaluate(() =>
      Reflect.get(window, "publishedChat")?.receiptAdjustments[0]?.amount
    )
  ).toBe("4.5");
  await expect(page.getByText(/ChatGPT updated/)).toBeVisible();
  await button("Expenses").tap();
  await expect(page.getByRole("group", { name: "Money summary" }))
    .toContainText("-195.50");
});
