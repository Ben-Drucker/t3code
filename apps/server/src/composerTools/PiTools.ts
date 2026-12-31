import {
  PiToolChoices,
  PiToolsSnapshot,
  type PiTool,
  type PiToolChoice,
  type PiToolsInput,
  type PiToolsSetChoicesInput,
  type ToolsetApplyInput,
  type ToolsetDeleteInput,
  type ToolsetSaveInput,
  type ToolsetSummary,
} from "@t3tools/contracts/composerTools";
import { piToolsFiles } from "@t3tools/provider-pi/server";
import { agentConfigToolsetName } from "@t3tools/shared/composerInlineTokens";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import type { ComposerTools } from "./ComposerTools.ts";
import { DIRECT_TOOLS, TOOL_SEARCH } from "../mcp/McpToolExposure.ts";
import * as ToolChoices from "./AntigravityToolChoices.ts";
import { CODEX_REMOVABLE_BUILTINS } from "../orchestration-v2/Adapters/CodexAdapter.ts";

const ToolsFile = Schema.fromJsonString(Schema.Struct({ tools: PiToolsSnapshot.fields.tools }));
const ToolsetsFile = Schema.fromJsonString(Schema.Record(Schema.String, PiToolChoices));
const decodeTools = Schema.decodeUnknownEffect(ToolsFile);
const decodeToolsets = Schema.decodeUnknownEffect(ToolsetsFile);
const encodeToolsets = Schema.encodeEffect(ToolsetsFile);

const CLAUDE_DRIVER = "claudeAgent";
const CODEX_DRIVER = "codex";
const T3_PREFIX = "mcp__t3-code__";
const DEFAULT_TOOLSET = "Default";
const TOOLSETS_FILE = "toolsets.json";

const CLAUDE_BUILTINS = [
  "Agent",
  "Bash",
  "Edit",
  "Glob",
  "Grep",
  "NotebookEdit",
  "Read",
  "Skill",
  "TodoWrite",
  "WebFetch",
  "WebSearch",
  "Write",
];
// Claude Code's second-model reviewer. It turns itself on, so T3 keeps it off unless chosen.
const CLAUDE_ADVISOR = "advisor";
// Turning these off would break T3's questions, plan mode or deferred tool loading.
const CLAUDE_REQUIRED = new Set(["AskUserQuestion", "EnterPlanMode", "ExitPlanMode", "ToolSearch"]);
// Questions, permission prompts and T3's own tools go through these.
const ANTIGRAVITY_REQUIRED = new Set([
  "ask_custom_permission",
  "ask_permission",
  "ask_question",
  "call_mcp_tool",
  "finish",
]);
const CODEX_FIXED_BUILTINS = ["shell", "apply_patch"];

/** The Default toolset turns these on: each harness's terminal and file tools, T3 delegation
 * and thread reading, and web fetch. */
const DEFAULT_ON = new Set(
  [
    // Pi
    "read",
    "bash",
    "edit",
    "write",
    "grep",
    "find",
    "ls",
    // Claude
    "Bash",
    "Read",
    "Edit",
    "Write",
    "Glob",
    "Grep",
    "TodoWrite",
    // TodoWrite's successors, which feed the Tasks panel.
    "TaskCreate",
    "TaskGet",
    "TaskList",
    "TaskStop",
    "TaskUpdate",
    "Skill",
    "WebFetch",
    "WebSearch",
    // Codex
    "shell",
    "apply_patch",
    "update_plan",
    "view_image",
    "web_search",
    // Antigravity. Its run_command stays off: T3 runs commands through t3_terminal_run.
    "view_file",
    "write_to_file",
    "replace_file_content",
    "multi_replace_file_content",
    "grep_search",
    "list_dir",
    "find_by_name",
    "read_url_content",
    "search_web",
    // T3
    ...[
      "t3_terminal_run",
      "t3_background_wait",
      "orchestrator_capabilities",
      "delegate_task",
      "task_status",
      "task_cancel",
      "t3_thread_read",
      "t3_thread_list",
      "t3_thread_search",
      "t3_thread_wait",
      "t3_context_read",
      "t3_search_convos",
      TOOL_SEARCH,
    ].map((name) => `${T3_PREFIX}${name}`),
  ].map((name) => name.toLowerCase()),
);

const isDefaultOn = (name: string) => {
  const lower = name.toLowerCase();
  if (DEFAULT_ON.has(lower)) return true;
  // Web fetch from any MCP server, such as a fetch server.
  return lower.startsWith("mcp__") && !lower.startsWith(T3_PREFIX) && lower.includes("fetch");
};

