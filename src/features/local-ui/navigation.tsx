import {
  ActionCard,
  ConfirmDialog,
  ContentContainer,
  Heading,
  PageHeader,
  Skeleton,
  Stack,
  Text,
} from "../../design-system/index.ts";
export function FirstUseScreen({
  onCreateProject,
  onRestoreBackup,
  onConnectDrive,
}: {
  onCreateProject?: () => void;
  onRestoreBackup?: () => void;
  onConnectDrive?: () => void;
}) {
  return (
    <ContentContainer size="readable">
      <Stack gap={8} className="local-ui-first-use">
        <Stack gap={3}>
          <Text size="label" tone="muted">Dibwyl</Text>
          <Heading level={1} size="lg">Start tracking expenses</Heading>
        </Stack>
        <Stack gap={3}>
          <ActionCard
            title="Create first project"
            onPress={onCreateProject}
          />
          <ActionCard
            title="Restore JSON backup"
            onPress={onRestoreBackup}
          />
          <ActionCard
            title="Connect Google Drive"
            onPress={onConnectDrive}
          />
        </Stack>
      </Stack>
    </ContentContainer>
  );
}
export function DirtyExitGuard({
  isOpen,
  onKeepEditing,
  onDiscard,
  discardDisabled = false,
}: {
  isOpen: boolean;
  onKeepEditing: () => void;
  onDiscard: () => void;
  discardDisabled?: boolean;
}) {
  return (
    <ConfirmDialog
      title="Unsaved changes"
      description="Leaving will discard the changes you made here."
      isOpen={isOpen}
      cancelLabel="Keep editing"
      onCancel={onKeepEditing}
      confirmLabel={discardDisabled ? "Finishing save…" : "Discard changes"}
      confirmDisabled={discardDisabled}
      onConfirm={onDiscard}
      confirmVariant="danger"
    />
  );
}
export type LoadingScreenProps = { readonly title?: string };
export function LoadingScreen(props?: LoadingScreenProps) {
  const title = props?.title ?? "Loading local data";
  return (
    <ContentContainer size="readable">
      <Stack gap={4}>
        <PageHeader headingLevel={1} title={title} />
        <Skeleton style={{ width: "12rem", height: "2rem" }} />
        <Skeleton style={{ width: "100%", height: "6rem" }} />
      </Stack>
    </ContentContainer>
  );
}
