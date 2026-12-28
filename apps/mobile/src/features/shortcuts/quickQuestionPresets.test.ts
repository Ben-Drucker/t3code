import { describe, expect, it } from "vite-plus/test";
import type { ServerProvider } from "@t3tools/contracts/server";

import { resolveQuickQuestionSelection } from "./quickQuestionPresets";

const contextLimit = {
  id: "contextLimit",
  label: "Context",
  type: "select",
  options: [{ id: "200000", label: "200K" }],
  tokenRange: { min: 100_000, max: 1_000_000 },
} as const;

function provider(
  instanceId: string,
  driver: string,
  models: ReadonlyArray<{
    slug: string;
    isLegacy?: boolean;
    descriptors: ReadonlyArray<unknown>;
  }>,
): ServerProvider {
  return {
    instanceId,
    driver,
    enabled: true,
    installed: true,
    auth: { status: "authenticated" },
    models: models.map((model) => ({
      slug: model.slug,
      name: model.slug,
      isCustom: false,
      ...(model.isLegacy ? { isLegacy: true } : {}),
      capabilities: { optionDescriptors: model.descriptors },
    })),
  } as unknown as ServerProvider;
}

describe("resolveQuickQuestionSelection", () => {
  it("picks the current Sonnet with medium effort, standard speed and a 262,144 token context", () => {
    const providers = [
      provider("claudeAgent", "claudeAgent", [
        { slug: "claude-sonnet-old", isLegacy: true, descriptors: [] },
        { slug: "claude-opus-5-5", descriptors: [] },
        {
          slug: "claude-sonnet-5-5",
          descriptors: [
            {
              id: "effort",
              label: "Effort",
              type: "select",
              options: [{ id: "medium", label: "Medium" }],
            },
            { id: "fastMode", label: "Fast", type: "boolean" },
            contextLimit,
          ],
        },
      ]),
    ];
    expect(resolveQuickQuestionSelection(providers, "sonnet")).toEqual({
      instanceId: "claudeAgent",
      model: "claude-sonnet-5-5",
      options: [
        { id: "effort", value: "medium" },
        { id: "fastMode", value: false },
        { id: "contextLimit", value: "262144" },
      ],
    });
  });

  it("picks Kimi 3.1 Pro on a Pi instance with high thinking and drops options the model lacks", () => {
    const providers = [
      provider("pi", "pi", [
        { slug: "kimi-coding/k3.1-pro-highspeed", descriptors: [] },
        {
          slug: "kimi-coding/k3.1-pro",
          descriptors: [
            {
              id: "thinking",
              label: "Thinking",
              type: "select",
              options: [{ id: "high", label: "High" }],
            },
            { ...contextLimit, disabledReason: "Fixed by the model" },
          ],
        },
      ]),
    ];
    expect(resolveQuickQuestionSelection(providers, "kimi")).toEqual({
      instanceId: "pi",
      model: "kimi-coding/k3.1-pro",
      options: [{ id: "thinking", value: "high" }],
    });
  });

  it("returns null when no enabled provider offers the model", () => {
    expect(resolveQuickQuestionSelection([], "hydrogen")).toBe(null);
  });
});
