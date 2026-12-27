import { Cloud, FileUp, Plus } from "lucide-react";
import { NavigationRow } from "./navigation-row.tsx";
import {
  Button,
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
      <Stack gap={7} className="local-ui-first-use">
        <Stack gap={3}>
          <div className="local-ui-welcome-logo">
            <img
              src={import.meta.env.BASE_URL + "icons/icon-192.png"}
              width="48"
              height="48"
              alt=""
            />
            <strong>Dibwyl</strong>
          </div>
          <Heading level={1} size="lg">Start tracking expenses</Heading>
          <Text tone="secondary">
            Keep purchases in a project on this device. You can connect Drive
            later.
          </Text>
          <Button onPress={onCreateProject}>
            <Plus size={19} aria-hidden="true" />Create first project
          </Button>
        </Stack>
        <Stack gap={3}>
          <Heading level={2} size="sm">Already use Dibwyl?</Heading>
          <div className="local-ui-navigation-group">
            <NavigationRow
              icon={Cloud}
              title="Connect Google Drive"
              summary="Sync existing projects and your AI inbox."
              onOpen={onConnectDrive}
            />
            <NavigationRow
              icon={FileUp}
              title="Restore JSON backup"
              summary="Preview a saved file before restoring it."
              onOpen={onRestoreBackup}
            />
          </div>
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
