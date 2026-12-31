import type {
  ComposerToolEntry,
  ComposerToolGroup,
  ComposerToolsListInput,
  ComposerToolsSnapshot,
} from "@t3tools/contracts/composerTools";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type * as HttpClient from "effect/http/HttpClient";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

// oxlint-disable-next-line effecttsgo/node-builtin-import -- a synchronous cache key, no service needed
import * as NodeCrypto from "node:crypto";

import * as ServerConfig from "../config.ts";
import { probeAntigravityBuiltins } from "../provider/antigravityBuiltins.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as ToolChoices from "./AntigravityToolChoices.ts";
import { CLAUDE_PROVIDER } from "../orchestration-v2/Adapters/ClaudeAdapter.ts";
import { CODEX_DRIVER_KIND } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { resolveClaudeHomePath } from "../provider/Drivers/ClaudeHome.ts";
import {
  mergeConfiguredMcpServers,
  parseClaudeUserConfig,
  parseCodexConfigToml,
  parseMcpJsonFile,
  parseOpenCodeConfig,
  type ConfiguredMcpServer,
  type McpConfigParseOptions,
  T3_SERVER_NAMES,
} from "./mcpConfigFiles.ts";
import { probeMcpServer, type McpProbeResult } from "./mcpServerProbe.ts";
import {
  claudeDeferredEntries,
  codexAdditionalTools,
  splitClaudeMcpToolName,
} from "./transcriptTools.ts";

type Snapshot = ComposerToolsSnapshot;
type Group = ComposerToolGroup;
type Entry = ComposerToolEntry;

export class ComposerTools extends Context.Service<
  ComposerTools,
  {
    /** Emits the whole list when the menu opens and again as each server reports. */
    readonly list: (input: ComposerToolsListInput) => Stream.Stream<Snapshot>;
    /** The MCP groups, from the last probe where there is one; only unprobed servers are waited for. */
    readonly mcpTools: (
      input: ComposerToolsListInput,
      options: { readonly wait: boolean },
    ) => Effect.Effect<{
      readonly groups: ReadonlyArray<Group>;
      /** Servers still being asked for their tools for the first time. */
      readonly checking: ReadonlyArray<string>;
    }>;
    /** Starts listing Antigravity's built-ins, once; true while that is still running. */
    readonly listAntigravityBuiltins: Effect.Effect<boolean>;
    /** T3's own MCP tools, as its /mcp endpoint lists them. */
    readonly t3Tools: ReadonlyArray<{ readonly name: string; readonly description: string | null }>;
  }
>()("t3/composerTools/ComposerTools") {}

// Ids come from the thread record; anything that could escape the transcript directories is refused.
const SAFE_ID = /^[A-Za-z0-9_-]+$/;

const codexRolloutName = (threadId: string) =>
  new RegExp(`-${threadId}(?:_[0-9a-f-]+)?\\.jsonl$`, "i");

const sortEntries = (entries: ReadonlyArray<Entry>): Entry[] => {
  const byName = new Map<string, Entry>();
  for (const entry of entries) if (!byName.has(entry.name)) byName.set(entry.name, entry);
  return [...byName.values()].toSorted((left, right) => left.name.localeCompare(right.name));
};

const groupRank = (group: Group) => (group.kind === "t3" ? 0 : group.kind === "provider" ? 1 : 2);

const sortGroups = (groups: ReadonlyArray<Group>): Group[] =>
  [...groups].toSorted(
    (left, right) => groupRank(left) - groupRank(right) || left.source.localeCompare(right.source),
  );

/** Claude replaces characters outside `[A-Za-z0-9_-]` with `_` when it names MCP tools. */
const claudeServerKey = (server: string) => server.replace(/[^A-Za-z0-9_-]/g, "_");

