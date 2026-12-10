import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as PiTools from "./PiTools.ts";

it.effect("resolves the Default toolset for a harness from T3's tools and its built-ins", () =>
  Effect.gen(function* () {
    const choices = yield* PiTools.toolsetChoices({
      name: " default ",
      driver: "codex",
      t3ToolNames: ["delegate_task", "preview_open", "tool_search"],
    });
    assert.deepEqual(choices, {
      "mcp__t3-code__delegate_task": "direct",
      "mcp__t3-code__preview_open": "deferred",
      shell: "direct",
      apply_patch: "direct",
      update_plan: "direct",
      view_image: "direct",
      web_search: "direct",
    });
  }),
);

it.effect("leaves a saved toolset unresolved without the app's config", () =>
  Effect.gen(function* () {
    assert.isUndefined(
      yield* PiTools.toolsetChoices({ name: "Lean", driver: "codex", t3ToolNames: [] }),
    );
    assert.deepEqual(yield* PiTools.toolsetNames(), ["Default"]);
  }),
);
