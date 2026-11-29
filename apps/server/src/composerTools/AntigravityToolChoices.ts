import { PiToolChoices } from "@t3tools/contracts";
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

export const deferredByDefault = (tool: string) =>
  !DIRECT_TOOLS.has(tool) &&
  !KEPT.has(tool) &&
  (DEFERRED_NAMES.has(tool) || DEFERRED_PREFIXES.some((prefix) => tool.startsWith(prefix)));

/** The picker's key for a T3 tool, the same one Pi's picker uses. */
export const choiceKey = (tool: string) => `${T3_PREFIX}${tool}`;

export const isDeferred = (choices: PiToolChoices, tool: string) => {
  if (DIRECT_TOOLS.has(tool)) return false;
  const choice = choices[choiceKey(tool)];
  return choice === undefined ? deferredByDefault(tool) : choice === "deferred";
};

const antigravityToolsFiles = (cacheDir: string, threadId: string) => {
  const files = piToolsFiles(cacheDir, threadId);
  return { ...files, defaultChoices: `${files.dir}/antigravity.default.choices.json` };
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

/** The thread's saved choices, else the ones last saved for Antigravity threads. */
export const choicesFor = Effect.fn("AntigravityToolChoices.choicesFor")(function* (
  threadId: string,
) {
  const now = yield* Clock.currentTimeMillis;
  const cached = cache.get(threadId);
  if (cached !== undefined && now - cached.at < CACHE_MS) return cached.choices;
  // Optional so MCP servers built without the app's config (tests) list the defaults.
  const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  if (Option.isNone(config)) return {};
  const fileSystem = yield* FileSystem.FileSystem;
  const files = antigravityToolsFiles(config.value.providerStatusCacheDir, threadId);
  const choices =
    (yield* readChoices(fileSystem, files.choices)) ??
    (yield* readChoices(fileSystem, files.defaultChoices)) ??
    {};
  cache.delete(threadId);
  cache.set(threadId, { at: now, choices });
  for (const oldest of cache.keys()) {
    if (cache.size <= 256) break;
    cache.delete(oldest);
  }
  return choices;
});

export const saveChoices = Effect.fn("AntigravityToolChoices.saveChoices")(function* (
  threadId: string,
  choices: PiToolChoices,
) {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const files = antigravityToolsFiles(config.providerStatusCacheDir, threadId);
  const text = yield* encodeChoices(choices).pipe(Effect.orDie);
  cache.clear();
  yield* Effect.gen(function* () {
    yield* fileSystem.makeDirectory(files.dir, { recursive: true });
    for (const file of [files.choices, files.defaultChoices]) {
      const staging = `${file}.${process.pid}.tmp`;
      yield* fileSystem.writeFileString(staging, text);
      yield* fileSystem.rename(staging, file);
    }
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("Could not save Antigravity tool choices", { cause }),
    ),
  );
});