const applyProbe = (
  groups: ReadonlyArray<Group>,
  server: ConfiguredMcpServer,
  result: McpProbeResult,
): Group[] =>
  groups.map((group) => {
    if (group.kind !== "mcp" || group.source !== server.name) return group;
    if (result.status !== "ready") return { ...group, status: result.status };
    return {
      ...group,
      status: "ready",
      tools: sortEntries([...result.tools, ...group.tools]),
    };
  });

const ProbeCacheFile = Schema.fromJsonString(
  Schema.Record(
    Schema.String,
    Schema.Union([
      Schema.Struct({
        status: Schema.Literal("ready"),
        tools: Schema.Array(
          Schema.Struct({ name: Schema.String, description: Schema.NullOr(Schema.String) }),
        ),
      }),
      Schema.Struct({ status: Schema.Literals(["down", "needs-auth"]) }),
    ]),
  ),
);
const decodeProbeCache = Schema.decodeUnknownEffect(ProbeCacheFile);
const encodeProbeCache = Schema.encodeEffect(ProbeCacheFile);

// A server config can carry tokens, so only its hash is written to disk.
const probeKey = (server: ConfiguredMcpServer) =>
  NodeCrypto.createHash("sha256").update(JSON.stringify(server)).digest("hex");

const REFRESH_AFTER_MS = 30_000;
const PROBE_WAIT = "4 seconds";

/** Starting every MCP server and reading a long transcript take seconds, so answer from the last
 * run and redo the work in the background for next time. */
const makeCache = <A>(scope: Scope.Scope) => {
  const values = new Map<string, { readonly value: A; readonly at: number }>();
  const running = new Map<string, Fiber.Fiber<A>>();
  const refresh = <R>(key: string, compute: Effect.Effect<A, never, R>) =>
    Effect.suspend(() => {
      const current = running.get(key);
      if (current !== undefined) return Effect.succeed(current);
      return compute.pipe(
        Effect.tap((value) =>
          Effect.map(Clock.currentTimeMillis, (at) => values.set(key, { value, at })),
        ),
        Effect.ensuring(Effect.sync(() => running.delete(key))),
        Effect.forkIn(scope),
        Effect.tap((fiber) => Effect.sync(() => running.set(key, fiber))),
      );
    });
  /** The cached value, refreshing it in the background when old; computed only when missing. */
  const get = Effect.fnUntraced(function* <R>(key: string, compute: Effect.Effect<A, never, R>) {
    const hit = values.get(key);
    if (hit === undefined) return yield* Fiber.join(yield* refresh(key, compute));
    if ((yield* Clock.currentTimeMillis) - hit.at >= REFRESH_AFTER_MS) yield* refresh(key, compute);
    return hit.value;
  });
  return { values, refresh, get };
};

