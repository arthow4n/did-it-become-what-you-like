import { z } from "zod";
import type { McpOverlayResult } from "../src/domain/mcp/index.ts";
import {
  compareExpenseTimelineEntries,
  expandExpenseRecords,
  expenseDateForLocalNow,
  type ExpenseListItem,
} from "../src/domain/queries/index.ts";
import {
  CalendarDateSchema,
  CanonicalDecimalSchema,
  CurrencyCodeSchema,
  StableIdSchema,
} from "../src/domain/schema/index.ts";

const EntryHint = z.object({
  merchant: z.string().trim().min(1).max(240).optional(),
  description: z.string().trim().min(1).max(240).optional(),
  amount: CanonicalDecimalSchema.optional(),
  currency: CurrencyCodeSchema.optional(),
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
  items: z.array(EntryHint).min(1).max(30).optional(),
  projectId: StableIdSchema.optional(),
  date: CalendarDateSchema.optional(),
  timeZone: TimeZone.optional(),
}).strict();

export const ENTRY_CONTEXT_TOOL = {
  name: "get_entry_context",
  description:
    "Start here for a new expense or receipt. One read returns active project/category IDs, defaultDate (bookkeeping day) and localDate (calendar day) when the client or you supply a zone, and compact matching patterns from the owner's history including queued entries. Send the clues already supplied, in any language. No writes. No need to list projects/categories separately.",
  inputSchema: {
    type: "object",
    properties: {
      items: {
        type: "array",
        minItems: 1,
        maxItems: 30,
        description:
          "One hint per purchase or receipt line, in order. Separate merchant from item words when possible. A single clue can match either field. Omit unknowns. Do not send the whole chat.",
        items: {
          type: "object",
          properties: {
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
  };
}

function normalize(text?: string) {
  return (text ?? "").normalize("NFKD").toLowerCase()
    .replace(/(\p{Script=Latin})\p{M}+/gu, "$1")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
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
  return {
    evidence,
    matchedPurchases: purchases.size,
    matchedBy,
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
  const history = input.items?.some((item) => item.description || item.merchant)
    ? expandExpenseRecords(source)
      .filter((item) =>
        projectIds.has(item.projectId) && categoryIds.has(item.categoryId) &&
        item.source !== "adjustment"
      )
      .sort((a, b) => compareExpenseTimelineEntries(a, b, "newest"))
      .map((item) => ({
        item,
        merchant: normalize(item.merchant),
        description: normalize(item.description),
      }))
    : [];
  const suggestions = (input.items ?? [{}]).map((hint) => {
    const { evidence, matchedBy, matchedPurchases } = evidenceFor(
      hint,
      history,
      projects.length === 1 ? projects[0].defaultCurrency : undefined,
    );
    const consistent = (field: "projectId" | "categoryId" | "currency") =>
      matchedPurchases >= 2 &&
        evidence.every((pattern) => pattern[field] === evidence[0][field])
        ? evidence[0][field]
        : undefined;
    const projectId = projects.length === 1
      ? projects[0].id
      : consistent("projectId");
    const project = projects.find((p) => p.id === projectId);
    const currency = hint.currency ?? consistent("currency") ??
      (evidence.every((e) => e.currency === project?.defaultCurrency)
        ? project?.defaultCurrency
        : undefined);
    const possibleDuplicates = [];
    if (hint.amount && defaultDate) {
      const shop = normalize(hint.merchant);
      const item = normalize(hint.description);
      for (const row of [...source.expenses, ...source.receipts]) {
        const receipt = "printedTotal" in row;
        if (!receipt && row.receiptId) continue;
        if (
          !projectIds.has(row.projectId) || row.date !== defaultDate ||
          (projectId && row.projectId !== projectId) ||
          (currency && row.currency !== currency) ||
          (receipt ? row.printedTotal : row.amount) !== hint.amount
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
      categoryId: consistent("categoryId"),
      matchedBy,
      matchedPurchases,
      evidence: evidence.slice(0, 4),
      possibleDuplicates,
    };
  });
  return {
    defaultDate,
    localDate: dates.localDate,
    expenseDayBoundary,
    projects,
    categories,
    suggestions,
  };
}
