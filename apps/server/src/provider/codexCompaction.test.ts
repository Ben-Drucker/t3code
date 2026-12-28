import { describe, expect, it } from "vite-plus/test";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { resolveCodexContextConfig } from "./codexCompaction.ts";

const select = (options: Record<string, string>) =>
  ({
    instanceId: "codex",
    model: "gpt-6-luna",
    options: Object.entries(options).map(([id, value]) => ({ id, value })),
  }) as unknown as ModelSelection;

describe("resolveCodexContextConfig", () => {
  it.each([
    { name: "defaults", options: {}, expected: {} },
    {
      name: "a chosen point",
      options: { contextLimit: "200000" },
      expected: { model_context_window: 222_223, model_auto_compact_token_limit: 200_000 },
    },
    {
      name: "a custom point",
      options: { contextLimit: "123456" },
      expected: { model_context_window: 137_174, model_auto_compact_token_limit: 123_456 },
    },
    { name: "an old buffer alone", options: { compactBuffer: "10" }, expected: {} },
  ])("$name", ({ options, expected }) => {
    expect(resolveCodexContextConfig(select(options))).toEqual(expected);
  });
});
