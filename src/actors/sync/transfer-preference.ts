import { assign, fromPromise, setup } from "xstate";
import type { TransferPreference } from "../../adapters/ports/drive.ts";
type PreferenceEvent = { type: "uploads.change"; enabled: boolean } | {
  type: "uploads.reload";
};
/** Show committed consent only. After storage failures reload before
 * allowing another change, so recovery cannot silently opt a user in. */
export function createTransferPreferenceMachine(
  preference: Pick<TransferPreference, "enabled" | "setEnabled">,
) {
  return setup({
    types: {
      context: {} as { enabled: boolean; requested: boolean },
      events: {} as PreferenceEvent,
    },
    actors: {
      load: fromPromise(() => preference.enabled()),
      save: fromPromise(async ({ input }: { input: boolean }) => {
        await preference.setEnabled(input);
        return input;
      }),
    },
  }).createMachine({
    id: "smallerUploads",
    initial: "loading",
    context: { enabled: false, requested: false },
    states: {
      loading: {
        invoke: {
          src: "load",
          onDone: {
            target: "ready",
            actions: assign({ enabled: ({ event }) => event.output }),
          },
          onError: "failed",
        },
      },
      ready: {
        on: {
          "uploads.change": {
            target: "saving",
            actions: assign({ requested: ({ event }) => event.enabled }),
          },
        },
      },
      saving: {
        invoke: {
          src: "save",
          input: ({ context }) => context.requested,
          onDone: {
            target: "ready",
            actions: assign({ enabled: ({ event }) => event.output }),
          },
          onError: "failed",
        },
      },
      failed: { on: { "uploads.reload": "loading" } },
    },
  });
}
