import { describe, expect, it } from "vite-plus/test";

import { resolvePiCompaction, withPiContextControls } from "./piCompaction.ts";

const selection = (options: Record<string, string>) =>
  ({
    instanceId: "pi",
    model: "openrouter/z-ai/glm-5.3",
    options: Object.entries(options).map(([id, value]) => ({ id, value })),
  }) as never;

describe("resolvePiCompaction", () => {
  it("leaves Pi's own threshold when nothing is chosen", () => {
    expect(resolvePiCompaction(selection({}), 200_000)).toEqual({
      maxTokens: 200_000,
      threshold: null,
    });
  });

  it("compacts at the chosen point, capped by the model's window", () => {
    expect(resolvePiCompaction(selection({ contextLimit: "123456" }), 200_000)).toEqual({
      maxTokens: 123_456,
      threshold: 123_456,
    });
    expect(resolvePiCompaction(selection({ contextLimit: "500000" }), 200_000)).toEqual({
      maxTokens: 200_000,
      threshold: 200_000,
    });
  });

  it("ignores an old buffer choice", () => {
    expect(resolvePiCompaction(selection({ compactBuffer: "25" }), 400_000)).toEqual({
      maxTokens: 400_000,
      threshold: null,
    });
  });
});

describe("withPiContextControls", () => {
  it("snaps every 50K up to the window and takes any count between", () => {
    const capabilities = withPiContextControls({ optionDescriptors: [] } as never, 256_000);
    const [limit, extra] = capabilities.optionDescriptors ?? [];
    expect(extra).toBeUndefined();
    expect(limit?.type === "select" && limit.options.map((option) => option.id)).toEqual([
      "default",
      "50000",
      "100000",
      "150000",
      "200000",
      "250000",
      "256000",
    ]);
    expect(limit?.type === "select" && limit.tokenRange).toEqual({ min: 10_000, max: 256_000 });
  });

  it("adds nothing without a known window", () => {
    const capabilities = { optionDescriptors: [] } as never;
    expect(withPiContextControls(capabilities, undefined)).toBe(capabilities);
  });
});
