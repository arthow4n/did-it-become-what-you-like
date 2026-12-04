import { memo } from "react";
import type { FocusEventHandler } from "react";
import { SearchField } from "../fields.tsx";

export type MerchantPickerProps = {
  value?: string;
  onValueChange?: (value: string) => void;
  onBlur?: FocusEventHandler<HTMLInputElement>;
  isDisabled?: boolean;
};

export const MerchantPicker = memo(function MerchantPicker(
  { value, onValueChange, onBlur, isDisabled }: MerchantPickerProps,
) {
  return (
    <SearchField
      label="Merchant"
      value={value}
      onValueChange={onValueChange}
      onBlur={onBlur}
      isDisabled={isDisabled}
    />
  );
});
