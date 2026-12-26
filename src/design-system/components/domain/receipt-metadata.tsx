import type { ReactNode } from "react";
import { Pencil } from "lucide-react";
import {
  Badge,
  Card,
  Heading,
  IconButton,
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
};

export function ReceiptMetadata(
  {
    metadata,
    onEdit,
    totalLabel = "Receipt total",
    hideTotal = false,
  }: ReceiptMetadataProps,
) {
  const merchantName = metadata.merchant?.trim();
  const barcodeCount = metadata.barcodeCount ?? 0;
  return (
    <Card as="section">
      <Inline justify="space-between">
        <Stack gap={1}>
          {merchantName
            ? <Heading size="sm">{merchantName}</Heading>
            : (
              <Inline gap={2}>
                <Heading size="sm">No merchant</Heading>
                <Badge tone="warning">Not filled</Badge>
              </Inline>
            )}
          <Text tone="secondary">
            {metadata.date}
            {metadata.time ? ` · ${metadata.time}` : ""} · {metadata.currency}
          </Text>
        </Stack>
        {onEdit
          ? (
            <IconButton
              icon={<Pencil size={18} />}
              aria-label="Edit"
              variant="quiet"
              onPress={onEdit}
            />
          )
          : null}
      </Inline>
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
    </Card>
  );
}
