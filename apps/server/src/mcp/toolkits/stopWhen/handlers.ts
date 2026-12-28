import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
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
      const listed = Effect.map(service.list(threadId), (watches) =>
        watches.map((watch) => ({
          id: watch.id,
          state:
            watch.phase === "watching"
              ? ("watching" as const)
              : ("stopped_waiting_to_resume" as const),
          stop: watch.stop,
          resume: watch.resume,
          note: watch.note,
        })),
      );
      if (input.cancel !== undefined) {
        if (input.stop !== undefined || input.resume !== undefined || input.note !== undefined) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Pass `cancel` on its own.",
          });
        }
        const id = input.cancel.trim();
        const cancelled = yield* service.cancel(threadId, id === "all" ? null : id);
        return {
          status: cancelled === 0 ? "none" : "cancelled",
          cancelled,
          watches: yield* listed,
        } as const;
      }
      if (input.stop === undefined) {
        if (input.resume !== undefined || input.note !== undefined) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "`resume` and `note` need a `stop`.",
          });
        }
        const watches = yield* listed;
        return { status: watches.length === 0 ? "none" : "listed", watches } as const;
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
        now: [`id ${armed.watch.id}`, ...armed.now],
        watches: yield* listed,
      } as const;
    }),
  ),
});