const make = Effect.gen(function* () {
  const scope = yield* Effect.scope;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const t3Tools = yield* McpHttpServer.t3ToolSummaries;
  // Captured once so the stream the RPC returns needs nothing from its caller.
  const services = yield* Effect.context<
    | ChildProcessSpawner.ChildProcessSpawner
    | HttpClient.HttpClient
    | FileSystem.FileSystem
    | Path.Path
    | ThreadManagementService.ThreadManagementService
  >();

  const readText = (file: string) =>
    fileSystem.readFileString(file).pipe(Effect.option, Effect.map(Option.getOrUndefined));

  const codexHomeFor = (env: NodeJS.ProcessEnv) =>
    env.CODEX_HOME ? expandHomePath(env.CODEX_HOME, home) : path.join(home, ".codex");

  const probes = makeCache<McpProbeResult>(scope);
  const sessions = makeCache<ReadonlyArray<Entry>>(scope);
  const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig.ServerConfig));
  const probeCacheFile =
    config === undefined ? undefined : path.join(config.stateDir, "mcp-tools-cache.json");
  if (probeCacheFile !== undefined) {
    const saved = yield* fileSystem.readFileString(probeCacheFile).pipe(
      Effect.flatMap(decodeProbeCache),
      Effect.orElseSucceed(() => ({})),
    );
    // At time zero, so the first use shows them and checks them again.
    for (const [key, value] of Object.entries(saved)) probes.values.set(key, { value, at: 0 });
  }
  const saveProbes = Effect.suspend(() => {
    if (probeCacheFile === undefined) return Effect.void;
    const saved = Object.fromEntries(
      [...probes.values].map(([key, entry]) => [key, entry.value] as const),
    );
    return encodeProbeCache(saved).pipe(
      Effect.flatMap((text) => fileSystem.writeFileString(probeCacheFile, text)),
      Effect.ignore,
    );
  });
  const probe = (server: ConfiguredMcpServer) =>
    probeMcpServer(server).pipe(
      Effect.provideContext(services),
      Effect.tap((result) =>
        Effect.suspend(() => {
          probes.values.set(probeKey(server), { value: result, at: 0 });
          return saveProbes;
        }),
      ),
    );

  const readConfiguredServers = Effect.fn("ComposerTools.readConfiguredServers")(function* (
    cwd: string | null,
    env: NodeJS.ProcessEnv,
    driver: ProviderDriverKind | null,
  ) {
    const options: McpConfigParseOptions = { env, cwd };
    const opencodeHome = path.join(env.XDG_CONFIG_HOME ?? path.join(home, ".config"), "opencode");
    type Source = {
      readonly file: string;
      readonly parse: (text: string, options: McpConfigParseOptions) => ConfiguredMcpServer[];
    };
    const project = (files: ReadonlyArray<Source>) => (cwd === null ? [] : files);
    const claude: ReadonlyArray<Source> = [
      ...project([{ file: path.join(cwd ?? "", ".mcp.json"), parse: parseMcpJsonFile }]),
      { file: path.join(home, ".claude.json"), parse: parseClaudeUserConfig },
    ];
    const codex: ReadonlyArray<Source> = [
      { file: path.join(codexHomeFor(env), "config.toml"), parse: parseCodexConfigToml },
    ];
    const opencode: ReadonlyArray<Source> = [
      ...project([
        { file: path.join(cwd ?? "", "opencode.json"), parse: parseOpenCodeConfig },
        { file: path.join(cwd ?? "", "opencode.jsonc"), parse: parseOpenCodeConfig },
      ]),
      { file: path.join(opencodeHome, "opencode.json"), parse: parseOpenCodeConfig },
      { file: path.join(opencodeHome, "opencode.jsonc"), parse: parseOpenCodeConfig },
    ];
    const kimi: ReadonlyArray<Source> = [
      { file: path.join(home, ".kimi-code", "mcp.json"), parse: parseMcpJsonFile },
      { file: path.join(home, ".kimi", "mcp.json"), parse: parseMcpJsonFile },
    ];
    const antigravity: ReadonlyArray<Source> = [
      {
        file: path.join(home, ".gemini", "antigravity", "mcp_config.json"),
        parse: parseMcpJsonFile,
      },
    ];
    const pi: ReadonlyArray<Source> = [
      { file: path.join(home, ".pi", "agent", "mcp.json"), parse: parseMcpJsonFile },
    ];
    // Each harness loads only its own config files, so it lists only its own servers.
    const byDriver: Record<string, ReadonlyArray<Source>> = {
      claudeAgent: claude,
      codex,
      opencode,
      kimi,
      antigravity,
      pi,
    };
    const sources: ReadonlyArray<Source> = (driver === null ? undefined : byDriver[driver]) ??
      // Project files first; the first source to name a server wins when merged.
      [...claude, ...codex, ...opencode, ...kimi];
    const lists: ConfiguredMcpServer[][] = [];
    for (const source of sources) {
      const text = yield* readText(source.file);
      if (text !== undefined) lists.push(source.parse(text, options));
    }
    return mergeConfiguredMcpServers(lists);
  });

  const claudeTranscriptLines = Effect.fn("ComposerTools.claudeTranscriptLines")(function* (
    nativeId: string,
    env: NodeJS.ProcessEnv,
  ) {
    if (!SAFE_ID.test(nativeId)) return undefined;
    const claudeHome = yield* resolveClaudeHomePath({ homePath: "" }, env);
    const projectsDir = path.join(claudeHome, "projects");
    const projects = yield* fileSystem
      .readDirectory(projectsDir)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    for (const project of projects) {
      const text = yield* readText(path.join(projectsDir, project, `${nativeId}.jsonl`));
      if (text !== undefined) return text.split("\n");
    }
    return undefined;
  });

  // Rollouts sit in sessions/YYYY/MM/DD. The newest name match is the one the thread writes now.
  const codexRolloutLines = Effect.fn("ComposerTools.codexRolloutLines")(function* (
    threadId: string,
    env: NodeJS.ProcessEnv,
  ) {
    if (!SAFE_ID.test(threadId)) return undefined;
    const matcher = codexRolloutName(threadId);
    const matches: Array<{ readonly file: string; readonly mtime: number }> = [];
    // Depth 0 lists YYYY, 1 MM, 2 DD, 3 the rollout files. Reading a file as a directory fails
    // quietly, so only the file level needs a stat.
    const walk: (dir: string, depth: number) => Effect.Effect<void> = Effect.fn(
      "ComposerTools.walkCodexRollouts",
    )(function* (dir: string, depth: number) {
      const entries = yield* fileSystem
        .readDirectory(dir)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
      for (const entry of entries) {
        const full = path.join(dir, entry);
        if (depth < 3) {
          yield* walk(full, depth + 1);
        } else if (matcher.test(entry)) {
          const info = yield* fileSystem.stat(full).pipe(Effect.option);
          const mtime = Option.isSome(info) ? Option.getOrUndefined(info.value.mtime) : undefined;
          matches.push({ file: full, mtime: mtime?.getTime() ?? 0 });
        }
      }
    });
    yield* walk(path.join(codexHomeFor(env), "sessions"), 0);
    const newest = matches.toSorted((left, right) => right.mtime - left.mtime)[0];
    if (newest === undefined) return undefined;
    const text = yield* readText(newest.file);
    return text?.split("\n");
  });

  /** The session id the thread's harness writes under, and the checkout it runs in. */
  const threadContext = Effect.fn("ComposerTools.threadContext")(function* (
    threadId: ThreadId | null,
    driver: ProviderDriverKind | null,
  ) {
    const none = { nativeId: null, cwd: null };
    if (threadId === null) return none;
    const records = yield* threads
      .getThreadRecords(threadId, ["providerThreads"])
      .pipe(Effect.option);
    if (Option.isNone(records)) return none;
    const { thread, providerThreads } = records.value;
    const providerThread = providerThreads.find(
      (candidate) => candidate.driver === driver && candidate.nativeThreadRef !== null,
    );
    const project =
      thread.worktreePath === null
        ? yield* projects.get(thread.projectId).pipe(Effect.orElseSucceed(() => Option.none()))
        : Option.none();
    return {
      nativeId: providerThread?.nativeThreadRef?.nativeId ?? null,
      cwd: thread.worktreePath ?? Option.getOrUndefined(project)?.workspaceRoot ?? null,
    };
  });

  // Codex has no call that lists its tools, but its session files record them.
  const reportCodexBuiltins = Effect.gen(function* () {
    let budget = 20;
    const visit: (dir: string, depth: number) => Effect.Effect<ReadonlyArray<Entry>> = Effect.fn(
      "ComposerTools.newestCodexTools",
    )(function* (dir: string, depth: number) {
      const entries = yield* fileSystem
        .readDirectory(dir)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
      for (const entry of entries.toSorted().toReversed()) {
        if (budget <= 0) break;
        const full = path.join(dir, entry);
        if (depth === 3) budget -= 1;
        const found =
          depth < 3
            ? yield* visit(full, depth + 1)
            : codexAdditionalTools((yield* readText(full))?.split("\n") ?? []);
        if (found.length > 0) return found;
      }
      return [];
    });
    const found = yield* visit(path.join(codexHomeFor(process.env), "sessions"), 0);
    if (found.length === 0 || config === undefined) return;
    yield* ToolChoices.reportBuiltins(
      CODEX_DRIVER_KIND,
      found.map((tool) => tool.name),
    ).pipe(
      Effect.provideService(ServerConfig.ServerConfig, config),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
    );
  });
  yield* Effect.forkIn(reportCodexBuiltins, scope);

  const planList = Effect.fn("ComposerTools.list")(function* (input: ComposerToolsListInput) {
    const env = process.env;
    const context = yield* threadContext(input.threadId, input.driver);
    const nativeId = context.nativeId;

    // What the session itself reports, so it needs a session id, not a probe.
    const sessionEntries =
      nativeId === null
        ? undefined
        : input.driver === CLAUDE_PROVIDER
          ? claudeTranscriptLines(nativeId, env).pipe(
              Effect.map((lines) => (lines === undefined ? [] : claudeDeferredEntries(lines))),
            )
          : input.driver === CODEX_DRIVER_KIND
            ? codexRolloutLines(nativeId, env).pipe(
                Effect.map((lines) => (lines === undefined ? [] : codexAdditionalTools(lines))),
              )
            : undefined;
    let providerGroup: Group | undefined;
    const mcpToolsFromSession: Array<{ readonly server: string; readonly tool: string }> = [];
    if (sessionEntries !== undefined) {
      const tools: Entry[] = [];
      for (const entry of yield* sessions.get(
        `${input.driver}:${nativeId}`,
        sessionEntries.pipe(Effect.provideContext(services)),
      )) {
        const mcp = input.driver === CLAUDE_PROVIDER ? splitClaudeMcpToolName(entry.name) : null;
        if (mcp === null) tools.push(entry);
        else mcpToolsFromSession.push(mcp);
      }
      if (tools.length > 0) {
        providerGroup = {
          source: input.driver === CLAUDE_PROVIDER ? "Claude" : "Codex",
          kind: "provider",
          status: "ready",
          tools: sortEntries(tools),
        };
      }
    }

    const configured = yield* readConfiguredServers(input.cwd ?? context.cwd, env, input.driver);
    const mcpGroups = new Map<string, Group>();
    const groupFor = (server: string): Group => {
      const existing = mcpGroups.get(server);
      if (existing !== undefined) return existing;
      const created: Group = { source: server, kind: "mcp", status: "ready", tools: [] };
      mcpGroups.set(server, created);
      return created;
    };
    // Configured servers start as "checking" and are probed; tools the session already loaded
    // stay visible under their server whatever the probe says.
    for (const server of configured) {
      mcpGroups.set(server.name, {
        source: server.name,
        kind: "mcp",
        status: "checking",
        tools: [],
      });
    }
    // T3's own server is listed once, as the T3 group, marked with what the session deferred.
    const deferredT3Tools = new Set<string>();
    for (const item of mcpToolsFromSession) {
      if (
        [...T3_SERVER_NAMES].some((name) => claudeServerKey(name) === claudeServerKey(item.server))
      ) {
        deferredT3Tools.add(item.tool);
        continue;
      }
      const key = [...mcpGroups.keys()].find(
        (name) => claudeServerKey(name) === claudeServerKey(item.server),
      );
      // A transcript remembers servers that have since been removed. Only account connectors and
      // plugins have no config file entry to check against.
      if (key === undefined && !/^(claude_ai_|plugin_)/.test(item.server)) continue;
      const group = groupFor(key ?? item.server);
      mcpGroups.set(group.source, {
        ...group,
        tools: sortEntries([
          ...group.tools,
          { name: item.tool, description: null, deferred: true },
        ]),
      });
    }

    const initial: Group[] = [
      {
        source: "T3",
        kind: "t3",
        status: "ready",
        tools: sortEntries(
          deferredT3Tools.size === 0
            ? t3Tools
            : t3Tools.map((tool) =>
                deferredT3Tools.has(tool.name) ? { ...tool, deferred: true } : tool,
              ),
        ),
      },
      ...(providerGroup === undefined ? [] : [providerGroup]),
      ...mcpGroups.values(),
    ];
    const known = configured.reduce<ReadonlyArray<Group>>((groups, server) => {
      const hit = probes.values.get(probeKey(server));
      return hit === undefined ? groups : applyProbe(groups, server, hit.value);
    }, initial);
    return { initial, known, configured };
  });

  const list = Effect.fnUntraced(function* (input: ComposerToolsListInput) {
    const { initial, known, configured } = yield* planList(input);
    // Fresh results go onto the unprobed groups, so a tool a server dropped disappears.
    const fresh = yield* Ref.make(new Map<ConfiguredMcpServer, McpProbeResult>());
    const updates = Stream.fromIterable(configured).pipe(
      Stream.mapEffect(
        (server) =>
          probes.refresh(probeKey(server), probe(server)).pipe(
            Effect.flatMap(Fiber.join),
            Effect.flatMap((result) =>
              Ref.updateAndGet(fresh, (results) => new Map(results).set(server, result)),
            ),
          ),
        { concurrency: "unbounded" },
      ),
      Stream.map((results) =>
        configured.reduce<ReadonlyArray<Group>>((groups, server) => {
          const result = results.get(server) ?? probes.values.get(probeKey(server))?.value;
          return result === undefined ? groups : applyProbe(groups, server, result);
        }, initial),
      ),
    );
    return Stream.make(known).pipe(
      Stream.concat(updates),
      Stream.map((groups): Snapshot => ({ groups: sortGroups(groups) })),
    );
  });

  const mcpTools = Effect.fn("ComposerTools.mcpTools")(function* (
    input: ComposerToolsListInput,
    options: { readonly wait: boolean },
  ) {
    const { initial, configured } = yield* planList(input);
    const results = yield* Effect.forEach(
      configured,
      (server) => {
        const key = probeKey(server);
        const result =
          options.wait || probes.values.has(key)
            ? probes.get(key, probe(server)).pipe(Effect.timeoutOption(PROBE_WAIT))
            : probes.refresh(key, probe(server)).pipe(Effect.as(Option.none<McpProbeResult>()));
        return Effect.map(result, (value) => ({ server, result: value }));
      },
      { concurrency: "unbounded" },
    );
    return {
      groups: results
        .reduce<ReadonlyArray<Group>>(
          (groups, { server, result }) =>
            Option.isNone(result) ? groups : applyProbe(groups, server, result.value),
          initial,
        )
        .filter((group) => group.kind === "mcp"),
      checking: results.flatMap(({ server, result }) =>
        Option.isNone(result) ? [server.name] : [],
      ),
    };
  }, Effect.provideContext(services));

  let antigravityListing: Fiber.Fiber<void> | undefined;
  const listAntigravityBuiltins = Effect.gen(function* () {
    if (config === undefined) return false;
    antigravityListing ??= yield* probeAntigravityBuiltins("agy", process.env).pipe(
      Effect.flatMap((names) =>
        names.length === 0
          ? Effect.void
          : ToolChoices.reportBuiltins(ToolChoices.ANTIGRAVITY_DRIVER, names),
      ),
      Effect.scoped,
      Effect.provideService(ServerConfig.ServerConfig, config),
      Effect.provideContext(services),
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not list Antigravity's tools", { cause }),
      ),
      Effect.forkIn(scope),
    );
    return antigravityListing.pollUnsafe() === undefined;
  });

  return ComposerTools.of({
    listAntigravityBuiltins,
    list: (input) => Stream.unwrap(list(input).pipe(Effect.provideContext(services))),
    mcpTools,
    t3Tools,
  });
});

export const layer = Layer.effect(ComposerTools, make);
