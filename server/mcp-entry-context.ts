import { z } from "zod";
import type { McpOverlayResult } from "../src/domain/mcp/index.ts";
import {
  compareExpenseTimelineEntries,
  expandExpenseRecords,
  expenseDateForLocalNow,
  type ExpenseListItem,
  expenseTimeForLocalNow,
} from "../src/domain/queries/index.ts";
import {
  CalendarDateSchema,
  CurrencyCodeSchema,
  StableIdSchema,
} from "../src/domain/schema/index.ts";
import { ReceiptClues, receiptContext } from "./mcp-receipt-context.ts";
import { EntryDecimal, normalize } from "./mcp-entry-values.ts";

const EntryHint = z.object({
  merchant: z.string().trim().min(1).max(240).optional(),
  description: z.string().trim().min(1).max(240).optional(),
  amount: EntryDecimal.optional(),
  currency: CurrencyCodeSchema.optional(),
  repeat: z.union([z.enum(["last", "usual", "yesterday"]), CalendarDateSchema])
    .optional(),
}).strict();

const TimeZone = z.string().max(80).refine((value) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return value.trim().length > 0;
  } catch {
    return false;
  }
}, "Provide a known IANA time zone or omit timeZone.");

// Apps SDK sends this optional hint on tools/call. Pick only the timezone,
// never echo coordinates, use it for authorization, or persist the hint.
export function clientTimeZone(meta: unknown): string | undefined {
  if (!meta || typeof meta !== "object" || !("openai/userLocation" in meta)) {
    return;
  }
  const location = meta["openai/userLocation"];
  if (!location || typeof location !== "object" || !("timezone" in location)) {
    return;
  }
  const parsed = TimeZone.safeParse(location.timezone);
  return parsed.success ? parsed.data : undefined;
}

export const EntryContextInput = z.object({
  receipt: ReceiptClues.optional(),
  items: z.array(EntryHint).min(1).max(30).optional(),
  projectId: StableIdSchema.optional(),
  date: CalendarDateSchema.optional(),
  timeZone: TimeZone.optional(),
}).strict().refine(
  (value) => !value.receipt || !value.items,
  "Use receipt for a photo or items for standalone purchases, not both.",
);

export const ENTRY_CONTEXT_TOOL = {
  name: "get_entry_context",
  description:
    "First step for logging. One private lookup returns active project/category IDs, local dates and per-item category hints from past and pending purchases. For a photo use receipt with the printed details and purchase labels in order. For standalone expenses use items. No writes or separate list calls.",
  inputSchema: {
    type: "object",
    properties: {
      receipt: {
        type: "object",
        description:
          "One photographed receipt. Put the printed date at the top level. Send the header once and each product label in purchase order. Exclude adjustments, tax and payment rows. Returns receipt.lines keyed by zero-based index and possibleDuplicates for the whole purchase.",
        properties: {
          merchant: {
            type: "string",
            description: "Shop as printed, including a legible branch.",
          },
          time: {
            type: "string",
            description: "Printed local time, HH:mm or HH:mm:ss.",
          },
          currency: {
            type: "string",
            description: "Printed ISO currency code if known.",
          },
          printedTotal: {
            type: "string",
            description: "Final paid amount as printed, e.g. 45,90.",
          },
          labels: {
            type: "array",
            minItems: 1,
            maxItems: 200,
            items: { type: "string", minLength: 1, maxLength: 500 },
            description:
              "Original product descriptions only. Preserve order and repeated lines.",
          },
        },
        required: ["labels"],
        additionalProperties: false,
      },
      items: {
        type: "array",
        minItems: 1,
        maxItems: 30,
        description:
          "One hint per standalone purchase, in order. Separate merchant from item words when possible. A single clue can match either field. Omit unknowns. Do not send the whole chat.",
        items: {
          type: "object",
          properties: {
            repeat: {
              type: "string",
              description:
                "Only when asked to repeat a purchase. Use 'last' for another like the latest match, 'usual' for a recurring purchase, 'yesterday' or YYYY-MM-DD for a specific prior day. Send the item/shop clues and any new price. The top-level date is the NEW purchase date.",
            },
            merchant: {
              type: "string",
              maxLength: 240,
              description: "Shop or short name, e.g. ICA.",
            },
            description: {
              type: "string",
              maxLength: 240,
              description: "Item or service words, e.g. 咖啡 or lunch.",
            },
            amount: {
              type: "string",
              description:
                "Known signed decimal for duplicate checks, e.g. -39.5 for a purchase.",
            },
            currency: {
              type: "string",
              description: "Explicit currency code only, e.g. SEK.",
            },
          },
          additionalProperties: false,
        },
      },
      projectId: {
        type: "string",
        description: "Limit to a known active project. Omit to discover.",
      },
      date: {
        type: "string",
        description:
          "Known purchase date YYYY-MM-DD. Takes precedence over timeZone.",
      },
      timeZone: {
        type: "string",
        description:
          "Known current IANA zone, e.g. Europe/Stockholm. Omit if unknown. Overrides the optional client hint.",
      },
    },
    additionalProperties: false,
  },
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
} as const;

