import { expect, it } from "vite-plus/test";

import { resolveClaudeCompaction } from "./claudeCompaction.ts";

it.each([
  // The window sits 33K above the chosen point, Claude's own reserve.
  [300_000, 1_000_000, 300_000, 333_000, null],
  // The smallest window Claude takes reaches 67K exactly.
  [67_000, 1_000_000, 67_000, 100_000, null],
  // Below that, the percent override pulls the threshold down from the 100K window.
  [40_000, 1_000_000, 40_000, 100_000, "50.000625"],
  // A point the model's window cannot leave room for stops 33K short of it.
  [2_000_000, 1_000_000, 967_000, 1_000_000, null],
  [180_000, 200_000, 167_000, 200_000, null],
])("compacts at %d on a %d window", (compactAt, catalogTokens, maxTokens, window, pctOverride) => {
  expect(resolveClaudeCompaction({ compactAt, catalogTokens })).toEqual({
    maxTokens,
    window,
    pctOverride,
    autoCompactThreshold: maxTokens,
  });
});

it("lands Claude's floored threshold on the chosen point", () => {
  for (const compactAt of [10_000, 12_345, 33_333, 50_000, 66_999]) {
    const { pctOverride } = resolveClaudeCompaction({ compactAt, catalogTokens: 200_000 });
    expect(Math.floor((80_000 * Number.parseFloat(pctOverride ?? "")) / 100)).toBe(compactAt);
  }
});
