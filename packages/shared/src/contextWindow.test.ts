import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { carryCompactAt, contextLimitDescriptor } from "./contextWindow.ts";

const instanceId = ProviderInstanceId.make("claudeAgent");
const thread = (contextLimit: string) => ({
  instanceId,
  model: "claude-opus-5-5",
  options: [
    { id: "effort", value: "high" },
    { id: "contextLimit", value: contextLimit },
  ],
});
const remembered = [
  { id: "effort", value: "low" },
  { id: "contextLimit", value: "default" },
];

describe("carryCompactAt", () => {
  it("keeps the thread's count over the new model's remembered Default", () => {
    expect(
      carryCompactAt(remembered, thread("500000"), [contextLimitDescriptor({ max: 967_000 })]),
    ).toEqual([
      { id: "effort", value: "low" },
      { id: "contextLimit", value: "500000" },
    ]);
  });

  it("adds the thread's count when the new model has no remembered options", () => {
    expect(
      carryCompactAt(undefined, thread("500000"), [contextLimitDescriptor({ max: 967_000 })]),
    ).toEqual([{ id: "contextLimit", value: "500000" }]);
  });

  it("leaves the options alone when the thread is on Default", () => {
    expect(
      carryCompactAt(remembered, thread("default"), [contextLimitDescriptor({ max: 967_000 })]),
    ).toBe(remembered);
  });

  it("leaves the options alone when the new model cannot offer the count", () => {
    expect(
      carryCompactAt(remembered, thread("500000"), [contextLimitDescriptor({ max: 167_000 })]),
    ).toBe(remembered);
    expect(carryCompactAt(remembered, thread("500000"), [])).toBe(remembered);
  });
});
