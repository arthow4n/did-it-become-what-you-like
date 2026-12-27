import { BarcodeField } from "../barcode/barcode-field.tsx";
import { useActorRef, useSelector } from "@xstate/react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { LocalPort } from "../../adapters/ports/local.ts";
import {
  CalendarDateSchema,
  CanonicalDecimalSchema,
  CurrencyCodeSchema,
  moneyCompare,
  TimeOfDaySchema,
} from "../../domain/index.ts";
import {
  newReceiptLineId,
  nextReceiptLinePosition,
  type ReceiptCommitResult,
  type ReceiptDraftLine,
  receiptLineKey,
  receiptMismatchDifference,
  type ReceiptReviewDraft,
  receiptSelectedTotal,
} from "../../domain/receipt.ts";
import type { ProjectCategoryState } from "../../domain/organization.ts";
import { createReceiptReviewMachine } from "../../actors/receipt.ts";
import { X } from "lucide-react";
import {
  AdaptiveDialog,
  Button,
  ContentContainer,
  DecimalField,
  ErrorState,
  FormActions,
  formatMoney,
  Heading,
  IconButton,
  Inline,
  InlineNotice,
  List,
  ListRow,
  NativeDateField,
  NativeTimeField,
  PageHeader,
  ReceiptMetadata,
  ReceiptReconciliation,
  Stack,
  StatusPanel,
  StickyActionBar,
  Text,
  TextField,
} from "../../design-system/index.ts";
import { LineEditorDialog } from "./line-dialogs.tsx";
export { LineEditorDialog, QuickCategoryDialog } from "./line-dialogs.tsx";
import {
  ReceiptReviewLine,
  sameReviewLinks,
  selectReviewLinks,
} from "./review-line.tsx";
import { useNotifyLocalMutation } from "../sync-ui/index.ts";
import { type ReceiptReviewMode, useDirtyBeforeUnload } from "./types.ts";

function unsignedDecimal(value: string): string {
  return value.startsWith("-") ? value.slice(1) : value;
}

function outflowDecimal(value: string): string {
  const unsigned = unsignedDecimal(value);
  return unsigned === "0" ? "0" : `-${unsigned}`;
}

