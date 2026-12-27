import type { Page } from "@playwright/test";
import { executeMcpTool, type McpToolContext } from "../../server/mcp-tools.ts";
import { createTestDatabase } from "../../server/test-database.ts";
import {
  McpInboxOperationSchema,
  McpSnapshotSchema,
} from "../../src/domain/mcp/index.ts";
import { createTestClock } from "../../src/test-support/clock.ts";
import { expect } from "../playwright.ts";

// Exercise the real read/write boundary between photo transcription and
// phone ingestion. Drive and the transcription are synthetic.
export async function queueChatReceipt(page: Page) {
  const snapshot = McpSnapshotSchema.parse(
    await page.evaluate(() => Reflect.get(window, "publishedChat")),
  );
  const { mcpStore, dispose } = await createTestDatabase();
  let nextId = 0;
  try {
    const ctx: McpToolContext = {
      userEmail: "test@example.com",
      mcpStore,
      getDriveState: async () => ({ status: "ok", snapshot }),
      // Deliberately sort opposite to insertion order, like unrelated UUIDs.
      randomId: (prefix) => prefix + "-" + (999 - ++nextId),
      now: createTestClock("2026-12-27T09:00:00.000Z").now,
    };
    const date = "2026-12-27";
    const receipt = {
      merchant: "ICA Nära",
      time: "09:48",
      printedTotal: "192,00",
      labels: ["Bröd", "蛋糕", "Kaffe", "Latte", "Mjölk", "Ägg"],
    };
    const context = await executeMcpTool(
      "get_entry_context",
      { date, receipt },
      ctx,
    );
    expect(context.structuredContent?.receipt).toMatchObject({
      projectId: "project-se",
      currency: "SEK",
      possibleDuplicates: [],
    });
    const result = await executeMcpTool("add_receipt", {
      projectId: "project-se",
      date,
      time: receipt.time,
      merchant: receipt.merchant,
      printedTotal: receipt.printedTotal,
      idempotencyKey: "receipt-photo",
      purchaseLines: receipt.labels.map((description) => ({
        description,
        lineTotal: "32,00",
        ...(description === "Kaffe" ? { categoryId: "cat-coffee" } : {}),
      })),
    }, ctx);
    expect(result.structuredContent).toMatchObject({
      status: "queued",
      totalCheck: "verified",
      entry: { linesTotal: "-192", purchaseLineCount: 6 },
    });
    const rows = await mcpStore.listInbox(ctx.userEmail);
    expect(rows).toHaveLength(1);
    const { payload } = rows[0];
    const operation = McpInboxOperationSchema.parse(JSON.parse(payload));
    expect(operation.opType).toBe("add_receipt");
    await page.evaluate(
      (raw) => Reflect.get(window, "queueAi")([JSON.parse(raw)]),
      payload,
    );
  } finally {
    await dispose();
  }
}
