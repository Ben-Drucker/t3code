import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Fiber from "effect/Fiber";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { CommandId, MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Clock from "effect/Clock";
import * as Stream from "effect/Stream";
import * as Deferred from "effect/Deferred";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ServerConfig from "../config.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import { ServerActivation } from "../serverActivation.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as TerminalCommandService from "./TerminalCommandService.ts";
import * as TurnStartNotes from "../orchestration-v2/TurnStartNotes.ts";
import * as CommandOutputHub from "../orchestration-v2/CommandOutputHub.ts";

const instanceId = ProviderInstanceId.make("antigravity");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("antigravity"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("unused in TerminalCommandService tests"),
} as ProviderAdapter.ProviderAdapter["Service"];

const awaitDomainEvent = <E extends OrchestrationV2DomainEvent>(
  orchestrator: Orchestrator.OrchestratorV2["Service"],
  match: (event: OrchestrationV2DomainEvent) => event is E,
) =>
  orchestrator.streamStoredEventsFrom({ afterSequence: 0 }).pipe(
    Stream.map((stored) => stored.event),
    Stream.filter(match),
    Stream.runHead,
    Effect.flatMap(
      Option.match({ onNone: () => Effect.die("stream ended"), onSome: Effect.succeed }),
    ),
  );

const makeTestLayer = (
  workspaceRoot: string,
  foregroundTimeoutMs = 50,
  restart?: { readonly stateDir: string; readonly activation: Effect.Effect<void> },
  extra: Layer.Layer<never> | Layer.Layer<CommandOutputHub.CommandOutputHub> = Layer.empty,
) => {
  const databaseLayer = SqlitePersistence.layerMemory;
  const orchestratorHarness = ProviderReplayHarness.layerWithRegistry(
    { name: "terminal-command-service" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer, runEffectWorker: false },
  );
  const projectLayer = Layer.mock(ProjectService.ProjectService)({
    getById: (id) =>
      Effect.succeedSome({
        id,
        title: "Terminal Test Project",
        workspaceRoot,
        defaultModelSelection: { instanceId, model: "gemini-2.5-pro" },
        scripts: [],
        createdAt: "2026-11-15T00:00:00.000Z",
        updatedAt: "2026-11-15T00:00:00.000Z",
        deletedAt: null,
      } as never),
  });
  return Layer.mergeAll(
    orchestratorHarness,
    ProjectionStore.layer.pipe(Layer.provide(databaseLayer)),
    projectLayer,
    TurnStartNotes.layer,
    Layer.effect(
      TerminalCommandService.TerminalCommandService,
      TerminalCommandService.makeWithOptions({ foregroundTimeoutMs }),
    ).pipe(
      // Ahead of the harness, whose runtime brings its own hub.
      Layer.provide(extra),
      Layer.provide(orchestratorHarness),
      Layer.provide(projectLayer),
      Layer.provide(TurnStartNotes.layer),
      Layer.provide(
        restart === undefined
          ? Layer.empty
          : Layer.mergeAll(
              Layer.mock(ServerConfig.ServerConfig)({
                stateDir: restart.stateDir,
              } as ServerConfig.ServerConfig["Service"]),
              Layer.succeed(ServerActivation, restart.activation),
            ),
      ),
    ),
  ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));
};

const seedRunningThread = Effect.fn("seedRunningThread")(function* (
  suffix: string,
  runtimeMode: RuntimeMode = "auto",
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projectId = ProjectId.make(`project-terminal-${suffix}`);
  const threadId = ThreadId.make(`thread-terminal-${suffix}`);
  const messageId = MessageId.make(`message-terminal-${suffix}`);

  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`cmd-create-${suffix}`),
    threadId,
    projectId,
    title: `Terminal ${suffix}`,
    modelSelection: { instanceId, model: "gemini-2.5-pro" },
    runtimeMode,
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(`cmd-msg-${suffix}`),
    threadId,
    messageId,
    text: "Run command",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
  return { threadId, projectId };
});

