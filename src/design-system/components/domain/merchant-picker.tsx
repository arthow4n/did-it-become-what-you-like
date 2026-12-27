import { memo } from "react";
import type { FocusEventHandler } from "react";
import { SearchField } from "../fields.tsx";

export type MerchantPickerProps = {
  value?: string;
  error?: string;
  onValueChange?: (value: string) => void;
  onBlur?: FocusEventHandler<HTMLInputElement>;
  isDisabled?: boolean;
};

export const MerchantPicker = memo(function MerchantPicker(
  { value, onValueChange, onBlur, isDisabled, error }: MerchantPickerProps,
) {
  return (
    <SearchField
      label="Merchant"
      clearLabel="Clear merchant"
      error={error}
      enterKeyHint="next"
      value={value}
      onValueChange={onValueChange}
      onBlur={onBlur}
      isDisabled={isDisabled}
    />
  );
});
