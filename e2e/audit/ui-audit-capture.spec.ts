import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Locator, Page } from "@playwright/test";
import { expect, test } from "../playwright.ts";
import { ONE_PIXEL_PNG } from "../support/fixtures.ts";
import {
  installRecoveryDrive,
  returnFromChat,
} from "../support/recovery-drive.ts";

const output = process.env.AUDIT_OUTPUT_DIR ?? ".e2e-artifacts/ui-audit";
mkdirSync(output, { recursive: true });

const sizes = [[360, 740], [390, 844], [430, 920]];
if (process.env.AUDIT_EXTRA_VIEWPORTS) sizes.push([320, 568], [1280, 800]);

async function open(
  context: BrowserContext,
  options: { chat?: boolean; scan?: boolean } = {},
) {
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const { width } = page.viewportSize()!;
  const button = (name: string | RegExp) =>
    page.getByRole("button", { name, exact: typeof name === "string" });
  const press = async (target: Locator | string) => {
    const control = typeof target === "string" ? button(target) : target;
    if (width < 720) await control.tap();
    else await control.click();
  };
  const heading = (name: string) =>
    expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  const text = (name: string) =>
    page.getByRole("textbox", { name, exact: true });
  const snap = async (name: string, primary?: Locator) => {
    const path = join(output, `${width}-${name}.png`);
    // Capture what fits on the phone *before* Playwright scrolls to the next action.
    await page.screenshot({ path, animations: "disabled" });
    expect(errors, name).toEqual([]);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
      name,
    ).toBeLessThanOrEqual(width);
    if (width < 720) {
      // A sticky footer can be fully on screen but float above the bottom
      // navigation when a page is short or the user reaches the last field.
      const gaps = await page.locator("main .ds-sticky-action-bar:visible")
        .evaluateAll((bars) => {
          const nav = document.querySelector(".ds-navigation")
            ?.getBoundingClientRect();
          const edge = nav?.height ? nav.top : innerHeight;
          return bars.map((bar) =>
            Math.abs(edge - bar.getBoundingClientRect().bottom)
          );
        });
      for (const gap of gaps) {
        expect(gap, name + " action bar gap").toBeLessThanOrEqual(1);
      }
    }
    if (primary) {
      await expect(primary).toBeInViewport({ ratio: 1 });
      expect(
        await primary.evaluate((el) => {
          const rect = el.getBoundingClientRect();
          return el.contains(
            document.elementFromPoint(
              rect.x + rect.width / 2,
              rect.y + rect.height / 2,
            ),
          );
        }),
        `${name} primary action is covered`,
      ).toBe(true);
    }
  };

  await page.clock.setFixedTime(new Date(2026, 11, 27, 12));
  if (options.chat) await installRecoveryDrive(page, false, true);
  if (options.scan) await fakeScan(page);
  await page.goto("./");
  await heading("Start tracking expenses");
  const create = async (capture = false) => {
    await press("Create first project");
    await heading("Create project");
    if (capture) await snap("create-project");
    await text("Project name").fill("Personal");
    if (capture) await snap("create-filled", button("Save project"));
    await press("Save project");
    await heading("Expenses");
  };
  return { page, button, press, heading, text, snap, create };
}

