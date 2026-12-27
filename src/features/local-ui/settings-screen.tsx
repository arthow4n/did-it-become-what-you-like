import {
  ArrowDownUp,
  Clock3,
  Cloud,
  Info,
  ReceiptText,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import {
  ContentContainer,
  Heading,
  PageHeader,
  Stack,
} from "../../design-system/index.ts";
import { NavigationRow } from "./navigation-row.tsx";

export function SettingsScreen(
  {
    expenseDayBoundary,
    syncSummary,
    receiptSummary,
    mcpSummary,
    onReceipt,
    onSync,
    onMcp,
    onImport,
    onPrivacy,
    onPreferences,
    onAbout,
  }: {
    expenseDayBoundary: string;
    syncSummary?: string;
    receiptSummary?: string;
    mcpSummary?: string;
    onReceipt?: () => void;
    onSync?: () => void;
    onMcp?: () => void;
    onImport?: () => void;
    onPrivacy?: () => void;
    onPreferences?: () => void;
    onAbout?: () => void;
  },
) {
  const sections = [
    {
      title: "Connections",
      rows: [
        {
          title: "Google Drive and sync",
          icon: Cloud,
          summary: syncSummary,
          onOpen: onSync,
        },
        {
          title: "AI assistant (MCP)",
          icon: Sparkles,
          summary: mcpSummary,
          onOpen: onMcp,
        },
        {
          title: "Receipt scanning",
          icon: ReceiptText,
          summary: receiptSummary,
          onOpen: onReceipt,
        },
      ],
    },
    {
      title: "App and data",
      rows: [
        {
          title: "Preferences",
          icon: Clock3,
          summary: `Expense day starts at ${expenseDayBoundary}`,
          onOpen: onPreferences,
        },
        {
          title: "Import and export",
          icon: ArrowDownUp,
          summary: "Back up or restore all projects",
          onOpen: onImport,
        },
        { title: "Data and privacy", icon: ShieldCheck, onOpen: onPrivacy },
        {
          title: "About",
          icon: Info,
          summary: "Updates and installation",
          onOpen: onAbout,
        },
      ],
    },
  ];
  return (
    <ContentContainer size="readable">
      <Stack gap={5}>
        <PageHeader title="Settings" headingLevel={1} />
        {sections.map(({ title, rows }) => (
          <section key={title}>
            <Stack gap={2}>
              <Heading level={2} size="sm">{title}</Heading>
              <div className="local-ui-navigation-group">
                {rows.map((row) => (
                  <NavigationRow
                    key={row.title}
                    label={`Open ${row.title}`}
                    {...row}
                  />
                ))}
              </div>
            </Stack>
          </section>
        ))}
      </Stack>
    </ContentContainer>
  );
}
