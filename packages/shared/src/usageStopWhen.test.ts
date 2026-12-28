import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { conditionReached, findUsageWindow, paceGap } from "./usageStopWhen.ts";

const DAY = 24 * 60 * 60 * 1000;
const now = Date.parse("2026-11-28T12:00:00Z");
// Three and a half days into a seven-day window: steady pace is 50% used.
const weekly = (usedPercent: number): ServerProviderUsageWindow => ({
  id: "seven_day",
  kind: "weekly",
  label: "Weekly",
  usedPercent,
  resetsAt: DateTime.formatIso(DateTime.makeUnsafe(now + 3.5 * DAY)),
  windowDurationMins: 7 * 24 * 60,
});

describe("stop_when conditions", () => {
  it("finds a window by kind, id, or label", () => {
    const windows = [weekly(10)];
    expect(findUsageWindow(windows, "weekly")?.id).toBe("seven_day");
    expect(findUsageWindow(windows, "SEVEN_DAY")?.id).toBe("seven_day");
    expect(findUsageWindow(windows, "session")).toBeUndefined();
  });

  it("reads the Antigravity quota the thread's model spends", () => {
    const windows = ["gemini-weekly", "gemini-argon-weekly", "3p-weekly"].map((id) => ({
      ...weekly(10),
      id,
    }));
    const find = (model: string) => findUsageWindow(windows, "weekly", model)?.id;
    expect(find("gemini-4-neon")).toBe("gemini-weekly");
    expect(find("gemini-4-argon")).toBe("gemini-argon-weekly");
    expect(find("claude-opus-5")).toBe("3p-weekly");
    // No separate Carbon quota is reported, so it spends the general Gemini one.
    expect(find("gemini-4-carbon")).toBe("gemini-weekly");
  });

  it("stops at a used percent and resumes once usage falls back", () => {
    const condition = { window: "weekly", measure: "used", percent: 55 } as const;
    expect(conditionReached(condition, "stop", weekly(54), now)).toBe(false);
    expect(conditionReached(condition, "stop", weekly(55), now)).toBe(true);
    expect(conditionReached(condition, "resume", weekly(55), now)).toBe(true);
  });

  it("stops at little remaining", () => {
    const condition = { window: "weekly", measure: "remaining", percent: 1 } as const;
    expect(conditionReached(condition, "stop", weekly(98), now)).toBe(false);
    expect(conditionReached(condition, "stop", weekly(99.2), now)).toBe(true);
  });

  it("measures pace against the share of the window that has passed", () => {
    expect(paceGap(weekly(51), now)).toBeCloseTo(1);
    const ahead = { window: "weekly", measure: "pace", percent: 1 } as const;
    expect(conditionReached(ahead, "stop", weekly(50.5), now)).toBe(false);
    expect(conditionReached(ahead, "stop", weekly(51), now)).toBe(true);
    const under = { window: "weekly", measure: "pace", percent: -10 } as const;
    expect(conditionReached(under, "resume", weekly(45), now)).toBe(false);
    expect(conditionReached(under, "resume", weekly(40), now)).toBe(true);
  });

  it("cannot judge pace without a reset clock", () => {
    const window = { ...weekly(50), resetsAt: undefined };
    expect(
      conditionReached({ window: "weekly", measure: "pace", percent: 0 }, "stop", window, now),
    ).toBeNull();
  });
});
