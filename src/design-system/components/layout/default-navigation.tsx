import type { ReactNode } from "react";
import { Folders, Inbox, ListOrdered, Plus, Settings } from "lucide-react";
import { AppNavigation } from "./app-navigation.tsx";

export type AppNavigationIconSet = {
  expenses?: ReactNode;
  manual?: ReactNode;
  inbox?: ReactNode;
  organize?: ReactNode;
  settings?: ReactNode;
};

export type DefaultNavigationProps = {
  selected?: string;
  onSelect?: (id: string) => void;
  icons?: AppNavigationIconSet;
  unread?: number;
};

export function DefaultNavigation(
  { selected = "expenses", onSelect, icons = {}, unread = 0 }:
    DefaultNavigationProps,
) {
  return (
    <AppNavigation
      items={[
        {
          id: "expenses",
          label: "Expenses",
          icon: icons.expenses ?? <ListOrdered />,
          selected: selected === "expenses",
        },
        {
          id: "inbox",
          label: "AI inbox",
          icon: icons.inbox ?? <Inbox />,
          selected: selected === "inbox",
          count: unread,
        },
        {
          id: "manual",
          label: "Add",
          icon: icons.manual ?? <Plus />,
          selected: selected === "manual",
        },
        {
          id: "organize",
          label: "Organize",
          icon: icons.organize ?? <Folders />,
          selected: selected === "organize",
        },
        {
          id: "settings",
          label: "Settings",
          icon: icons.settings ?? <Settings />,
          selected: selected === "settings",
        },
      ]}
      onSelect={onSelect}
    />
  );
}
