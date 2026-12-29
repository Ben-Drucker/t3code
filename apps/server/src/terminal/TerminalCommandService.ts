// @effect-diagnostics nodeBuiltinImport:off -- Spawns detached process groups so Stop kills the entire command tree.
import * as NodeChildProcess from "node:child_process";

import {
  CommandId,
  MessageId,
  NodeId,
  type RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { signalProcessGroup } from "@t3tools/provider-core/server/processGroup";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as CommandOutputHub from "../orchestration-v2/CommandOutputHub.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { forkParked } from "../serverActivation.ts";
import * as TurnStartNotes from "../orchestration-v2/TurnStartNotes.ts";
import * as ProjectService from "../project/ProjectService.ts";

const TERMINAL_COMMAND_FOREGROUND_TIMEOUT_MS = 60_000;
const TERMINAL_COMMAND_BUFFER_MAX_CHARS = 128 * 1024;
const TERMINAL_COMMAND_RESULT_MAX_CHARS = 32_000;
const TERMINAL_COMMAND_WAKE_MAX_CHARS = 8_000;
const TERMINAL_COMMAND_KILL_GRACE_MS = 2_000;
const TERMINAL_COMMAND_EXIT_DRAIN_MS = 1_000;
const TRUNCATION_MARKER = "[Earlier output truncated]\n";
// A deploy script often exits just before the restart it started, so a recent exit still counts.
const RESTART_WAKE_AFTER_EXIT_MS = 15 * 60_000;
const RESTART_WAKE_MAX_AGE_MS = 24 * 60 * 60_000;
const RESTART_WAKES_FILE = "terminal-restart-wakes.json";

const RestartWakeEntry = Schema.Struct({
  taskId: Schema.String,
  threadId: ThreadId,
  title: Schema.String,
  armedAtMs: Schema.Number,
  exitedAtMs: Schema.optionalKey(Schema.Number),
  exitCode: Schema.optionalKey(Schema.NullOr(Schema.Number)),
});
type RestartWakeEntry = typeof RestartWakeEntry.Type;
const RestartWakesJson = Schema.fromJsonString(Schema.Array(RestartWakeEntry));
const decodeRestartWakes = Schema.decodeEffect(RestartWakesJson);
const encodeRestartWakes = Schema.encodeEffect(RestartWakesJson);

function restartWakeText(entry: RestartWakeEntry): string {
  const state =
    entry.exitedAtMs === undefined
      ? "It was still running when T3 Code stopped, so it may have been cut short."
      : `It exited${entry.exitCode === undefined || entry.exitCode === null ? "" : ` with code ${entry.exitCode}`} before T3 Code stopped.`;
  return `T3 Code restarted after your command \`${entry.title}\` (task ${entry.taskId}). You asked to be woken after a restart. ${state} Check what it did, then continue where you left off.`;
}

export type TerminalRunMode = "foreground" | "background" | "background_with_timeout";

export interface TerminalCommandRunInput {
  readonly threadId: ThreadId;
  readonly command: string;
  readonly mode: TerminalRunMode;
  readonly timeoutSeconds?: number | undefined;
  readonly cwd?: string | undefined;
  readonly description?: string | undefined;
  readonly authorizedTurn?: { readonly runId: RunId; readonly cwd: string | null };
  /** Wake the thread after T3 Code next starts, if it stops while or soon after this runs. */
  readonly wakeAfterServerRestart?: boolean | undefined;
}

export interface TerminalCommandRunResult {
  readonly mode: TerminalRunMode;
  readonly status: "completed" | "failed" | "backgrounded" | "running";
  readonly taskId?: string;
  readonly exitCode?: number | null;
  readonly signal?: string | null;
  readonly output?: string;
  readonly truncated?: boolean;
  readonly durationMs?: number;
  readonly timeoutSeconds?: number;
  readonly message?: string;
}

export interface TerminalCommandServiceOptions {
  readonly foregroundTimeoutMs?: number;
}

export class TerminalCommandService extends Context.Service<
  TerminalCommandService,
  {
    readonly run: (
      input: TerminalCommandRunInput,
    ) => Effect.Effect<TerminalCommandRunResult, OrchestratorMcpFailure>;
    readonly interruptThread: (threadId: ThreadId) => Effect.Effect<void>;
    /** Ends the foreground wait of the thread's running commands; the commands keep running. */
    readonly backgroundThread: (threadId: ThreadId, reason: ReleaseReason) => Effect.Effect<void>;
  }
>()("t3/terminal/TerminalCommandService") {}

type ReleaseReason = "steer" | "stop";

interface ActiveJob {
  readonly taskId: string;
  readonly threadId: ThreadId;
  readonly turnItemId: TurnItemId;
  readonly command: string;
  readonly child: NodeChildProcess.ChildProcess;
  cancelledByStop: boolean;
  backgrounded: boolean;
  readonly release: Deferred.Deferred<ReleaseReason>;
  readonly wakeAfterServerRestart: boolean;
  /** A parent-only Stop kept it running; its result waits for the user's next prompt. */
  heldByStop: boolean;
  exitNote?: string;
}

function stopHeldCommandNote(job: ActiveJob): string {
  const status =
    job.exitNote ??
    `Still running (task ${job.taskId}): \`${summarizeCommand(job.command)}\`. T3 Code will wake this thread when it exits.`;
  return `Note: when the user pressed Stop, T3 Code moved your running command to the background instead of killing it.\n\n${status}`;
}

class BoundedOutputBuffer {
  private text = "";
  private totalTruncated = false;

  append(chunk: string): void {
    if (chunk.length === 0) return;
    this.text += chunk;
    if (this.text.length > TERMINAL_COMMAND_BUFFER_MAX_CHARS) {
      this.text = this.text.slice(this.text.length - TERMINAL_COMMAND_BUFFER_MAX_CHARS);
      this.totalTruncated = true;
    }
  }

  snapshot(maxChars: number): { readonly output: string; readonly truncated: boolean } {
    if (this.text.length > maxChars) {
      const slice = this.text.slice(this.text.length - maxChars);
      return { output: `${TRUNCATION_MARKER}${slice}`, truncated: true };
    }
    if (this.totalTruncated) {
      return { output: `${TRUNCATION_MARKER}${this.text}`, truncated: true };
    }
    return { output: this.text, truncated: false };
  }
}

function shellCommandForPlatform(
  command: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): { readonly executable: string; readonly args: ReadonlyArray<string> } {
  if (platform === "win32") {
    return {
      executable: env.ComSpec || env.COMSPEC || "cmd.exe",
      args: ["/d", "/s", "/c", command],
    };
  }
  return {
    executable: env.SHELL || "/bin/sh",
    args: ["-c", command],
  };
}

function signalChildOrGroup(
  child: NodeChildProcess.ChildProcess,
  platform: NodeJS.Platform,
  signal: NodeJS.Signals,
): boolean {
  const pid = child.pid;
  if (pid === undefined) return false;
  if (platform === "win32") {
    try {
      NodeChildProcess.spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      return true;
    } catch {
      try {
        child.kill(signal);
        return true;
      } catch {
        return false;
      }
    }
  }
  try {
    signalProcessGroup(pid, signal);
    return true;
  } catch {
    try {
      child.kill(signal);
      return true;
    } catch {
      return false;
    }
  }
}

const terminateChildTree = Effect.fn("TerminalCommandService.terminateChildTree")(function* (
  child: NodeChildProcess.ChildProcess,
  platform: NodeJS.Platform,
  exited: Deferred.Deferred<{ readonly exitCode: number | null; readonly signal: string | null }>,
) {
  const signaled = yield* Effect.sync(() =>
    signalChildOrGroup(child, platform, platform === "win32" ? "SIGKILL" : "SIGTERM"),
  );
  if (!signaled || platform === "win32") return;
  const completed = yield* Deferred.await(exited).pipe(
    Effect.as(true),
    Effect.timeoutOrElse({
      duration: Duration.millis(TERMINAL_COMMAND_KILL_GRACE_MS),
      orElse: () => Effect.succeed(false),
    }),
  );
  if (!completed) {
    yield* Effect.sync(() => {
      signalChildOrGroup(child, platform, "SIGKILL");
    });
  }
});

function summarizeCommand(command: string): string {
  const singleLine = command.replaceAll(/\s+/g, " ").trim();
  return singleLine.length <= 72 ? singleLine : `${singleLine.slice(0, 71)}…`;
}

function formatWakeMessage(input: {
  readonly taskId: string;
  readonly command: string;
  readonly timedOut: boolean;
  readonly timeoutSeconds?: number | undefined;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly output: string;
}): string {
  const preview = summarizeCommand(input.command);
  const header = input.timedOut
    ? `Background command timed out after ${input.timeoutSeconds ?? 0}s (task ${input.taskId}): \`${preview}\``
    : input.exitCode === 0
      ? `Background command finished (exit code 0, task ${input.taskId}): \`${preview}\``
      : `Background command failed (exit code ${input.exitCode ?? "unknown"}${input.signal ? `, signal ${input.signal}` : ""}, task ${input.taskId}): \`${preview}\``;
  const trimmed = input.output.trimEnd();
  if (trimmed.length === 0) {
    return `${header}\n\n(no output)`;
  }
  return `${header}\n\nOutput:\n\`\`\`\n${trimmed}\n\`\`\``;
}

export const makeWithOptions = Effect.fn("TerminalCommandService.make")(function* (
  options: TerminalCommandServiceOptions = {},
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const turnStartNotes = yield* Effect.serviceOption(TurnStartNotes.TurnStartNotes);
  const commandOutput = yield* Effect.serviceOption(CommandOutputHub.CommandOutputHub);
  const runSync = Effect.runSyncWith(yield* Effect.context<never>());
  const projects = yield* ProjectService.ProjectService;
  const random = yield* SecureRandom.SecureRandom;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const serviceScope = yield* Effect.scope;
  const foregroundTimeoutMs = options.foregroundTimeoutMs ?? TERMINAL_COMMAND_FOREGROUND_TIMEOUT_MS;

  const activeJobs = new Map<string, ActiveJob>();

  const serverConfig = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const restartWakesPath = Option.map(serverConfig, (config) =>
    path.join(config.stateDir, RESTART_WAKES_FILE),
  );
  const restartWakesLock = yield* Semaphore.make(1);
  const readRestartWakes = (file: string) =>
    fs.readFileString(file).pipe(
      Effect.flatMap(decodeRestartWakes),
      Effect.orElseSucceed((): ReadonlyArray<RestartWakeEntry> => []),
    );
  const updateRestartWakes = (
    update: (entries: ReadonlyArray<RestartWakeEntry>) => ReadonlyArray<RestartWakeEntry>,
  ) =>
    Option.match(restartWakesPath, {
      onNone: () => Effect.void,
      onSome: (file) =>
        restartWakesLock
          .withPermits(1)(
            Effect.gen(function* () {
              const next = update(yield* readRestartWakes(file));
              if (next.length === 0) {
                yield* fs.remove(file, { force: true });
                return;
              }
              const temp = `${file}.${yield* random.uuidV4()}.tmp`;
              yield* fs.writeFileString(temp, yield* encodeRestartWakes(next));
              yield* fs.rename(temp, file);
            }),
          )
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("TerminalCommandService restart wake write failed", { cause }),
            ),
          ),
    });

  // Runs after startup recovery, so the woken thread is no longer marked as running.
  if (Option.isSome(restartWakesPath)) {
    const file = restartWakesPath.value;
    yield* forkParked(
      Effect.gen(function* () {
        const entries = yield* restartWakesLock.withPermits(1)(
          Effect.gen(function* () {
            const read = yield* readRestartWakes(file);
            yield* fs.remove(file, { force: true }).pipe(Effect.ignore);
            return read;
          }),
        );
        const nowMs = yield* Clock.currentTimeMillis;
        const due = entries.filter(
          (entry) =>
            nowMs - entry.armedAtMs <= RESTART_WAKE_MAX_AGE_MS &&
            (entry.exitedAtMs === undefined ||
              nowMs - entry.exitedAtMs <= RESTART_WAKE_AFTER_EXIT_MS),
        );
        // One wake per thread, about its latest flagged command.
        const latest = new Map<ThreadId, RestartWakeEntry>();
        for (const entry of due) {
          const previous = latest.get(entry.threadId);
          if (previous === undefined || previous.armedAtMs <= entry.armedAtMs) {
            latest.set(entry.threadId, entry);
          }
        }
        yield* Effect.forEach(
          latest.values(),
          (entry) => {
            const text = restartWakeText(entry);
            const suffix = `${entry.taskId}:${entry.armedAtMs}`;
            return orchestrator
              .dispatch({
                type: "message.dispatch",
                commandId: CommandId.make(`server:terminal-restart-wake:${suffix}`),
                threadId: entry.threadId,
                messageId: MessageId.make(`message:terminal-restart-wake:${suffix}`),
                text,
                notification: {
                  source: { kind: "system" },
                  outcome: "updated",
                  summary: "T3 Code restarted and woke this thread",
                  detail: text,
                },
                attachments: [],
                dispatchMode: { type: "queue_after_active" },
                createdBy: "agent",
                creationSource: "server",
              })
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("TerminalCommandService restart wake failed", {
                    threadId: entry.threadId,
                    cause,
                  }),
                ),
              );
          },
          { discard: true },
        );
      }),
    );
  }

  const killJob = Effect.fn("TerminalCommandService.killJob")(function* (job: ActiveJob) {
    if (job.cancelledByStop) return;
    job.cancelledByStop = true;
    const exited = yield* Deferred.make<{
      readonly exitCode: number | null;
      readonly signal: string | null;
    }>();
    if (job.child.exitCode !== null || job.child.signalCode !== null) {
      return;
    }
    job.child.once("exit", (code, signal) => {
      Deferred.doneUnsafe(exited, Exit.succeed({ exitCode: code, signal }));
    });
    yield* terminateChildTree(job.child, platform, exited);
  });

  const backgroundThread: TerminalCommandService["Service"]["backgroundThread"] = Effect.fn(
    "TerminalCommandService.backgroundThread",
  )(function* (threadId, reason) {
    for (const job of activeJobs.values()) {
      if (job.threadId === threadId && !job.backgrounded) {
        yield* Deferred.succeed(job.release, reason);
      }
    }
  });

  // A parent-only Stop keeps the thread's commands running and tells the agent on the next prompt.
  const holdThreadForStop = Effect.fn("TerminalCommandService.holdThreadForStop")(function* (
    threadId: ThreadId,
    notes: TurnStartNotes.TurnStartNotes["Service"],
  ) {
    for (const job of activeJobs.values()) {
      if (job.threadId !== threadId || job.cancelledByStop) continue;
      job.heldByStop = true;
      yield* notes.put(
        threadId,
        `terminal:${job.taskId}`,
        () => stopHeldCommandNote(job),
        () => {
          job.heldByStop = false;
        },
      );
      if (!job.backgrounded) yield* Deferred.succeed(job.release, "stop");
    }
  });

  // Kill active terminal jobs on Stop (run_interrupt_request fires immediately on interrupt commit;
  // command_execution interrupted fires from settleBackgroundWork even without a live session).
  yield* orchestrator.streamDomainEvents.pipe(
    Stream.runForEach((event) => {
      if (event.type !== "turn-item.updated") return Effect.void;
      const item = event.payload;
      // A steer is read only after the running tool call returns.
      if (
        item.type === "user_message" &&
        (item.inputIntent === "steer" || item.inputIntent === "promoted_queued_to_steer")
      ) {
        return backgroundThread(item.threadId, "steer");
      }
      if (item.type === "run_interrupt_request") {
        if (item.parentOnly === true && Option.isSome(turnStartNotes)) {
          return holdThreadForStop(item.threadId, turnStartNotes.value);
        }
        const matching = [...activeJobs.values()].filter((job) => job.threadId === item.threadId);
        return Effect.forEach(matching, killJob, { discard: true });
      }
      if (item.type === "command_execution" && item.status === "interrupted") {
        const matching = [...activeJobs.values()].filter(
          (job) => job.turnItemId === item.id && !job.heldByStop,
        );
        return Effect.forEach(matching, killJob, { discard: true });
      }
      return Effect.void;
    }),
    Effect.catchCause((cause) =>
      Effect.logWarning("TerminalCommandService stop listener failed", { cause }),
    ),
    Effect.forkIn(serviceScope),
  );

  yield* Scope.addFinalizer(
    serviceScope,
    // A command flagged to wake after a restart is often the one restarting T3 Code; let it finish.
    Effect.forEach(
      [...activeJobs.values()].filter((job) => !job.wakeAfterServerRestart),
      killJob,
      { discard: true },
    ).pipe(Effect.ignore),
  );

  const resolveRunTarget = Effect.fn("TerminalCommandService.resolveRunTarget")(function* (
    threadId: ThreadId,
    requestedCwd: string | undefined,
    authorizedTurn: TerminalCommandRunInput["authorizedTurn"],
  ) {
    const projection = yield* orchestrator.getThreadRecords(threadId, ["runs"]).pipe(
      Effect.mapError(
        (cause) =>
          new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: `Could not read thread ${threadId}: ${cause.message}`,
          }),
      ),
    );
    const thread = projection.thread;
    const running = projection.runs.findLast(
      (run) => run.status === "preparing" || run.status === "starting" || run.status === "running",
    );
    if (
      authorizedTurn &&
      (thread.runtimeMode !== "full-access" ||
        thread.interactionMode !== "default" ||
        running?.id !== authorizedTurn.runId)
    ) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: "The T3 terminal requires an active Full access turn outside Plan mode.",
      });
    }
    const project = Option.getOrUndefined(
      yield* projects.getById(thread.projectId).pipe(
        Effect.mapError(
          () =>
            new OrchestratorMcpFailure({
              code: "orchestration_error",
              message: `Could not read project ${thread.projectId}.`,
            }),
        ),
      ),
    );
    const baseCwd = authorizedTurn?.cwd ?? thread.worktreePath ?? project?.workspaceRoot;
    if (baseCwd === undefined && (requestedCwd === undefined || !path.isAbsolute(requestedCwd))) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: "This thread has no workspace directory; pass an absolute `cwd`.",
      });
    }
    const targetCwd =
      requestedCwd === undefined
        ? baseCwd!
        : path.isAbsolute(requestedCwd)
          ? requestedCwd
          : path.resolve(baseCwd!, requestedCwd);
    const stat = yield* fs.stat(targetCwd).pipe(
      Effect.mapError(
        () =>
          new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `Working directory does not exist: ${targetCwd}`,
          }),
      ),
    );
    if (stat.type !== "Directory") {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Working directory is not a directory: ${targetCwd}`,
      });
    }
    const activeRun = running ?? projection.runs.findLast((run) => run.status !== "queued");
    if (activeRun === undefined || activeRun.rootNodeId === null) {
      return yield* new OrchestratorMcpFailure({
        code: "orchestration_error",
        message: `Thread ${threadId} has no active run for background terminal tracking.`,
      });
    }
    return {
      cwd: targetCwd,
      runId: activeRun.id as RunId,
      nodeId: activeRun.rootNodeId as NodeId,
    };
  });

  const recordCommand = Effect.fn("TerminalCommandService.recordCommand")(function* (input: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly nodeId: NodeId;
    readonly turnItemId: TurnItemId;
    readonly taskId: string;
    readonly command: string;
    readonly title: string | undefined;
    readonly commandSummary?: string | undefined;
    readonly commandStatus: "running" | "completed" | "failed" | "interrupted";
    readonly exitCode?: number | null | undefined;
    readonly output?: string | undefined;
    readonly awaited: boolean;
    readonly wake?:
      | {
          readonly messageId: MessageId;
          readonly text: string;
          readonly notification: {
            readonly source: { readonly kind: "command" };
            readonly outcome: "completed" | "failed";
            readonly summary: string;
            readonly detail: string;
          };
        }
      | undefined;
  }) {
    const uuid = yield* random.uuidV4();
    yield* orchestrator
      .dispatch({
        type: "terminal_command.record",
        commandId: CommandId.make(`server:terminal-command:${input.taskId}:${uuid}`),
        threadId: input.threadId,
        runId: input.runId,
        nodeId: input.nodeId,
        turnItemId: input.turnItemId,
        taskId: input.taskId,
        command: input.command,
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.commandSummary === undefined ? {} : { commandSummary: input.commandSummary }),
        commandStatus: input.commandStatus,
        ...(input.exitCode === undefined ? {} : { exitCode: input.exitCode }),
        ...(input.output === undefined ? {} : { output: input.output }),
        awaited: input.awaited,
        ...(input.wake === undefined ? {} : { wake: input.wake }),
      })
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("TerminalCommandService.recordCommand failed", {
            taskId: input.taskId,
            threadId: input.threadId,
            cause,
          }),
        ),
      );
    // Settled rows read the recorded output; drop the live tail.
    if (input.commandStatus !== "running" && Option.isSome(commandOutput)) {
      yield* commandOutput.value.finish({ threadId: input.threadId, itemId: input.turnItemId });
    }
  });

  const run: TerminalCommandService["Service"]["run"] = Effect.fn("TerminalCommandService.run")(
    function* (input) {
      if (input.mode === "background_with_timeout" && (input.timeoutSeconds ?? 0) < 1) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "`timeoutSeconds` (>= 1) is required when `mode` is `background_with_timeout`.",
        });
      }
      if (input.mode === "background" && input.timeoutSeconds !== undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message:
            "`timeoutSeconds` goes with `mode` 'foreground' (the command is stopped at the deadline) or 'background_with_timeout'.",
        });
      }

      const { cwd, runId, nodeId } = yield* resolveRunTarget(
        input.threadId,
        input.cwd,
        input.authorizedTurn,
      );
      const idSuffix = yield* random.uuidV4();
      const taskId = `terminal:${idSuffix}`;
      const turnItemId = TurnItemId.make(`item:terminal:${idSuffix}`);
      const commandSummary = input.description?.trim().slice(0, 512).trimEnd() || undefined;
      const title = commandSummary ?? summarizeCommand(input.command);
      const commandItem = {
        threadId: input.threadId,
        runId,
        nodeId,
        turnItemId,
        taskId,
        command: input.command,
        title,
        commandSummary,
      };

      const shell = shellCommandForPlatform(input.command, platform, process.env);
      const startedAtMs = yield* Clock.currentTimeMillis;
      const outputBuffer = new BoundedOutputBuffer();
      const exitDeferred = yield* Deferred.make<{
        readonly exitCode: number | null;
        readonly signal: string | null;
        readonly error?: Error | undefined;
      }>();

      const child = yield* Effect.try({
        try: () =>
          NodeChildProcess.spawn(shell.executable, [...shell.args], {
            cwd,
            env: { ...process.env, T3CODE_THREAD_ID: input.threadId },
            stdio: ["ignore", "pipe", "pipe"],
            detached: platform !== "win32",
            windowsHide: true,
          }),
        catch: (cause) =>
          new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: `Could not start command: ${cause instanceof Error ? cause.message : String(cause)}`,
          }),
      }).pipe(
        Effect.tapError((error) =>
          recordCommand({
            ...commandItem,
            commandStatus: "failed",
            output: error.message,
            awaited: false,
          }),
        ),
      );

      const job: ActiveJob = {
        taskId,
        threadId: input.threadId,
        turnItemId,
        command: input.command,
        child,
        cancelledByStop: false,
        backgrounded: input.mode !== "foreground",
        release: yield* Deferred.make<ReleaseReason>(),
        wakeAfterServerRestart: input.wakeAfterServerRestart === true,
        heldByStop: false,
      };
      activeJobs.set(taskId, job);
      if (job.wakeAfterServerRestart) {
        const entry: RestartWakeEntry = {
          taskId,
          threadId: input.threadId,
          title,
          armedAtMs: startedAtMs,
        };
        yield* updateRestartWakes((entries) => [...entries, entry]);
      }
      const markRestartWakeExited = (exitCode: number | null) =>
        !job.wakeAfterServerRestart
          ? Effect.void
          : Effect.flatMap(Clock.currentTimeMillis, (exitedAtMs) =>
              updateRestartWakes((entries) =>
                // A Stop from the user is not a restart; drop the wake.
                job.cancelledByStop
                  ? entries.filter((candidate) => candidate.taskId !== taskId)
                  : entries.map((candidate) =>
                      candidate.taskId === taskId
                        ? { ...candidate, exitedAtMs, exitCode }
                        : candidate,
                    ),
              ),
            );

      // The row only stores output when the command ends, so an expanded row streams it meanwhile.
      const liveTarget = { threadId: input.threadId, itemId: turnItemId };
      const streamChunk = (chunk: string) => {
        outputBuffer.append(chunk);
        if (Option.isSome(commandOutput)) {
          runSync(commandOutput.value.append({ ...liveTarget, chunk }));
        }
      };
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", streamChunk);
      child.stderr?.setEncoding("utf8");
      child.stderr?.on("data", streamChunk);
      child.once("error", (error) => {
        outputBuffer.append(`\n${error.message}\n`);
        Deferred.doneUnsafe(exitDeferred, Exit.succeed({ exitCode: null, signal: null, error }));
      });
      child.once("close", (exitCode, signal) => {
        Deferred.doneUnsafe(exitDeferred, Exit.succeed({ exitCode, signal }));
      });
      // Daemons the command leaves behind (build servers, watchers) inherit its stdout and keep
      // "close" from firing, so the command counts as done shortly after the shell exits.
      const shellExited = yield* Deferred.make<{
        readonly exitCode: number | null;
        readonly signal: string | null;
      }>();
      child.once("exit", (exitCode, signal) => {
        Deferred.doneUnsafe(shellExited, Exit.succeed({ exitCode, signal }));
      });
      yield* Deferred.await(shellExited).pipe(
        Effect.delay(Duration.millis(TERMINAL_COMMAND_EXIT_DRAIN_MS)),
        Effect.flatMap((result) => Deferred.succeed(exitDeferred, result)),
        Effect.forkIn(serviceScope),
      );

      const launchBackgroundMonitor = Effect.fn("TerminalCommandService.backgroundMonitor")(
        function* (timeoutSeconds: number | undefined) {
          let timedOut = false;
          let exitResult: {
            readonly exitCode: number | null;
            readonly signal: string | null;
            readonly error?: Error | undefined;
          };
          if (timeoutSeconds === undefined) {
            exitResult = yield* Deferred.await(exitDeferred);
          } else {
            const raced = yield* Deferred.await(exitDeferred).pipe(
              Effect.map((result) => ({ kind: "exited" as const, result })),
              Effect.timeoutOrElse({
                duration: Duration.seconds(timeoutSeconds),
                orElse: () => Effect.succeed({ kind: "timed_out" as const }),
              }),
            );
            if (raced.kind === "timed_out") {
              timedOut = true;
              if (!job.cancelledByStop) {
                yield* terminateChildTree(
                  child,
                  platform,
                  exitDeferred as Deferred.Deferred<{
                    readonly exitCode: number | null;
                    readonly signal: string | null;
                  }>,
                );
              }
              exitResult = yield* Deferred.await(exitDeferred).pipe(
                Effect.timeoutOrElse({
                  duration: Duration.seconds(2),
                  orElse: () => Effect.succeed({ exitCode: null, signal: "SIGKILL" }),
                }),
              );
            } else {
              exitResult = raced.result;
            }
          }
          activeJobs.delete(taskId);
          yield* markRestartWakeExited(timedOut ? null : exitResult.exitCode);

          if (job.cancelledByStop) {
            yield* recordCommand({
              ...commandItem,
              commandStatus: "interrupted",
              exitCode: exitResult.exitCode,
              output: outputBuffer.snapshot(TERMINAL_COMMAND_RESULT_MAX_CHARS).output,
              awaited: false,
            });
            return;
          }

          const succeeded = !timedOut && exitResult.exitCode === 0;
          const resultOutput = outputBuffer.snapshot(TERMINAL_COMMAND_RESULT_MAX_CHARS).output;
          const wakeOutput = outputBuffer.snapshot(TERMINAL_COMMAND_WAKE_MAX_CHARS).output;
          const wakeText = formatWakeMessage({
            taskId,
            command: input.command,
            timedOut,
            timeoutSeconds,
            exitCode: exitResult.exitCode,
            signal: exitResult.signal,
            output: wakeOutput,
          });
          if (job.heldByStop) {
            job.exitNote = wakeText;
            yield* recordCommand({
              ...commandItem,
              commandStatus: succeeded ? "completed" : "failed",
              exitCode: timedOut ? null : exitResult.exitCode,
              output: resultOutput,
              awaited: false,
            });
            return;
          }
          const wakeMessageId = MessageId.make(
            `message:terminal:${idSuffix}:${yield* random.uuidV4()}`,
          );
          yield* recordCommand({
            ...commandItem,
            commandStatus: succeeded ? "completed" : "failed",
            exitCode: timedOut ? null : exitResult.exitCode,
            output: timedOut
              ? `${resultOutput}${resultOutput.endsWith("\n") || resultOutput.length === 0 ? "" : "\n"}[Timed out after ${timeoutSeconds}s]`
              : resultOutput,
            awaited: false,
            wake: {
              messageId: wakeMessageId,
              text: wakeText,
              notification: {
                source: { kind: "command" },
                outcome: succeeded ? "completed" : "failed",
                // The row expands to the command and output the agent was sent.
                detail: wakeText,
                summary: timedOut
                  ? `${title}: timed out after ${timeoutSeconds}s`
                  : succeeded
                    ? `${title}: completed`
                    : `${title}: exited with code ${exitResult.exitCode ?? "unknown"}`,
              },
            },
          });
        },
        (effect) =>
          effect.pipe(
            Effect.catchCause((cause) => {
              activeJobs.delete(taskId);
              return Effect.logWarning("TerminalCommandService background watcher failed", {
                taskId,
                cause,
              });
            }),
            Effect.forkIn(serviceScope),
          ),
      );

      yield* recordCommand({
        ...commandItem,
        commandStatus: "running",
        awaited: input.mode !== "foreground",
      });
      if (input.mode === "background" || input.mode === "background_with_timeout") {
        yield* launchBackgroundMonitor(
          input.mode === "background_with_timeout" ? input.timeoutSeconds : undefined,
        );
        return {
          mode: input.mode,
          status: "running",
          taskId,
          ...(input.timeoutSeconds === undefined ? {} : { timeoutSeconds: input.timeoutSeconds }),
          message:
            input.mode === "background_with_timeout"
              ? `Command started in background with a ${input.timeoutSeconds}s timeout. T3 Code will wake this thread when it finishes or times out.`
              : "Command started in background. T3 Code will wake this thread when it finishes.",
        };
      }

      // Foreground mode: race completion against hard 60s escalation timeout. A `timeoutSeconds`
      // deadline caps the wait and, once it passes, the command is stopped instead of watched.
      const deadlineSeconds = input.mode === "foreground" ? input.timeoutSeconds : undefined;
      const deadlineMs = deadlineSeconds === undefined ? Infinity : deadlineSeconds * 1000;
      const foregroundWaitMs = Math.min(foregroundTimeoutMs, deadlineMs);
      const foregroundOutcome = yield* Effect.raceFirst(
        Deferred.await(exitDeferred).pipe(
          Effect.map((result) => ({ kind: "exited" as const, result })),
          Effect.timeoutOrElse({
            duration: Duration.millis(foregroundWaitMs),
            orElse: () => Effect.succeed({ kind: "escalate" as const }),
          }),
        ),
        Deferred.await(job.release).pipe(
          Effect.map((reason) => ({ kind: "released" as const, reason })),
        ),
      ).pipe(
        // A Stop can cancel this tool call before the release lands; the held command still needs a watcher.
        Effect.onInterrupt(() =>
          job.heldByStop && !job.backgrounded
            ? Effect.suspend(() => {
                job.backgrounded = true;
                return launchBackgroundMonitor(deadlineSeconds);
              })
            : Effect.void,
        ),
      );

      if (foregroundOutcome.kind === "exited") {
        activeJobs.delete(taskId);
        yield* markRestartWakeExited(foregroundOutcome.result.exitCode);
        const endedAtMs = yield* Clock.currentTimeMillis;
        const { output, truncated } = outputBuffer.snapshot(TERMINAL_COMMAND_RESULT_MAX_CHARS);
        const succeeded = !job.cancelledByStop && foregroundOutcome.result.exitCode === 0;
        yield* recordCommand({
          ...commandItem,
          commandStatus: job.cancelledByStop ? "interrupted" : succeeded ? "completed" : "failed",
          exitCode: foregroundOutcome.result.exitCode,
          output,
          awaited: false,
        });
        return {
          mode: "foreground",
          status: succeeded ? "completed" : "failed",
          exitCode: foregroundOutcome.result.exitCode,
          signal: foregroundOutcome.result.signal,
          output,
          truncated,
          durationMs: Math.max(0, endedAtMs - startedAtMs),
          ...(job.cancelledByStop ? { message: "Command stopped by user." } : {}),
        };
      }

      if (job.cancelledByStop) {
        activeJobs.delete(taskId);
        yield* markRestartWakeExited(null);
        const { output, truncated } = outputBuffer.snapshot(TERMINAL_COMMAND_RESULT_MAX_CHARS);
        return {
          mode: "foreground",
          status: "failed",
          exitCode: null,
          signal: "SIGTERM",
          output,
          truncated,
          message: "Command stopped by user.",
        };
      }

      if (foregroundOutcome.kind === "escalate" && foregroundWaitMs === deadlineMs) {
        // The deadline, not the foreground limit, ended the wait: stop the command and report it here.
        activeJobs.delete(taskId);
        if (!job.cancelledByStop) {
          yield* terminateChildTree(
            child,
            platform,
            exitDeferred as Deferred.Deferred<{
              readonly exitCode: number | null;
              readonly signal: string | null;
            }>,
          );
        }
        const exitResult = yield* Deferred.await(exitDeferred).pipe(
          Effect.timeoutOrElse({
            duration: Duration.seconds(2),
            orElse: () => Effect.succeed({ exitCode: null, signal: "SIGKILL" }),
          }),
        );
        yield* markRestartWakeExited(null);
        const { output, truncated } = outputBuffer.snapshot(TERMINAL_COMMAND_RESULT_MAX_CHARS);
        const timedOutOutput = `${output}${output.endsWith("\n") || output.length === 0 ? "" : "\n"}[Timed out after ${deadlineSeconds}s]`;
        yield* recordCommand({
          ...commandItem,
          commandStatus: "failed",
          exitCode: null,
          output: timedOutOutput,
          awaited: false,
        });
        return {
          mode: "foreground",
          status: "failed",
          exitCode: null,
          signal: exitResult.signal,
          output: timedOutOutput,
          truncated,
          message: `Command timed out after ${deadlineSeconds}s.`,
        };
      }

      job.backgrounded = true;
      const { output, truncated } = outputBuffer.snapshot(TERMINAL_COMMAND_RESULT_MAX_CHARS);
      yield* recordCommand({
        ...commandItem,
        commandStatus: "running",
        output,
        awaited: true,
      });
      yield* launchBackgroundMonitor(deadlineSeconds);
      return {
        mode: "foreground",
        status: "backgrounded",
        taskId,
        output,
        truncated,
        message:
          foregroundOutcome.kind === "released"
            ? foregroundOutcome.reason === "stop"
              ? "Command moved to background mode because the user pressed Stop. It is still running."
              : "Command moved to background mode because the user sent a message while it ran. It is still running; T3 Code will wake this thread when it exits."
            : deadlineSeconds === undefined
              ? "Command did not finish within the 60s foreground timeout and moved to background mode. T3 Code will show the thread waiting and wake it when the command exits."
              : `Command did not finish within the 60s foreground timeout and moved to background mode. It is stopped at its ${deadlineSeconds}s timeout. T3 Code will show the thread waiting and wake it when the command exits or times out.`,
      };
    },
  );

  const interruptThread: TerminalCommandService["Service"]["interruptThread"] = Effect.fn(
    "TerminalCommandService.interruptThread",
  )(function* (threadId) {
    const matching = [...activeJobs.values()].filter((job) => job.threadId === threadId);
    yield* Effect.forEach(matching, killJob, { discard: true });
  });

  return TerminalCommandService.of({ run, interruptThread, backgroundThread });
});

export const layer = Layer.effect(TerminalCommandService, makeWithOptions());
