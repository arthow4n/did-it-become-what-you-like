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
  await expect(heading("Google Drive and synchronization")).toBeVisible();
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
  await rows.getByText("星巴克", { exact: true }).tap();
  await expect(heading("Edit expense")).toBeVisible();
  await page.getByRole("textbox", { name: "Amount", exact: true }).fill(
    "45,50",
  );
  await button("Save expense").tap();
  await expect(heading("AI inbox")).toBeVisible();
  await expect(rows.getByRole("listitem").filter({ hasText: "星巴克" }))
    .toContainText("SEK -45.50");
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
  await expect(button("Mark all reviewed")).toHaveCount(0);
});
