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

test("startup avoids JavaScript evaluation under the app script policy", async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      if (event.blockedURI === "eval") {
        document.documentElement.dataset.evalViolation = event.sourceFile;
      }
    });
  });
  // Vite strips the release policy for hot reload. Allow the dev inline
  // bootstrap here while retaining the release restriction on JS evaluation.
  await page.route("**/did-it-become-what-you-like/", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      headers: {
        ...response.headers(),
        "Content-Security-Policy":
          "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://accounts.google.com/gsi/client",
      },
    });
  });
  const result = await page.goto("./");
  expect(result?.headers()["content-security-policy"]).toContain("script-src");
  await expect(page.getByRole("button", { name: "Create first project" }))
    .toBeVisible();
  expect(await page.locator("html").getAttribute("data-eval-violation"))
    .toBeNull();
});

test("an unresponsive storage connection recovers in the same page with the ledger intact", async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await page.goto("./");
  await button("Create first project").click();
  await page.getByRole("textbox", { name: "Project name" }).fill("Sweden");
  await button("Save project").click();
  await button("Manual").click();
  await page.getByRole("textbox", { name: "Amount", exact: true }).fill(
    "45.50",
  );
  await button("Save expense").click();
  const list = page.getByRole("list", { name: "Expenses" });
  await expect(list).toContainText("SEK -45.50");
  // A new document would get the same unresponsive first request again.
  await page.addInitScript(() => {
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (...args) {
      if (args[0] === "did-it-become-what-you-like") {
        IDBFactory.prototype.open = open;
        return new EventTarget() as IDBOpenDBRequest;
      }
      return open.apply(this, args);
    };
  });
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Loading local data", exact: true }),
  ).toBeVisible();
  await expect(list).toContainText("SEK -45.50", { timeout: 18000 });
  await expect(list.getByRole("button")).toHaveCount(1);
});
