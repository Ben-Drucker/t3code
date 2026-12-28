import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as ServerConfig from "../../../config.ts";
import { startPomodoro } from "../../../pomodoro.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readThread } from "../../threadAccess.ts";
import { PomodoroToolkit } from "./tools.ts";

const refuse = (message: string) =>
  Effect.fail(new OrchestratorMcpFailure({ code: "invalid_request", message }));

export const layer = McpToolAccess.toLayer(PomodoroToolkit, {
  pomodoro_enforce: McpToolAccess.actsAsCaller(
    ({ lockedMinutes, availableMinutes, totalMinutes, cycles, until }) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        if (scope.thread === undefined || scope.thread.subagent === true) {
          return yield* refuse("Only the user's own thread can start a pomodoro.");
        }
        // The user must have asked for this tool by name in the message that started this turn.
        const { projection } = yield* readThread(undefined, ["messages"]);
        const last = projection.messages.findLast((message) => message.role === "user");
        if (
          last === undefined ||
          last.scheduledTaskId !== undefined ||
          last.senderThreadId !== undefined ||
          last.linkedSender !== undefined ||
          !/pomodoro_enforce/i.test(last.text)
        ) {
          return yield* refuse(
            "pomodoro_enforce runs only when the user's latest message asks for it by name.",
          );
        }
        const ends = [totalMinutes, cycles, until].filter((value) => value !== undefined);
        if (ends.length !== 1) {
          return yield* refuse("Give exactly one of `totalMinutes`, `cycles`, or `until`.");
        }
        const now = Date.now();
        const lockedMs = lockedMinutes * 60_000;
        const availableMs = availableMinutes * 60_000;
        const endsAt =
          totalMinutes !== undefined
            ? now + totalMinutes * 60_000
            : cycles !== undefined
              ? now + cycles * (lockedMs + availableMs)
              : Date.parse(until ?? "");
        if (!Number.isFinite(endsAt) || endsAt <= now) {
          return yield* refuse("`until` must be a valid future ISO datetime.");
        }
        const config = yield* ServerConfig.ServerConfig;
        const status = startPomodoro(config.stateDir, { lockedMs, availableMs, endsAt });
        if (status === "active" || !status.active) {
          return yield* refuse("A pomodoro is already running.");
        }
        return {
          phase: status.phase,
          phaseEndsAt: new Date(status.phaseEndsAt).toISOString(),
          endsAt: new Date(status.endsAt).toISOString(),
        };
      }),
  ),
});