const clamp = (tool: PiTool, choice: PiToolChoice): PiToolChoice =>
  choice === "deferred" && !tool.deferrable
    ? "direct"
    : choice === "off" && tool.removable === false
      ? "direct"
      : choice;

const defaultToolsetChoice = (tool: PiTool): PiToolChoice =>
  clamp(tool, isDefaultOn(tool.name) ? "direct" : tool.deferrable ? "deferred" : "off");

const readText = Effect.fn("PiTools.readText")(function* (file: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.readFileString(file);
});

const readDecoded = <A, E>(file: string, decode: (text: string) => Effect.Effect<A, E>) =>
  readText(file).pipe(
    Effect.flatMap(decode),
    Effect.orElseSucceed((): A | undefined => undefined),
  );

const writeAtomic = Effect.fn("PiTools.writeAtomic")(function* (
  dir: string,
  files: ReadonlyArray<string>,
  text: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  yield* fileSystem.makeDirectory(dir, { recursive: true });
  for (const file of files) {
    const staging = `${file}.${process.pid}.tmp`;
    yield* fileSystem.writeFileString(staging, text);
    yield* fileSystem.rename(staging, file);
  }
});

const t3PickerTools = (
  t3Tools: ComposerTools["Service"]["t3Tools"],
  driver: string,
): ReadonlyArray<PiTool> =>
  t3Tools
    .filter((tool) => tool.name !== TOOL_SEARCH)
    .map((tool) => ({
      name: ToolChoices.choiceKey(tool.name),
      description: tool.description?.split("\n")[0] ?? null,
      loaded: ToolChoices.defaultT3ToolState(driver, tool.name) === "direct",
      deferrable: !DIRECT_TOOLS.has(tool.name),
    }));

/** Other MCP servers' tools as the % menu lists them, named the way Claude and Codex call them. */
const mcpPickerTools = Effect.fn("PiTools.mcpPickerTools")(function* (
  input: PiToolsInput,
  composerTools: ComposerTools["Service"],
  wait: boolean,
) {
  const { groups, checking } = yield* composerTools.mcpTools(
    { threadId: input.threadId, driver: input.driver ?? null, cwd: null },
    { wait },
  );
  const tools = groups
    .filter((group) => /^[A-Za-z0-9_-]+$/.test(group.source))
    .flatMap((group) =>
      group.tools.map((tool): PiTool => ({
        name: `mcp__${group.source}__${tool.name}`,
        description: tool.description?.split("\n")[0] ?? null,
        loaded: true,
        deferrable: false,
      })),
    );
  return { tools, checking };
});

const builtinPickerTools = (
  driver: string,
  reported: ReadonlyArray<string>,
): ReadonlyArray<PiTool> => {
  const builtin = (name: string, removable: boolean): PiTool => ({
    name,
    description: null,
    loaded: true,
    deferrable: false,
    removable,
  });
  if (driver === CLAUDE_DRIVER) {
    return [
      // CLAUDE_BUILTINS covers the time before Claude Code has reported what it loaded.
      ...[...new Set([...CLAUDE_BUILTINS, ...reported])]
        .filter((name) => !name.startsWith("mcp__") && name !== CLAUDE_ADVISOR)
        .toSorted()
        .map((name) => builtin(name, !CLAUDE_REQUIRED.has(name))),
      { ...builtin(CLAUDE_ADVISOR, true), loaded: false },
    ];
  }
  if (driver === ToolChoices.ANTIGRAVITY_DRIVER) {
    return reported.map((name) => builtin(name, !ANTIGRAVITY_REQUIRED.has(name)));
  }
  if (driver === CODEX_DRIVER) {
    return [
      ...CODEX_FIXED_BUILTINS.map((name) => builtin(name, false)),
      ...Object.keys(CODEX_REMOVABLE_BUILTINS).map((name) => builtin(name, true)),
      // The rest Codex loaded. It has no switch for them, so they are listed as always on.
      ...reported
        .filter((name) => !Object.hasOwn(CODEX_REMOVABLE_BUILTINS, name.split(".").at(-1)!))
        .map((name) => builtin(name, false)),
    ];
  }
  return [];
};

const toolsetsFile = Effect.fn("PiTools.toolsetsFile")(function* () {
  const config = yield* ServerConfig.ServerConfig;
  return { dir: config.stateDir, file: `${config.stateDir}/${TOOLSETS_FILE}` };
});

