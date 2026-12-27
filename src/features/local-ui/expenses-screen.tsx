import {
  Fragment,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
} from "react";
import { ChartNoAxesColumn, ChevronDown } from "lucide-react";
import {
  defaultFilters,
  type ExpenseFilters,
  ExpenseFilterSheet,
} from "./expense-filters.tsx";
import {
  compareExpenseTimelineEntries,
  type ExpensePeriod,
  type ExpenseQueryResult,
  queryExpenses,
  summarizeTotals,
} from "../../domain/queries/index.ts";
import { CalendarDateSchema, type Expense } from "../../domain/index.ts";
import type { ProjectCategoryState } from "../../domain/organization.ts";
import {
  ActiveFilterChips,
  Button,
  ContentContainer,
  EmptyState,
  ExpenseRow,
  FilterBar,
  Heading,
  List,
  MoneyText,
  PeriodPicker,
  ProjectPicker,
  ReceiptGroup,
  ResponsiveGrid,
  SearchField,
  Stack,
} from "../../design-system/index.ts";
import {
  ExpensesAiActivityBanner,
  ExpensesOfflineNotice,
  ExpensesSyncStatus,
} from "./expenses-sync-status.tsx";
import { SpendingBreakdown } from "./spending-breakdown.tsx";
import { PwaUpdateNotice } from "../settings-pwa/pwa-runtime.tsx";
type CustomPeriodKind = "day" | "month" | "year";
function localCalendarDate(now = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
// Browsing follows the local calendar. The bookkeeping cutoff only affects entry.
function useCalendarToday() {
  const [today, setToday] = useState(localCalendarDate);
  useEffect(() => {
    let timer: number;
    function refresh() {
      window.clearTimeout(timer);
      if (document.hidden) return;
      const now = new Date();
      setToday(localCalendarDate(now));
      const midnight = new Date(now);
      midnight.setHours(24, 0, 0, 0);
      timer = window.setTimeout(refresh, midnight.getTime() - now.getTime());
    }
    refresh();
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, []);
  return today;
}
function periodUnitForValue(value: string): CustomPeriodKind {
  return value === "month" || value === "year" ? value : "day";
}
function shiftCalendarPeriod(
  date: string,
  unit: CustomPeriodKind,
  amount: -1 | 1,
): string {
  const parsed = CalendarDateSchema.safeParse(date);
  const safeDate = parsed.success ? parsed.data : localCalendarDate();
  const [year, month, day] = safeDate.split("-").map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day));
  if (unit === "day") shifted.setUTCDate(shifted.getUTCDate() + amount);
  if (unit === "month") {
    shifted.setUTCDate(1);
    shifted.setUTCMonth(shifted.getUTCMonth() + amount);
    shifted.setUTCDate(
      Math.min(
        day,
        new Date(Date.UTC(
          shifted.getUTCFullYear(),
          shifted.getUTCMonth() + 1,
          0,
        )).getUTCDate(),
      ),
    );
  }
  if (unit === "year") {
    shifted.setUTCDate(1);
    shifted.setUTCFullYear(shifted.getUTCFullYear() + amount);
    shifted.setUTCMonth(month - 1);
    shifted.setUTCDate(
      Math.min(day, new Date(Date.UTC(year + amount, month, 0)).getUTCDate()),
    );
  }
  const shiftedYear = shifted.getUTCFullYear().toString().padStart(4, "0");
  const shiftedMonth = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const shiftedDay = String(shifted.getUTCDate()).padStart(2, "0");
  return `${shiftedYear}-${shiftedMonth}-${shiftedDay}`;
}
function formatPeriodLabel(date: string, unit: CustomPeriodKind): string {
  const safeDate = CalendarDateSchema.safeParse(date);
  const [year, month, day] =
    (safeDate.success ? safeDate.data : localCalendarDate()).split("-").map(
      Number,
    );
  const options: Intl.DateTimeFormatOptions = unit === "day"
    ? { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }
    : unit === "month"
    ? { month: "long", year: "numeric", timeZone: "UTC" }
    : { year: "numeric", timeZone: "UTC" };
  return new Intl.DateTimeFormat(undefined, options).format(
    new Date(Date.UTC(year, month - 1, day)),
  );
}
function isSamePeriod(
  left: string,
  right: string,
  unit: CustomPeriodKind,
): boolean {
  if (unit === "year") return left.slice(0, 4) === right.slice(0, 4);
  if (unit === "month") return left.slice(0, 7) === right.slice(0, 7);
  return left === right;
}
function isPeriodAtOrAfter(
  left: string,
  right: string,
  unit: CustomPeriodKind,
): boolean {
  const length = unit === "year" ? 4 : unit === "month" ? 7 : 10;
  return left.slice(0, length) >= right.slice(0, length);
}
function periodForValue(
  value: string,
  customDate: string,
): ExpensePeriod {
  const parsedDate = CalendarDateSchema.safeParse(customDate);
  const date = parsedDate.success ? parsedDate.data : localCalendarDate();
  const unit = periodUnitForValue(value);
  if (unit === "day") return { kind: "day", date };
  const [year, month] = date.split("-").map(Number);
  return unit === "month"
    ? { kind: "month", year, month }
    : { kind: "year", year };
}
function expenseViewModel(
  item: ExpenseQueryResult["expenses"][number],
) {
  return {
    id: item.id,
    merchant: item.merchant,
    description: item.description,
    category: item.categoryId,
    amount: item.amount,
    currency: item.currency,
    date: item.date,
    time: item.time,
  };
}
type ExpenseFeedEntry =
  | {
    readonly kind: "expense";
    readonly item: ExpenseQueryResult["expenses"][number];
  }
  | {
    readonly kind: "receipt";
    readonly group: ExpenseQueryResult["receiptGroups"][number];
  };
