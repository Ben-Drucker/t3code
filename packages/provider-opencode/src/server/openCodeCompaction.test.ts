import { expect, it } from "vite-plus/test";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { resolveOpenCodeCompaction } from "./openCodeCompaction.ts";

const select = (options: Record<string, string>) =>
  ({
    instanceId: "opencode",
    model: "openai/gpt-6",
    options: Object.entries(options).map(([id, value]) => ({ id, value })),
  }) as unknown as ModelSelection;

it.each([
  {
    name: "defaults leave OpenCode alone",
    options: {},
    window: 400_000,
    expected: { maxTokens: 400_000, threshold: null },
  },
  {
    name: "compacts at the chosen point",
    options: { contextLimit: "200000" },
    window: 400_000,
    expected: { maxTokens: 200_000, threshold: 200_000 },
  },
  {
    name: "a point above the window is capped",
    options: { contextLimit: "750000" },
    window: 400_000,
    expected: { maxTokens: 400_000, threshold: 400_000 },
  },
  {
    name: "an old buffer alone changes nothing",
    options: { compactBuffer: "10" },
    window: undefined,
    expected: { maxTokens: null, threshold: null },
  },
])("$name", ({ options, window, expected }) => {
  expect(resolveOpenCodeCompaction(select(options), window)).toEqual(expected);
});
