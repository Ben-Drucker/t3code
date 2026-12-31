import { PiToolChoices, type PiToolChoice } from "@t3tools/contracts/composerTools";
import { piToolsFiles } from "@t3tools/provider-pi/server";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import { DIRECT_TOOLS } from "../mcp/McpToolExposure.ts";

export const ANTIGRAVITY_DRIVER = "antigravity";
const T3_PREFIX = "mcp__t3-code__";

/** The `t3-tool-exposure` header value for a harness whose T3 tools follow its picker. */
export const chosenExposureHeader = (driver: string) =>
  driver === ANTIGRAVITY_DRIVER ? "chosen" : `chosen:${driver}`;

/** The harness a `chosen` header names; plain `chosen` is Antigravity's. */
export const driverFromExposureHeader = (header: string | undefined): string | undefined =>
  header === "chosen"
    ? ANTIGRAVITY_DRIVER
    : header?.startsWith("chosen:") === true
      ? header.slice("chosen:".length)
      : undefined;

/**
 * Antigravity drops the largest MCP tools once a session's customization budget runs out, so by
 * default these wait for tool_search and the tools agents reach for first always fit.
 */
const DEFERRED_PREFIXES = [
  "preview_",
  "device_",
  "pull_request_",
  "ci_",
  "t3_environment_",
  "t3_theme_",
  "t3_attachment_",
  "t3_worktree_",
  "t3_preview_",
];
const DEFERRED_NAMES = new Set([
  "list_issues",
  "read_issue",
  "create_issue",
  "comment_on_issue",
  "set_issue_state",
  "link_issue",
  "unlink_issue",
  "list_thread_issues",
  "link_pull_request",
  "link_pull_requests",
  "unlink_pull_request",
  "unlink_pull_requests",
  "list_thread_pull_requests",
  "watch_pull_request",
  "unwatch_pull_request",
  "write_pull_request_guides",
  "read_pull_request_guide",
  "t3_project_clone",
  "t3_project_delete",
  "t3_project_update",
  "html_preview",
]);
const KEPT = new Set(["preview_open"]);

const deferredByDefault = (tool: string) =>
  !DIRECT_TOOLS.has(tool) &&
  !KEPT.has(tool) &&
  (DEFERRED_NAMES.has(tool) || DEFERRED_PREFIXES.some((prefix) => tool.startsWith(prefix)));

/** The picker's key for a T3 tool, the same one Pi's picker uses. */
export const choiceKey = (tool: string) => `${T3_PREFIX}${tool}`;

/** Only Antigravity defers T3 tools the thread has not chosen for. */
export const defaultT3ToolState = (driver: string, tool: string): PiToolChoice =>
  driver === ANTIGRAVITY_DRIVER && deferredByDefault(tool) ? "deferred" : "direct";

export const t3ToolState = (choices: PiToolChoices, tool: string, driver: string): PiToolChoice => {
  const choice = choices[choiceKey(tool)];
  if (choice === "off") return "off";
  if (DIRECT_TOOLS.has(tool)) return "direct";
  return choice ?? defaultT3ToolState(driver, tool);
};

const SAFE_DRIVER = /^[A-Za-z0-9_-]+$/;
const ALL_DRIVERS = ["pi", ANTIGRAVITY_DRIVER, "claudeAgent", "codex", "opencode", "cursor"];

/**
 * Each harness keeps its own choices per thread, so a mid-thread harness switch does not hand
 * one harness's built-in tool names to another. Pi's extension reads `<thread>.choices.json`.
 */
export const toolsFiles = (cacheDir: string, threadId: string, driver: string) => {
  const files = piToolsFiles(cacheDir, threadId);
  if (driver === "pi") return { ...files, legacyChoices: undefined };
  const safe = SAFE_DRIVER.test(driver) ? driver : "other";
  return {
    ...files,
    // Before choices were per harness, every harness shared the Pi file.
    legacyChoices: files.choices,
    choices: files.choices.replace(/\.choices\.json$/, `.${safe}.choices.json`),
    defaultChoices: `${files.dir}/${safe}.default.choices.json`,
  };
};