function compareExpenseFeedEntries(
  left: ExpenseFeedEntry,
  right: ExpenseFeedEntry,
  order: "newest" | "oldest",
): number {
  return compareExpenseTimelineEntries(
    left.kind === "receipt"
      ? {
        date: left.group.receipt.date,
        time: left.group.receipt.time,
        id: left.group.id,
        merchant: left.group.receipt.merchant,
        description: left.group.lines[0]?.description,
      }
      : left.item,
    right.kind === "receipt"
      ? {
        date: right.group.receipt.date,
        time: right.group.receipt.time,
        id: right.group.id,
        merchant: right.group.receipt.merchant,
        description: right.group.lines[0]?.description,
      }
      : right.item,
    order,
  );
}
const PAGE_SIZE = 60;
export type ExpenseView = {
  period: string;
  /** Absent while following today, including when returning from another screen. */
  date?: string;
  filters: ExpenseFilters;
  search: string;
  breakdown: boolean;
  receiptExpansion?: ReadonlyMap<string, boolean>;
  limit: number;
};
export function ExpensesScreen({
  state,
  expenseDayBoundary,
  offline,
  initialDate,
  initialView,
  onViewChange,
  drafts,
  onCheckConnection,
  onAdd,
  onReviewAI,
  onEdit,
  onViewReceipt,
  onProjectChange,
}: {
  state: ProjectCategoryState;
  expenseDayBoundary: string;
  offline: boolean;
  initialDate?: string;
  initialView?: ExpenseView;
  onViewChange?: (view: ExpenseView) => void;
  drafts?: ReactNode;
  onCheckConnection?: () => void;
  onAdd?: () => void;
  onReviewAI?: () => void;
  onEdit?: (expense: Expense) => void;
  onViewReceipt?: (receiptId: string, focusedLineId?: string) => void;
  onProjectChange: (projectId: string) => void;
}) {
  const currentProject =
    state.projects.find((project) => project.id === state.selectedProjectId) ??
      state.projects.find((project) => !project.archived);
  const [period, setPeriod] = useState(initialView?.period ?? "today");
  const currentCalendarDate = useCalendarToday();
  const [pinnedDate, setPinnedDate] = useState(() => {
    if (initialView) return initialView.date;
    const savedDate = CalendarDateSchema.safeParse(initialDate).data;
    return savedDate === currentCalendarDate ? undefined : savedDate;
  });
  const customPeriodDate = pinnedDate ?? currentCalendarDate;
  const chooseDate = (date: string) => {
    setPinnedDate(date === currentCalendarDate ? undefined : date);
  };
  const [filters, setFilters] = useState(
    initialView?.filters ?? defaultFilters,
  );
  const { categoryId, currency, minimum, maximum, sort } = filters;
  const [search, setSearch] = useState(initialView?.search ?? "");
  const [breakdown, setBreakdown] = useState(initialView?.breakdown ?? false);
  const [limit, setLimit] = useState(initialView?.limit ?? PAGE_SIZE);
  const [receiptExpansion, setReceiptExpansion] = useState<
    ReadonlyMap<string, boolean>
  >(
    () => initialView?.receiptExpansion ?? new Map(),
  );
  const rememberReceipt = useCallback((key: string, expanded: boolean) => {
    setReceiptExpansion((current) => new Map(current).set(key, expanded));
  }, []);
  const detailsId = useId();
  useEffect(() => {
    onViewChange?.({
      period,
      date: pinnedDate,
      filters,
      search,
      breakdown,
      receiptExpansion,
      limit,
    });
  }, [
    period,
    pinnedDate,
    filters,
    search,
    breakdown,
    receiptExpansion,
    limit,
    onViewChange,
  ]);
  const [debouncedSearch, setDebouncedSearch] = useState(search);
  useEffect(() => {
    if (search === "") {
      setDebouncedSearch("");
      return;
    }
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
    }, 150);
    return () => clearTimeout(timer);
  }, [search]);
  const allDates = period === "all";
  const queryPeriod = useMemo(
    () => allDates ? undefined : periodForValue(period, customPeriodDate),
    [period, customPeriodDate, allDates],
  );
  const amountRange = useMemo(() => {
    if (!minimum && !maximum) return undefined;
    return {
      ...(minimum ? { min: minimum } : {}),
      ...(maximum ? { max: maximum } : {}),
    };
  }, [minimum, maximum]);
  const queryState = useMemo(() => ({
    expenses: state.expenses,
    receipts: state.receipts,
    receiptPurchaseLines: state.receiptPurchaseLines,
    receiptAdjustments: state.receiptAdjustments,
    categories: state.categories,
    settings: { expenseDayBoundary },
  }), [
    state.expenses,
    state.receipts,
    state.receiptPurchaseLines,
    state.receiptAdjustments,
    state.categories,
    expenseDayBoundary,
  ]);
  const result = useMemo(() => {
    if (!currentProject) {
      return {
        expenses: [],
        receiptGroups: [],
        totals: [],
        categoryBreakdown: [],
      };
    }
    return queryExpenses(
      queryState,
      {
        selectedProjectId: currentProject.id,
        ...(queryPeriod && { period: queryPeriod }),
        ...(categoryId ? { categoryId } : {}),
        ...(currency ? { currency } : {}),
        ...(debouncedSearch ? { search: debouncedSearch } : {}),
        sort,
        ...(amountRange ? { amountRange } : {}),
      },
    );
  }, [
    currentProject,
    queryState,
    queryPeriod,
    categoryId,
    currency,
    debouncedSearch,
    sort,
    amountRange,
  ]);
  const categoryById = useMemo(
    () => new Map(state.categories.map((category) => [category.id, category])),
    [state.categories],
  );
  const projectOptions = useMemo(
    () =>
      state.projects.filter((project) => !project.archived).map((project) => ({
        id: project.id,
        label: project.name,
      })),
    [state.projects],
  );
  const activeCategories = useMemo(
    () =>
      state.categories.filter((category) =>
        !category.archived || category.id === categoryId ||
        result.categoryBreakdown.some((row) => row.categoryId === category.id)
      ),
    [state.categories, categoryId, result.categoryBreakdown],
  );
  const totals = result.totals.length ? result.totals : [{
    currency: currency || currentProject?.defaultCurrency || "SEK",
    net: "0",
    outflow: "0",
    moneyBack: "0",
  }];
  const expenseFeed: readonly ExpenseFeedEntry[] = useMemo(
    () =>
      [
        ...result.expenses.filter((item) => item.receiptId === undefined).map(
          (item) => ({
            kind: "expense" as const,
            item,
          }),
        ),
        ...result.receiptGroups.map((group) => ({
          kind: "receipt" as const,
          group,
        })),
      ].sort((left, right) => compareExpenseFeedEntries(left, right, sort)),
    [result.expenses, result.receiptGroups, sort],
  );
  const removeCategory = () => setFilters({ ...filters, categoryId: "" });
  const removeCurrency = () => setFilters({ ...filters, currency: "" });
  const hasFilters = Boolean(
    debouncedSearch || categoryId || currency || minimum || maximum,
  );
  const clearFilters = () => {
    setSearch("");
    setFilters(defaultFilters);
  };
  const activePeriodUnit = periodUnitForValue(period);
  const isCurrentPeriod = !allDates && isSamePeriod(
    customPeriodDate,
    currentCalendarDate,
    activePeriodUnit,
  );
  const navigatePeriod = (amount: -1 | 1) => {
    chooseDate(shiftCalendarPeriod(customPeriodDate, activePeriodUnit, amount));
  };
  const returnToCurrentPeriod = () => {
    setPinnedDate(undefined);
    setPeriod(activePeriodUnit === "day" ? "today" : activePeriodUnit);
  };
  return (
    <ContentContainer>
      <Stack gap={3}>
        <Heading
          level={1}
          className="local-ui-screen-reader-heading"
        >
          Expenses
        </Heading>
        {onAdd && <PwaUpdateNotice />}
        {drafts}
        {offline
          ? <ExpensesOfflineNotice onCheckConnection={onCheckConnection} />
          : null}
        <div className="local-ui-expenses-toolbar">
          <ProjectPicker
            className="local-ui-expenses-project-picker"
            hideLabel
            value={currentProject?.id}
            options={projectOptions}
            onValueChange={onProjectChange}
          />
          <ExpensesSyncStatus />
        </div>
        {onReviewAI && onEdit && onViewReceipt && (
          <ExpensesAiActivityBanner
            onReview={onReviewAI}
            currentProjectId={currentProject?.id}
            expenses={state.expenses}
            receipts={state.receipts}
            onEdit={onEdit}
            onViewReceipt={onViewReceipt}
          />
        )}
        <ResponsiveGrid
          columns={2}
          gap={5}
          className="local-ui-expenses-layout"
        >
          <Stack gap={2} className="local-ui-expenses-context">
            <FilterBar className="local-ui-expenses-filter-bar">
              <PeriodPicker
                value={period}
                onValueChange={setPeriod}
                customDate={customPeriodDate}
                onCustomDateChange={(date) => {
                  if (
                    CalendarDateSchema.safeParse(date).success
                  ) chooseDate(date);
                }}
                periodLabel={formatPeriodLabel(
                  customPeriodDate,
                  activePeriodUnit,
                )}
                previousLabel={`Previous ${activePeriodUnit}`}
                nextLabel={`Next ${activePeriodUnit}`}
                onPrevious={() => navigatePeriod(-1)}
                onNext={() => navigatePeriod(1)}
                isNextDisabled={isPeriodAtOrAfter(
                  customPeriodDate,
                  currentCalendarDate,
                  activePeriodUnit,
                )}
                onReturnToCurrent={isCurrentPeriod
                  ? undefined
                  : returnToCurrentPeriod}
                returnToCurrentLabel={activePeriodUnit === "day"
                  ? "Today"
                  : `This ${activePeriodUnit}`}
              />
              <div className="local-ui-spending">
                <div
                  role="group"
                  aria-label="Money summary"
                  className="local-ui-spending__summary"
                >
                  <div className="local-ui-spending__amounts">
                    <span className="local-ui-spending__title">
                      {hasFilters ? "Filtered net" : "Net spent"}
                      {allDates && " · All dates"}
                    </span>
                    {totals.map((total) => (
                      <MoneyText
                        key={total.currency}
                        amount={total.net}
                        currency={total.currency}
                      />
                    ))}
                  </div>
                  {expenseFeed.length > 0 && (
                    <Button
                      variant="quiet"
                      className="local-ui-spending__toggle"
                      aria-expanded={breakdown}
                      aria-controls={detailsId}
                      onPress={() => setBreakdown(!breakdown)}
                    >
                      <ChartNoAxesColumn size={18} aria-hidden="true" />
                      Breakdown
                      <ChevronDown size={16} aria-hidden="true" />
                    </Button>
                  )}
                </div>
                {breakdown && expenseFeed.length > 0 && (
                  <div className="local-ui-spending__details" id={detailsId}>
                    <SpendingBreakdown
                      result={result}
                      categoryById={categoryById}
                      onSelect={(categoryId, selectedCurrency) => {
                        setFilters({
                          ...filters,
                          categoryId,
                          currency: selectedCurrency ?? currency,
                        });
                        setBreakdown(false);
                      }}
                      onViewAll={categoryId ? removeCategory : undefined}
                    />
                  </div>
                )}
              </div>
              <div className="local-ui-expenses-filter-bar__search-row">
                <SearchField
                  label={null}
                  aria-label="Find"
                  enterKeyHint="search"
                  placeholder="Search expenses"
                  value={search}
                  onValueChange={setSearch}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" && !event.nativeEvent.isComposing
                    ) event.currentTarget.blur();
                  }}
                />
                <ExpenseFilterSheet
                  value={filters}
                  categories={activeCategories}
                  onApply={setFilters}
                  onReset={clearFilters}
                />
              </div>
            </FilterBar>
            <ActiveFilterChips
              filters={[
                ...(categoryId
                  ? [{
                    id: "category",
                    label: categoryById.get(categoryId)?.name ?? categoryId,
                    onRemove: removeCategory,
                  }]
                  : []),
                ...(currency
                  ? [{
                    id: "currency",
                    label: currency,
                    onRemove: removeCurrency,
                  }]
                  : []),
                ...(amountRange
                  ? [{
                    id: "amount",
                    label: minimum && maximum
                      ? `Amount: ${minimum} to ${maximum}`
                      : minimum
                      ? `Amount ≥ ${minimum}`
                      : `Amount ≤ ${maximum}`,
                    onRemove: () =>
                      setFilters({ ...filters, minimum: "", maximum: "" }),
                  }]
                  : []),
                ...(sort === "oldest"
                  ? [{
                    id: "sort",
                    label: "Oldest first",
                    onRemove: () => setFilters({ ...filters, sort: "newest" }),
                  }]
                  : []),
              ]}
            />
          </Stack>
          <Stack gap={4} className="local-ui-expenses-feed">
            {expenseFeed.length === 0
              ? (
                <EmptyState
                  title={hasFilters
                    ? "No expenses match these filters"
                    : "No expenses in this period"}
                  action={hasFilters
                    ? (
                      <>
                        {!allDates && (
                          <Button onPress={() => setPeriod("all")}>
                            Search all dates
                          </Button>
                        )}
                        <Button
                          variant={allDates ? "primary" : "quiet"}
                          data-expenses-clear="true"
                          onPress={clearFilters}
                        >
                          Clear filters
                        </Button>
                      </>
                    )
                    : onAdd && (
                      <Button data-expenses-add="true" onPress={onAdd}>
                        Add an expense
                      </Button>
                    )}
                >
                  {hasFilters
                    ? allDates
                      ? "Try another search or remove a filter."
                      : "Keep these filters and look beyond this period."
                    : undefined}
                </EmptyState>
              )
              : (
                <ExpenseFeed
                  entries={expenseFeed}
                  limit={limit}
                  onMore={setLimit}
                  groupByDay={allDates || activePeriodUnit !== "day"}
                  filtered={hasFilters}
                  receiptExpansion={receiptExpansion}
                  rememberReceipt={rememberReceipt}
                  categoryById={categoryById}
                  expenses={state.expenses}
                  onEdit={onEdit}
                  onViewReceipt={onViewReceipt}
                />
              )}
          </Stack>
        </ResponsiveGrid>
      </Stack>
    </ContentContainer>
  );
}

