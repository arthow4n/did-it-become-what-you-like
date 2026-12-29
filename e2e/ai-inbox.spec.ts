import { expect, expectFieldInReach, test } from "./playwright.ts";
import {
  installRecoveryDrive,
  returnFromChat,
} from "./support/recovery-drive.ts";

test.use({
  viewport: { width: 360, height: 720 },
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
  await button("AI inbox").tap();
  await expect(button("Check inbox")).toBeEnabled();
  await expect(page.getByText(/ChatGPT updated/)).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, "inboxReads"))).toBe(1);
  await button("Expenses").tap();
  await expect(heading("Expenses")).toBeVisible();
  await returnFromChat(page);
  const summary = button(/6 entries added by AI/);
  await expect(summary).toBeVisible({ timeout: 8000 });
  await expect(summary).toContainText("星巴克");
  expect((await summary.boundingBox())!.height).toBeLessThan(110);
  await summary.tap();
  await expect(heading("AI inbox")).toBeVisible();
  const rows = page.getByRole("list", { name: "Recent AI activity" });
  await expect(rows.getByRole("listitem")).toHaveCount(6);
  await expect(rows.getByText("Hemköp 2", { exact: true })).toBeInViewport();
  await button("Expenses").tap();
  await button("Hide preview").tap();
  await expect(summary).toHaveCount(0);
  await button("AI inbox, 6 new").tap();
  await expect(rows.getByText("New", { exact: true })).toHaveCount(6);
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

  // The key outlives the device Drive session in this profile. Recover from
  // the inbox itself, keeping the six local entries visible the whole time.
  const reconnect = button("Reconnect Google Drive");
  await expect(reconnect).toBeInViewport();
  await expect(button("AI assistant settings")).toHaveCount(0);
  await isolatedContext.setOffline(true);
  await expect(page.getByText(/Offline · saved/)).toBeVisible();
  await expect(reconnect).toHaveCount(0);
  await expect(rows.getByRole("listitem")).toHaveCount(6);
  await isolatedContext.setOffline(false);
  await reconnect.tap();
  await expect(button("Check inbox")).toBeEnabled();
  await expect.poll(() =>
    page.evaluate(() => Reflect.get(window, "inboxReads"))
  ).toBeGreaterThan(0);
  await expect(heading("AI inbox")).toBeVisible();
  await expect(rows.getByRole("listitem")).toHaveCount(6);
  await expect(row).toContainText("Coffee 咖啡");
});

