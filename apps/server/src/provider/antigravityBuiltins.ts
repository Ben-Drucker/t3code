import type { PiToolChoices } from "@t3tools/contracts/composerTools";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

// agy has no call that lists its tools. Its stream-json `init` event names them before any
// turn, and a custom agent's `tools:` allowlist (honored by `agy acp --agent`) limits them.

const InitLine = Schema.fromJsonString(
  Schema.Struct({
    event: Schema.Literal("init"),
    init: Schema.Struct({ tools: Schema.Array(Schema.String) }),
  }),
);
const decodeInit = Schema.decodeUnknownOption(InitLine);

const SAFE_TOOL = /^[a-z0-9_]+$/;

export const antigravityAgentMarkdown = (name: string, tools: ReadonlyArray<string>) =>
  [
    "---",
    `name: ${name}`,
    "description: The tools picked in T3 Code.",
    "hidden: true",
    "tools:",
    ...tools.filter((tool) => SAFE_TOOL.test(tool)).map((tool) => `  - ${tool}`),
    "---",
    "You are Antigravity, a powerful agentic AI coding assistant.",
    "",
  ].join("\n");

/** Names `init` lists that agy refuses in an allowlist. */
export const unregisteredAntigravityTools = (output: string): ReadonlySet<string> =>
  new Set(
    [...output.matchAll(/tool \\?"([a-z0-9_]+)\\?" not found in registry/g)].map((m) => m[1]!),
  );

/** The allowlist for a thread's choices; undefined keeps agy's own agent. */
export const antigravityAllowedTools = (
  reported: ReadonlyArray<string>,
  choices: PiToolChoices,
): ReadonlyArray<string> | undefined => {
  const allowed = reported.filter((tool) => choices[tool] !== "off");
  return allowed.length === reported.length || allowed.length === 0 ? undefined : allowed;
};

/** Every built-in agy will take in an allowlist. Sends no model request while `init` lists one
 * it refuses, which fails the run before the first turn. */
export const probeAntigravityBuiltins = Effect.fn("antigravity.probeBuiltins")(function* (
  executablePath: string,
  env: NodeJS.ProcessEnv,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-agy-tools-" });
  const run = (args: ReadonlyArray<string>, openStdin: boolean) =>
    resolveSpawnCommand(executablePath, args, { env }).pipe(
      Effect.flatMap((resolved) =>
        spawner.spawn(
          ChildProcess.make(resolved.command, resolved.args, {
            cwd,
            env,
            extendEnv: false,
            shell: resolved.shell,
            ...(openStdin ? { stdin: "pipe" as const } : { stdin: "ignore" as const }),
          }),
        ),
      ),
    );

  const listed = yield* Effect.scoped(
    run(["-p", "", "--input-format", "stream-json", "--output-format", "stream-json"], true).pipe(
      Effect.flatMap((child) =>
        child.stdout.pipe(
          Stream.decodeText(),
          Stream.splitLines,
          Stream.map((line) => decodeInit(line)),
          Stream.filter(Option.isSome),
          Stream.runHead,
        ),
      ),
      Effect.timeoutOption("20 seconds"),
    ),
  );
  const names = Option.getOrUndefined(Option.flatten(Option.flatten(listed)))?.init.tools;
  if (names === undefined) return [];

  const agents = path.join(cwd, ".agents", "agents");
  yield* fileSystem.makeDirectory(agents, { recursive: true });
  yield* fileSystem.writeFileString(
    path.join(agents, "t3-probe.md"),
    antigravityAgentMarkdown("t3-probe", names),
  );
  const output = yield* Effect.scoped(
    run(["-p", "ok", "--agent", "t3-probe", "--output-format", "json"], false).pipe(
      Effect.flatMap((child) => child.all.pipe(Stream.decodeText(), Stream.mkString)),
      Effect.timeoutOption("20 seconds"),
    ),
  );
  if (Option.isNone(output)) return [];
  const refused = unregisteredAntigravityTools(output.value);
  return names.filter((name) => !refused.has(name));
});
