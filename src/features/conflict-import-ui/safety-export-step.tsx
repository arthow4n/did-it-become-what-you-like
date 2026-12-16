import {
  Button,
  Checkbox,
  Heading,
  InlineNotice,
  Section,
  Stack,
  Text,
} from "../../design-system/index.ts";
import type { SafetyExportStepProps } from "./types.ts";

export type { SafetyExportStepProps };

export function SafetyExportStep({
  status,
  confirmation,
  errorMessage,
  onExport,
  onRetry,
  onConfirmationChange,
}: SafetyExportStepProps) {
  return (
    <Section className="conflict-import-safety-export">
      <Stack gap={3}>
        <Heading level={3} size="sm">Back up current data</Heading>
        <Text>
          Keep this JSON file to restore your current data.
        </Text>
        {status === "error"
          ? (
            <InlineNotice tone="danger" title="Safety export failed">
              {errorMessage ?? "The safety export was not completed."}
              <Button variant="secondary" onPress={onRetry}>
                Retry safety export
              </Button>
            </InlineNotice>
          )
          : null}
        {status === "ready"
          ? (
            <Checkbox
              isSelected={confirmation === "confirmed"}
              onChange={(selected) =>
                onConfirmationChange(selected ? "confirmed" : "unconfirmed")}
            >
              I’ve saved a backup and want to replace all current data.
            </Checkbox>
          )
          : null}
        {status !== "ready"
          ? (
            <Button
              variant="secondary"
              pending={status === "exporting"}
              isDisabled={status === "exporting"}
              onPress={onExport}
            >
              {status === "exporting"
                ? "Creating safety export"
                : "Create safety export"}
            </Button>
          )
          : null}
      </Stack>
    </Section>
  );
}
