import type { ReactNode } from "react";
import {
  Button,
  Heading,
  Inline,
  MoneyText,
  Stack,
  Text,
} from "../primitives.tsx";

export type ReceiptMetadataViewModel = {
  merchant?: string;
  date: string;
  time?: string;
  currency: string;
  printedTotal: string;
  barcodeCount?: number;
  barcodeLabels?: readonly string[];
};

export type ReceiptMetadataProps = {
  metadata: ReceiptMetadataViewModel;
  onEdit?: () => void;
  totalLabel?: ReactNode;
  hideTotal?: boolean;
  merchantInHeading?: boolean;
  isDisabled?: boolean;
};

export function ReceiptMetadata(
  {
    metadata,
    onEdit,
    totalLabel = "Receipt total",
    hideTotal = false,
    merchantInHeading = false,
    isDisabled,
  }: ReceiptMetadataProps,
) {
  const merchantName = metadata.merchant?.trim();
  const barcodeCount = metadata.barcodeCount ?? 0;
  return (
    <section className="ds-receipt-metadata">
      <div className="ds-receipt-metadata__main">
        <Stack gap={1}>
          {!merchantInHeading && (
            <Heading size="sm">{merchantName || "No merchant"}</Heading>
          )}
          <Text size="label" tone="secondary">
            {metadata.date}
            {metadata.time ? ` · ${metadata.time}` : ""} · {metadata.currency}
          </Text>
        </Stack>
        {onEdit && (
          <Button isDisabled={isDisabled} variant="secondary" onPress={onEdit}>
            Edit details
          </Button>
        )}
      </div>
      {barcodeCount > 0
        ? (
          <Stack gap={1}>
            <Text tone="secondary">
              {barcodeCount} {barcodeCount === 1 ? "barcode" : "barcodes"}
            </Text>
            {metadata.barcodeLabels?.length
              ? (
                <Text tone="secondary">
                  {metadata.barcodeLabels.slice(0, 3).join(" · ")}
                  {metadata.barcodeLabels.length > 3
                    ? ` · +${metadata.barcodeLabels.length - 3} more`
                    : ""}
                </Text>
              )
              : null}
          </Stack>
        )
        : null}
      {!hideTotal
        ? (
          <Inline justify="space-between">
            <Text tone="secondary">{totalLabel}</Text>
            <MoneyText
              amount={metadata.printedTotal}
              currency={metadata.currency}
            />
          </Inline>
        )
        : null}
    </section>
  );
}
