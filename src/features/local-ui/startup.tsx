import { useEffect, useState } from "react";
import type { ContractFailure } from "../../actors/contracts/index.ts";
import { APP_COMMIT } from "../../app/build-info.ts";
import {
  Button,
  ContentContainer,
  Heading,
  InlineNotice,
  Stack,
  Text,
} from "../../design-system/index.ts";
import { PwaRuntime, PwaUpdateNotice } from "../settings-pwa.tsx";
import { LoadingScreen } from "./navigation.tsx";

export function Startup({
  stage,
  failure,
  onRetry,
}: {
  stage: "storage" | "records";
  failure?: Pick<ContractFailure, "code"> | null;
  onRetry: () => void;
}) {
  const [delayed, setDelayed] = useState(false);
  useEffect(() => {
    if (failure) return;
    const timer = globalThis.setTimeout(() => setDelayed(true), 8000);
    return () => globalThis.clearTimeout(timer);
  }, [failure]);
  if (!delayed && !failure) return <LoadingScreen />;
  const reason = failure?.code === "quota"
    ? "Storage is full. Free up space on this device and try again."
    : failure?.code === "corrupt-data"
    ? "Dibwyl couldn’t validate the saved data. Check for an app update and try again."
    : failure
    ? "Close other Dibwyl tabs and try again. Your records stay on this device."
    : "A large ledger or another tab can slow this down. You can wait, or close other Dibwyl tabs and reload.";
  return (
    <PwaRuntime dirty={false} usefulActionVersion={0}>
      <ContentContainer size="readable">
        <Stack gap={4}>
          <Heading level={1} size="lg">
            {failure ? "Couldn’t open local data" : "Still loading local data…"}
          </Heading>
          <InlineNotice
            tone={failure ? "danger" : "info"}
            title={stage === "storage"
              ? "Opening device storage"
              : "Reading projects and expenses"}
          >
            {reason}
          </InlineNotice>
          <Text>
            Keep this site’s data. Clearing it can delete unsynced expenses.
          </Text>
          <Button
            onPress={failure ? onRetry : () => globalThis.location.reload()}
          >
            {failure ? "Try again" : "Reload app"}
          </Button>
          <PwaUpdateNotice />
          <Text tone="secondary" size="caption">
            Build {APP_COMMIT} · {stage} · {failure?.code ?? "waiting"}
          </Text>
        </Stack>
      </ContentContainer>
    </PwaRuntime>
  );
}
