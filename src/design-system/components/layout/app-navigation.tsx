import type { ReactNode } from "react";
import {
  Box as MantineBox,
  UnstyledButton as MantineUnstyledButton,
} from "@mantine/core";
import { Icon } from "../primitives.tsx";

export type NavigationItem = {
  id: string;
  label: string;
  icon?: ReactNode;
  selected?: boolean;
  action?: boolean;
  count?: number;
  disabled?: boolean;
};

export type AppNavigationProps = {
  items: NavigationItem[];
  onSelect?: (id: string) => void;
  label?: string;
};

export function AppNavigation(
  { items, onSelect, label = "Application" }: AppNavigationProps,
) {
  return (
    <MantineBox component="nav" className="ds-navigation" aria-label={label}>
      {items.map((item) => (
        <MantineUnstyledButton
          key={item.id}
          type="button"
          className="ds-navigation__item"
          disabled={item.disabled}
          data-selected={item.selected ? "true" : undefined}
          data-action={item.action ? "true" : undefined}
          aria-label={item.count
            ? `${item.label}, ${item.count} new`
            : undefined}
          aria-current={item.selected ? "page" : undefined}
          aria-disabled={item.disabled ? "true" : undefined}
          onClick={() => onSelect?.(item.id)}
        >
          {item.icon ? <Icon>{item.icon}</Icon> : null}
          {item.count
            ? (
              <span className="ds-navigation__count" aria-hidden="true">
                {item.count}
              </span>
            )
            : null}
          <span>{item.label}</span>
        </MantineUnstyledButton>
      ))}
    </MantineBox>
  );
}
