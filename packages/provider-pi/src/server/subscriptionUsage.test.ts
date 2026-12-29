import { describe, expect, it } from "vite-plus/test";

import { parseKimiCodeUsage, parseZaiCodingUsage, piUsageFamilies } from "./subscriptionUsage.ts";

describe("Pi subscription usage", () => {
  it("shows a family's bars only when Pi offers three of its models by distinct names", () => {
    const kimi = ["k3", "k3-256k"].map((name) => `kimi-coding/kimi-${name}`);
    const glm = ["glm-5", "glm-5.1", "glm-5-air"].map((name) => `zai/${name}`);
    // The same name through another route counts once.
    expect(piUsageFamilies([...kimi, "openrouter/moonshotai/kimi-k3"])).toEqual({
      kimi: false,
      glm: false,
    });
    expect(piUsageFamilies([...kimi, "openrouter/moonshotai/kimi-k3.2", ...glm])).toEqual({
      kimi: true,
      glm: true,
    });
    expect(piUsageFamilies(["ollama/qwen-local"])).toEqual({ kimi: false, glm: false });
  });

  it("reads Kimi Code's 5-hour and weekly ratios", () => {
    const windows = parseKimiCodeUsage({
      usage: { limit: "100", used: "46", remaining: "54" },
      usages: {
        limit_5h: { used_ratio: 0, reset_time: "2026-11-28T13:38:33Z" },
        limit_7d: { used_ratio: 0.4551, reset_time: "2026-12-01T18:38:33Z" },
      },
    });
    expect(windows.map((window) => [window.id, window.kind, window.usedPercent])).toEqual([
      ["kimi-session", "session", 0],
      ["kimi-weekly", "weekly", 45.51],
    ]);
    expect(windows[1]?.resetsAt).toBe("2026-12-01T18:38:33.000Z");
  });

  it("takes the week from the top-level usage when Kimi omits limit_7d", () => {
    const windows = parseKimiCodeUsage({
      usage: { limit: "100", remaining: "54", resetTime: "2026-12-01T18:38:33Z" },
      usages: { limit_5h: { used_ratio: 0.1, reset_time: "2026-11-28T13:38:33Z" } },
    });
    expect(windows.map((window) => [window.id, window.usedPercent])).toEqual([
      ["kimi-session", 10],
      ["kimi-weekly", 46],
    ]);
  });

  it("reads monthly quotas without turning the legacy allowance into a weekly quota", () => {
    const resetTime = "2027-01-04T00:00:00Z";
    const windows = parseKimiCodeUsage({
      usage: { limit: "100", remaining: "100", resetTime: "2026-12-29T18:38:33Z" },
      usages: {
        limit_5h: { used_ratio: 0.0705 },
        limit_month_total: { used_ratio: 0.8432, reset_time: resetTime },
        limit_month_code: { used_ratio: 0.6444, reset_time: resetTime },
      },
    });
    expect(windows.map(({ id, kind }) => [id, kind])).toEqual([
      ["kimi-session", "session"],
      ["kimi-monthly", "monthly"],
    ]);
    expect(windows[0]?.usedPercent).toBeCloseTo(7.05);
    expect(windows[1]?.usedPercent).toBeCloseTo(84.32);
    expect(windows[1]?.resetsAt).toBe("2027-01-04T00:00:00.000Z");
    // Without a window length the bars draw no pace mark.
    expect(windows[1]?.windowDurationMins).toBe(43_200);
  });

  it("reads Z.ai's token windows and monthly tool allowance", () => {
    const windows = parseZaiCodingUsage({
      code: 200,
      data: {
        limits: [
          {
            type: "TOKENS_LIMIT",
            unit: 3,
            number: 5,
            percentage: 12,
            nextResetTime: 1795873783631,
          },
          {
            type: "TOKENS_LIMIT",
            unit: 6,
            number: 1,
            percentage: 30,
            nextResetTime: 1796004269984,
          },
          { type: "TIME_LIMIT", unit: 5, number: 1, percentage: 0, nextResetTime: 1796263469998 },
        ],
        level: "pro",
      },
    });
    expect(
      windows.map((window) => [window.id, window.kind, window.label, window.usedPercent]),
    ).toEqual([
      ["glm-session", "session", "GLM 5-hour", 12],
      ["glm-weekly", "weekly", "GLM weekly", 30],
      ["glm-tools", "other", "GLM web tools monthly", 0],
    ]);
  });

  it("returns nothing for an unexpected payload", () => {
    expect(parseKimiCodeUsage({ error: "unauthorized" })).toEqual([]);
    expect(parseZaiCodingUsage({ code: 401 })).toEqual([]);
  });
});
