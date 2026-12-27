import { expect, test } from "./playwright.ts";

test.use({ viewport: { width: 360, height: 640 } });

test("a local records read failure offers a clean retry and keeps the existing ledger", async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await page.goto("/");
  await button("Create first project").click();
  await page.getByRole("textbox", { name: "Project name" }).fill("Sweden 田");
  await button("Save project").click();
  await button("Manual").click();
  await page.getByRole("textbox", { name: "Amount", exact: true }).fill(
    "45.50",
  );
  await button("Save expense").click();
  const list = page.getByRole("list", { name: "Expenses" });
  await expect(list).toContainText("SEK -45.50");
  await page.addInitScript(() => {
    const getAll = IDBObjectStore.prototype.getAll;
    IDBObjectStore.prototype.getAll = function (...args) {
      if (this.name === "records" && this.transaction.mode === "readwrite") {
        IDBObjectStore.prototype.getAll = getAll;
        throw new DOMException("Private merchant details", "AbortError");
      }
      return getAll.apply(this, args);
    };
  });
  await page.reload();
  await expect(page.getByRole("heading", { name: "Couldn’t open local data" }))
    .toBeVisible();
  await expect(page.getByText("Private merchant details")).toHaveCount(0);
  await expect(page.getByText("Loading local data")).toHaveCount(0);
  await button("Try again").click();
  await expect(list).toContainText("SEK -45.50");
  await expect(page.getByRole("combobox", { name: "Project", exact: true }))
    .toHaveValue("Sweden 田");
});