const isT3Key = (key: string) => key.startsWith(T3_PREFIX);

/**
 * The choices a thread starts with for a harness: none, so the harness defaults apply, plus the
 * thread's own T3 tool choices from whichever harness it used before. Other threads' edits never
 * carry over; saved toolsets are how a set is reused.
 */
const seedChoices = (input: {
  readonly legacy: PiToolChoices | undefined;
  readonly otherHarnesses: ReadonlyArray<PiToolChoices>;
}): PiToolChoices => {
  const t3FromOthers = Object.fromEntries(
    input.otherHarnesses.flatMap((choices) =>
      Object.entries(choices).filter(([key]) => isT3Key(key)),
    ),
  );
  return { ...t3FromOthers, ...input.legacy };
};

const ChoicesFile = Schema.fromJsonString(PiToolChoices);
const decodeChoices = Schema.decodeUnknownEffect(ChoicesFile);
const encodeChoices = Schema.encodeEffect(ChoicesFile);

const readChoices = (fileSystem: FileSystem.FileSystem, file: string) =>
  fileSystem.readFileString(file).pipe(
    Effect.flatMap(decodeChoices),
    Effect.orElseSucceed((): PiToolChoices | undefined => undefined),
  );

// tools/list runs the visibility check once per tool, so a list reads the files at most once.
const CACHE_MS = 2_000;
const cache = new Map<string, { readonly at: number; readonly choices: PiToolChoices }>();

/** The thread's saved choices for this harness, frozen on first use. */
export const choicesFor = Effect.fn("ToolChoices.choicesFor")(function* (
  threadId: string,
  driver: string = ANTIGRAVITY_DRIVER,
) {
  const key = `${driver}\u0000${threadId}`;
  const now = yield* Clock.currentTimeMillis;
  const cached = cache.get(key);
  if (cached !== undefined && now - cached.at < CACHE_MS) return cached.choices;
  // Optional so MCP servers built without the app's config (tests) list the defaults.
  const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const fileSystemOption = yield* Effect.serviceOption(FileSystem.FileSystem);
  if (Option.isNone(config) || Option.isNone(fileSystemOption)) return {};
  const fileSystem = fileSystemOption.value;
  const cacheDir = config.value.providerStatusCacheDir;
  const files = toolsFiles(cacheDir, threadId, driver);
  let choices = yield* readChoices(fileSystem, files.choices);
  if (choices === undefined) {
    // Frozen on first use, so later edits in other threads do not change this one.
    const otherHarnesses: PiToolChoices[] = [];
    // Pi's file doubles as the legacy shared file, which a non-Pi harness takes whole.
    for (const other of ALL_DRIVERS) {
      if (other === driver || (driver !== "pi" && other === "pi")) continue;
      const found = yield* readChoices(fileSystem, toolsFiles(cacheDir, threadId, other).choices);
      if (found !== undefined) otherHarnesses.push(found);
    }
    choices = seedChoices({
      legacy:
        files.legacyChoices === undefined
          ? undefined
          : yield* readChoices(fileSystem, files.legacyChoices),
      otherHarnesses,
    });
    yield* writeChoicesFiles(fileSystem, files.dir, [files.choices], choices);
  }
  cache.delete(key);
  cache.set(key, { at: now, choices });
  for (const oldest of cache.keys()) {
    if (cache.size <= 256) break;
    cache.delete(oldest);
  }
  return choices;
});

/** Saved for this thread and harness only. */
export const saveChoices = Effect.fn("ToolChoices.saveChoices")(function* (
  threadId: string,
  choices: PiToolChoices,
  driver: string = ANTIGRAVITY_DRIVER,
) {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const files = toolsFiles(config.providerStatusCacheDir, threadId, driver);
  cache.clear();
  yield* writeChoicesFiles(fileSystem, files.dir, [files.choices], choices);
  yield* fileSystem.remove(startingMarker(files.choices)).pipe(Effect.ignore);
});

