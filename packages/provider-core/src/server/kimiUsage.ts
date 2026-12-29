import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import * as DateTime from "effect/DateTime";

import { clampPercent } from "./usageLimits.ts";

const windowsByKey = [
  { key: "limit_5h", id: "session", kind: "session", label: "5-hour", minutes: 300 },
  { key: "limit_7d", id: "weekly", kind: "weekly", label: "Weekly", minutes: 10_080 },
  // Kimi bills by the calendar month, but a 30-day window keeps the pace mark within a day of exact.
  {
    key: "limit_month_total",
    id: "monthly",
    kind: "monthly",
    label: "Monthly total",
    minutes: 30 * 24 * 60,
  },
] as const;

function asRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
}

export function readKimiUsageRatios(payload: unknown) {
  const usages = asRecord(asRecord(payload)?.usages);
  const windows: ServerProviderUsageWindow[] = [];
  // The coding share is part of the monthly total. Either field identifies the monthly response.
  const hasMonthlyQuota =
    usages !== undefined &&
    (Object.hasOwn(usages, "limit_month_total") || Object.hasOwn(usages, "limit_month_code"));
  for (const definition of windowsByKey) {
    const { key, id, kind, label } = definition;
    const limit = asRecord(usages?.[key]);
    const rawRatio = limit?.used_ratio;
    const ratio =
      typeof rawRatio === "string" && rawRatio.trim() !== "" ? Number(rawRatio) : rawRatio;
    if (typeof ratio !== "number" || !Number.isFinite(ratio)) continue;
    const resetTime = limit?.reset_time;
    const resetMillis = typeof resetTime === "string" ? Date.parse(resetTime) : resetTime;
    windows.push({
      id,
      kind,
      label,
      usedPercent: clampPercent(ratio * 100),
      ...(typeof resetMillis === "number" && Number.isFinite(resetMillis)
        ? { resetsAt: DateTime.formatIso(DateTime.makeUnsafe(resetMillis)) }
        : {}),
      ...("minutes" in definition ? { windowDurationMins: definition.minutes } : {}),
    });
  }
  return { windows, hasMonthlyQuota };
}