// Reconstruct the local wall clock before applying the same boundary as the
// phone. The Worker clock and the snapshot's timestamp are both UTC.
export function expenseDateHints(
  now: Date,
  boundary: string,
  timeZone?: string,
) {
  if (!timeZone) return {};
  const values = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const component = (name: string) =>
    Number(values.find((part) => part.type === name)?.value);
  const local = new Date(
    component("year"),
    component("month") - 1,
    component("day"),
    component("hour"),
    component("minute"),
  );
  return {
    defaultDate: expenseDateForLocalNow(local, boundary),
    localDate: expenseDateForLocalNow(local, "00:00"),
    localTime: expenseTimeForLocalNow(local),
  };
}

function matches(text: string, clue: string) {
  if (!clue) return false;
  // Do not match ICA inside "America". CJK words need no spaces.
  return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(clue)
    ? text.includes(clue)
    : (" " + text + " ").includes(" " + clue + " ");
}

type Match = { item: ExpenseListItem; merchant: string; description: string };

function purchaseKey(item: ExpenseListItem) {
  return item.receiptId ? "receipt:" + item.receiptId : "expense:" + item.id;
}

function matchingHistory(
  hint: z.infer<typeof EntryHint>,
  history: Match[],
  projectCurrency: string | undefined,
) {
  const merchant = normalize(hint.merchant);
  const description = normalize(hint.description);
  const byShop = merchant
    ? history.filter((row) => matches(row.merchant, merchant))
    : [];
  if (description && merchant) {
    const exact = byShop.filter((row) => matches(row.description, description));
    if (exact.length) return { rows: exact, matchedBy: "merchant and item" };
    // A specific item can be more informative than a supermarket name.
    // Don't transfer a different shop's project or currency across a trip.
    if (projectCurrency) {
      const byItem = history.filter((row) =>
        matches(row.description, description) &&
        row.item.currency === (hint.currency ?? projectCurrency)
      );
      if (
        new Set(byItem.map((row) => purchaseKey(row.item))).size >= 2 &&
        byItem.every((row) =>
          row.item.categoryId === byItem[0].item.categoryId
        ) &&
        byShop.every((row) => row.item.currency === byItem[0].item.currency)
      ) {
        return { rows: byItem, matchedBy: "item" };
      }
    }
  }
  if (byShop.length) return { rows: byShop, matchedBy: "merchant" };
  // A spoken name doesn't tell us which field held it on previous visits.
  // Search the other field only if the expected one produced no match.
  if (Boolean(merchant) !== Boolean(description)) {
    const clue = merchant || description;
    const items = history.filter((row) => matches(row.description, clue));
    if (items.length) return { rows: items, matchedBy: "item" };
    if (!merchant) {
      const shops = history.filter((row) => matches(row.merchant, clue));
      if (shops.length) return { rows: shops, matchedBy: "merchant" };
    }
  }
  return { rows: [], matchedBy: undefined };
}

function evidenceFor(
  hint: z.infer<typeof EntryHint>,
  history: Match[],
  projectCurrency: string | undefined,
) {
  const { rows, matchedBy } = matchingHistory(hint, history, projectCurrency);
  const merchant = matchedBy === "merchant" ||
    matchedBy === "merchant and item";
  const purchases = new Set<string>();
  const sameAmount: ExpenseListItem[] = [];
  const patterns = new Map<string, {
    projectId: string;
    categoryId: string;
    currency: string;
    merchant?: string;
    latestDate: string;
    ids: Set<string>;
  }>();
  for (const { item, merchant: shop } of rows) {
    const id = purchaseKey(item);
    // A long receipt is one purchase. Keep all its matching categories
    // visible without allowing 40 grocery lines to outweigh other visits.
    if (!purchases.has(id) && purchases.size >= 20) continue;
    purchases.add(id);
    if (
      hint.amount && item.amount === hint.amount && !item.receiptId &&
      (!hint.currency || hint.currency === item.currency) &&
      !(hint.description && hint.merchant && matchedBy === "merchant")
    ) sameAmount.push(item);
    const key = JSON.stringify([
      item.projectId,
      item.categoryId,
      item.currency,
      merchant ? shop : "",
    ]);
    let pattern = patterns.get(key);
    if (!pattern) {
      pattern = {
        projectId: item.projectId,
        categoryId: item.categoryId,
        currency: item.currency,
        merchant: merchant ? item.merchant : undefined,
        latestDate: item.date,
        ids: new Set(),
      };
      patterns.set(key, pattern);
    }
    pattern.ids.add(id);
  }
  const evidence = [...patterns.values()].map(({ ids, ...pattern }) => ({
    ...pattern,
    purchases: ids.size,
  }))
    .sort((a, b) => b.purchases - a.purchases);
  // A ticket or coffee may have a consistent price at an otherwise mixed shop.
  // Only compare distinct whole purchases in one project and currency.
  const priced = sameAmount.length >= 2 &&
      sameAmount.every((item) =>
        item.currency === sameAmount[0].currency &&
        item.categoryId === sameAmount[0].categoryId &&
        item.projectId === sameAmount[0].projectId
      )
    ? sameAmount[0]
    : undefined;
  return {
    pricedCategory: priced?.categoryId,
    sameAmountPurchases: priced ? sameAmount.length : undefined,
    evidence,
    matchedPurchases: purchases.size,
    matchedBy,
  };
}

