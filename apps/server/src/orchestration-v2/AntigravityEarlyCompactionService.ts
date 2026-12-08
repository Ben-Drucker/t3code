import { CommandId, MessageId, type RunId, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import {
  antigravityEarlyCompactionSteerTarget,
  antigravityEarlyCompactionStep,
  EARLY_COMPACTION_LOAD_TEXT,
  EARLY_COMPACTION_SAVE_TEXT,
  EARLY_COMPACTION_STEER_TEXT,
  earlyCompactionMessageId,
} from "./AntigravityEarlyCompaction.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

/**
 * Early compaction for Antigravity, which has no native threshold: once the session crosses the
 * thread's "Compact at" choice (mid-reply via a steer, or after a run), it asks for
 * `/compact-file`, then sends `/load-compaction` in a fresh session.
 */
export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const steeredRunIds = new Set<RunId>();

  const loadRecords = Effect.fn("AntigravityEarlyCompactionService.loadRecords")(function* (
    threadId: ThreadId,
    runId: RunId | null,
  ) {
    const thread = yield* projections.getThread(threadId);
    const providerThreadIds =
      thread.activeProviderThreadId === null ? [] : [thread.activeProviderThreadId];
    const records = yield* projections.getThreadRecords(
      threadId,
      ["runs", "messages", "providerThreads", "providerTurns", "runtimeRequests", "turnItems"],
      {
        ...(runId === null ? {} : { messageRunIds: [runId] }),
        turnItemStatuses: ["pending", "running", "waiting"],
        runStatuses: ["preparing", "starting", "running", "waiting", "rolled_back"],
        includeLatestRun: true,
        providerThreadIds,
        providerTurnThreadIds: providerThreadIds,
        latestProviderTurnUsageOnly: true,
        runtimeRequestStatuses: ["pending"],
      },
    );
    if (runId === null) return records;
    const steer = yield* projections.getThreadRecords(threadId, ["messages"], {
      messageIds: [MessageId.make(earlyCompactionMessageId(threadId, runId, "steer"))],
    });
    return { ...records, messages: [...records.messages, ...steer.messages] };
  });

  const advance = Effect.fn("AntigravityEarlyCompactionService.advance")(
    function* (threadId: ThreadId, completedRunId: RunId) {
      steeredRunIds.delete(completedRunId);
      const next = antigravityEarlyCompactionStep(yield* loadRecords(threadId, completedRunId));
      if (next === null || next.runId !== completedRunId) return;
      const id = earlyCompactionMessageId(threadId, next.runId, next.step);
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

  const steer = Effect.fn("AntigravityEarlyCompactionService.steer")(
    function* (threadId: ThreadId) {
      const records = yield* loadRecords(threadId, null);
      const running = records.runs.find((run) => run.status === "running");
      if (running === undefined || steeredRunIds.has(running.id)) return;
      const withSteer = yield* loadRecords(threadId, running.id);
      const runId = antigravityEarlyCompactionSteerTarget(withSteer);
      if (runId === null) return;
      steeredRunIds.add(runId);
      const id = earlyCompactionMessageId(threadId, runId, "steer");
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`server:${id}`),
        messageId: MessageId.make(id),
        threadId,
        text: EARLY_COMPACTION_STEER_TEXT,
        attachments: [],
        createdBy: "agent",
        creationSource: "server",
        dispatchMode: { type: "steer_active", targetRunId: runId },
      });
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catch((cause) =>
          Effect.logWarning("antigravity early compaction steer skipped", { threadId, cause }),
        ),
      ),
  );

  const start = Effect.fn("AntigravityEarlyCompactionService.start")(function* () {
    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) => {
        if (event.type === "run.updated" && event.payload.status === "completed")
          return advance(event.threadId, event.payload.id);
        if (
          event.type === "provider-thread.updated" &&
          event.payload.driver === "antigravity" &&
          event.payload.appThreadId !== null &&
          event.payload.contextUsage
        )
          return steer(event.payload.appThreadId);
        return Effect.void;
      }),
    );
  });
  return { start };
});