test("the chat receipt, inbox and ledger agree after changing an item and adding a discount", async ({ isolatedContext }) => {
  test.setTimeout(60_000);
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
  const { queueChatReceipt } = await import("./support/chat-receipt.ts");
  await queueChatReceipt(page);
  await button("Check inbox").tap();
  const rows = page.getByRole("list", { name: "Recent AI activity" });
  await rows.getByText("ICA Nära", { exact: true }).tap();
  const lines = page.locator("[data-receipt-line-id]");
  await expect(lines).toHaveCount(6);
  await expect(lines).toContainText([
    "Bröd",
    "蛋糕",
    "Kaffe",
    "Latte",
    "Mjölk",
    "Ägg",
  ]);
  const firstItem = lines.first();
  const dialog = page.getByRole("dialog");
  await expect(page.getByText("Latte", { exact: true })).toBeInViewport();
  await expect(page.getByText("Totals match", { exact: true })).toBeVisible();
  await button("5 uncategorized").tap();
  await expect(lines).toHaveCount(5);
  await expect(page.getByText("Kaffe", { exact: true })).toHaveCount(0);
  await expect(page.getByText("SEK -192", { exact: true })).toBeVisible();
  const latte = lines.filter({ hasText: "Latte" });
  await latte.getByRole("button", { name: /Category/ }).tap();
  await dialog.getByRole("button", { name: "Coffee 咖啡" }).tap();
  await expect(lines).toHaveCount(4);
  await expect(
    lines.filter({ hasText: "Mjölk" }).getByRole("button", {
      name: /Category/,
    }),
  ).toBeFocused();
  await expect(button("4 uncategorized")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await button("All lines").tap();
  await expect(latte).toContainText("Coffee 咖啡");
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
  await expect(rows).toContainText("Printed SEK -192");
  await expect(rows).toContainText("New");
  await rows.getByText("ICA Nära", { exact: true }).tap();
  await expect(button("Later")).toBeInViewport({ ratio: 1 });
  await button("Later").tap();
  await expect(rows).toContainText("New");
  await rows.getByText("ICA Nära", { exact: true }).tap();
  await button("Adjustments").tap();
  await expect(button("Add adjustment")).toBeInViewport({ ratio: 1 });
  await button("Add adjustment").tap();
  await dialog.getByRole("textbox", { name: /Description/ }).fill("Rabatt");
  const adjustment = dialog.getByRole("textbox", { name: /Adjustment amount/ });
  await adjustment.fill("4,50");
  await page.setViewportSize({ width: 360, height: 377 });
  await expectFieldInReach(adjustment);
  await expect(button("Add line")).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole("radio", { name: "Discount / refund" }))
    .toBeChecked();
  await button("Add line").tap();
  await page.setViewportSize({ width: 360, height: 720 });
  await expect(page.getByText("Rabatt", { exact: true })).toBeVisible();
  await expect(lines).toHaveCount(1);
  await expect(page.getByText("SEK -181", { exact: true })).toBeVisible();
  await expect(button("Mark reviewed")).toBeInViewport({ ratio: 1 });
  await button("Mark reviewed").tap();
  await expect(rows).toContainText("SEK -181");
  await expect(page.getByText("All reviewed", { exact: true })).toBeVisible();
  await expect(rows).toContainText("6 items · 1 adjustment");
  await expect(rows).toContainText("09:48");
  await button("Sync now").tap();
  await expect.poll(() =>
    page.evaluate(() =>
      Reflect.get(window, "publishedChat")?.receiptAdjustments[0]?.amount
    )
  ).toBe("4.5");
  await expect(page.getByText(/ChatGPT updated/)).toBeVisible();
  const projection = await page.evaluate(() =>
    Reflect.get(window, "publishedChat")
  );
  expect(projection.receipts).toMatchObject([{
    time: "09:48",
    date: "2026-12-27",
    printedTotal: "-192",
  }]);
  expect(projection.receiptPurchaseLines).toHaveLength(6);
  expect(projection.receiptPurchaseLines).toContainEqual(
    expect.objectContaining({
      description: "Latte",
      categoryId: "cat-coffee",
      lineTotal: "-32",
    }),
  );
  expect(projection.receiptPurchaseLines).toContainEqual(
    expect.objectContaining({ description: "Bröd", lineTotal: "-25.5" }),
  );
  expect(projection.receiptPurchaseLines).toContainEqual(
    expect.objectContaining({ description: "Kaffe", categoryId: "cat-coffee" }),
  );
  await button("Expenses").tap();
  await expect(page.getByRole("group", { name: "Money summary" }))
    .toContainText("-195.50");
  const receipt = page.locator("[data-receipt-group-id]");
  await expect(receipt).toContainText("6 items · 1 adjustment");
  await receipt.getByText("ICA Nära", { exact: true }).tap();
  await expect(receipt.getByRole("listitem")).toContainText([
    "Bröd",
    "蛋糕",
    "Kaffe",
    "Latte",
    "Mjölk",
    "Ägg",
    "Rabatt",
  ]);
  const target = receipt.getByRole("button", { name: /Ägg/ });
  await target.tap();
  await expect(lines.nth(5)).toBeFocused();
  await expect(lines.nth(5)).toBeInViewport({ ratio: 1 });
  await expect(button("Mark reviewed")).toHaveCount(0);
  await page.goBack();
  await expect(target).toBeFocused();
  await expect(target).toBeInViewport({ ratio: 1 });
});
