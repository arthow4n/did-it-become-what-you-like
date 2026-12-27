import type { ReactNode } from "react";
import { useOpenState } from "./shared.ts";
import type { ButtonVariant } from "../shared.ts";
import { Button, Stack, Text } from "../primitives.tsx";
import { FormActions } from "../layout.tsx";
import {
  AdaptiveDialog,
  type AdaptiveDialogProps,
} from "./adaptive-dialog.tsx";

export type ConfirmDialogProps = Omit<AdaptiveDialogProps, "children"> & {
  description: ReactNode;
  confirmLabel: string;
  confirmDisabled?: boolean;
  onConfirm: () => void;
  confirmVariant?: ButtonVariant;
  cancelLabel?: string;
  onCancel?: () => void;
};

export function ConfirmDialog({
  description,
  confirmLabel,
  confirmDisabled,
  onConfirm,
  confirmVariant = "primary",
  cancelLabel = "Cancel",
  onCancel,
  isOpen,
  onOpenChange,
  ...props
}: ConfirmDialogProps) {
  const [opened, setOpened] = useOpenState(isOpen, onOpenChange);
  return (
    <AdaptiveDialog
      {...props}
      isOpen={opened}
      onOpenChange={(open) => {
        if (!open) onCancel?.();
        setOpened(open);
      }}
    >
      {(close) => (
        <Stack gap={4}>
          <Text as="div">{description}</Text>
          <FormActions className="ds-dialog__pair">
            <Button
              variant="secondary"
              onPress={close}
            >
              {cancelLabel}
            </Button>
            <Button
              variant={confirmVariant}
              isDisabled={confirmDisabled}
              onPress={() => {
                onConfirm();
                setOpened(false);
              }}
            >
              {confirmLabel}
            </Button>
          </FormActions>
        </Stack>
      )}
    </AdaptiveDialog>
  );
}