export function ReceiptReviewScreen({
  local,
  state,
  initialReview,
  mode = "scanned",
  persistenceKey,
  onDirtyChange,
  onDiscardDisabledChange,
  discardRequest,
  onSaved,
  onClose,
}: {
  local: LocalPort;
  state: ProjectCategoryState;
  initialReview?: ReceiptReviewDraft;
  mode?: ReceiptReviewMode;
  persistenceKey?: string;
  onDirtyChange?: (dirty: boolean) => void;
  onDiscardDisabledChange?: (disabled: boolean) => void;
  discardRequest?: number;
  onSaved?: (result: ReceiptCommitResult) => void;
  onClose: () => void;
}) {
  const isManual = mode === "manual";
  const isMenu = mode === "menu";
  const pageTitle = isManual
    ? "New receipt"
    : isMenu
    ? "Review menu items"
    : "Review receipt";
  const machine = useMemo(
    () => createReceiptReviewMachine({ local, organization: local }),
    [local],
  );
  const actor = useActorRef(machine, {
    input: {
      ...(initialReview ? { initialReview } : {}),
      ...(persistenceKey ? { persistenceKey } : {}),
      ...(isManual ? { restoreExisting: true } : {}),
    },
  });
  const snapshot = useSelector(
    actor,
    (value) => value,
    (a, b) =>
      a.value === b.value && a.context.review === b.context.review &&
      a.context.error === b.context.error &&
      a.context.result === b.context.result,
  );
  const send = actor.send;
  const links = useSelector(actor, selectReviewLinks, sameReviewLinks);
  const [openSent, setOpenSent] = useState(false);
  const [metadataOpen, setMetadataOpen] = useState(false);
  // A render-time initializer can be reused by React Compiler across adds.
  // Reserve one ID for the open editor and rotate it after each accepted line.
  const [lineKey, setLineKey] = useState(receiptLineKey);
  const [metadataError, setMetadataError] = useState<string>();
  const doneRef = useRef(false);
  const syncMutationHandled = useRef(false);
  const metadataReturnFocusRef = useRef<HTMLElement | null>(null);
  const mismatchNoticeRef = useRef<HTMLDivElement | null>(null);
  const handledDiscardRequest = useRef(discardRequest ?? 0);
  const notifyLocalMutation = useNotifyLocalMutation();

  const openMetadata = () => {
    const activeElement = document.activeElement;
    metadataReturnFocusRef.current = activeElement instanceof HTMLElement
      ? activeElement
      : null;
    setMetadataOpen(true);
  };
  const closeMetadata = () => {
    setMetadataOpen(false);
    const returnFocus = metadataReturnFocusRef.current;
    queueMicrotask(() => {
      if (returnFocus?.isConnected) returnFocus.focus();
    });
  };

  useEffect(() => {
    if (openSent) return;
    setOpenSent(true);
    if (!initialReview) {
      send({ type: "receipt.review.hydrate" });
    }
  }, [initialReview, openSent, send]);

  const reviewChanged = (review: ReceiptReviewDraft | null): boolean => {
    if (!review) return false;
    if (!initialReview) return true;
    return JSON.stringify({
      parent: review.parent,
      lines: review.lines,
    }) !== JSON.stringify({
      parent: initialReview.parent,
      lines: initialReview.lines,
    });
  };
  const dirty = snapshot.hasTag("dirty") &&
    (!isManual || reviewChanged(snapshot.context.review));
  useDirtyBeforeUnload(dirty);

  useEffect(() => {
    onDirtyChange?.(dirty);
    onDiscardDisabledChange?.(snapshot.hasTag("saving"));
  }, [onDiscardDisabledChange, onDirtyChange, snapshot]);

  useEffect(() => {
    if (
      discardRequest === undefined ||
      discardRequest === handledDiscardRequest.current
    ) return;
    handledDiscardRequest.current = discardRequest;
    if (snapshot.hasTag("saving")) return;
    if (snapshot.matches("closed") || snapshot.matches("hydrating")) {
      onClose();
      return;
    }
    send({ type: "receipt.review.discard" });
  }, [discardRequest, onClose, send, snapshot]);

  useEffect(() => {
    if (!snapshot.matches("mismatch")) return;
    queueMicrotask(() => {
      const container = mismatchNoticeRef.current;
      if (!container) return;
      container.scrollIntoView?.({ block: "nearest" });
      container.querySelector<HTMLElement>("button")?.focus();
    });
  }, [snapshot]);

  useEffect(() => {
    if (doneRef.current) return;
    if (
      snapshot.matches("saved") || snapshot.matches("discarded") ||
      snapshot.matches("cancelled")
    ) {
      doneRef.current = true;
      if (snapshot.matches("saved") && !syncMutationHandled.current) {
        syncMutationHandled.current = true;
        if (snapshot.context.result) {
          onSaved?.(snapshot.context.result);
        }
        notifyLocalMutation?.();
      }
      onClose();
    }
  }, [onClose, onSaved, snapshot, notifyLocalMutation]);

  if (snapshot.matches("hydrating") && !snapshot.context.review) {
    return (
      <ContentContainer size="review">
        <PageHeader title={pageTitle} headingLevel={1} />
        <StatusPanel title="Loading receipt review" />
      </ContentContainer>
    );
  }
  if (snapshot.matches("closed")) {
    return (
      <ContentContainer size="review">
        <Stack gap={4}>
          <PageHeader title={pageTitle} headingLevel={1} />
          <Text>There is no receipt review to restore.</Text>
        </Stack>
      </ContentContainer>
    );
  }
  if (snapshot.matches("failed") && snapshot.context.review === null) {
    return (
      <ContentContainer size="review">
        <Stack gap={4}>
          <PageHeader title={pageTitle} headingLevel={1} />
          <ErrorState
            title="Receipt review needs recovery"
            action={
              <Inline>
                <Button
                  variant="secondary"
                  onPress={() => send({ type: "receipt.review.retry" })}
                >
                  Retry
                </Button>
                <Button
                  variant="quiet"
                  onPress={() => send({ type: "receipt.review.discard" })}
                >
                  Discard review
                </Button>
              </Inline>
            }
          >
            {snapshot.context.error?.message ??
              "The receipt review could not be recovered."}
          </ErrorState>
        </Stack>
      </ContentContainer>
    );
  }
  if (
    snapshot.matches("clearing") || snapshot.matches("cleared") ||
    snapshot.matches("saved") || snapshot.matches("discarded") ||
    snapshot.matches("cancelled")
  ) {
    if (!snapshot.context.review) {
      return null;
    }
  }
  const review = snapshot.context.review;
  if (!review) {
    return (
      <ContentContainer size="review">
        <Stack gap={4}>
          <PageHeader title={pageTitle} headingLevel={1} />
          <ErrorState title="Receipt review unavailable">
            The validated receipt draft could not be opened.
          </ErrorState>
        </Stack>
      </ContentContainer>
    );
  }
  const selectedTotal = receiptSelectedTotal(review);
  const difference = receiptMismatchDifference(review);
  const emptyManual = isManual && !review.lines.length;
  const selected = review.lines.filter((line) => line.selected);
  const selectedCount = selected.length;
  const hasAdjustments = review.lines.some((line) =>
    line.type === "adjustment"
  );
  const selectedNoun = selected.some((line) => line.type === "adjustment")
    ? "line"
    : "item";
  const categories = state.categories;
  const updateParent = (parent: ReceiptReviewDraft["parent"]) => {
    if (
      !CalendarDateSchema.safeParse(parent.date).success ||
      (parent.time && !TimeOfDaySchema.safeParse(parent.time).success) ||
      !CurrencyCodeSchema.safeParse(parent.currency).success ||
      !CanonicalDecimalSchema.safeParse(parent.printedTotal).success
    ) {
      setMetadataError(
        "Enter a valid date, time, currency, and printed total.",
      );
      return;
    }
    setMetadataError(undefined);
    send({ type: "receipt.review.change-parent", parent });
    setMetadataOpen(false);
  };
  const nextLineId = newReceiptLineId(
    nextReceiptLinePosition(review.lines),
    lineKey,
  );
  const newLine = {
    type: "purchase" as const,
    id: nextLineId,
    description: "",
    categoryId: categories.find((category) => !category.archived)?.id ??
      "category-uncategorized",
    lineTotal: "0" as const,
    selected: false,
    uncertain: false,
  } satisfies ReceiptDraftLine;
  const adjustment: ReceiptDraftLine = {
    type: "adjustment",
    id: nextLineId,
    description: "",
    categoryId: newLine.categoryId,
    amount: "0",
    selected: true,
    uncertain: false,
  };
  const saving = snapshot.hasTag("saving");
  const addLine = (line: ReceiptDraftLine) => {
    if (
      actor.getSnapshot().context.review?.lines.some((item) =>
        item.id === line.id
      )
    ) return;
    send({
      type: "receipt.review.add-line",
      line: { ...line, selected: true },
    });
    setLineKey(receiptLineKey());
  };
  const closeReview = () => {
    if (snapshot.hasTag("saving")) return;
    if (isManual && !dirty) {
      send({ type: "receipt.review.discard" });
      return;
    }
    onClose();
  };

  return (
    <ContentContainer size="review">
      <Stack gap={3}>
        <div className="local-ui-compact-header">
          <PageHeader
            title={pageTitle}
            headingLevel={1}
            leading={dirty
              ? (
                <AdaptiveDialog
                  trigger={
                    <IconButton
                      icon={<X />}
                      aria-label="Close"
                      variant="quiet"
                    />
                  }
                  title="Discard receipt review?"
                >
                  {(close) => (
                    <Stack gap={4}>
                      <Text>Your saved review draft will be removed.</Text>
                      <Inline>
                        <Button variant="quiet" onPress={close}>
                          Keep reviewing
                        </Button>
                        <Button
                          variant="danger"
                          onPress={() => {
                            send({ type: "receipt.review.discard" });
                            close();
                          }}
                        >
                          Discard review
                        </Button>
                      </Inline>
                    </Stack>
                  )}
                </AdaptiveDialog>
              )
              : (
                <IconButton
                  icon={<X />}
                  aria-label="Close"
                  variant="quiet"
                  isDisabled={snapshot.hasTag("saving")}
                  onPress={closeReview}
                />
              )}
            actions={
              <BarcodeField
                observations={review.parent.barcodeObservations}
                disabled={snapshot.hasTag("saving")}
                onChange={(barcodeObservations) => {
                  const current = actor.getSnapshot().context.review;
                  if (current) {
                    send({
                      type: "receipt.review.change-parent",
                      parent: {
                        ...current.parent,
                        barcodeObservations: barcodeObservations.length
                          ? barcodeObservations
                          : undefined,
                      },
                    });
                  }
                }}
              />
            }
          />
        </div>
        <ReceiptMetadata
          metadata={{
            merchant: review.parent.merchant,
            date: review.parent.date,
            time: review.parent.time,
            currency: review.parent.currency,
            printedTotal: review.parent.printedTotal,
          }}
          totalLabel={isManual
            ? "Total paid"
            : isMenu
            ? "Bill total"
            : undefined}
          isDisabled={saving}
          hideTotal={(!isMenu && !emptyManual) ||
            moneyCompare(review.parent.printedTotal, "0") === 0}
          onEdit={openMetadata}
        />
        {!isMenu && !emptyManual
          ? (
            <ReceiptReconciliation
              printed={review.parent.printedTotal}
              selected={selectedTotal}
              difference={difference}
              currency={review.parent.currency}
              printedLabel={isManual ? "Total paid" : undefined}
              selectedLabel={isManual ? "Items total" : undefined}
              mismatchMessage={isManual
                ? "The items don’t add up to the amount paid."
                : undefined}
            />
          )
          : null}
        {review.uncertainty.length && !isManual
          ? (
            <InlineNotice tone="warning" title="AI review notes">
              <List label="AI review notes">
                {review.uncertainty.map((item) => (
                  <ListRow key={item}>{item}</ListRow>
                ))}
              </List>
            </InlineNotice>
          )
          : null}
        {snapshot.matches("mismatch")
          ? (
            <div ref={mismatchNoticeRef}>
              <InlineNotice
                tone="warning"
                title="Totals don’t match"
              >
                <Button
                  onPress={() =>
                    send({ type: "receipt.review.confirm-mismatch" })}
                >
                  Save anyway
                </Button>
              </InlineNotice>
            </div>
          )
          : null}
        {snapshot.matches("failed")
          ? (
            <InlineNotice tone="danger" title="Receipt was not saved">
              {snapshot.context.error?.message ?? "Try again."}
              <Text size="caption" tone="secondary">
                Error code: {snapshot.context.error?.code ?? "unknown"}
                {snapshot.context.error?.operation
                  ? ` · Operation: ${snapshot.context.error.operation}`
                  : ""}
              </Text>
              <Inline>
                <Button
                  variant="secondary"
                  onPress={() => send({ type: "receipt.review.retry" })}
                >
                  Retry
                </Button>
                <Button
                  variant="quiet"
                  onPress={() => send({ type: "receipt.review.discard" })}
                >
                  Discard review
                </Button>
              </Inline>
            </InlineNotice>
          )
          : null}
        <Stack
          gap={1}
          as="section"
          aria-label="Items"
        >
          <Inline justify="space-between">
            <Heading level={2} size="md">
              {emptyManual
                ? "Receipt items"
                : `${
                  hasAdjustments ? "Lines" : "Items"
                } (${review.lines.length})`}
            </Heading>
            <LineEditorDialog
              line={newLine}
              categories={categories}
              linkOptions={links}
              triggerLabel={isManual ? "Add item" : "Add missing line"}
              triggerVariant={emptyManual ? "primary" : "secondary"}
              dialogTitle="Add receipt item"
              manual={isManual}
              adding
              isDisabled={saving}
              onSave={addLine}
            />
          </Inline>
          {review.lines.map((line) => (
            <ReceiptReviewLine
              key={line.id}
              actor={actor}
              lineId={line.id}
              categories={categories}
              links={links}
              mode={mode}
            />
          ))}
        </Stack>
        {!isMenu && review.lines.some((line) => line.type === "purchase") && (
          <LineEditorDialog
            line={adjustment}
            categories={categories}
            linkOptions={links}
            triggerLabel="Add adjustment"
            triggerVariant="secondary"
            dialogTitle="Add adjustment"
            manual={isManual}
            adding
            isDisabled={saving}
            onSave={addLine}
          />
        )}
        {emptyManual
          ? (
            <Text size="label" tone="secondary">
              Enter the total in Edit details. Add discounts and extra charges
              after your first item.
            </Text>
          )
          : (
            <StickyActionBar>
              <Button
                pending={snapshot.matches("saving") ||
                  snapshot.matches("clearing")}
                isDisabled={snapshot.hasTag("saving") ||
                  snapshot.matches("failed") || selectedCount === 0}
                onPress={() =>
                  send({
                    type: "receipt.review.submit",
                    confirmMismatch: isMenu || snapshot.matches("mismatch"),
                  })}
              >
                {selectedCount === 0
                  ? "Select items to save"
                  : isManual
                  ? `Save receipt with ${selectedCount} ${selectedNoun}${
                    selectedCount === 1 ? "" : "s"
                  }`
                  : isMenu
                  ? "Save " + selectedCount + " selected " +
                    (selectedCount === 1 ? "item" : "items") + " · " +
                    formatMoney(
                      unsignedDecimal(selectedTotal),
                      review.parent.currency,
                    )
                  : "Save " + selectedCount + " selected " +
                    (selectedCount === 1 ? "entry" : "entries")}
              </Button>
            </StickyActionBar>
          )}
      </Stack>
      {metadataOpen
        ? (
          <ReceiptMetadataEditor
            parent={review.parent}
            onSave={updateParent}
            error={metadataError}
            onClose={closeMetadata}
            manual={isManual}
            menu={isMenu}
          />
        )
        : null}
    </ContentContainer>
  );
}

