import { PiToolChoices, type PiToolChoice } from "@t3tools/contracts";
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

const toolsFiles = (cacheDir: string, threadId: string, driver: string) => {
  const files = piToolsFiles(cacheDir, threadId);
  // Pi's extension reads default.choices.json itself; the other harnesses keep their own.
  return driver === "pi"
    ? files
    : { ...files, defaultChoices: `${files.dir}/${driver}.default.choices.json` };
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

/** The thread's saved choices, else the ones last saved for this harness's threads. */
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
  const files = toolsFiles(config.value.providerStatusCacheDir, threadId, driver);
  const choices =
    (yield* readChoices(fileSystem, files.choices)) ??
    (yield* readChoices(fileSystem, files.defaultChoices)) ??
    {};
  cache.delete(key);
  cache.set(key, { at: now, choices });
  for (const oldest of cache.keys()) {
    if (cache.size <= 256) break;
    cache.delete(oldest);
  }
  return choices;
});

/** Saved for the thread and as the default for this harness's threads without their own. */
export const saveChoices = Effect.fn("ToolChoices.saveChoices")(function* (
  threadId: string,
  choices: PiToolChoices,
  driver: string = ANTIGRAVITY_DRIVER,
) {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const files = toolsFiles(config.providerStatusCacheDir, threadId, driver);
  const text = yield* encodeChoices(choices).pipe(Effect.orDie);
  cache.clear();
  yield* Effect.gen(function* () {
    yield* fileSystem.makeDirectory(files.dir, { recursive: true });
    for (const file of [files.choices, files.defaultChoices]) {
      const staging = `${file}.${process.pid}.tmp`;
      yield* fileSystem.writeFileString(staging, text);
      yield* fileSystem.rename(staging, file);
    }
  }).pipe(Effect.catch((cause) => Effect.logWarning("Could not save tool choices", { cause })));
});