it.live("streams a background command's output to an expanded row while it runs", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const workspaceRoot = yield* fs.makeTempDirectoryScoped();
    const chunks: Array<string> = [];
    const finished = yield* Deferred.make<string>();
    const hub = Layer.mock(CommandOutputHub.CommandOutputHub)({
      append: ({ chunk }) => Effect.sync(() => void chunks.push(chunk)),
      finish: ({ itemId }) => Deferred.succeed(finished, itemId).pipe(Effect.asVoid),
    });
    yield* Effect.gen(function* () {
      const terminal = yield* TerminalCommandService.TerminalCommandService;
      const { threadId } = yield* seedRunningThread("live-output", "full-access");
      const started = yield* terminal.run({
        threadId,
        command: "printf 'building\\n' | tee build.log",
        mode: "background",
      });
      assert.equal(started.status, "running");
      yield* awaitDomainEvent(
        yield* Orchestrator.OrchestratorV2,
        (event): event is Extract<OrchestrationV2DomainEvent, { type: "turn-item.updated" }> =>
          event.type === "turn-item.updated" &&
          event.threadId === threadId &&
          event.payload.type === "command_execution" &&
          event.payload.status === "completed",
      );
      assert.equal(chunks.join(""), "building\n");
      assert.include(yield* Deferred.await(finished), "item:terminal:");
    }).pipe(Effect.provide(makeTestLayer(workspaceRoot, 50, undefined, hub)));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("runs fast foreground commands synchronously without holding background work", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const workspaceRoot = yield* fs.makeTempDirectoryScoped();
    yield* Effect.gen(function* () {
      const terminal = yield* TerminalCommandService.TerminalCommandService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const { threadId } = yield* seedRunningThread("fg-fast", "full-access");
      const { runs } = yield* orchestrator.getThreadRecords(threadId, ["runs"]);
      const runId = runs.at(-1)!.id;
      const rejected = yield* terminal
        .run({
          threadId,
          command: "printf 'wrong run'",
          mode: "foreground",
          authorizedTurn: { runId: RunId.make("stale-run"), cwd: workspaceRoot },
        })
        .pipe(Effect.result);
      assert.strictEqual(rejected._tag, "Failure");

      const [result, failed] = yield* Effect.all(
        [
          terminal.run({
            threadId,
            command: "printf 'hello foreground'",
            description: "Check foreground output",
            mode: "foreground",
            authorizedTurn: { runId, cwd: workspaceRoot },
          }),
          terminal.run({
            threadId,
            command: "printf 'other result' >&2; exit 7",
            description: "Check failure output",
            mode: "foreground",
          }),
        ],
        { concurrency: 2 },
      );

      assert.equal(result.mode, "foreground");
      assert.equal(result.status, "completed");
      assert.equal(result.exitCode, 0);
      assert.equal(result.output, "hello foreground");
      assert.equal(failed.status, "failed");

      const projection = yield* orchestrator.getThreadRecords(threadId, [
        "providerThreads",
        "turnItems",
      ]);
      assert.isEmpty(projection.providerThreads[0]?.pendingBackgroundTasks ?? []);
      const commands = projection.turnItems.filter((item) => item.type === "command_execution");
      assert.lengthOf(commands, 2);
      const first = commands.find((item) => item.input === "printf 'hello foreground'");
      const second = commands.find((item) => item.input === "printf 'other result' >&2; exit 7");
      assert.deepEqual(
        [first?.commandSummary, first?.output, first?.exitCode, first?.status],
        ["Check foreground output", "hello foreground", 0, "completed"],
      );
      assert.deepEqual(
        [second?.commandSummary, second?.output, second?.exitCode, second?.status],
        ["Check failure output", "other result", 7, "failed"],
      );
    }).pipe(Effect.provide(makeTestLayer(workspaceRoot, 2_000)));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live(
  "escalates foreground commands past timeout to background, marks waiting, and wakes on exit",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const workspaceRoot = yield* fs.makeTempDirectoryScoped();
      yield* Effect.gen(function* () {
        const terminal = yield* TerminalCommandService.TerminalCommandService;
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const { threadId } = yield* seedRunningThread("fg-escalate");

        const result = yield* terminal.run({
          threadId,
          command: `${JSON.stringify(process.execPath)} -e "console.log('step1'); setTimeout(() => { console.log('step2'); }, 150)"`,
          mode: "foreground",
          description: "slow command",
        });

        assert.equal(result.mode, "foreground");
        assert.equal(result.status, "backgrounded");
        assert.isDefined(result.taskId);

        const during = yield* orchestrator.getThreadRecords(threadId, [
          "providerThreads",
          "turnItems",
        ]);
        const pending = during.providerThreads[0]?.pendingBackgroundTasks ?? [];
        assert.equal(pending.length, 1);
        assert.equal(pending[0]?.awaited, true);
        assert.equal(pending[0]?.kind, "command");
        const cmdItem = during.turnItems.find((item) => item.type === "command_execution");
        assert.equal(cmdItem?.status, "running");

        yield* awaitDomainEvent(
          orchestrator,
          (event): event is Extract<OrchestrationV2DomainEvent, { type: "turn-item.updated" }> =>
            event.type === "turn-item.updated" &&
            event.threadId === threadId &&
            event.payload.type === "command_execution" &&
            event.payload.status === "completed",
        );

        const after = yield* orchestrator.getThreadRecords(threadId, [
          "providerThreads",
          "turnItems",
          "messages",
        ]);
        assert.isEmpty(after.providerThreads[0]?.pendingBackgroundTasks ?? []);
        const wakeMessage = after.messages.find((m) => m.creationSource === "server");
        assert.isDefined(wakeMessage);
        assert.include(wakeMessage!.text, "exit code 0");
        assert.include(wakeMessage!.text, "step2");
        assert.equal(wakeMessage!.notification?.source.kind, "command");
      }).pipe(Effect.provide(makeTestLayer(workspaceRoot, 50)));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("kills background_with_timeout commands on deadline and wakes thread", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const workspaceRoot = yield* fs.makeTempDirectoryScoped();
    yield* Effect.gen(function* () {
      const terminal = yield* TerminalCommandService.TerminalCommandService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const { threadId } = yield* seedRunningThread("bg-timeout");

      const result = yield* terminal.run({
        threadId,
        command: `${JSON.stringify(process.execPath)} -e "setTimeout(() => {}, 30000)"`,
        mode: "background_with_timeout",
        timeoutSeconds: 1,
        description: "timed out job",
      });

      assert.equal(result.mode, "background_with_timeout");
      assert.equal(result.status, "running");

      yield* awaitDomainEvent(
        orchestrator,
        (event): event is Extract<OrchestrationV2DomainEvent, { type: "turn-item.updated" }> =>
          event.type === "turn-item.updated" &&
          event.threadId === threadId &&
          event.payload.type === "command_execution" &&
          event.payload.status === "failed",
      );

      const after = yield* orchestrator.getThreadRecords(threadId, [
        "providerThreads",
        "turnItems",
        "messages",
      ]);
      assert.isEmpty(after.providerThreads[0]?.pendingBackgroundTasks ?? []);
      const wakeMessage = after.messages.find((m) => m.creationSource === "server");
      assert.isDefined(wakeMessage);
      assert.include(wakeMessage!.text, "timed out after 1s");
    }).pipe(Effect.provide(makeTestLayer(workspaceRoot, 50)));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live(
  "stops a foreground command at its timeoutSeconds deadline instead of moving it to the background",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const workspaceRoot = yield* fs.makeTempDirectoryScoped();
      yield* Effect.gen(function* () {
        const terminal = yield* TerminalCommandService.TerminalCommandService;
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const { threadId } = yield* seedRunningThread("fg-timeout");

        const result = yield* terminal.run({
          threadId,
          command: `${JSON.stringify(process.execPath)} -e "setTimeout(() => {}, 30000)"`,
          mode: "foreground",
          timeoutSeconds: 1,
          description: "deadline job",
        });

        assert.equal(result.mode, "foreground");
        assert.equal(result.status, "failed");
        assert.equal(result.exitCode, null);
        assert.include(result.message ?? "", "timed out after 1s");
        assert.include(result.output ?? "", "[Timed out after 1s]");

        const after = yield* orchestrator.getThreadRecords(threadId, [
          "providerThreads",
          "turnItems",
          "messages",
        ]);
        assert.isEmpty(after.providerThreads[0]?.pendingBackgroundTasks ?? []);
        assert.isUndefined(after.messages.find((m) => m.creationSource === "server"));
      }).pipe(Effect.provide(makeTestLayer(workspaceRoot, 30_000)));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("keeps a foreground command's timeoutSeconds after it moves to the background", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const workspaceRoot = yield* fs.makeTempDirectoryScoped();
    yield* Effect.gen(function* () {
      const terminal = yield* TerminalCommandService.TerminalCommandService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const { threadId } = yield* seedRunningThread("fg-bg-timeout");

      const result = yield* terminal.run({
        threadId,
        command: `${JSON.stringify(process.execPath)} -e "setTimeout(() => {}, 30000)"`,
        mode: "foreground",
        timeoutSeconds: 1,
        description: "slow job",
      });

      assert.equal(result.status, "backgrounded");
      assert.include(result.message ?? "", "1s timeout");

      yield* awaitDomainEvent(
        orchestrator,
        (event): event is Extract<OrchestrationV2DomainEvent, { type: "turn-item.updated" }> =>
          event.type === "turn-item.updated" &&
          event.threadId === threadId &&
          event.payload.type === "command_execution" &&
          event.payload.status === "failed",
      );
      const after = yield* orchestrator.getThreadRecords(threadId, ["providerThreads", "messages"]);
      assert.isEmpty(after.providerThreads[0]?.pendingBackgroundTasks ?? []);
      assert.include(
        after.messages.find((m) => m.creationSource === "server")?.text ?? "",
        "timed out after 1s",
      );
    }).pipe(Effect.provide(makeTestLayer(workspaceRoot, 50)));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("refuses timeoutSeconds with plain background mode", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const workspaceRoot = yield* fs.makeTempDirectoryScoped();
    yield* Effect.gen(function* () {
      const terminal = yield* TerminalCommandService.TerminalCommandService;
      const { threadId } = yield* seedRunningThread("bg-invalid-timeout");
      const failure = yield* terminal
        .run({ threadId, command: "true", mode: "background", timeoutSeconds: 1 })
        .pipe(Effect.flip);
      assert.equal(failure._tag, "OrchestratorMcpFailure");
      assert.equal(failure.code, "invalid_request");
    }).pipe(Effect.provide(makeTestLayer(workspaceRoot, 50)));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("stops background commands on interruptThread without waking the thread", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const workspaceRoot = yield* fs.makeTempDirectoryScoped();
    yield* Effect.gen(function* () {
      const terminal = yield* TerminalCommandService.TerminalCommandService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const { threadId } = yield* seedRunningThread("bg-stop");

      const result = yield* terminal.run({
        threadId,
        command: `${JSON.stringify(process.execPath)} -e "setTimeout(() => {}, 30000)"`,
        mode: "background",
      });
      assert.equal(result.status, "running");

      yield* terminal.interruptThread(threadId);

      yield* awaitDomainEvent(
        orchestrator,
        (event): event is Extract<OrchestrationV2DomainEvent, { type: "turn-item.updated" }> =>
          event.type === "turn-item.updated" &&
          event.threadId === threadId &&
          event.payload.type === "command_execution" &&
          event.payload.status === "interrupted",
      );

      const after = yield* orchestrator.getThreadRecords(threadId, ["providerThreads", "messages"]);
      assert.isEmpty(after.providerThreads[0]?.pendingBackgroundTasks ?? []);
      assert.isUndefined(after.messages.find((m) => m.creationSource === "server"));
    }).pipe(Effect.provide(makeTestLayer(workspaceRoot, 50)));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("moves a foreground command to the background when the thread is steered", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const workspaceRoot = yield* fs.makeTempDirectoryScoped();
    yield* Effect.gen(function* () {
      const terminal = yield* TerminalCommandService.TerminalCommandService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const { threadId } = yield* seedRunningThread("fg-steer");
      const run = yield* terminal
        .run({
          threadId,
          command: `${JSON.stringify(process.execPath)} -e "console.log('started'); setTimeout(() => {}, 30000)"`,
          mode: "foreground",
          description: "long command",
        })
        .pipe(Effect.forkScoped);
      yield* awaitDomainEvent(
        orchestrator,
        (event): event is Extract<OrchestrationV2DomainEvent, { type: "turn-item.updated" }> =>
          event.type === "turn-item.updated" &&
          event.threadId === threadId &&
          event.payload.type === "command_execution" &&
          event.payload.status === "running",
      );
      yield* terminal.backgroundThread(threadId, "steer");
      const result = yield* Fiber.join(run).pipe(Effect.timeout("5 seconds"));
      assert.equal(result.status, "backgrounded");
      assert.include(result.message, "user sent a message");
      yield* terminal.interruptThread(threadId);
    }).pipe(Effect.scoped, Effect.provide(makeTestLayer(workspaceRoot, 60_000)));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live(
  "keeps a foreground command running after a parent-only Stop and notes it for the next prompt",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const workspaceRoot = yield* fs.makeTempDirectoryScoped();
      yield* Effect.gen(function* () {
        const terminal = yield* TerminalCommandService.TerminalCommandService;
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const notes = yield* TurnStartNotes.TurnStartNotes;
        const { threadId } = yield* seedRunningThread("fg-stop");
        const run = yield* terminal
          .run({
            threadId,
            command: `${JSON.stringify(process.execPath)} -e "console.log('started'); setTimeout(() => {}, 30000)"`,
            mode: "foreground",
            description: "long command",
          })
          .pipe(Effect.forkScoped);
        yield* awaitDomainEvent(
          orchestrator,
          (event): event is Extract<OrchestrationV2DomainEvent, { type: "turn-item.updated" }> =>
            event.type === "turn-item.updated" &&
            event.threadId === threadId &&
            event.payload.type === "command_execution" &&
            event.payload.status === "running",
        );
        const { runs } = yield* orchestrator.getThreadRecords(threadId, ["runs"]);
        yield* orchestrator.dispatch({
          type: "run.interrupt",
          commandId: CommandId.make("cmd-stop-parent-only"),
          threadId,
          runId: runs.at(-1)!.id,
          parentOnly: true,
        });
        const result = yield* Fiber.join(run).pipe(Effect.timeout("5 seconds"));
        assert.equal(result.status, "backgrounded");
        assert.include(result.message, "pressed Stop");
        const note = yield* notes.take(threadId);
        assert.include(note, "when the user pressed Stop");
        assert.include(note, "Still running");
        assert.equal(yield* notes.take(threadId), "");
        yield* terminal.interruptThread(threadId);
      }).pipe(Effect.scoped, Effect.provide(makeTestLayer(workspaceRoot, 60_000)));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("wakes the thread when the shell exits but a leftover process holds its output", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const workspaceRoot = yield* fs.makeTempDirectoryScoped();
    yield* Effect.gen(function* () {
      const terminal = yield* TerminalCommandService.TerminalCommandService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const { threadId } = yield* seedRunningThread("bg-leftover");
      const result = yield* terminal.run({
        threadId,
        command: `${JSON.stringify(process.execPath)} -e "setTimeout(() => {}, 8000)" & echo started`,
        mode: "background",
      });
      assert.equal(result.status, "running");
      yield* awaitDomainEvent(
        orchestrator,
        (event): event is Extract<OrchestrationV2DomainEvent, { type: "turn-item.updated" }> =>
          event.type === "turn-item.updated" &&
          event.threadId === threadId &&
          event.payload.type === "command_execution" &&
          event.payload.status === "completed",
      ).pipe(Effect.timeout("5 seconds"));
    }).pipe(Effect.provide(makeTestLayer(workspaceRoot, 50)));
  }).pipe(Effect.provide(NodeServices.layer)),
);

// regression: a Claude roster snapshot dropped the command, so the thread showed Done while it ran
it.live("keeps a running command pending when the provider reports its own tasks", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const workspaceRoot = yield* fs.makeTempDirectoryScoped();
    yield* Effect.gen(function* () {
      const terminal = yield* TerminalCommandService.TerminalCommandService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const { threadId } = yield* seedRunningThread("bg-snapshot");
      const result = yield* terminal.run({
        threadId,
        command: `${JSON.stringify(process.execPath)} -e "setTimeout(() => {}, 30000)"`,
        mode: "background",
      });
      const providerThread = (yield* orchestrator.getThreadRecords(threadId, ["providerThreads"]))
        .providerThreads[0]!;
      assert.deepStrictEqual(
        (providerThread.pendingBackgroundTasks ?? []).map((task) => task.taskId),
        [result.taskId],
      );
      yield* eventSink.write({
        events: [
          {
            id: yield* idAllocator.allocate.event({ threadId }),
            type: "provider-thread.updated",
            threadId,
            driver: providerThread.driver,
            providerInstanceId: providerThread.providerInstanceId,
            occurredAt: providerThread.updatedAt,
            payload: { ...providerThread, pendingBackgroundTasks: [] },
          },
        ],
      });
      const after = (yield* orchestrator.getThreadRecords(threadId, ["providerThreads"]))
        .providerThreads[0]!;
      assert.deepStrictEqual(
        (after.pendingBackgroundTasks ?? []).map((task) => task.taskId),
        [result.taskId],
      );
      yield* terminal.interruptThread(threadId);
    }).pipe(Effect.provide(IdAllocator.layer), Effect.provide(makeTestLayer(workspaceRoot, 50)));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("records a flagged command's exit for the next startup", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const workspaceRoot = yield* fs.makeTempDirectoryScoped();
    const stateDir = yield* fs.makeTempDirectoryScoped();
    const wakesFile = `${stateDir}/terminal-restart-wakes.json`;
    yield* Effect.gen(function* () {
      const terminal = yield* TerminalCommandService.TerminalCommandService;
      const { threadId } = yield* seedRunningThread("restart-record");
      const result = yield* terminal.run({
        threadId,
        command: "exit 3",
        mode: "foreground",
        description: "deploy",
        wakeAfterServerRestart: true,
      });
      assert.equal(result.status, "failed");
      const entries = JSON.parse(yield* fs.readFileString(wakesFile)) as ReadonlyArray<
        Record<string, unknown>
      >;
      assert.lengthOf(entries, 1);
      assert.equal(entries[0]?.["threadId"], threadId);
      assert.equal(entries[0]?.["title"], "deploy");
      assert.equal(entries[0]?.["exitCode"], 3);
    }).pipe(
      Effect.provide(makeTestLayer(workspaceRoot, 50, { stateDir, activation: Effect.never })),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("wakes threads with a recent flagged command after startup", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const workspaceRoot = yield* fs.makeTempDirectoryScoped();
    const stateDir = yield* fs.makeTempDirectoryScoped();
    const wakesFile = `${stateDir}/terminal-restart-wakes.json`;
    const started = yield* Deferred.make<void>();
    const now = yield* Clock.currentTimeMillis;
    yield* fs.writeFileString(
      wakesFile,
      JSON.stringify([
        {
          taskId: "terminal:recent",
          threadId: "thread-terminal-restart-recent",
          title: "deploy",
          armedAtMs: now - 60_000,
          exitedAtMs: now - 30_000,
          exitCode: 0,
        },
        {
          taskId: "terminal:old",
          threadId: "thread-terminal-restart-old",
          title: "old deploy",
          armedAtMs: now - 60 * 60_000,
          exitedAtMs: now - 30 * 60_000,
          exitCode: 0,
        },
      ]),
    );
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const recent = yield* seedRunningThread("restart-recent");
      const old = yield* seedRunningThread("restart-old");
      yield* Deferred.succeed(started, undefined);
      const wake = (yield* awaitDomainEvent(
        orchestrator,
        (event): event is Extract<OrchestrationV2DomainEvent, { type: "message.updated" }> =>
          event.type === "message.updated" &&
          event.threadId === recent.threadId &&
          event.payload.creationSource === "server",
      ).pipe(Effect.timeout("5 seconds"))).payload;
      assert.include(wake?.text, "T3 Code restarted after your command `deploy`");
      assert.include(wake?.text, "exited with code 0");
      const oldRecords = yield* orchestrator.getThreadRecords(old.threadId, ["messages"]);
      assert.isUndefined(oldRecords.messages.find((m) => m.creationSource === "server"));
      assert.isFalse(yield* fs.exists(wakesFile));
    }).pipe(
      Effect.provide(
        makeTestLayer(workspaceRoot, 50, { stateDir, activation: Deferred.await(started) }),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