const dayLabel = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

function entryDate(entry: ExpenseFeedEntry) {
  return entry.kind === "expense" ? entry.item.date : entry.group.receipt.date;
}

// Sum complete dates including a day split by the "Show more" boundary.
// The feed is chronological, so later days don't need to be traversed.
function dayHeadings(entries: readonly ExpenseFeedEntry[], limit: number) {
  const headings = new Map<number, ReactNode>();
  for (let start = 0; start < Math.min(entries.length, limit);) {
    const date = entryDate(entries[start]);
    let end = start + 1;
    while (end < entries.length && entryDate(entries[end]) === date) end++;
    const totals = end - start > 1
      ? summarizeTotals(
        entries.slice(start, end).flatMap((entry) =>
          entry.kind === "expense" ? [entry.item] : [...entry.group.lines]
        ),
      )
      : [];
    headings.set(
      start,
      <li role="presentation" className="local-ui-feed-date">
        <h3>
          <time dateTime={date}>
            {dayLabel.format(new Date(date + "T00:00:00Z"))}
          </time>
        </h3>
        {totals.length > 0 && (
          <span>
            <span className="local-ui-screen-reader-heading">Day net</span>
            {totals.map((total) => (
              <MoneyText
                key={total.currency}
                amount={total.net}
                currency={total.currency}
              />
            ))}
          </span>
        )}
      </li>,
    );
    start = end;
  }
  return headings;
}