type RepeatEntry = Pick<
  ExpenseListItem,
  | "projectId"
  | "categoryId"
  | "merchant"
  | "description"
  | "amount"
  | "currency"
>;

type RepeatResult =
  | {
    status: "match";
    sourceDate: string;
    pending: boolean;
    entry: RepeatEntry;
  }
  | { status: "ambiguous"; choices: RepeatEntry[] }
  | { status: "check_receipt"; sourceDate: string }
  | { status: "need_local_date" | "no_match" };

// This is deliberately separate from category inference. A similar purchase
// at another shop is useful evidence, but is never the purchase to repeat.
function repeatPurchase(
  hint: z.infer<typeof EntryHint>,
  history: Match[],
  overlay: McpOverlayResult,
  localDate?: string,
  newDate?: string,
): RepeatResult | undefined {
  const { repeat } = hint;
  if (!repeat) return;
  const shop = normalize(hint.merchant);
  const item = normalize(hint.description);
  const clue = shop || item;
  if (repeat === "usual" && !clue) return { status: "no_match" };
  let referenceDate: string | undefined;
  if (repeat === "yesterday") {
    if (!localDate) return { status: "need_local_date" };
    const yesterday = new Date(localDate + "T00:00:00Z");
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);
    referenceDate = yesterday.toISOString().slice(0, 10);
  } else if (repeat !== "last" && repeat !== "usual") referenceDate = repeat;
  let rows = history.filter((row) => {
    if (
      referenceDate
        ? row.item.date !== referenceDate
        : newDate && row.item.date > newDate
    ) return false;
    if (hint.currency && hint.currency !== row.item.currency) return false;
    if (shop && item) {
      return matches(row.merchant, shop) && matches(row.description, item);
    }
    return !clue || matches(row.merchant, clue) ||
      matches(row.description, clue);
  });
  const first = rows[0]?.item;
  if (!first) return { status: "no_match" };
  if (repeat === "last") {
    // Alphabetical tie-breaking in the ledger doesn't establish recency.
    rows = rows.filter((row) => row.item.date === first.date);
    if (rows.every((row) => row.item.time)) {
      rows = rows.filter((row) => row.item.time === first.time);
    }
  }
  if (repeat === "usual") rows = rows.slice(0, 20);
  const receipt = rows.find((row) => row.item.receiptId);
  if (receipt) {
    return { status: "check_receipt", sourceDate: receipt.item.date };
  }

  const choices = new Map<string, RepeatEntry>();
  for (const { item } of rows) {
    const { projectId, categoryId, merchant, currency, description } = item;
    const amount = hint.amount ?? item.amount;
    const key = JSON.stringify([
      projectId,
      categoryId,
      merchant,
      currency,
      description,
      amount,
    ]);
    if (choices.has(key)) continue;
    choices.set(key, {
      projectId,
      categoryId,
      merchant,
      currency,
      amount,
      // Never use a long free-form note as the new item label.
      description: description.length <= 80 && !description.includes("\n")
        ? description
        : "",
    });
    if (choices.size >= 3) break;
  }
  const candidates = [...choices.values()];
  if (candidates.length !== 1 || (repeat === "usual" && rows.length < 2)) {
    return { status: "ambiguous", choices: candidates };
  }
  return {
    status: "match",
    sourceDate: first.date,
    pending: overlay.pendingExpenseIds.has(first.id),
    entry: candidates[0],
  };
}

