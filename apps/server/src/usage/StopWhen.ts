import { CommandId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ServerProvider } from "@t3tools/contracts/server";
import {
  type ServerProviderUsageWindow,
  type UsageLimitSourceSnapshot,
} from "@t3tools/contracts/providerUsageLimits";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import {
  conditionReached,
  describeCondition,
  describeWindowNow,
  findUsageWindow,
  measureOf,
  type StopWhenCondition,
  type StopWhenPhase,
} from "@t3tools/shared/usageStopWhen";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as UsageLimitSources from "./UsageLimitSources.ts";

export const StopWhenConditionSchema = Schema.Struct({
  window: Schema.String.annotate({
    description: "`session`, `weekly`, `monthly`, or a window id or label from `t3_usage_read`.",
  }),
  measure: Schema.Literals(["used", "remaining", "pace"]).annotate({
    description:
      "`used`: percent of the quota used. `remaining`: percent left. `pace`: percentage points used beyond steady pace (the share of the window's time that has passed); 1 is one point ahead, -10 is ten points under, 0 is on pace.",
  }),
  percent: Schema.Number,
});

const Watch = Schema.Struct({
  // Absent in watches saved before a thread could hold several.
  id: Schema.optionalKey(Schema.String),
  threadId: ThreadId,
  providerInstanceId: ProviderInstanceId,
  stop: StopWhenConditionSchema,
  resume: Schema.NullOr(StopWhenConditionSchema),
  note: Schema.NullOr(Schema.String),
  phase: Schema.Literals(["watching", "stopped"]),
  armedAt: Schema.String,
  stoppedAt: Schema.NullOr(Schema.String),
  stoppedDetail: Schema.NullOr(Schema.String),
});
type StoredWatch = typeof Watch.Type;
export type StopWhenWatch = StoredWatch & { readonly id: string };

const WatchesFile = Schema.fromJsonString(Schema.Array(Watch));
const decodeWatches = Schema.decodeUnknownEffect(WatchesFile);
const encodeWatches = Schema.encodeEffect(WatchesFile);

export class StopWhenFailure extends Schema.TaggedError<StopWhenFailure>()("StopWhenFailure", {
  message: Schema.String,
}) {}

export interface StopWhenArmInput {
  readonly threadId: ThreadId;
  readonly providerInstanceId: ProviderInstanceId;
  readonly stop: StopWhenCondition;
  readonly resume: StopWhenCondition | null;
  readonly note: string | null;
}

export class StopWhen extends Context.Service<
  StopWhen,
  {
    /** Adds a watch to the thread. Returns how each window it names stands now. */
    readonly arm: (
      input: StopWhenArmInput,
    ) => Effect.Effect<
      { readonly watch: StopWhenWatch; readonly now: ReadonlyArray<string> },
      StopWhenFailure
    >;
    /** Removes one watch, or every watch on the thread when `id` is null. Returns how many. */
    readonly cancel: (threadId: ThreadId, id: string | null) => Effect.Effect<number>;
    readonly list: (threadId: ThreadId) => Effect.Effect<ReadonlyArray<StopWhenWatch>>;
  }
>()("t3/usage/StopWhen") {}

// Probing a provider's usage is a network call; pace still moves between probes.
const REFRESH_MS = 60_000;

/** The provider's own windows, else those a usage hub reports for its driver. */
function windowsFor(
  providerInstanceId: ProviderInstanceId,
  providers: ReadonlyArray<ServerProvider>,
  sources: ReadonlyArray<UsageLimitSourceSnapshot>,
): ReadonlyArray<ServerProviderUsageWindow> {
  const provider = providers.find((candidate) => candidate.instanceId === providerInstanceId);
  if (provider === undefined) return [];
  const own = provider.usageLimits?.windows ?? [];
  if (own.length > 0) return own;
  for (const source of sources) {
    const account = source.accounts.find((candidate) => candidate.driver === provider.driver);
    if (account !== undefined && account.usageLimits.windows.length > 0) {
      return account.usageLimits.windows;
    }
  }
  return [];
}

