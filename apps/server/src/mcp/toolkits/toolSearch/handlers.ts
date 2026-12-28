import * as Effect from "effect/Effect";

import * as AntigravityToolChoices from "../../../composerTools/AntigravityToolChoices.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolExposure from "../../McpToolExposure.ts";
import { ToolSearchToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(ToolSearchToolkit, {
  tool_search: McpToolAccess.readsAsCaller(({ query }) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext.pipe(
        Effect.flatMap((current) =>
          McpInvocationContext.requireThreadScope(current, "tool_search"),
        ),
      );
      const exposure = yield* McpToolExposure.McpToolExposure;
      const found = yield* exposure.search(scope.thread.providerSessionId, query, {
        mode: scope.toolExposure,
      });
      const driver = scope.chosenToolDriver;
      if (driver === undefined) return found;
      // Tools the thread's picker turned off stay out of reach.
      const choices = yield* AntigravityToolChoices.choicesFor(scope.thread.threadId, driver).pipe(
        Effect.orElseSucceed(() => ({})),
      );
      return {
        ...found,
        tools: found.tools.filter(
          (tool) => AntigravityToolChoices.t3ToolState(choices, tool.name, driver) !== "off",
        ),
      };
    }),
  ),
});
