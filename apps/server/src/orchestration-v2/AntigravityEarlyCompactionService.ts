import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { CommandId, MessageId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as ProjectService from "../project/ProjectService.ts";
import { forkParked } from "../serverActivation.ts";
import {
  antigravityEarlyCompactionSteerTarget,
  antigravityEarlyCompactionStep,
  EARLY_COMPACTION_LOAD_TEXT,
  EARLY_COMPACTION_SAVE_TEXT,
  EARLY_COMPACTION_STEER_TEXT,
  earlyCompactionMessageId,
  earlyCompactionMessageIds,
  isCompletedEarlyCompactionLoad,
  pendingEarlyCompaction,
  type EarlyCompactionStep,
} from "./AntigravityEarlyCompaction.ts";
import * as EventSink from "./EventSink.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const RECENT_RUNS = 20;
// The compact-file skill leaves this marker in the file until its last chunk is written.
const UNFINISHED_MARKER = "<!-- COMPACTION-APPEND-POINT -->";

/** Whether the compact-file skill finished a compaction file in `cwd` at or after `since`. */
const hasFreshCompactionFile = (cwd: string, sinceMs: number) =>
  Effect.promise(async () => {
    const dir = NodePath.join(cwd, "task-history-compactions");
    const names = await NodeFSP.readdir(dir).catch(() => [] as string[]);
    // The skill names files by the second, so allow for clock rounding.
    for (const name of names) {
      if (!/^COMPACTION-.*\.md$/.test(name)) continue;
      const path = NodePath.join(dir, name);
      const stat = await NodeFSP.stat(path).catch(() => null);
      if (stat === null || stat.size === 0 || stat.mtimeMs < sinceMs - 2_000) continue;
      const text = await NodeFSP.readFile(path, "utf8").catch(() => "");
      if (text.trim().length > 0 && !text.includes(UNFINISHED_MARKER)) return true;
    }
    return false;
  });

/**
 * Early compaction for Antigravity, which has no native threshold: once the session crosses the
 * thread's "Compact at" choice (mid-reply via a steer, or after a run), it asks for
 * `/compact-file`; once that file exists and the thread is idle, it sends `/load-compaction`
 * in a fresh session.
 */
export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectService.ProjectService;
  const eventSink = yield* EventSink.EventSinkV2;
  const ids = yield* IdAllocator.IdAllocatorV2;
  const steeredRunIds = new Set<RunId>();

  const loadRecords = Effect.fn("AntigravityEarlyCompactionService.loadRecords")(function* (
    threadId: ThreadId,
  ) {
    const thread = yield* projections.getThread(threadId);
    const providerThreadIds =
      thread.activeProviderThreadId === null ? [] : [thread.activeProviderThreadId];
    const records = yield* projections.getThreadRecords(
      threadId,
      ["runs", "providerThreads", "providerTurns", "runtimeRequests", "turnItems"],
      {
        turnItemStatuses: ["pending", "running", "waiting"],
        runStatuses: ["preparing", "starting", "running", "waiting", "rolled_back"],
        latestRunLimit: RECENT_RUNS,
        providerThreadIds,
        providerTurnThreadIds: providerThreadIds,
        latestProviderTurnUsageOnly: true,
        runtimeRequestStatuses: ["pending"],
      },
    );
    const runIds = records.runs.map((run) => run.id);
    const { messages } = yield* projections.getThreadRecords(threadId, ["messages"], {
      messageIds: [
        ...records.runs.map((run) => run.userMessageId),
        ...earlyCompactionMessageIds(threadId, runIds),
      ].map((id) => MessageId.make(id)),
    });
    return { ...records, messages };
  });

  const send = (threadId: ThreadId, runId: RunId, step: EarlyCompactionStep) => {
    const id = earlyCompactionMessageId(threadId, runId, step);
    return orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`server:${id}`),
      messageId: MessageId.make(id),
      threadId,
      text:
        step === "steer"
          ? EARLY_COMPACTION_STEER_TEXT
          : step === "save"
            ? EARLY_COMPACTION_SAVE_TEXT
            : EARLY_COMPACTION_LOAD_TEXT,
      attachments: [],
      createdBy: "agent",
      creationSource: "server",
      // The fresh session is the `/clear` between saving and loading the compaction.
      ...(step === "load" ? { freshContext: true } : {}),
      dispatchMode:
        step === "steer"
          ? { type: "steer_active", targetRunId: runId }
          : { type: "start_immediately" },
    });
  };

  /** Antigravity reports no compaction of its own, so this is what the meters count. */
  const recordCompaction = Effect.fn("AntigravityEarlyCompactionService.recordCompaction")(
    function* (threadId: ThreadId, runId: RunId) {
      const now = yield* DateTime.now;
      yield* eventSink.write({
        events: [
          {
            id: yield* ids.allocate.event({ threadId }),
            type: "turn-item.updated",
            threadId,
            runId,
            occurredAt: now,
            payload: {
              id: ids.derive.runSignalTurnItem({ runId, signal: "agy-early-compaction" }),
              threadId,
              runId,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              // EventSink allocates the real position.
              ordinal: 0,
              status: "completed",
              title: null,
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "compaction",
              driver: ProviderDriverKind.make("antigravity"),
            },
          },
        ],
      });
    },
  );

  const advance = Effect.fn("AntigravityEarlyCompactionService.advance")(
    function* (threadId: ThreadId, completedRunId: RunId) {
      steeredRunIds.delete(completedRunId);
      const records = yield* loadRecords(threadId);
      if (isCompletedEarlyCompactionLoad(records, completedRunId))
        yield* recordCompaction(threadId, completedRunId);
      const pending = pendingEarlyCompaction(records);
      let fresh = false;
      if (pending !== null) {
        const cwd =
          records.thread.worktreePath ??
          (yield* projects
            .getById(records.thread.projectId, { includeDeleted: true })
            .pipe(Effect.map((project) => Option.getOrUndefined(project)?.workspaceRoot)));
        fresh = cwd === undefined ? false : yield* hasFreshCompactionFile(cwd, pending.since);
      }
      const next = antigravityEarlyCompactionStep(records, fresh);
      if (next === null || next.runId !== completedRunId) return;
      yield* send(threadId, next.runId, next.step);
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
      const records = yield* loadRecords(threadId);
      const runId = antigravityEarlyCompactionSteerTarget(records);
      if (runId === null || steeredRunIds.has(runId)) return;
      steeredRunIds.add(runId);
      yield* send(threadId, runId, "steer");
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
