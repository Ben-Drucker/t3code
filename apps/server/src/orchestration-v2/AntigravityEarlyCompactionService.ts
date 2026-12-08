import { CommandId, MessageId, type RunId, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import {
  antigravityEarlyCompactionStep,
  EARLY_COMPACTION_LOAD_TEXT,
  EARLY_COMPACTION_SAVE_TEXT,
} from "./AntigravityEarlyCompaction.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

/**
 * Early compaction for Antigravity, which has no native threshold: after a run completes over the
 * thread's "Compact at" choice, sends `/compact-file`, then `/load-compaction` in a fresh session.
 */
export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;

  const advance = Effect.fn("AntigravityEarlyCompactionService.advance")(
    function* (threadId: ThreadId, completedRunId: RunId) {
      const thread = yield* projections.getThread(threadId);
      const providerThreadIds =
        thread.activeProviderThreadId === null ? [] : [thread.activeProviderThreadId];
      const records = yield* projections.getThreadRecords(
        threadId,
        ["runs", "messages", "providerThreads", "providerTurns", "runtimeRequests", "turnItems"],
        {
          messageRunIds: [completedRunId],
          turnItemStatuses: ["pending", "running", "waiting"],
          runStatuses: ["preparing", "starting", "running", "rolled_back"],
          includeLatestRun: true,
          providerThreadIds,
          providerTurnThreadIds: providerThreadIds,
          latestProviderTurnUsageOnly: true,
          runtimeRequestStatuses: ["pending"],
        },
      );
      const next = antigravityEarlyCompactionStep(records);
      if (next === null || next.runId !== completedRunId) return;
      const id = `agy-early-compact:${threadId}:${next.runId}:${next.step}`;
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`server:${id}`),
        messageId: MessageId.make(id),
        threadId,
        text: next.step === "save" ? EARLY_COMPACTION_SAVE_TEXT : EARLY_COMPACTION_LOAD_TEXT,
        attachments: [],
        createdBy: "agent",
        creationSource: "server",
        // The fresh session is the `/clear` between saving and loading the compaction.
        ...(next.step === "load" ? { freshContext: true } : {}),
        dispatchMode: { type: "start_immediately" },
      });
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catch((cause) =>
          Effect.logWarning("antigravity early compaction skipped", { threadId, cause }),
        ),
      ),
  );

  const start = Effect.fn("AntigravityEarlyCompactionService.start")(function* () {
    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
        event.type === "run.updated" && event.payload.status === "completed"
          ? advance(event.threadId, event.payload.id)
          : Effect.void,
      ),
    );
  });
  return { start };
});