// Present while a thread's choices are the starting toolset and nobody has changed them.
const startingMarker = (choicesFile: string) => `${choicesFile}.starting`;

/**
 * Sets a new thread's choices before its first turn, keeping any the user already picked.
 * Without the app's config (tests) it does nothing.
 */
export const startWithChoices = Effect.fn("ToolChoices.startWithChoices")(function* (
  threadId: string,
  choices: PiToolChoices,
  driver: string,
) {
  const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const fileSystem = yield* Effect.serviceOption(FileSystem.FileSystem);
  if (Option.isNone(config) || Option.isNone(fileSystem)) return;
  const files = toolsFiles(config.value.providerStatusCacheDir, threadId, driver);
  const marker = startingMarker(files.choices);
  const exists = (file: string) =>
    fileSystem.value.exists(file).pipe(Effect.orElseSucceed(() => false));
  if ((yield* exists(files.choices)) && !(yield* exists(marker))) return;
  cache.clear();
  yield* writeChoicesFiles(fileSystem.value, files.dir, [files.choices, marker], choices);
});

// Unique per write in this process, so two saves of one file never share a staging name.
let stagingWrites = 0;

const writeChoicesFiles = Effect.fn("ToolChoices.writeChoicesFiles")(function* (
  fileSystem: FileSystem.FileSystem,
  dir: string,
  targets: ReadonlyArray<string>,
  choices: PiToolChoices,
) {
  const text = yield* encodeChoices(choices).pipe(Effect.orDie);
  yield* Effect.gen(function* () {
    yield* fileSystem.makeDirectory(dir, { recursive: true });
    for (const file of targets) {
      stagingWrites += 1;
      const staging = `${file}.${process.pid}.${stagingWrites}.tmp`;
      yield* fileSystem.writeFileString(staging, text);
      yield* fileSystem.rename(staging, file);
    }
  }).pipe(Effect.catch((cause) => Effect.logWarning("Could not save tool choices", { cause })));
});

const BuiltinsFile = Schema.fromJsonString(Schema.Array(Schema.String));
const decodeBuiltins = Schema.decodeUnknownEffect(BuiltinsFile);
const encodeBuiltins = Schema.encodeEffect(BuiltinsFile);

const builtinsFile = (cacheDir: string, driver: string) => {
  const { dir } = piToolsFiles(cacheDir, "builtins");
  return { dir, file: `${dir}/${SAFE_DRIVER.test(driver) ? driver : "other"}.builtins.json` };
};

/** Every built-in tool a harness has said it loaded; empty before its first session. */
export const reportedBuiltins = Effect.fn("ToolChoices.reportedBuiltins")(function* (
  driver: string,
) {
  const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const fileSystem = yield* Effect.serviceOption(FileSystem.FileSystem);
  if (Option.isNone(config) || Option.isNone(fileSystem)) return [];
  const { file } = builtinsFile(config.value.providerStatusCacheDir, driver);
  return yield* fileSystem.value.readFileString(file).pipe(
    Effect.flatMap(decodeBuiltins),
    Effect.orElseSucceed((): ReadonlyArray<string> => []),
  );
});

/** Adds to the list and never removes: a tool the user turned off is missing from later reports. */
export const reportBuiltins = Effect.fn("ToolChoices.reportBuiltins")(function* (
  driver: string,
  names: ReadonlyArray<string>,
) {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const known = yield* reportedBuiltins(driver);
  const next = [...new Set([...known, ...names])].toSorted();
  if (next.length === known.length) return;
  const { dir, file } = builtinsFile(config.providerStatusCacheDir, driver);
  const staging = `${file}.${process.pid}.tmp`;
  yield* encodeBuiltins(next).pipe(
    Effect.flatMap((text) =>
      fileSystem
        .makeDirectory(dir, { recursive: true })
        .pipe(
          Effect.andThen(fileSystem.writeFileString(staging, text)),
          Effect.andThen(fileSystem.rename(staging, file)),
        ),
    ),
    Effect.ignore,
  );
});
