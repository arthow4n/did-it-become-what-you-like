import { expect, test, vi } from "vitest";
import { createActor } from "xstate";
import { waitForActorState } from "../../test-support/async.ts";
import { createTransferPreferenceMachine } from "./transfer-preference.ts";
test("smaller uploads show only the saved choice and reload never silently opts in", async () => {
  const enabled = vi.fn(async () => false).mockRejectedValueOnce(
    Error("offline"),
  );
  const setEnabled = vi.fn(async (_value: boolean) => {}).mockRejectedValueOnce(
    Error("quota"),
  );
  const actor = createActor(
    createTransferPreferenceMachine({ enabled, setEnabled }),
  ).start();
  try {
    await waitForActorState(actor, "failed");
    actor.send({ type: "uploads.change", enabled: true });
    expect(setEnabled).not.toHaveBeenCalled();
    actor.send({ type: "uploads.reload" });
    await waitForActorState(actor, "ready");
    actor.send({ type: "uploads.change", enabled: true });
    expect(actor.getSnapshot().matches("saving")).toBe(true);
    expect(actor.getSnapshot().context.enabled).toBe(false);
    await waitForActorState(actor, "failed");
    actor.send({ type: "uploads.reload" });
    await waitForActorState(actor, "ready");
    expect(setEnabled).toHaveBeenCalledTimes(1);
    expect(actor.getSnapshot().context.enabled).toBe(false);
    actor.send({ type: "uploads.change", enabled: true });
    await waitForActorState(actor, "ready");
    expect(actor.getSnapshot().context.enabled).toBe(true);
    actor.send({ type: "uploads.change", enabled: false });
    await waitForActorState(actor, "ready");
    expect(actor.getSnapshot().context.enabled).toBe(false);
    expect(setEnabled.mock.calls).toEqual([[true], [true], [false]]);
  } finally {
    actor.stop();
  }
});
