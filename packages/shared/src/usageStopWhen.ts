import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";

import { antigravityWindowLimitsModel, elapsedShare } from "./usageLimits.ts";

/**
 * `used` and `remaining` are percent of the window's quota. `pace` is percentage points
 * used beyond steady pace, the share of the window's time that has passed: 1 is one point
 * ahead of pace, -10 is ten points under it.
 */
export type StopWhenMeasure = "used" | "remaining" | "pace";

export interface StopWhenCondition {
  /** A window id, its kind (`session`, `weekly`, `monthly`), or its label. */
  readonly window: string;
  readonly measure: StopWhenMeasure;
  readonly percent: number;
}

export type StopWhenPhase = "stop" | "resume";

/**
 * Antigravity and Pi meter model families separately, so `weekly` alone names several windows.
 * Pick the one the thread's model spends.
 */
function windowForModel(
  candidates: ReadonlyArray<ServerProviderUsageWindow>,
  model: string | undefined,
): ServerProviderUsageWindow | undefined {
  const name = model?.toLowerCase() ?? "";
  const piFamily = /kimi|moonshot/.test(name) ? "kimi-" : /glm|zai/.test(name) ? "glm-" : null;
  return (
    candidates.find((window) => piFamily !== null && window.id.startsWith(piFamily)) ??
    candidates.find((window) => antigravityWindowLimitsModel(window, model ?? null)) ??
    candidates[0]
  );
}

export function findUsageWindow(
  windows: ReadonlyArray<ServerProviderUsageWindow>,
  selector: string,
  model?: string,
): ServerProviderUsageWindow | undefined {
  const wanted = selector.trim().toLowerCase();
  return (
    windows.find((window) => window.id.toLowerCase() === wanted) ??
    windowForModel(
      windows.filter((window) => window.kind === wanted),
      model,
    ) ??
    windows.find((window) => window.label.toLowerCase() === wanted)
  );
}

/** Percentage points used beyond steady pace; null for a window without a reset clock. */
export function paceGap(window: ServerProviderUsageWindow, now: number): number | null {
  const elapsed = elapsedShare(window, now);
  return elapsed === null ? null : window.usedPercent - elapsed * 100;
}

export function measureOf(
  window: ServerProviderUsageWindow,
  measure: StopWhenMeasure,
  now: number,
): number | null {
  if (measure === "used") return window.usedPercent;
  if (measure === "remaining") return 100 - window.usedPercent;
  return paceGap(window, now);
}

/**
 * Stop fires as usage grows past the threshold; resume fires once it is back on the safe
 * side. Null when the window cannot be measured that way.
 */
export function conditionReached(
  condition: StopWhenCondition,
  phase: StopWhenPhase,
  window: ServerProviderUsageWindow,
  now: number,
): boolean | null {
  const value = measureOf(window, condition.measure, now);
  if (value === null) return null;
  const worse =
    condition.measure === "remaining" ? value <= condition.percent : value >= condition.percent;
  const better =
    condition.measure === "remaining" ? value >= condition.percent : value <= condition.percent;
  return phase === "stop" ? worse : better;
}

const round = (value: number) => Math.round(value * 10) / 10;

export function describeCondition(condition: StopWhenCondition, phase: StopWhenPhase): string {
  const window = condition.window;
  const percent = round(condition.percent);
  if (condition.measure === "pace") {
    const side =
      percent === 0
        ? "on steady pace"
        : `${Math.abs(percent)} points ${percent > 0 ? "above" : "below"} steady pace`;
    return phase === "stop"
      ? `${window} usage reaches ${percent === 0 ? "steady pace" : side}`
      : `${window} usage is back to ${side} or better`;
  }
  if (condition.measure === "used") {
    return phase === "stop"
      ? `${window} usage reaches ${percent}% used`
      : `${window} usage is at or below ${percent}% used`;
  }
  return phase === "stop"
    ? `${window} usage is down to ${percent}% remaining`
    : `${window} usage has ${percent}% or more remaining`;
}

export function describeWindowNow(window: ServerProviderUsageWindow, now: number): string {
  const gap = paceGap(window, now);
  const pace =
    gap === null
      ? ""
      : `, ${Math.abs(round(gap))} points ${gap >= 0 ? "above" : "below"} steady pace`;
  return `${window.label} ${round(window.usedPercent)}% used${pace}`;
}