const ExpenseFeed = memo(function ExpenseFeed({
  entries,
  limit,
  onMore,
  groupByDay,
  filtered,
  receiptExpansion,
  rememberReceipt,
  categoryById,
  expenses,
  onEdit,
  onViewReceipt,
}: {
  entries: readonly ExpenseFeedEntry[];
  limit: number;
  onMore: (limit: number) => void;
  groupByDay: boolean;
  filtered: boolean;
  receiptExpansion: ReadonlyMap<string, boolean>;
  rememberReceipt: (key: string, expanded: boolean) => void;
  categoryById: ReadonlyMap<string, ProjectCategoryState["categories"][number]>;
  expenses: readonly Expense[];
  onEdit?: (expense: Expense) => void;
  onViewReceipt?: (receiptId: string, focusedLineId?: string) => void;
}) {
  const days = useMemo(
    () => groupByDay ? dayHeadings(entries, limit) : undefined,
    [entries, limit, groupByDay],
  );
  return (
    <>
      <div
        data-expenses-list-heading
        tabIndex={-1}
        className="local-ui-feed-heading"
      >
        <Heading size="sm">
          {entries.length} {filtered
            ? (entries.length === 1 ? "result" : "results")
            : (entries.length === 1 ? "transaction" : "transactions")}
        </Heading>
      </div>
      <div data-expenses-feed="true">
        <List label="Expenses">
          {entries.slice(0, limit).map((entry, index) => (
            <Fragment
              key={entry.kind === "expense" ? entry.item.id : entry.group.id}
            >
              {days?.get(index)}
              {entry.kind === "expense"
                ? (
                  <ExpenseRow
                    showDate={false}
                    expense={{
                      ...expenseViewModel(entry.item),
                      categoryColor: categoryById.get(entry.item.categoryId)
                        ?.color,
                      category: categoryById.get(entry.item.categoryId)?.name ??
                        entry.item.categoryId,
                    }}
                    onSelect={onEdit && ((id) => {
                      const expense = expenses.find((
                        candidate,
                      ) => candidate.id === id);
                      if (expense) {
                        onEdit(expense);
                      }
                    })}
                  />
                )
                : (
                  <li
                    data-receipt-group-id={entry.group.id}
                  >
                    <ReceiptGroup
                      key={filtered ? "matches" : "all"}
                      showDate={false}
                      merchant={entry.group.receipt.merchant ??
                        "Receipt"}
                      date={entry.group.receipt.date}
                      adjustmentCount={entry.group.lines.filter((item) =>
                        item.source === "adjustment"
                      ).length}
                      lines={entry.group.lines.map((item) => ({
                        ...expenseViewModel(item),
                        categoryColor: categoryById.get(item.categoryId)?.color,
                        category: categoryById.get(item.categoryId)?.name ??
                          item.categoryId,
                      }))}
                      total={{
                        amount: entry.group.total,
                        currency: entry.group.receipt.currency,
                      }}
                      defaultExpanded={receiptExpansion.get(
                        `${filtered}:${entry.group.id}`,
                      ) ?? (filtered ||
                        (!groupByDay && entry.group.lines.length <= 5))}
                      onExpandedChange={(expanded) =>
                        rememberReceipt(
                          `${filtered}:${entry.group.id}`,
                          expanded,
                        )}
                      time={entry.group.receipt.time}
                      filtered={filtered}
                      onViewReceipt={onViewReceipt &&
                        (() => onViewReceipt(entry.group.id))}
                      onSelectLine={onViewReceipt &&
                        ((id) =>
                          onViewReceipt(entry.group.id, id))}
                    />
                  </li>
                )}
            </Fragment>
          ))}
        </List>
        {limit < entries.length && (
          <Button
            variant="secondary"
            fullWidth
            onPress={() => onMore(limit + PAGE_SIZE)}
          >
            Show {Math.min(entries.length - limit, PAGE_SIZE)} more ·{" "}
            {entries.length - limit} remaining
          </Button>
        )}
      </div>
    </>
  );
});
