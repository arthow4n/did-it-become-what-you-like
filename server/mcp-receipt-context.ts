import { receiptArticleMatcher } from "../src/domain/barcodes/receipt-reuse.ts";
import { z } from "zod";
import type { McpOverlayResult } from "../src/domain/mcp/index.ts";
import { expandExpenseRecords } from "../src/domain/queries/index.ts";
import {
  CurrencyCodeSchema,
  NonEmptyTextSchema,
  TimeOfDaySchema,
} from "../src/domain/schema/index.ts";
import { EntryDecimal, normalize } from "./mcp-entry-values.ts";

export const ReceiptClues = z.object({
  merchant: NonEmptyTextSchema.optional(),
  time: TimeOfDaySchema.optional(),
  currency: CurrencyCodeSchema.optional(),
  printedTotal: EntryDecimal.optional(),
  labels: z.array(NonEmptyTextSchema).min(1).max(200),
}).strict();

type Clues = z.infer<typeof ReceiptClues>;
type History = {
  categoryId: string;
  shop: string;
  purchase: string;
};

function keywords(label: string) {
  // A package size, price or article number alone cannot classify a product.
  return new Set(
    label.split(" ").filter((word) => word.length >= 3 && !/\d/u.test(word)),
  );
}

function categoryFor(
  index: number,
  rows: History[],
  basis: "item" | "shared words",
  sameShop = false,
) {
  const purchases = new Set(rows.map((r) => r.purchase)).size;
  if (!purchases) return { index, basis: "unknown" };
  const id = rows[0].categoryId;
  if (rows.some((row) => row.categoryId !== id)) {
    return { index, basis: "mixed", purchases };
  }
  // Matching a brand or size word can still suggest the wrong type of item.
  // Distinguish contextual clues from a specific item the owner has classified.
  if (basis === "shared words" || (!sameShop && purchases === 1)) {
    return { index, basis, purchases, candidateCategoryId: id };
  }
  return { index, basis, purchases, categoryId: id };
}

function possibleDuplicates(
  receipt: Clues,
  overlay: McpOverlayResult,
  projectId?: string,
  currency?: string,
  date?: string,
) {
  const { merchant, time, printedTotal } = receipt;
  if (!projectId || !date || !printedTotal) return [];
  const shop = normalize(merchant);
  const matches = [];
  for (const row of [...overlay.source.receipts, ...overlay.source.expenses]) {
    const parent = "printedTotal" in row;
    if (!parent && row.receiptId) continue;
    if (
      row.projectId !== projectId || row.date !== date ||
      row.currency !== currency
    ) continue;
    const total = parent ? row.printedTotal : row.amount;
    if (total.replace(/^-/, "") !== printedTotal.replace(/^-/, "")) continue;
    const sameMinute = time && row.time &&
      time.slice(0, 5) === row.time.slice(0, 5);
    if (!sameMinute && (!shop || shop !== normalize(row.merchant))) continue;
    matches.push({
      recordId: row.id,
      kind: parent ? "receipt" : "expense",
      pending: (parent ? overlay.pendingReceiptIds : overlay.pendingExpenseIds)
        .has(row.id),
    });
    if (matches.length === 3) break;
  }
  return matches;
}

// Compute all line hints in one pass over the purchase history. The caller
// gets category IDs and evidence counts, never previous notes or old prices.
export function receiptContext(
  receipt: Clues,
  overlay: McpOverlayResult,
  project?: { id: string; defaultCurrency: string },
  date?: string,
) {
  const shop = normalize(receipt.merchant);
  const currency = receipt.currency ?? project?.defaultCurrency;
  const labels = receipt.labels.map(normalize);
  const exact = new Map(
    labels.filter(Boolean).map((label) => [label, [] as History[]]),
  );
  const words = new Map(
    labels.flatMap((label) => [...keywords(label)]).map(
      (word) => [word, [] as History[]],
    ),
  );
  const categories = new Set(
    overlay.source.categories.filter((c) => !c.archived && !c.system).map((c) =>
      c.id
    ),
  );
  if (project) {
    for (const row of expandExpenseRecords(overlay.source)) {
      if (
        row.projectId !== project.id || row.currency !== currency ||
        row.source === "adjustment" || !row.amount.startsWith("-") ||
        !categories.has(row.categoryId)
      ) continue;
      const label = normalize(row.description);
      const entry = {
        categoryId: row.categoryId,
        purchase: row.receiptId
          ? "receipt:" + row.receiptId
          : "expense:" + row.id,
        shop: normalize(row.merchant),
      };
      exact.get(label)?.push(entry);
      for (const token of keywords(label)) words.get(token)?.push(entry);
    }
  }
  const categoryHints = labels.map((label, index) => {
    const matches = exact.get(label);
    if (matches?.length) {
      const sameShop = shop ? matches.filter((row) => row.shop === shop) : [];
      return categoryFor(
        index,
        sameShop.length ? sameShop : matches,
        "item",
        sameShop.length > 0,
      );
    }
    const related: History[] = [];
    for (const token of keywords(label)) {
      const candidates = words.get(token) ?? [];
      if (
        new Set(candidates.map((r) => r.purchase)).size >= 2 &&
        candidates.every((r) => r.categoryId === candidates[0].categoryId)
      ) related.push(...candidates);
    }
    return categoryFor(index, related, "shared words");
  });
  const matcher = overlay.pendingOps.length < 1000
    ? receiptArticleMatcher({
      ...overlay,
      receipts: overlay.source.receipts,
      purchaseLines: overlay.source.receiptPurchaseLines,
    }, receipt.merchant)
    : undefined;
  return {
    projectId: project?.id,
    currency,
    lines: categoryHints.map((hint, index) => {
      const match = matcher?.match(receipt.labels[index]);
      if (!match) return hint;
      return {
        ...hint,
        catalogMatch: {
          productId: match.product.id,
          scope: match.identifier.scope,
          articleNumber: match.identifier.normalizedValue,
          evidence: match.evidence,
        },
      };
    }),
    possibleDuplicates: possibleDuplicates(
      receipt,
      overlay,
      project?.id,
      currency,
      date,
    ),
  };
}
