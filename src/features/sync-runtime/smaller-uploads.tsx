import { useActor } from "@xstate/react";
import { useMemo } from "react";
import { createTransferPreferenceMachine } from "../../actors/sync/index.ts";
import type { TransferPreference } from "../../adapters/ports/drive.ts";
import {
  Button,
  Disclosure,
  InlineNotice,
  Stack,
  Switch,
  Text,
} from "../../design-system/index.ts";
export function SmallerUploads(
  { preference }: { readonly preference: TransferPreference },
) {
  const machine = useMemo(() => createTransferPreferenceMachine(preference), [
    preference,
  ]);
  const [snapshot, send] = useActor(machine);
  return (
    <Disclosure title="Smaller uploads">
      <Stack gap={3}>
        <Text tone="secondary" size="label">
          Save mobile data on small edits. Use a server you trust. It can read
          your full Drive history and ChatGPT copy. The standard server rebuilds
          the files in memory without saving an extra copy.
        </Text>
        <Text tone="secondary" size="caption">{preference.server}</Text>
        <Switch
          isSelected={snapshot.context.enabled}
          isDisabled={!snapshot.matches("ready")}
          onChange={(enabled) => send({ type: "uploads.change", enabled })}
        >
          Use smaller uploads on this device
        </Switch>
        {snapshot.matches("failed") && (
          <>
            <InlineNotice tone="danger">
              Couldn’t access this setting. Check browser storage and try again.
            </InlineNotice>
            <Button
              variant="secondary"
              onPress={() => send({ type: "uploads.reload" })}
            >
              Reload setting
            </Button>
          </>
        )}
        {snapshot.context.enabled && (
          <Text tone="secondary" size="caption">
            Turn off to send whole files directly to Drive.
          </Text>
        )}
      </Stack>
    </Disclosure>
  );
}
