import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as StopWhen from "../../../usage/StopWhen.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { StopWhenToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(StopWhenToolkit, {
  t3_stop_when: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.requireThreadScope(
        yield* McpInvocationContext.McpInvocationContext,
        "t3_stop_when",
      );
      if (scope.thread.subagent === true) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message:
            "Arm t3_stop_when from the top-level thread; it stops that thread's subagents too.",
        });
      }
      const service = yield* StopWhen.StopWhen;
      const threadId = scope.thread.threadId;
      if (input.cancel === true) {
        return { status: (yield* service.cancel(threadId)) ? "cancelled" : "none" } as const;
      }
      if (input.stop === undefined) {
        if (input.resume !== undefined || input.note !== undefined) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "`resume` and `note` need a `stop`.",
          });
        }
        const watch = yield* service.get(threadId);
        if (watch === null) return { status: "none" } as const;
        return {
          status: watch.phase === "watching" ? "watching" : "stopped_waiting_to_resume",
          stop: watch.stop,
          resume: watch.resume,
          note: watch.note,
        } as const;
      }
      const armed = yield* service
        .arm({
          threadId,
          providerInstanceId: scope.thread.providerInstanceId,
          stop: input.stop,
          resume: input.resume ?? null,
          note: input.note ?? null,
        })
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
          ),
        );
      return {
        status: "armed",
        now: armed.now,
        stop: armed.watch.stop,
        resume: armed.watch.resume,
        note: armed.watch.note,
      } as const;
    }),
  ),
});
