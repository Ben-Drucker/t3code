import { describe, expect, it } from "@effect/vitest";

import {
  piUsageFamily,
  usageBarColorKey,
  usageBarColorOverride,
  usageBarColorTargets,
} from "./usageBarColors.ts";

describe("usageBarColors", () => {
  it("names bars by provider kind, with Pi's families under pi/", () => {
    expect(usageBarColorKey("codex")).toBe("codex");
    expect(usageBarColorKey("claudeAgent")).toBe("claude");
    expect(usageBarColorKey("pi", "glm")).toBe("pi/glm");
    expect(usageBarColorKey("pi")).toBe("pi");
  });

  it("reads the Pi family from a window id", () => {
    expect(piUsageFamily("glm-weekly")).toBe("glm");
    expect(piUsageFamily("kimi-monthly")).toBe("kimi");
    expect(piUsageFamily("totalPercentUsed")).toBeNull();
  });

  it("lists one target per kind across duplicate drivers, plus GLM and Kimi under Pi", () => {
    expect(
      usageBarColorTargets(["codex", "claudeAgent", "pi", "claudeAgent", "pi"]).map(
        (target) => target.key,
      ),
    ).toEqual(["codex", "claude", "pi", "pi/glm", "pi/kimi"]);
  });

  it("returns the user's hex color for a bar and ignores anything else", () => {
    const colors = { codex: "#112233", "pi/glm": "not-a-color", claude: "#ABCDEF" };
    expect(usageBarColorOverride(colors, "codex")).toBe("#112233");
    expect(usageBarColorOverride(colors, "claudeAgent")).toBe("#ABCDEF");
    expect(usageBarColorOverride(colors, "pi", "glm")).toBeUndefined();
    expect(usageBarColorOverride(colors, "pi", "kimi")).toBeUndefined();
    expect(usageBarColorOverride(undefined, "codex")).toBeUndefined();
  });
});