export function getEntryContext(
  input: z.infer<typeof EntryContextInput>,
  overlay: McpOverlayResult,
  now: Date,
  timeZoneHint?: string,
) {
  const { source } = overlay;
  const projects = overlay.projects.filter((p) =>
    !p.archived && (!input.projectId || input.projectId === p.id)
  )
    .map(({ id, name, defaultCurrency }) => ({ id, name, defaultCurrency }));
  const categories = source.categories.filter((c) => !c.archived).sort((a, b) =>
    a.sortOrder - b.sortOrder
  )
    .map(({ id, name, description }) => ({
      id,
      name,
      description: description?.slice(0, 200),
    }));
  const expenseDayBoundary = source.settings.expenseDayBoundary;
  const dates = expenseDateHints(
    now,
    expenseDayBoundary,
    input.timeZone ?? timeZoneHint,
  );
  const defaultDate = input.date ?? dates.defaultDate;
  const projectIds = new Set(projects.map((p) => p.id));
  const categoryIds = new Set(
    source.categories.filter((c) => !c.archived && !c.system).map((c) => c.id),
  );
  const activeCategoryIds = new Set(categories.map((c) => c.id));
  const allHistory =
    input.items?.some((item) =>
        item.description || item.merchant || item.repeat
      )
      ? expandExpenseRecords(source)
        .filter((item) =>
          projectIds.has(item.projectId) &&
          activeCategoryIds.has(item.categoryId) &&
          item.source !== "adjustment"
        )
        .sort((a, b) => compareExpenseTimelineEntries(a, b, "newest"))
        .map((item) => ({
          item,
          merchant: normalize(item.merchant),
          description: normalize(item.description),
        }))
      : [];
  const history = allHistory.filter((row) =>
    categoryIds.has(row.item.categoryId)
  );
  const receipt = input.receipt
    ? receiptContext(
      input.receipt,
      overlay,
      projects.length === 1 ? projects[0] : undefined,
      input.date,
    )
    : undefined;
  const suggestions = (input.items ?? (receipt ? [] : [{}])).map((hint) => {
    const repeat = repeatPurchase(
      hint,
      allHistory,
      overlay,
      dates.localDate,
      defaultDate,
    );
    const entry = repeat?.status === "match" ? repeat.entry : undefined;
    const {
      evidence,
      matchedBy,
      matchedPurchases,
      pricedCategory,
      sameAmountPurchases,
    } = evidenceFor(
      hint,
      history,
      projects.length === 1 ? projects[0].defaultCurrency : undefined,
    );
    const consistent = (field: "projectId" | "categoryId" | "currency") =>
      matchedPurchases >= 2 &&
        evidence.every((pattern) => pattern[field] === evidence[0][field])
        ? evidence[0][field]
        : undefined;
    const projectId = entry?.projectId ??
      (projects.length === 1 ? projects[0].id : consistent("projectId"));
    const project = projects.find((p) => p.id === projectId);
    const currency = hint.currency ?? entry?.currency ??
      consistent("currency") ??
      (evidence.every((e) => e.currency === project?.defaultCurrency)
        ? project?.defaultCurrency
        : undefined);
    const possibleDuplicates = [];
    const amount = hint.amount ?? entry?.amount;
    if (amount && defaultDate) {
      const shop = normalize(entry?.merchant ?? hint.merchant);
      const item = normalize(entry?.description ?? hint.description);
      for (const row of [...source.expenses, ...source.receipts]) {
        const receipt = "printedTotal" in row;
        if (!receipt && row.receiptId) continue;
        if (
          !projectIds.has(row.projectId) || row.date !== defaultDate ||
          (projectId && row.projectId !== projectId) ||
          (currency && row.currency !== currency) ||
          (receipt ? row.printedTotal : row.amount) !== amount
        ) continue;
        // A single word can have been saved as either the item or the shop.
        const clue = shop || item;
        if (
          clue && !matches(normalize(row.merchant), clue) &&
          (receipt || (shop && item) ||
            !matches(normalize(row.description), clue))
        ) continue;
        possibleDuplicates.push({
          recordId: row.id,
          projectId: row.projectId,
          currency: row.currency,
          pending:
            (receipt ? overlay.pendingReceiptIds : overlay.pendingExpenseIds)
              .has(row.id),
        });
        if (possibleDuplicates.length >= 3) break;
      }
    }
    return {
      projectId,
      currency,
      categoryId: entry?.categoryId ?? consistent("categoryId") ??
        pricedCategory,
      sameAmountPurchases,
      repeat,
      matchedBy,
      matchedPurchases,
      evidence: evidence.slice(0, 4),
      possibleDuplicates,
    };
  });
  return {
    defaultDate,
    localDate: dates.localDate,
    localTime: !receipt && input.date === undefined
      ? dates.localTime
      : undefined,
    receipt,
    expenseDayBoundary,
    projects,
    categories,
    suggestions,
  };
}
