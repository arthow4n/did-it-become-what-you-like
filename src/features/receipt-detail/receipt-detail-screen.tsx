import { shallowEqual, useActorRef, useSelector } from "@xstate/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  CircleCheck,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
} from "lucide-react";
import {
  type BarcodeObservation,
  type BarcodeObservationDraft,
  moneySubtract,
  moneySum,
  receiptLineAmount,
  UNCATEGORIZED_CATEGORY_ID,
} from "../../domain/index.ts";
import { createSavedReceiptMachine } from "../../actors/saved-receipt.ts";
import { BarcodeField } from "../barcode/barcode-field.tsx";
import type { SavedReceiptActorOutput } from "../../actors/contracts/saved-receipt.ts";
import {
  Button,
  ConfirmDialog,
  ContentContainer,
  DangerDialog,
  ErrorState,
  FormActions,
  Heading,
  Icon,
  IconButton,
  Inline,
  InlineNotice,
  MoneyText,
  PageHeader,
  ReceiptBarcodeSummary,
  ReceiptLineCard,
  ReceiptReconciliation,
  Stack,
  StatusPanel,
  StickyActionBar,
  Text,
} from "../../design-system/index.ts";
import { lineDescription, type ReceiptDetailScreenProps } from "./types.ts";
import type {
  ReceiptAdjustment,
  ReceiptPurchaseLine,
} from "../../domain/schema/records.ts";
import { ReceiptDetailEditors } from "./editors.tsx";
import { selectReceiptDetailView } from "./selectors.ts";
import { QuickCategoryDialog } from "../receipt-ui/review-screen.tsx";
import { useAiActivityStatus } from "../sync-ui/index.ts";

function toObservationDrafts(
  observations: readonly BarcodeObservation[],
): BarcodeObservationDraft[] {
  return observations.map((obs) => ({
    id: obs.id,
    rawValue: obs.rawValue,
    symbology: obs.symbology,
    captureOrigin: obs.captureOrigin,
    ...(obs.capturedAt === undefined ? {} : { capturedAt: obs.capturedAt }),
    ...(obs.productUrl === undefined ? {} : { productUrl: obs.productUrl }),
    ...(obs.fieldName === undefined ? {} : { fieldName: obs.fieldName }),
    ...(obs.externalReferences === undefined
      ? {}
      : { externalReferences: obs.externalReferences }),
    ...(obs.metadata === undefined ? {} : { metadata: obs.metadata }),
    ...(obs.note === undefined ? {} : { note: obs.note }),
  }));
}

type LineFilter = "all" | "uncategorized" | "adjustments";

function ReceiptReviewActions({ receiptId, disabled, onReturn }: {
  receiptId: string;
  disabled: boolean;
  onReturn: () => void;
}) {
  const activity = useAiActivityStatus();
  const entry = activity?.unreadEntries.find((candidate) =>
    candidate.kind === "receipt" && candidate.recordId === receiptId
  );
  if (!activity || !entry) return null;
  return (
    <StickyActionBar className="local-ui-receipt-detail__review">
      <Button variant="secondary" isDisabled={disabled} onPress={onReturn}>
        Later
      </Button>
      <Button
        isDisabled={disabled}
        onPress={() => {
          activity.onMarkReviewed([entry.opId]);
          onReturn();
        }}
      >
        <Icon>
          <Check />
        </Icon>{" "}
        Mark reviewed
      </Button>
    </StickyActionBar>
  );
}

