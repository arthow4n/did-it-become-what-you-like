import { expect, test } from "./playwright.ts";

test.use({
  viewport: { width: 360, height: 740 },
  hasTouch: true,
  isMobile: true,
});

test("two receipt items, a discount and a deposit survive reload and balance exactly", async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const modal = page.getByRole("dialog");
  const field = (name: RegExp) => modal.getByRole("textbox", { name });
  await page.clock.setFixedTime(new Date(2026, 11, 27, 12));
  await page.goto("/");
  await button("Create first project").tap();
  await page.getByRole("textbox", { name: "Project name" }).fill("Sweden");
  await button("Save project").tap();
  await page.getByRole("heading", { name: "Expenses", exact: true }).waitFor();
  await button("Add").tap();
  await button("Enter receipt manually").tap();
  await button("Edit details").tap();
  await field(/Merchant/).fill("ICA Mariehamn");
  await field(/Total paid/).fill("99,9");
  await button("Save details").tap();
  for (
    const [description, amount] of [["Gurkmeja", "32,40"], [
      "原味優格 Äpple",
      "70",
    ]]
  ) {
    await button("Add item").tap();
    await expect(field(/Amount paid/)).toHaveValue("");
    await field(/Description/).fill(description);
    await field(/Amount paid/).fill(amount);
    if (description === "Gurkmeja") {
      await field(/Quantity/).fill("3");
      await field(/Unit price/).fill("10,8");
    }
    await button("Save line").tap();
    await expect(page.getByText(description, { exact: true })).toBeVisible();
  }
  for (const [name, amount] of [["Rabatt", "5"], ["Pant", "2,50"]]) {
    await button("Add adjustment").tap();
    await field(/Description/).fill(name);
    if (name === "Pant") await modal.getByText("Extra charge").tap();
    await field(/Adjustment amount/).fill(amount);
    await button("Save line").tap();
    await expect(page.getByText(name, { exact: true })).toBeVisible();
  }
  await page.reload();
  await expect(page.getByText("3 × 10.8")).toBeVisible();
  await expect(page.getByText("SEK +5", { exact: true })).toBeVisible();
  await expect(page.getByText("SEK -2.50", { exact: true })).toBeVisible();
  await expect(page.getByText("SEK -99.90", { exact: true })).toHaveCount(2);
  await button("Save receipt with 4 lines").tap();
  await expect(page.getByRole("group", { name: "Money summary" }))
    .toContainText("SEK -99.90");
  await page.reload();
  await expect(page.getByRole("group", { name: "Money summary" }))
    .toContainText("SEK -99.90");
  await expect(page.locator("[data-receipt-group-id]")).toHaveCount(1);
  const group = page.locator("[data-receipt-group-id]");
  await expect(group).toContainText("2 items · 2 adjustments");
  await expect(group.getByRole("listitem")).toContainText([
    "Gurkmeja",
    "原味優格 Äpple",
    "Rabatt",
    "Pant",
  ]);
  expect(errors).toEqual([]);
});

test("offline catalog article reuse follows the saved item and size", async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const modal = page.getByRole("dialog");
  const field = (name: RegExp) => modal.getByRole("textbox", { name });
  await page.goto("/");
  await button("Create first project").tap();
  await page.getByRole("textbox", { name: "Project name" }).fill("Sweden");
  await button("Save project").tap();
  await page.getByRole("heading", { name: "Expenses", exact: true }).waitFor();
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("did-it-become-what-you-like");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const tx = db.transaction("records", "readwrite");
    const now = "2026-01-01T00:00:00.000Z";
    const meta = { status: "verified", updatedAt: now, sources: [] };
    for (const [value, rawText] of [["001", "1 L"], ["002", "2 L"]]) {
      const id = "synthetic-" + value;
      tx.objectStore("records").put({
        key: id,
        value: {
          id,
          schemaVersion: 1,
          type: "product",
          name: "Testmilk",
          variant: "Plain",
          package: { rawText },
          externalReferences: [{
            kind: "article_number",
            scope: "retailer:ica",
            value,
          }],
          fieldMeta: {
            name: meta,
            variant: meta,
            package: meta,
            externalReferences: meta,
          },
          createdAt: now,
          updatedAt: now,
        },
      });
    }
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    db.close();
  });
  await isolatedContext.setOffline(true);
  await button("Add").tap();
  await button("Enter receipt manually").tap();
  await button("Edit details").tap();
  await field(/Merchant/).fill("ICA Test");
  await field(/Total paid/).fill("16,90");
  await button("Save details").tap();
  await button("Add item").tap();
  await field(/Description/).fill("Testmilk Plain 1 L Art.nr 001");
  await field(/Amount paid/).fill("16,90");
  await button("Save line").tap();
  await page.getByRole("button", { name: /Save receipt with 1 item/ }).tap();
  await page.locator("[data-receipt-group-id]").getByRole("button", {
    name: /Testmilk/,
  }).tap();
  const line = page.locator("[data-receipt-line-id]");
  await expect(line).toContainText(
    "Catalog match · Testmilk · Plain · 1 L · Art. 001",
  );
  for (
    const [description, expected] of [["Testmilk Plain", ""], [
      "Testmilk Plain 2 L Art.nr 002",
      "2 L · Art. 002",
    ]]
  ) {
    await line.getByRole("button", { name: "Edit" }).tap();
    await modal.getByLabel("Description").fill(description);
    await button("Save changes").tap();
    await expect(line.getByText(description, { exact: true })).toBeVisible();
    await expect(line).toContainText("SEK -16.90");
    if (expected) await expect(line).toContainText(expected);
    else await expect(line).not.toContainText("Catalog match");
  }
  await page.screenshot({ path: ".e2e-artifacts/reuse.png" });
});
