import type { ReactNode } from "react";
import { Button, Card, Heading, Stack } from "../primitives.tsx";
import { FormActions } from "../layout.tsx";
import { SecretField } from "../fields.tsx";
import { InlineNotice } from "../feedback.tsx";

export type ReceiptQuickSetupProps = {
  providerName: string;
  providerDisclosure?: ReactNode;
  value: string;
  onChange: (value: string) => void;
  onSave: () => void;
  error?: string;
  busy?: boolean;
  showHeading?: boolean;
  autoFocus?: boolean;
};

export function ReceiptQuickSetup(
  {
    providerName,
    providerDisclosure,
    value,
    onChange,
    onSave,
    error,
    busy,
    showHeading = true,
    autoFocus = false,
  }: ReceiptQuickSetupProps,
) {
  return (
    <Card as="section">
      <Stack gap={4}>
        {showHeading
          ? <Heading size="sm">Set up {providerName}</Heading>
          : null}
        <SecretField
          label="API key"
          autoFocus={autoFocus}
          value={value}
          onChange={onChange}
          description="This browser saves your key. Scripts on this site can read it."
          error={error}
        />
        <InlineNotice tone="warning" title="Scan privacy">
          Scans send your file and category details to {providerName}.{" "}
          {providerDisclosure} Dibwyl doesn’t save the file.
        </InlineNotice>
        <FormActions>
          <Button
            pending={busy}
            isDisabled={busy || value.trim().length === 0}
            onPress={onSave}
          >
            Save and continue
          </Button>
        </FormActions>
      </Stack>
    </Card>
  );
}