async function fakeScan(page: Page) {
  await page.route(
    "https://generativelanguage.googleapis.com/**",
    async (route) => {
      const req = route.request();
      if (req.method() === "GET" && req.url().includes("/models?")) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            models: [{
              name: "models/gemini-2.5-flash",
              baseModelId: "gemini-2.5-flash",
              displayName: "Gemini 2.5 Flash",
              capabilities: {
                "image-input": true,
                "content-generation": true,
                "structured-output": true,
              },
              supportedGenerationMethods: ["generateContent"],
              inputModalities: ["image"],
              supportedResponseFormats: ["application/json"],
            }],
          }),
        });
        return;
      }
      if (
        req.method() === "POST" && req.url().includes(":generateContent")
      ) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            candidates: [{
              content: {
                parts: [{
                  text: JSON.stringify({
                    currency: "SEK",
                    date: "2026-12-27",
                    lines: [{
                      amount: "120",
                      categoryId: "category-uncategorized",
                      description: "Lunch Special",
                      direction: "outflow",
                      kind: "purchase",
                      rationale:
                        "The visible lunch item is a purchase outflow.",
                      selected: true,
                    }],
                    merchant: "Downtown Cafe",
                    mismatch: null,
                    printedTotal: "120",
                    schemaVersion: "receipt.v2",
                    uncertainty: [],
                  }),
                }],
              },
            }],
          }),
        });
        return;
      }
      await route.fulfill({ status: 404, body: "Not found" });
    },
  );
}
for (const [width, height] of sizes) {
  test.describe(`${width}x${height}`, () => {
    test.use({
      viewport: { width, height },
      isMobile: width < 720,
      hasTouch: width < 720,
    });

    test("inbox review", async ({ isolatedContext }) => {
      const { page, snap, press, heading, button } = await open(
        isolatedContext,
        { chat: true },
      );
      await press("Connect Google Drive");
      await heading("Google Drive sync");
      await press("Connect Google Drive");
      await expect(page.getByText("Synced", { exact: true })).toBeVisible();
      await press("Expenses");
      await heading("Expenses");
      await page.waitForFunction(() => Reflect.get(window, "inboxReads") > 0);
      await returnFromChat(page);
      const summary = button(/6 entries added by AI/);
      await expect(summary).toContainText("星巴克", { timeout: 8000 });
      await snap("inbox-arrival", summary);
      await press(summary);
      const list = page.getByRole("list", { name: "Recent AI activity" });
      await expect(list.getByRole("listitem")).toHaveCount(6);
      const latest = list.getByRole("listitem").filter({ hasText: "星巴克" });
      const category = latest.getByRole("button", { name: /Category:/ });
      await snap("inbox", category);
      await press(category);
      const coffee = page.getByRole("dialog").getByRole("button", {
        name: "Coffee 咖啡",
      });
      await expect(coffee).toBeVisible();
      await snap("inbox-category", coffee);
      await press(coffee);
      await expect(latest).toContainText("Coffee");
      await snap("inbox-corrected", button("Sync now"));
      await press("Sync now");
      await expect(page.getByText(/ChatGPT updated/)).toBeVisible();
      await snap("inbox-synced");
    });

    test("spending and entry", async ({ isolatedContext }) => {
      const { page, snap, press, heading, text, button, create } = await open(
        isolatedContext,
      );
      await snap("welcome", button("Create first project"));
      await create(true);
      await snap("expenses-empty", button("Add"));
      await press("Add");
      await heading("New expense");
      await snap("manual-empty", text("Amount"));
      const merchant = page.getByRole("searchbox", { name: "Merchant" });
      await text("Amount").fill("450");
      await merchant.fill("Nordic Market");
      await text("Description").fill("Weekly grocery shopping");
      await snap("manual-filled", button("Save + next"));
      await press("Save + next");
      await expect(text("Amount")).toHaveValue("");
      await snap("manual-next", text("Amount"));
      await text("Amount").fill("85,50");
      await merchant.fill("Espresso House");
      await press("Save expense");
      const list = page.getByRole("list", { name: "Expenses" });
      await expect(list.getByRole("button")).toHaveCount(2);
      await expect(page.getByRole("group", { name: "Money summary" }))
        .toContainText("SEK -535.50");
      await snap("expenses-saved", list.getByRole("button").first());
      await press("Breakdown");
      await expect(page.getByRole("list", { name: "Category totals" }))
        .toContainText("SEK -535.50");
      await snap("expenses-breakdown");
      await press("Breakdown");
      await press("Filters");
      await expect(page.getByRole("dialog", { name: "Filters" })).toBeVisible();
      await snap("expenses-filters", button("Apply filters"));
      await press("Close");
      await press(list.getByRole("button", { name: /Nordic Market/ }));
      await heading("Edit expense");
      await snap("expense-edit", button("Save expense"));
    });
    test("organize projects and categories", async ({ isolatedContext }) => {
      const { page, snap, press, heading, button, text, create } = await open(
        isolatedContext,
      );
      await create();
      await press("Organize");
      await heading("Organize");
      await snap("categories", button("Create category"));
      for (
        const name of [
          "Food",
          "Transport",
          "Household essentials 家用",
          "Entertainment",
        ]
      ) {
        await press("Create category");
        await text("Category name").fill(name);
        if (name === "Food") {
          await snap("category-editor", button("Save category"));
        }
        await press("Save category");
        await expect(button("Edit " + name)).toBeVisible();
      }
      await press("More actions for Transport");
      await snap("category-actions");
      await press(page.getByText("Projects", { exact: true }));
      await snap("projects", button("Create project"));
      await press("Edit Personal");
      await heading("Edit project");
      await snap("project-editor");
      await press("Cancel");
      await press("Create project");
      await text("Project name").fill("Trip to Tokyo");
      await press("Save project");
      await expect(button("Edit Trip to Tokyo")).toBeVisible();
      await snap("projects-multiple");
    });

    test("settings and backup", async ({ isolatedContext }) => {
      const { page, snap, press, heading, button, create } = await open(
        isolatedContext,
      );
      await create();
      await press("Settings");
      await heading("Settings");
      await snap("settings");
      for (
        const [label, title, name] of [
          ["Google Drive and sync", "Google Drive sync", "drive"],
          ["AI assistant (MCP)", "AI assistant (MCP)", "chat"],
          ["Receipt scanning", "Gemini receipt scanning", "scanning"],
          ["Preferences", "Preferences", "preferences"],
          ["Import and export", "Import & export", "backup"],
          ["Data and privacy", "Data and privacy", "privacy"],
          ["About", "About", "about"],
        ]
      ) {
        await press("Open " + label);
        await heading(title);
        await snap("settings-" + name);
        if (name === "privacy") {
          await press("Delete data in this browser");
          const dialog = page.getByRole("dialog", {
            name: "Delete data in this browser?",
          });
          await expect(dialog).toContainText(/unsynced/i);
          const cancel = dialog.getByRole("button", { name: "Cancel" });
          await snap("delete-warning", cancel);
          await press(cancel);
        }
        await press("Back");
        await heading("Settings");
      }
    });

    test("receipt scan and review", async ({ isolatedContext }) => {
      const { page, snap, press, heading, text, button, create } = await open(
        isolatedContext,
        { scan: true },
      );
      await create();
      await press("Add");
      await press("Scan receipt");
      await expect(button("Continue to scan")).toBeVisible();
      await snap("scan-disclosure");
      await press("Continue to scan");
      await expect(button("Choose image")).toBeVisible();
      await snap("scan");
      await press("Options");
      await expect(button("Hide options")).toBeVisible();
      await snap("scan-options");
      await press("Hide options");
      await page.getByLabel("Receipt image file").setInputFiles({
        name: "receipt.png",
        mimeType: "image/png",
        buffer: ONE_PIXEL_PNG,
      });
      await expect(page.getByAltText("Selected receipt preview")).toBeVisible();
      await snap("scan-preview");
      await press("Scan with AI");
      await expect(page.getByRole("dialog", { name: "Set up Gemini" }))
        .toBeVisible();
      await snap("scan-setup");
      await text("API key").fill("e2e-test-placeholder");
      await snap("scan-key", button("Save and continue"));
      await press("Save and continue");
      // The configured default model can start the scan directly after setup.
      await heading("Review receipt");
      await heading("Downtown Cafe");
      await snap("receipt-review");
      await press("Edit details");
      await expect(page.getByRole("dialog", { name: "Edit receipt details" }))
        .toBeVisible();
      await snap("receipt-details", button("Save details"));
      await press("Cancel");
      await press("Edit Lunch Special");
      await expect(page.getByRole("dialog", { name: "Edit receipt line" }))
        .toBeVisible();
      await snap("receipt-line", button("Save line"));
      await press("Cancel");
    });
  });
}