const readToolsets = Effect.fn("PiTools.readToolsets")(function* () {
  const { file } = yield* toolsetsFile();
  return (yield* readDecoded(file, decodeToolsets)) ?? {};
});

const writeToolsets = Effect.fn("PiTools.writeToolsets")(function* (
  toolsets: Readonly<Record<string, PiToolChoices>>,
) {
  const { dir, file } = yield* toolsetsFile();
  const text = yield* encodeToolsets(toolsets).pipe(Effect.orDie);
  yield* writeAtomic(dir, [file], text).pipe(
    Effect.catch((cause) => Effect.logWarning("Could not save toolsets", { cause })),
  );
});

const toolsetSummaries = Effect.fn("PiTools.toolsetSummaries")(function* () {
  const saved = yield* readToolsets();
  return [
    { name: DEFAULT_TOOLSET, builtIn: true },
    ...Object.keys(saved)
      .filter((name) => name !== DEFAULT_TOOLSET)
      .toSorted((left, right) => left.localeCompare(right))
      .map((name) => ({ name, builtIn: false })),
  ] satisfies ReadonlyArray<ToolsetSummary>;
});

/** The thread's tools and saved choices, before the toolsets are added. */
const getTools = Effect.fn("PiTools.getTools")(function* (
  input: PiToolsInput,
  composerTools: ComposerTools["Service"],
  wait: boolean,
) {
  const driver = input.driver ?? "pi";
  if (driver !== "pi") {
    const choices = yield* ToolChoices.choicesFor(input.threadId, driver);
    // Antigravity loads other MCP servers itself, so only its built-ins and T3's tools show.
    const mcp =
      driver === ToolChoices.ANTIGRAVITY_DRIVER
        ? undefined
        : yield* mcpPickerTools(input, composerTools, wait);
    const listing =
      driver === ToolChoices.ANTIGRAVITY_DRIVER && (yield* composerTools.listAntigravityBuiltins);
    const checking = [...(mcp?.checking ?? []), ...(listing ? ["Antigravity"] : [])];
    const tools = [
      ...t3PickerTools(composerTools.t3Tools, driver),
      ...builtinPickerTools(driver, yield* ToolChoices.reportedBuiltins(driver)),
      ...(mcp?.tools ?? []),
    ];
    return {
      tools,
      choices,
      started: false,
      ...(checking.length === 0 ? {} : { checking }),
    };
  }
  const config = yield* ServerConfig.ServerConfig;
  const files = piToolsFiles(config.providerStatusCacheDir, input.threadId);
  const report = yield* readDecoded(files.tools, decodeTools);
  const choices = yield* ToolChoices.choicesFor(input.threadId, "pi");
  if (report !== undefined) return { tools: report.tools, choices, started: true };
  // Before the thread's first turn: the tools another Pi thread reported, else T3's own catalog.
  const latest = yield* readDecoded(files.latestTools, decodeTools);
  if (latest !== undefined) return { tools: latest.tools, choices, started: false };
  const tools = composerTools.t3Tools.map((tool) => ({
    name: `${T3_PREFIX}${tool.name}`,
    description: tool.description?.split("\n")[0] ?? null,
    loaded: DIRECT_TOOLS.has(tool.name),
    deferrable: true,
  }));
  return { tools, choices, started: false };
});

/** What the thread's harness reported or offers, with its choices and the saved toolsets. */
export const get = Effect.fn("PiTools.get")(function* (
  input: PiToolsInput,
  composerTools: ComposerTools["Service"],
) {
  const snapshot = yield* getTools(input, composerTools, false);
  return { ...snapshot, toolsets: yield* toolsetSummaries() };
});

/** Shows a draft the toolset it will start with, so what the user changes there is what sticks. */
export const startDraft = Effect.fn("PiTools.startDraft")(function* (
  input: PiToolsInput,
  toolset: string,
  composerTools: ComposerTools["Service"],
) {
  const driver = input.driver ?? "pi";
  const choices = yield* toolsetChoices({
    name: toolset,
    driver,
    t3ToolNames: composerTools.t3Tools.map((tool) => tool.name),
  });
  if (choices === undefined || Object.keys(choices).length === 0) return;
  yield* ToolChoices.startWithChoices(input.threadId, choices, driver);
});

/** Saved for the thread and as the default for threads without their own. */
export const setChoices = Effect.fn("PiTools.setChoices")(function* (
  input: PiToolsSetChoicesInput,
) {
  yield* ToolChoices.saveChoices(input.threadId, input.choices, input.driver ?? "pi");
});

