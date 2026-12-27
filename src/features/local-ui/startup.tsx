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
import { RecoveryLedger } from "./recovery-ledger.tsx";
import { LoadingScreen } from "./navigation.tsx";

const stageLabel = {
  connect: "Connecting to device storage",
  upgrade: "Updating device storage",
  read: "Reading the local ledger",
  validate: "Checking the local document",
  finish: "Finishing the storage read",
  backups: "Checking local backups",
  rebuild: "Reading individual records",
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
  useEffect(() => {
    if (delayed || failure) {
      // Only fixed stage and error codes are safe in a shared diagnostic.
      console.warn(
        "Dibwyl startup",
        APP_COMMIT,
        stage,
        failure?.code ?? "waiting",
      );
    }
  }, [delayed, stage, failure?.code]);
  if (!delayed && !failure) return <LoadingScreen />;
  const retryable = Boolean(failure) || stage === "connect" ||
    stage === "read" || stage === "backups" || stage === "finish" ||
    stage === "rebuild";
  const reason = failure?.code === "quota"
    ? "Storage is full. Free up space on this device and try again."
    : failure?.code === "corrupt-data"
    ? "Dibwyl couldn’t validate the saved data. Check for an app update and try again."
    : failure
    ? "Close other Dibwyl tabs and try again. Your records stay on this device."
    : retryable
    ? "Close other Dibwyl tabs, then try again or restart your browser."
    : "Please keep Dibwyl open while this finishes. A large ledger can take longer.";
  return (
    <PwaRuntime
      dirty={!retryable && stage !== "records"}
      usefulActionVersion={0}
    >
      <Stack gap={4}>
        <ContentContainer size="readable">
          <Stack gap={4}>
            <Heading level={1} size="md">
              {failure
                ? "Couldn’t open local data"
                : "Still loading local data…"}
            </Heading>
            <InlineNotice
              tone={failure ? "danger" : "info"}
              title={stageLabel[stage]}
            >
              {reason}
            </InlineNotice>
            <Text>
              Clearing site data can delete unsynced expenses.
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
        {(retryable && stage !== "connect" && stage !== "upgrade" &&
          stage !== "records") && <RecoveryLedger />}
      </Stack>
    </PwaRuntime>
  );
}
