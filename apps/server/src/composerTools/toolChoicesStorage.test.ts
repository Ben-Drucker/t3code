import * as NodeFs from "node:fs";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import { choiceKey, choicesFor, saveChoices, toolsFiles } from "./AntigravityToolChoices.ts";

const preview = choiceKey("preview_act");
const terminal = choiceKey("t3_terminal_run");

const withState = <A, E>(
  body: (cacheDir: string) => Effect.Effect<A, E, ServerConfig.ServerConfig | NodeServices.NodeServices>,
) => {
  const base = NodeFs.mkdtempSync(NodePath.join(NodeOs.tmpdir(), "t3-tool-choices-"));
  return Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    return yield* body(config.providerStatusCacheDir);
  }).pipe(
    Effect.provide(
      ServerConfig.layerTest(base, base).pipe(Layer.provideMerge(NodeServices.layer)),
    ),
    Effect.ensuring(Effect.sync(() => NodeFs.rmSync(base, { recursive: true, force: true }))),
  );
};

it.effect("an edit in one thread leaves threads that already started unchanged", () =>
  withState(() =>
    Effect.gen(function* () {
      yield* saveChoices("a", { [preview]: "direct" }, "claudeAgent");
      // Thread b starts with the harness's last choices and keeps them.
      expect(yield* choicesFor("b", "claudeAgent")).toEqual({ [preview]: "direct" });
      yield* saveChoices("a", { [preview]: "off" }, "claudeAgent");
      expect(yield* choicesFor("b", "claudeAgent")).toEqual({ [preview]: "direct" });
      expect(yield* choicesFor("a", "claudeAgent")).toEqual({ [preview]: "off" });
      // A thread that starts afterwards takes the newest choices.
      expect(yield* choicesFor("c", "claudeAgent")).toEqual({ [preview]: "off" });
    }),
  ),
);

it.effect("each harness has its own defaults", () =>
  withState(() =>
    Effect.gen(function* () {
      yield* saveChoices("a", { [preview]: "off", Bash: "off" }, "claudeAgent");
      expect(yield* choicesFor("x", "codex")).toEqual({});
      expect(yield* choicesFor("y", "antigravity")).toEqual({});
      expect(yield* choicesFor("z", "pi")).toEqual({});
    }),
  ),
);

it.effect("a mid-thread harness switch keeps the thread's T3 tool choices only", () =>
  withState(() =>
    Effect.gen(function* () {
      yield* saveChoices("t", { [preview]: "off", Bash: "off" }, "claudeAgent");
      const codex = yield* choicesFor("t", "codex");
      expect(codex).toEqual({ [preview]: "off" });
      // Changing tools under Codex does not rewrite the Claude choices.
      yield* saveChoices("t", { [preview]: "direct", shell: "direct" }, "codex");
      expect(yield* choicesFor("t", "claudeAgent")).toEqual({ [preview]: "off", Bash: "off" });
      expect(yield* choicesFor("t", "codex")).toEqual({ [preview]: "direct", shell: "direct" });
    }),
  ),
);

it.effect("Pi keeps its own file and does not take another harness's built-ins", () =>
  withState((cacheDir) =>
    Effect.gen(function* () {
      yield* saveChoices("t", { [terminal]: "off", Bash: "off" }, "claudeAgent");
      expect(yield* choicesFor("t", "pi")).toEqual({ [terminal]: "off" });
      yield* saveChoices("t", { read: "off" }, "pi");
      const pi = toolsFiles(cacheDir, "t", "pi").choices;
      expect(JSON.parse(NodeFs.readFileSync(pi, "utf8"))).toEqual({ read: "off" });
      expect(yield* choicesFor("t", "claudeAgent")).toEqual({ [terminal]: "off", Bash: "off" });
    }),
  ),
);

it.effect("a thread saved before choices were per harness keeps them", () =>
  withState((cacheDir) =>
    Effect.gen(function* () {
      const legacy = toolsFiles(cacheDir, "old", "pi").choices;
      NodeFs.mkdirSync(NodePath.dirname(legacy), { recursive: true });
      NodeFs.writeFileSync(legacy, JSON.stringify({ [preview]: "off" }));
      expect(yield* choicesFor("old", "antigravity")).toEqual({ [preview]: "off" });
    }),
  ),
);

it.effect("refuses to write outside the choices directory for odd ids", () =>
  withState((cacheDir) =>
    Effect.sync(() => {
      const files = toolsFiles(cacheDir, "../../etc/x", "../evil");
      expect(NodePath.dirname(files.choices)).toBe(files.dir);
      expect(NodePath.dirname(files.defaultChoices)).toBe(files.dir);
    }),
  ),
);