const effectiveChoice = (tool: PiTool, choices: PiToolChoices): PiToolChoice =>
  choices[tool.name] ?? (tool.loaded ? "direct" : tool.deferrable ? "deferred" : "off");

/** Saves every tool's current state under the name, keeping what the set holds for other harnesses. */
export const saveToolset = Effect.fn("PiTools.saveToolset")(function* (
  input: ToolsetSaveInput,
  composerTools: ComposerTools["Service"],
) {
  const name = input.name.trim();
  if (name === "" || name === DEFAULT_TOOLSET) return;
  const { tools, choices } = yield* getTools(input, composerTools, true);
  const toolsets = yield* readToolsets();
  const current = Object.fromEntries(
    tools.map((tool) => [tool.name, effectiveChoice(tool, choices)]),
  );
  yield* writeToolsets({ ...toolsets, [name]: { ...toolsets[name], ...current } });
});

/** Applies the set's choice to each of the thread's tools the set names, by name. */
export const applyToolset = Effect.fn("PiTools.applyToolset")(function* (
  input: ToolsetApplyInput,
  composerTools: ComposerTools["Service"],
) {
  const { tools, choices } = yield* getTools(input, composerTools, true);
  const next: Record<string, PiToolChoice> = { ...choices };
  if (input.name === DEFAULT_TOOLSET) {
    for (const tool of tools) next[tool.name] = defaultToolsetChoice(tool);
  } else {
    const set = Option.fromNullishOr((yield* readToolsets())[input.name]);
    if (Option.isNone(set)) return;
    const byName = new Map(
      Object.entries(set.value).map(([name, choice]) => [name.toLowerCase(), choice]),
    );
    for (const tool of tools) {
      const choice = byName.get(tool.name.toLowerCase());
      if (choice !== undefined) next[tool.name] = clamp(tool, choice);
    }
  }
  yield* setChoices({
    threadId: input.threadId,
    ...(input.driver === undefined ? {} : { driver: input.driver }),
    choices: next,
  });
});

/** Names as a `%` chip carries them, ignoring case. */
export const toolsetKey = (name: string) => agentConfigToolsetName(name).toLowerCase();

/**
 * A toolset's choices for a thread that has not started, matched by name ignoring case. Default
 * covers T3's tools and the harness's built-ins; a saved set is taken as saved. Undefined for
 * an unknown name, or when the app's config is missing (tests).
 */
export const toolsetChoices = Effect.fn("PiTools.toolsetChoices")(function* (input: {
  readonly name: string;
  readonly driver: string;
  readonly t3ToolNames: ReadonlyArray<string>;
}) {
  const wanted = toolsetKey(input.name);
  if (wanted === toolsetKey(DEFAULT_TOOLSET)) {
    const tools = [
      ...t3PickerTools(
        input.t3ToolNames.map((name) => ({ name, description: null })),
        input.driver,
      ),
      ...builtinPickerTools(input.driver, yield* ToolChoices.reportedBuiltins(input.driver)),
    ];
    return Object.fromEntries(
      tools.map((tool) => [tool.name, defaultToolsetChoice(tool)]),
    ) as PiToolChoices;
  }
  const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const fileSystem = yield* Effect.serviceOption(FileSystem.FileSystem);
  if (Option.isNone(config) || Option.isNone(fileSystem)) return undefined;
  const saved = yield* readToolsets().pipe(
    Effect.provideService(ServerConfig.ServerConfig, config.value),
    Effect.provideService(FileSystem.FileSystem, fileSystem.value),
  );
  return Object.entries(saved).find(([name]) => toolsetKey(name) === wanted)?.[1];
});

/** Every toolset's name, Default first, for messages that list them. */
export const toolsetNames = Effect.fn("PiTools.toolsetNames")(function* () {
  const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const fileSystem = yield* Effect.serviceOption(FileSystem.FileSystem);
  if (Option.isNone(config) || Option.isNone(fileSystem)) return [DEFAULT_TOOLSET];
  const summaries = yield* toolsetSummaries().pipe(
    Effect.provideService(ServerConfig.ServerConfig, config.value),
    Effect.provideService(FileSystem.FileSystem, fileSystem.value),
  );
  return summaries.map((summary) => summary.name);
});

export const deleteToolset = Effect.fn("PiTools.deleteToolset")(function* (
  input: ToolsetDeleteInput,
) {
  const toolsets = yield* readToolsets();
  if (!(input.name in toolsets)) return;
  const { [input.name]: _removed, ...rest } = toolsets;
  yield* writeToolsets(rest);
});