function stopWhenRestartMessage(
  watch: StopWhenWatch,
  resume: StopWhenCondition,
  windowNow: string,
): string {
  return [
    `[t3_stop_when] T3 stopped this conversation and its subagents${
      watch.stoppedAt === null ? "" : ` at ${watch.stoppedAt}`
    } because ${describeCondition(watch.stop, "stop")}${
      watch.stoppedDetail === null ? "" : ` (${watch.stoppedDetail})`
    }.`,
    `It is restarting now because ${describeCondition(resume, "resume")} (${windowNow}). Continue the work from where it stopped; start again any subagents that were stopped.`,
    ...(watch.note === null ? [] : [`Note from when the stop was armed: ${watch.note}`]),
  ].join("\n\n");
}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const sources = yield* UsageLimitSources.UsageLimitSources;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const scheduler = yield* Scheduler.Scheduler;
  const eventSink = yield* EventSink.EventSinkV2;
  const ids = yield* IdAllocator.IdAllocatorV2;
  const file = path.join(config.stateDir, "stop-when.json");

  const loaded = yield* fileSystem.readFileString(file).pipe(
    Effect.flatMap(decodeWatches),
    Effect.orElseSucceed((): ReadonlyArray<StoredWatch> => []),
  );
  const watches = yield* Ref.make<ReadonlyArray<StopWhenWatch>>(
    loaded.map((watch) => ({ ...watch, id: watch.id ?? watch.armedAt })),
  );
  const lastRefresh = new Map<ProviderInstanceId, number>();

  const save = Effect.gen(function* () {
    const contents = yield* encodeWatches(yield* Ref.get(watches));
    yield* writeFileStringAtomically({ filePath: file, contents });
  }).pipe(
    Effect.provideService(FileSystem.FileSystem, fileSystem),
    Effect.provideService(Path.Path, path),
    Effect.catchCause((cause) => Effect.logWarning("stop-when.save-failed", { cause })),
  );
  const iso = (millis: number) => DateTime.formatIso(DateTime.makeUnsafe(millis));

  const sameWatch = (a: StopWhenWatch, b: StopWhenWatch) =>
    a.threadId === b.threadId && a.id === b.id;
  const update = (watch: StopWhenWatch, next: StopWhenWatch | null) =>
    Ref.update(watches, (current) =>
      next === null
        ? current.filter((candidate) => !sameWatch(candidate, watch))
        : current.some((candidate) => sameWatch(candidate, watch))
          ? current.map((candidate) => (sameWatch(candidate, watch) ? next : candidate))
          : [...current, next],
    ).pipe(Effect.andThen(save));

  const currentWindows = Effect.fn("StopWhen.currentWindows")(function* (
    providerInstanceId: ProviderInstanceId,
  ) {
    const providers = yield* registry.getProviders;
    return windowsFor(providerInstanceId, providers, yield* sources.current);
  });

  /** The model picks which of a provider's same-kind windows the thread is spending. */
  const threadModel = (threadId: ThreadId) =>
    threads.getThreadShell(threadId).pipe(
      Effect.map((shell) => shell?.modelSelection.model),
      Effect.orElseSucceed(() => undefined),
    );

  /** A yellow timeline row, so the user sees the watch without relying on the agent. */
  const notice = Effect.fn("StopWhen.notice")(
    function* (threadId: ThreadId, signal: string, title: string, message: string) {
      const { runs } = yield* threads.getThreadRecords(threadId, ["runs"]);
      const run = runs.toSorted((a, b) => b.ordinal - a.ordinal)[0];
      if (run === undefined) return;
      const now = yield* DateTime.now;
      yield* eventSink.write({
        events: [
          {
            id: yield* ids.allocate.event({ threadId }),
            type: "turn-item.updated",
            threadId,
            runId: run.id,
            occurredAt: now,
            payload: {
              id: ids.derive.runSignalTurnItem({ runId: run.id, signal }),
              threadId,
              runId: run.id,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              // EventSink allocates the real position.
              ordinal: 0,
              status: "completed",
              title,
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "system_notice",
              level: "warning",
              message,
            },
          },
        ],
      });
    },
    Effect.catchCause((cause) => Effect.logWarning("stop-when.notice-failed", { cause })),
  );

  const checkCondition = (
    windows: ReadonlyArray<ServerProviderUsageWindow>,
    condition: StopWhenCondition,
    phase: StopWhenPhase,
    nowMs: number,
    model: string | undefined,
  ) => {
    const window = findUsageWindow(windows, condition.window, model);
    if (window === undefined) {
      return new StopWhenFailure({
        message: `No ${condition.window} usage window for this provider. Windows: ${
          windows.map((candidate) => `${candidate.kind} (${candidate.id})`).join(", ") || "none"
        }.`,
      });
    }
    if (measureOf(window, condition.measure, nowMs) === null) {
      return new StopWhenFailure({
        message: `${window.label} has no reset clock, so its pace cannot be judged. Use used or remaining.`,
      });
    }
    return `${phase}: ${describeCondition(condition, phase)}; now ${describeWindowNow(window, nowMs)}`;
  };

  const stopThread = Effect.fn("StopWhen.stopThread")(function* (
    watch: StopWhenWatch,
    window: ServerProviderUsageWindow,
    nowMs: number,
  ) {
    const detail = describeWindowNow(window, nowMs);
    const reason = `Stopped by t3_stop_when: ${describeCondition(watch.stop, "stop")} (${detail})`;
    const stopped = yield* threads
      .dispatch({
        type: "thread.stop",
        commandId: CommandId.make(`stop-when:${watch.threadId}:${watch.id}:${watch.armedAt}:stop`),
        threadId: watch.threadId,
        reason,
      })
      .pipe(
        Effect.as(true),
        Effect.catchCause((cause) =>
          Effect.logWarning("stop-when.stop-failed", { threadId: watch.threadId, cause }).pipe(
            Effect.as(false),
          ),
        ),
      );
    // A stop that did not land stays armed for the next sweep.
    if (!stopped) return;
    yield* notice(
      watch.threadId,
      `stop-when:${watch.id}:${watch.armedAt}:fired`,
      "Stopped",
      reason,
    );
    yield* update(
      watch,
      watch.resume === null
        ? null
        : {
            ...watch,
            phase: "stopped",
            stoppedAt: iso(nowMs),
            stoppedDetail: detail,
          },
    );
  });

  const resumeThread = Effect.fn("StopWhen.resumeThread")(function* (
    watch: StopWhenWatch,
    resume: StopWhenCondition,
    window: ServerProviderUsageWindow,
    nowMs: number,
  ) {
    yield* update(watch, null);
    const shell = yield* threads
      .getThreadShell(watch.threadId)
      .pipe(Effect.orElseSucceed(() => null));
    // Gone, archived, or already running again because the user restarted it.
    if (shell === null || shell.archivedAt != null || shell.activeRunId !== null) return;
    const id = `stop-when:${watch.threadId}:${watch.id}:${watch.armedAt}:resume`;
    yield* threads
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(id),
        messageId: MessageId.make(id),
        threadId: watch.threadId,
        text: stopWhenRestartMessage(watch, resume, describeWindowNow(window, nowMs)),
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "agent",
        creationSource: "server",
      })
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("stop-when.resume-failed", { threadId: watch.threadId, cause }),
        ),
      );
  });

  const sweep = Effect.gen(function* () {
    const current = yield* Ref.get(watches);
    if (current.length === 0) return;
    const nowMs = yield* Clock.currentTimeMillis;
    for (const id of new Set(current.map((watch) => watch.providerInstanceId))) {
      if (nowMs - (lastRefresh.get(id) ?? 0) < REFRESH_MS) continue;
      lastRefresh.set(id, nowMs);
      yield* registry.refreshInstance(id).pipe(Effect.ignore);
    }
    for (const watch of current) {
      const windows = yield* currentWindows(watch.providerInstanceId);
      const model = yield* threadModel(watch.threadId);
      const resume = watch.resume;
      if (watch.phase === "watching") {
        const window = findUsageWindow(windows, watch.stop.window, model);
        if (window !== undefined && conditionReached(watch.stop, "stop", window, nowMs) === true) {
          yield* stopThread(watch, window, nowMs);
        }
      } else if (resume !== null) {
        const window = findUsageWindow(windows, resume.window, model);
        if (window !== undefined && conditionReached(resume, "resume", window, nowMs) === true) {
          yield* resumeThread(watch, resume, window, nowMs);
        }
      }
    }
  });
  yield* scheduler.register("stop-when", sweep);

  const arm = Effect.fn("StopWhen.arm")(function* (input: StopWhenArmInput) {
    const nowMs = yield* Clock.currentTimeMillis;
    yield* registry.refreshInstance(input.providerInstanceId).pipe(Effect.ignore);
    lastRefresh.set(input.providerInstanceId, nowMs);
    const windows = yield* currentWindows(input.providerInstanceId);
    if (windows.length === 0) {
      return yield* new StopWhenFailure({
        message: "T3 reads no usage limits for this thread's provider, so it cannot watch them.",
      });
    }
    const model = yield* threadModel(input.threadId);
    const now: Array<string> = [];
    const checks: ReadonlyArray<readonly [StopWhenCondition, StopWhenPhase]> = [
      [input.stop, "stop"],
      ...(input.resume === null ? [] : [[input.resume, "resume"] as const]),
    ];
    for (const [condition, phase] of checks) {
      const checked = checkCondition(windows, condition, phase, nowMs, model);
      if (typeof checked !== "string") return yield* checked;
      now.push(checked);
    }
    const used = new Set(
      (yield* Ref.get(watches))
        .filter((candidate) => candidate.threadId === input.threadId)
        .map((candidate) => candidate.id),
    );
    let next = 1;
    while (used.has(String(next))) next += 1;
    const watch: StopWhenWatch = {
      id: String(next),
      threadId: input.threadId,
      providerInstanceId: input.providerInstanceId,
      stop: input.stop,
      resume: input.resume,
      note: input.note,
      phase: "watching",
      armedAt: iso(nowMs),
      stoppedAt: null,
      stoppedDetail: null,
    };
    yield* update(watch, watch);
    const window = findUsageWindow(windows, input.stop.window, model);
    const met =
      window !== undefined && conditionReached(input.stop, "stop", window, nowMs) === true;
    yield* notice(
      input.threadId,
      `stop-when:${watch.id}:${watch.armedAt}:armed`,
      "Stop armed",
      `Stop armed: ${describeCondition(input.stop, "stop")}. ${now[0]!.split("; ")[1]}. ${
        met ? "Already met, so this thread stops now." : "Not met yet."
      }`,
    );
    if (met) yield* stopThread(watch, window, nowMs);
    return { watch, now };
  });

  return StopWhen.of({
    arm: Effect.fn("StopWhen.arm")((input: Parameters<typeof arm>[0]) =>
      arm(input).pipe(
        Effect.tapError((error) =>
          Effect.flatMap(Clock.currentTimeMillis, (nowMs) =>
            notice(
              input.threadId,
              `stop-when:failed:${nowMs}`,
              "Stop not armed",
              `Stop not armed: ${error.message}`,
            ),
          ),
        ),
      ),
    ),
    cancel: Effect.fn("StopWhen.cancel")(function* (threadId, id) {
      const removed = (yield* Ref.get(watches)).filter(
        (watch) => watch.threadId === threadId && (id === null || watch.id === id),
      );
      if (removed.length === 0) return 0;
      yield* Ref.update(watches, (current) => current.filter((watch) => !removed.includes(watch)));
      yield* save;
      return removed.length;
    }),
    list: Effect.fn("StopWhen.list")(function* (threadId) {
      return (yield* Ref.get(watches)).filter((watch) => watch.threadId === threadId);
    }),
  });
});

export const layer = Layer.effect(StopWhen, make);