export function ReceiptMetadataEditor({
  parent,
  onSave,
  onClose,
  error,
  manual = false,
  menu = false,
}: {
  parent: ReceiptReviewDraft["parent"];
  onSave: (parent: ReceiptReviewDraft["parent"]) => void;
  onClose: () => void;
  error?: string;
  manual?: boolean;
  menu?: boolean;
}) {
  const [merchant, setMerchant] = useState(parent.merchant ?? "");
  const [date, setDate] = useState(parent.date);
  const [time, setTime] = useState(parent.time ?? "");
  const [currency, setCurrency] = useState(parent.currency);
  const [printedTotal, setPrintedTotal] = useState(
    menu
      ? (moneyCompare(parent.printedTotal, "0") === 0
        ? ""
        : unsignedDecimal(parent.printedTotal))
      : manual
      ? unsignedDecimal(parent.printedTotal)
      : parent.printedTotal,
  );
  return (
    <AdaptiveDialog
      isOpen
      title={menu ? "Edit restaurant details" : "Edit receipt details"}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Stack gap={4}>
        <TextField
          autoFocus
          label="Merchant"
          placeholder="No merchant entered"
          value={merchant}
          onChange={setMerchant}
        />
        <div className="local-ui-form-row local-ui-form-row--date-time">
          <NativeDateField
            label="Date"
            value={date}
            onChange={(event) => setDate(event.currentTarget.value)}
          />
          <NativeTimeField
            label="Time (optional)"
            value={time}
            onChange={(event) => setTime(event.currentTarget.value)}
          />
        </div>
        <TextField
          label="Currency"
          value={currency}
          onChange={(value) => setCurrency(value.toUpperCase())}
        />
        <DecimalField
          label={manual
            ? "Total paid"
            : menu
            ? "Bill total (optional)"
            : "Printed receipt total"}
          value={printedTotal}
          onChange={setPrintedTotal}
          signToggleLabel={manual || menu
            ? undefined
            : "Change receipt total sign"}
          description={menu
            ? "Leave blank to use the selected items’ total."
            : undefined}
        />
        {error
          ? (
            <InlineNotice tone="danger" title="Check receipt details">
              {error}
            </InlineNotice>
          )
          : null}
        <FormActions className="ds-dialog__pair ds-dialog__footer">
          <Button variant="secondary" onPress={onClose}>
            Cancel
          </Button>
          <Button
            onPress={() =>
              onSave({
                ...parent,
                merchant: merchant.trim() || undefined,
                date,
                time: time.trim() || undefined,
                currency,
                printedTotal: manual
                  ? outflowDecimal(printedTotal)
                  : menu
                  ? (!printedTotal.trim() ? "0" : outflowDecimal(printedTotal))
                  : printedTotal,
              })}
          >
            Save details
          </Button>
        </FormActions>
      </Stack>
    </AdaptiveDialog>
  );
}
