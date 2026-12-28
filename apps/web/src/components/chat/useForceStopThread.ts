import { useMessages, msg, plural, part } from "gt-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";

import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useState } from "react";

import { useServerConfigs } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useAtomCommand } from "../../state/use-atom-command";
import { toastManager } from "../ui/toast";

/** Force stop for an agent that no longer answers Stop; shared by every place that offers it. */
export function useForceStopThread(environmentId: EnvironmentId) {
  const m = useMessages();
  const forceStop = useAtomCommand(orchestrationEnvironment.forceStopThread);
  const permitted = useAtomValue(
    orchestrationEnvironment.forceStopThread.permissionAtom(environmentId),
  );
  const supported =
    useServerConfigs().get(environmentId)?.environment.capabilities.threadForceStop === true;
  const canForceStop = permitted && supported;
  const [stoppingThreadId, setStoppingThreadId] = useState<ThreadId | null>(null);
  /** Pass the run that ignored Stop, so a Force stop left open cannot hit a newer run. */
  const forceStopThread = async (threadId: ThreadId, runId?: RunId) => {
    if (!canForceStop || stoppingThreadId !== null) return;
    setStoppingThreadId(threadId);
    const result = await forceStop({
      environmentId,
      input: runId === undefined ? { threadId } : { threadId, runId },
    });
    setStoppingThreadId(null);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: m(msg("Could not force stop the agent")),
        description: thrownErrorMessage(error, m) ?? undefined,
      });
      return;
    }
    const others = result.value.sharedWithThreadIds.length;
    if (result.value.outcome === "releasing") {
      toastManager.add({
        type: "info",
        title: m(msg("Turn stopped; the agent is still shutting down")),
      });
    }
    if (result.value.outcome === "shared") {
      toastManager.add({
        type: "info",
        title: m(msg("Turn stopped; the agent process kept running")),
        description: m(
          msg`${plural(
            { others },
            {
              "=0": "It is shared with other working threads. Stop those to free it.",
              one: part`It is shared with ${{ others }} working thread. Stop that thread to free it.`,
              other: part`It is shared with ${{ others }} working threads. Stop those to free it.`,
            },
          )}`,
        ),
      });
    }
  };
  return { canForceStop, stoppingThreadId, forceStopThread };
}

/**
 * Ends a thread's provider process so its next turn starts a fresh one that loads current skills,
 * MCP servers, and settings. Works for any environment, so one instance serves the whole sidebar.
 */
export function useRestartThreadHarness() {
  const m = useMessages();
  const forceStop = useAtomCommand(orchestrationEnvironment.forceStopThread);
  const serverConfigs = useServerConfigs();
  const canRestartHarness = (environmentId: EnvironmentId) =>
    serverConfigs.get(environmentId)?.environment.capabilities.threadForceStop === true &&
    appAtomRegistry.get(orchestrationEnvironment.forceStopThread.permissionAtom(environmentId));
  const restartThreadHarness = async (threadRef: ScopedThreadRef) => {
    const result = await forceStop({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    });
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      toastManager.add({
        type: "error",
        title: m(msg("Could not restart the harness")),
        description: thrownErrorMessage(squashAtomCommandFailure(result), m) ?? undefined,
      });
      return;
    }
    toastManager.add({
      type: result.value.outcome === "shared" ? "info" : "success",
      title:
        result.value.outcome === "shared"
          ? m(msg("Harness kept running: other working threads share it"))
          : m(msg("Harness restarted")),
      ...(result.value.outcome === "shared"
        ? {}
        : {
            description: m(
              msg("The next message starts it with current skills, MCP servers, and settings."),
            ),
          }),
    });
  };
  return { canRestartHarness, restartThreadHarness };
}
