import { expect, it } from "@effect/vitest";
import type { ServerProvider } from "@t3tools/contracts/server";
import { contextLimitDescriptor } from "@t3tools/shared/contextWindow";
import * as Effect from "effect/Effect";

import { validateModelOptions } from "./OrchestratorMcpService.ts";

const provider = (max: number, jumpAbove?: number) =>
  ({
    instanceId: "claudeAgent",
    models: [
      {
        slug: "m",
        capabilities: {
          optionDescriptors: [
            contextLimitDescriptor({ max, ...(jumpAbove === undefined ? {} : { jumpAbove }) }),
          ],
        },
      },
    ],
  }) as unknown as ServerProvider;

const validate = (max: number, value: string, jumpAbove?: number) =>
  validateModelOptions(provider(max, jumpAbove), "m", [{ id: "contextLimit", value }]);

it.effect("accepts a precise token count between the slider's snap points", () =>
  Effect.gen(function* () {
    expect(yield* validate(1_000_000, "666666")).toEqual([{ id: "contextLimit", value: "666666" }]);
  }),
);

it.effect("rejects a token count outside the range and names the range", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(validate(1_000_000, "2000000"));
    expect(error.message).toContain("whole number of tokens from 10000 to 1000000");
  }),
);

it.effect("moves a token count inside Antigravity's gap to the nearer edge", () =>
  Effect.gen(function* () {
    expect(yield* validate(512_000, "500000", 464_000)).toEqual([
      { id: "contextLimit", value: "512000" },
    ]);
  }),
);