export function ReceiptDetailScreen({
  service,
  receiptId,
  categories,
  focusedLineId,
  backLabel = "Back to expenses",
  discardRequest,
  onDirtyChange,
  onDirtyDiscarded,
  onBack,
  onComplete,
}: ReceiptDetailScreenProps) {
  const machine = useMemo(
    () => createSavedReceiptMachine({ service }),
    [service],
  );
  const actor = useActorRef(machine, { input: { receiptId } });
  const view = useSelector(actor, selectReceiptDetailView, shallowEqual);
  const send = actor.send;
  const handledDiscardRequest = useRef(discardRequest ?? 0);
  const completedOutput = useRef<SavedReceiptActorOutput | null>(null);
  const [filter, setFilter] = useState<LineFilter>("all");
  const focusedLineRef = useRef<string | undefined>(undefined);
  const pendingAddedLineIds = useRef<Set<string> | null>(null);
  const pendingQuickCategory = useRef<{ resumeIndex: number | null } | null>(
    null,
  );
  const showAllRef = useRef<HTMLButtonElement>(null);
  const quickMetadataUpdatingRef = useRef(false);
  const [quickBarcodesDraft, setQuickBarcodesDraft] = useState<
    BarcodeObservationDraft[] | null
  >(null);
  const quickBarcodesDraftRef = useRef<BarcodeObservationDraft[] | null>(null);
  const quickBarcodesDirtyRef = useRef(false);

  const {
    mutationFailure,
    deleteFailure: destructiveFailure,
    dirty,
  } = view;

  useEffect(() => {
    if (view.ready) {
      const resumeIndex = pendingQuickCategory.current?.resumeIndex;
      pendingQuickCategory.current = null;
      quickMetadataUpdatingRef.current = false;
      // In the uncategorized list a successful choice removes its own trigger.
      // Continue down the list, or return to all lines when the work is done.
      if (resumeIndex != null) {
        const remaining = document.querySelectorAll<HTMLButtonElement>(
          "[data-receipt-line-id] .ds-receipt-line-category-trigger",
        );
        const next = remaining[Math.min(resumeIndex, remaining.length - 1)] ??
          showAllRef.current;
        next?.focus({ preventScroll: true });
        next?.scrollIntoView?.({ block: "nearest" });
      }
    }
  }, [view.ready]);

  const handleQuickCategorySelect = useCallback(
    (
      line: ReceiptPurchaseLine | ReceiptAdjustment,
      categoryId: string,
      resumeIndex: number | null,
    ) => {
      if (categoryId === line.categoryId) return;
      pendingQuickCategory.current = { resumeIndex };
      send({ type: "receipt.detail.edit-line", lineId: line.id });
      send({
        type: "receipt.detail.change-line",
        changes: "lineTotal" in line
          ? {
            type: "purchase",
            description: line.description,
            categoryId,
            quantity: line.quantity ?? null,
            unitPrice: line.unitPrice ?? null,
            lineTotal: line.lineTotal,
          }
          : {
            type: "adjustment",
            description: line.description,
            categoryId,
            amount: line.amount,
            lineId: line.lineId ?? null,
          },
      });
      send({ type: "receipt.detail.save-line" });
    },
    [send],
  );

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    globalThis.addEventListener("beforeunload", onBeforeUnload);
    return () => globalThis.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  useEffect(() => {
    if (
      discardRequest === undefined ||
      discardRequest === handledDiscardRequest.current
    ) return;
    handledDiscardRequest.current = discardRequest;
    send({ type: "receipt.detail.discard-changes" });
    onDirtyDiscarded?.();
  }, [discardRequest, onDirtyDiscarded, send]);

  useEffect(() => {
    if (
      !focusedLineId || !view.aggregate ||
      focusedLineRef.current === focusedLineId
    ) return;
    const target = Array.from(
      document.querySelectorAll<HTMLElement>("[data-receipt-line-id]"),
    ).find((element) => element.dataset.receiptLineId === focusedLineId);
    if (!target) return;
    focusedLineRef.current = focusedLineId;
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: "center" });
  }, [focusedLineId, view.aggregate]);

  useEffect(() => {
    const aggregate = view.aggregate;
    const knownIds = pendingAddedLineIds.current;
    if (!aggregate || !knownIds || view.hasAddLineDraft) {
      return;
    }
    const addedLine = [...aggregate.purchaseLines, ...aggregate.adjustments]
      .find((line) => !knownIds.has(line.id));
    if (!addedLine) return;
    const target = Array.from(
      document.querySelectorAll<HTMLElement>("[data-receipt-line-id]"),
    ).find((element) => element.dataset.receiptLineId === addedLine.id);
    if (!target) return;
    pendingAddedLineIds.current = null;
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: "center" });
  }, [view.hasAddLineDraft, view.aggregate]);

  useEffect(() => {
    if (view.status !== "done" || !view.output) return;
    if (completedOutput.current === view.output) return;
    completedOutput.current = view.output;
    if (view.output.status !== "not-found") onComplete?.(view.output);
  }, [onComplete, view.output, view.status]);

  if (view.loading) {
    return (
      <ContentContainer size="review">
        <Stack gap={5}>
          <PageHeader
            title="Receipt details"
            headingLevel={1}
            leading={
              <IconButton
                icon={<ArrowLeft />}
                aria-label="Back"
                variant="quiet"
                onPress={onBack}
              />
            }
          />
          <StatusPanel title="Loading receipt" />
        </Stack>
      </ContentContainer>
    );
  }

  if (view.notFound) {
    return (
      <ContentContainer size="readable">
        <Stack gap={5}>
          <PageHeader
            title="Receipt details"
            headingLevel={1}
            leading={
              <IconButton
                icon={<ArrowLeft />}
                aria-label="Back"
                variant="quiet"
                onPress={onBack}
              />
            }
          />
          <ErrorState
            title="Receipt not found"
            action={
              <Inline>
                <Button
                  onPress={() => send({ type: "receipt.detail.reload" })}
                >
                  Reload receipt
                </Button>
                <Button variant="secondary" onPress={onBack}>
                  Back to expenses
                </Button>
              </Inline>
            }
          >
            This receipt is unavailable in this project.
          </ErrorState>
        </Stack>
      </ContentContainer>
    );
  }

  if (
    (view.loadFailure || destructiveFailure ||
      view.failure) &&
    (!mutationFailure || view.aggregate === null)
  ) {
    const failure = view.error;
    return (
      <ContentContainer size="review">
        <Stack gap={5}>
          <PageHeader
            title="Receipt details"
            headingLevel={1}
            leading={
              <IconButton
                icon={<ArrowLeft />}
                aria-label="Back"
                variant="quiet"
                onPress={onBack}
              />
            }
          />
          <ErrorState
            title={destructiveFailure
              ? "Receipt deletion failed"
              : mutationFailure
              ? "Receipt change failed"
              : "Receipt unavailable"}
            action={
              <Inline>
                {view.canRetry
                  ? (
                    <Button
                      onPress={() => send({ type: "receipt.detail.retry" })}
                    >
                      <Icon>
                        <RotateCcw />
                      </Icon>{" "}
                      Retry
                    </Button>
                  )
                  : view.canReload
                  ? (
                    <Button
                      variant="secondary"
                      onPress={() => send({ type: "receipt.detail.reload" })}
                    >
                      Reload receipt
                    </Button>
                  )
                  : null}
                {destructiveFailure &&
                    view.canCancelDelete
                  ? (
                    <Button
                      variant="quiet"
                      onPress={() =>
                        send({ type: "receipt.detail.cancel-delete" })}
                    >
                      Keep receipt
                    </Button>
                  )
                  : null}
                <Button variant="secondary" onPress={onBack}>
                  Back to expenses
                </Button>
              </Inline>
            }
          >
            {failure?.message ?? "The saved receipt could not be opened."}
          </ErrorState>
          {mutationFailure
            ? (
              <InlineNotice tone="info" title="Changes not saved">
                Retry to save your edits or reload to discard them.
              </InlineNotice>
            )
            : null}
        </Stack>
      </ContentContainer>
    );
  }

  const aggregate = view.aggregate;
  if (!aggregate) {
    return (
      <ContentContainer size="readable">
        <ErrorState title="Receipt details unavailable">
          Couldn’t read this receipt.
        </ErrorState>
      </ContentContainer>
    );
  }

  const { receipt, purchaseLines, adjustments } = aggregate;
  // Filtering helps review the receipt. The ledger, links, validation and
  // deletion confirmations always refer to the full aggregate.
  const unassigned = (line: ReceiptPurchaseLine | ReceiptAdjustment) =>
    line.categoryId === UNCATEGORIZED_CATEGORY_ID;
  const missing = [...purchaseLines, ...adjustments].filter(unassigned).length;
  const showFilters = purchaseLines.length + adjustments.length > 5 ||
    filter !== "all";
  const missingOnly = filter === "uncategorized";
  const items = missingOnly ? purchaseLines.filter(unassigned) : purchaseLines;
  const visibleAdjustments = missingOnly
    ? adjustments.filter(unassigned)
    : adjustments;
  const selectedTotal = moneySum([
    ...purchaseLines.map(receiptLineAmount),
    ...adjustments.map(receiptLineAmount),
  ]);
  const difference = moneySubtract(selectedTotal, receipt.printedTotal);
  const links = purchaseLines.map((line) => ({
    id: line.id,
    label: line.description,
  }));
  const defaultCategoryId = categories.find((category) => !category.archived)
    ?.id ?? categories[0]?.id ?? "category-uncategorized";
  const pendingLine = view.pendingLineId === null
    ? undefined
    : [...purchaseLines, ...adjustments].find((line) =>
      line.id === view.pendingLineId
    );
  const isMutating = view.mutating;
  const finalPurchaseLine = pendingLine?.type === "receipt-purchase-line" &&
    purchaseLines.length === 1;

  const closeDeleteDialog = () => {
    send({ type: "receipt.detail.cancel-delete" });
  };
  const savedBarcodeDrafts = toObservationDrafts(aggregate.barcodeObservations);
  const productLabels = Object.fromEntries(
    Object.entries(aggregate.productSummaries).flatMap(([obsId, summary]) => {
      const label = [summary.brand, summary.name].filter(Boolean).join(" · ");
      return label ? [[obsId, label]] : [];
    }),
  );

  const reusedLabels = new Map<string, string>();
  for (const obs of aggregate.barcodeObservations) {
    if (obs.captureOrigin !== "catalog_reuse") continue;
    const product = aggregate.productSummaries[obs.id];
    reusedLabels.set(
      obs.id,
      [
        productLabels[obs.id],
        product?.variant,
        product?.packageText,
        "Art. " + obs.rawValue,
      ].filter(Boolean).join(" · "),
    );
  }
  const renderLine = (line: ReceiptPurchaseLine | ReceiptAdjustment) => (
    <div
      key={line.id}
      tabIndex={-1}
      data-receipt-line-id={line.id}
      className="local-ui-receipt-detail__line"
    >
      <ReceiptLineCard
        mode="management"
        isDisabled={isMutating}
        line={{
          id: line.id,
          type: "lineTotal" in line ? "purchase" : "adjustment",
          description: line.description,
          category:
            categories.find((category) => category.id === line.categoryId)
              ?.name ?? line.categoryId,
          amount: receiptLineAmount(line),
          selected: true,
          uncertain: false,
          ...("lineTotal" in line
            ? {
              quantity: line.quantity,
              unitPrice: line.unitPrice,
            }
            : {
              linkedLineDescription: line.lineId
                ? lineDescription(aggregate, line.lineId)
                : undefined,
            }),
        }}
        currency={receipt.currency}
        categoryControl={
          <QuickCategoryDialog
            line={line}
            categories={categories}
            isDisabled={isMutating}
            onSelect={(categoryId) =>
              handleQuickCategorySelect(
                line,
                categoryId,
                missingOnly
                  ? [...items, ...visibleAdjustments].indexOf(line)
                  : null,
              )}
          />
        }
        onEdit={() =>
          send({
            type: "receipt.detail.edit-line",
            lineId: line.id,
          })}
        onRemove={() =>
          send({
            type: "receipt.detail.request-line-delete",
            lineId: line.id,
          })}
      />
      {aggregate.barcodeAssociations.filter((a) =>
        a.targetId === line.id && reusedLabels.has(a.observationId)
      ).map((a) => (
        <Text key={a.id} tone="secondary">
          Catalog match · {reusedLabels.get(a.observationId)}
        </Text>
      ))}
    </div>
  );
  const showLines = (value: LineFilter) => {
    setFilter(value);
    document.scrollingElement?.scrollTo?.({ top: 0, behavior: "instant" });
  };
  const filterChoice = (value: LineFilter, label: string) => (
    <Button
      variant="quiet"
      aria-pressed={filter === value}
      isDisabled={isMutating}
      onPress={() => showLines(value)}
    >
      {label}
    </Button>
  );

  return (
    <ContentContainer size="review" className="local-ui-receipt-detail">
      <Stack gap={3}>
        <div className="local-ui-compact-header">
          <PageHeader
            title={receipt.merchant || "Receipt"}
            eyebrow={receipt.time
              ? `${receipt.date} · ${receipt.time}`
              : receipt.date}
            headingLevel={1}
            leading={
              <IconButton
                icon={<ArrowLeft />}
                aria-label={backLabel}
                variant="quiet"
                onPress={() => send({ type: "receipt.detail.back" })}
              />
            }
            actions={
              <>
                <BarcodeField
                  iconOnly
                  observations={quickBarcodesDraft ?? savedBarcodeDrafts}
                  productLabels={productLabels}
                  disabled={isMutating}
                  onOpenChange={(open) => {
                    if (open) {
                      quickBarcodesDraftRef.current = savedBarcodeDrafts;
                      setQuickBarcodesDraft(savedBarcodeDrafts);
                      quickBarcodesDirtyRef.current = false;
                      return;
                    }
                    const draftToSave = quickBarcodesDraftRef.current;
                    if (quickBarcodesDirtyRef.current && draftToSave !== null) {
                      quickMetadataUpdatingRef.current = true;
                      send({ type: "receipt.detail.edit-metadata" });
                      send({
                        type: "receipt.detail.change-metadata",
                        changes: {
                          merchant: receipt.merchant ?? null,
                          date: receipt.date,
                          time: receipt.time ?? null,
                          printedTotal: receipt.printedTotal,
                          barcodeObservations: draftToSave,
                        },
                      });
                      send({ type: "receipt.detail.save-metadata" });
                    }
                    quickBarcodesDraftRef.current = null;
                    setQuickBarcodesDraft(null);
                    quickBarcodesDirtyRef.current = false;
                  }}
                  onChange={(next) => {
                    quickBarcodesDirtyRef.current = true;
                    quickBarcodesDraftRef.current = next;
                    setQuickBarcodesDraft(next);
                  }}
                />
                <IconButton
                  aria-label="Edit details"
                  title="Edit details"
                  isDisabled={isMutating}
                  icon={<Pencil size={19} />}
                  onPress={() => send({ type: "receipt.detail.edit-metadata" })}
                />
              </>
            }
          />
        </div>

        <ReceiptBarcodeSummary
          count={aggregate.barcodeObservations.length - reusedLabels.size}
          labels={Object.entries(productLabels).filter(([id]) =>
            !reusedLabels.has(id)
          ).map(([, label]) => label)}
        />
        {difference === "0"
          ? (
            <div
              className="local-ui-receipt-detail__balance"
              role="group"
              aria-label="Receipt total"
            >
              <MoneyText
                amount={receipt.printedTotal}
                currency={receipt.currency}
              />
              <span>
                <CircleCheck size={17} aria-hidden="true" />Totals match
              </span>
            </div>
          )
          : (
            <ReceiptReconciliation
              printed={receipt.printedTotal}
              selected={selectedTotal}
              selectedLabel="Ledger total"
              difference={difference}
              currency={receipt.currency}
              mismatchMessage="Spending includes all items and adjustments. Check the lines or edit the receipt total."
            />
          )}

        {showFilters && (
          <div
            className="local-ui-receipt-detail__filters"
            role="group"
            aria-label="Show receipt lines"
          >
            {filterChoice("all", "All lines")}
            {(missing > 0 || missingOnly) &&
              filterChoice("uncategorized", `${missing} uncategorized`)}
            {filterChoice(
              "adjustments",
              adjustments.length
                ? `Adjustments (${adjustments.length})`
                : "Adjustments",
            )}
          </div>
        )}
        {missingOnly && !missing && (
          <div role="status">
            <Text>All lines have a category.</Text>
            <Button
              ref={showAllRef}
              variant="quiet"
              onPress={() => showLines("all")}
            >
              Show all lines
            </Button>
          </div>
        )}
        {filter !== "adjustments" && (!missingOnly || items.length > 0) && (
          <Stack gap={1} as="section" aria-label="Purchase lines">
            <Inline justify="space-between">
              <Heading level={2} size="md">
                Items ({items.length})
              </Heading>
              {!missingOnly && (
                <Button
                  variant="secondary"
                  isDisabled={isMutating}
                  onPress={() => {
                    pendingAddedLineIds.current = new Set([
                      ...purchaseLines.map((line) => line.id),
                      ...adjustments.map((line) =>
                        line.id
                      ),
                    ]);
                    send({
                      type: "receipt.detail.start-add-line",
                      changes: {
                        type: "purchase",
                        description: "",
                        categoryId: defaultCategoryId,
                        lineTotal: "",
                      },
                    });
                  }}
                >
                  <Icon>
                    <Plus />
                  </Icon>{" "}
                  Add item
                </Button>
              )}
            </Inline>
            {purchaseLines.length === 0
              ? <Text tone="secondary">No purchase lines remain.</Text>
              : items.map(renderLine)}
          </Stack>
        )}

        {(!missingOnly || visibleAdjustments.length > 0) && (
          <Stack gap={1} as="section" aria-label="Adjustments">
            <Inline justify="space-between">
              <Heading level={2} size="md">Adjustments</Heading>
              {!missingOnly && (
                <Button
                  variant="secondary"
                  isDisabled={isMutating}
                  onPress={() => {
                    pendingAddedLineIds.current = new Set([
                      ...purchaseLines.map((line) => line.id),
                      ...adjustments.map((line) =>
                        line.id
                      ),
                    ]);
                    send({
                      type: "receipt.detail.start-add-line",
                      changes: {
                        type: "adjustment",
                        description: "",
                        categoryId: defaultCategoryId,
                        amount: "",
                        lineId: null,
                      },
                    });
                  }}
                >
                  <Icon>
                    <Plus />
                  </Icon>{" "}
                  Add adjustment
                </Button>
              )}
            </Inline>
            {adjustments.length === 0
              ? (
                <Text size="label" tone="muted">
                  Discounts, returns and extra charges
                </Text>
              )
              : visibleAdjustments.map(renderLine)}
          </Stack>
        )}

        {filter === "all" && (
          <FormActions className="local-ui-receipt-detail__danger-actions">
            <DangerDialog
              trigger={
                <Button
                  variant="quiet"
                  className="local-ui-delete-trigger"
                  isDisabled={isMutating}
                  onPress={() =>
                    send({ type: "receipt.detail.request-receipt-delete" })}
                >
                  <Icon>
                    <Trash2 />
                  </Icon>{" "}
                  Delete receipt
                </Button>
              }
              title="Delete this receipt?"
              description="This permanently deletes all items on the receipt."
              confirmLabel="Delete receipt"
              isOpen={view.confirmingReceiptDelete}
              onOpenChange={(open) => {
                if (!open && view.confirmingReceiptDelete) {
                  send({ type: "receipt.detail.cancel-delete" });
                }
              }}
              onConfirm={() =>
                send({ type: "receipt.detail.confirm-receipt-delete" })}
              onCancel={closeDeleteDialog}
            />
          </FormActions>
        )}
      </Stack>

      <ReceiptReviewActions
        receiptId={receiptId}
        disabled={!view.ready}
        onReturn={() => send({ type: "receipt.detail.back" })}
      />

      <ReceiptDetailEditors
        actor={actor}
        categories={categories}
        linkOptions={links}
        currency={receipt.currency}
        quickUpdating={pendingQuickCategory.current !== null}
        quickMetadataUpdating={quickMetadataUpdatingRef.current}
      />

      <ConfirmDialog
        trigger={null}
        title="Delete this line?"
        description={pendingLine?.type === "receipt-purchase-line"
          ? finalPurchaseLine
            ? `“${pendingLine.description}” is the last item. Deleting it also deletes the receipt, adjustments and linked expenses.`
            : `Remove “${pendingLine.description}”? Linked adjustments will apply to the whole receipt.`
          : `Delete “${pendingLine?.description ?? "this adjustment"}”?`}
        confirmLabel="Delete line"
        confirmVariant="danger"
        isOpen={view.confirmingLineDelete}
        onConfirm={() => send({ type: "receipt.detail.confirm-line-delete" })}
        onCancel={closeDeleteDialog}
      />

      <ConfirmDialog
        trigger={null}
        title="Discard receipt changes?"
        description="The saved receipt will stay as it was."
        confirmLabel="Discard changes"
        confirmVariant="danger"
        isOpen={view.confirmingDiscard}
        cancelLabel="Keep editing"
        onConfirm={() => send({ type: "receipt.detail.discard-changes" })}
        onCancel={() => send({ type: "receipt.detail.cancel-discard" })}
      />

      {isMutating ? <StatusPanel title="Saving receipt change" /> : null}
    </ContentContainer>
  );
}
