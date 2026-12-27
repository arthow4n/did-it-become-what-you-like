import { useEffect, useState } from "react";
import type { LocalOpenStage } from "../../adapters/local/index.ts";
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

const stageLabel = {
  connect: "Connecting to device storage",
  upgrade: "Updating device storage",
  read: "Reading the local ledger",
  initialize: "Preparing the local ledger",
  recover: "Recovering from a local backup",
  records: "Reading projects and expenses",
};

export function Startup({
  stage,
  failure,
  onRetry,
}: {
  stage: LocalOpenStage | "records";
  failure?: Pick<ContractFailure, "code"> | null;
  onRetry: () => void;
}) {
  const [delayed, setDelayed] = useState(false);
  useEffect(() => {
    if (failure || delayed) return;
    const timer = globalThis.setTimeout(() => setDelayed(true), 8000);
    return () => globalThis.clearTimeout(timer);
  }, [failure, delayed]);
  if (!delayed && !failure) return <LoadingScreen />;
  const retryable = Boolean(failure) || stage === "connect" || stage === "read";
  const reason = failure?.code === "quota"
    ? "Storage is full. Free up space on this device and try again."
    : failure?.code === "corrupt-data"
    ? "Dibwyl couldn’t validate the saved data. Check for an app update and try again."
    : failure
    ? "Close other Dibwyl tabs and try again. Your records stay on this device."
    : retryable
    ? "Close any other Dibwyl tabs and try again. If storage still isn’t responding, restart your browser or phone."
    : "Please keep Dibwyl open while this finishes. A large ledger can take longer.";
  return (
    <PwaRuntime
      dirty={!retryable && stage !== "records"}
      usefulActionVersion={0}
    >
      <ContentContainer size="readable">
        <Stack gap={4}>
          <Heading level={1} size="lg">
            {failure ? "Couldn’t open local data" : "Still loading local data…"}
          </Heading>
          <InlineNotice
            tone={failure ? "danger" : "info"}
            title={stageLabel[stage]}
          >
            {reason}
          </InlineNotice>
          <Text>
            Keep this site’s data. Clearing it can delete unsynced expenses.
          </Text>
          {retryable
            ? (
              <Button
                onPress={() => {
                  setDelayed(false);
                  onRetry();
                }}
              >
                Try again
              </Button>
            )
            : stage === "records"
            ? (
              <Button onPress={() => globalThis.location.reload()}>
                Reload app
              </Button>
            )
            : null}
          <PwaUpdateNotice />
          <Text tone="secondary" size="caption">
            Build {APP_COMMIT} · {stage} · {failure?.code ?? "waiting"}
          </Text>
        </Stack>
      </ContentContainer>
    </PwaRuntime>
  );
}
