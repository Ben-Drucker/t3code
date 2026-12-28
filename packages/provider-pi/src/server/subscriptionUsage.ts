/**
 * Fork: quota for the Kimi Code and Z.ai GLM Coding Plan subscriptions Pi signs in to with
 * `kimi-coding` and `zai` keys. Both endpoints and response shapes were checked against live
 * accounts; Z.ai's is undocumented. OpenRouter models are billed per token and have no quota.
 */
import * as NodeOS from "node:os";

import type {
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts/providerUsageLimits";
import {
  clampPercent,
  makeUnavailableUsageLimits,
  makeUsageLimits,
  needsUsageAccessLimits,
} from "@t3tools/provider-core/server/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { readPiEnabledModels } from "./piEnabledModels.ts";

const KIMI_USAGE_URL = "https://api.kimi.com/coding/v1/usages";
const ZAI_USAGE_URL = "https://api.z.ai/api/monitor/usage/quota/limit";
const HOUR_MINS = 60;
const WEEK_MINS = 7 * 24 * 60;

type UnknownRecord = Readonly<Record<string, unknown>>;
const asRecord = (value: unknown): UnknownRecord | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as UnknownRecord)
    : undefined;
const asNumber = (value: unknown): number | undefined => {
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof number === "number" && Number.isFinite(number) ? number : undefined;
};
const isoFromMillis = (millis: number) => DateTime.formatIso(DateTime.makeUnsafe(millis));
const isoFrom = (value: unknown): string | undefined => {
  const millis = typeof value === "string" ? Date.parse(value) : asNumber(value);
  return millis === undefined || !Number.isFinite(millis) ? undefined : isoFromMillis(millis);
};

/**
 * `usages.limit_5h` and `usages.limit_7d` of Kimi Code's `/usages`, each `{ used_ratio, reset_time }`.
 * Plans that omit `limit_7d` report the week as the top-level `usage` `{ limit, remaining, resetTime }`.
 */
export function parseKimiCodeUsage(payload: unknown): ReadonlyArray<ServerProviderUsageWindow> {
  const usages = asRecord(asRecord(payload)?.usages);
  const windows: Array<ServerProviderUsageWindow> = [];
  for (const [key, id, kind, label, mins] of [
    ["limit_5h", "kimi-session", "session", "Kimi 5-hour", 5 * HOUR_MINS],
    ["limit_7d", "kimi-weekly", "weekly", "Kimi weekly", WEEK_MINS],
  ] as const) {
    const limit = asRecord(usages?.[key]);
    const ratio = asNumber(limit?.used_ratio);
    if (limit === undefined || ratio === undefined) continue;
    const resetsAt = isoFrom(limit.reset_time);
    windows.push({
      id,
      kind,
      label,
      usedPercent: clampPercent(ratio * 100),
      ...(resetsAt === undefined ? {} : { resetsAt }),
      windowDurationMins: mins,
    });
  }
  if (!windows.some((window) => window.id === "kimi-weekly")) {
    const week = asRecord(asRecord(payload)?.usage);
    // The counts arrive as strings.
    const limit = Number(week?.limit);
    const remaining = Number(week?.remaining);
    if (limit > 0 && Number.isFinite(remaining)) {
      const resetsAt = isoFrom(week?.resetTime);
      windows.push({
        id: "kimi-weekly",
        kind: "weekly",
        label: "Kimi weekly",
        usedPercent: clampPercent((1 - remaining / limit) * 100),
        ...(resetsAt === undefined ? {} : { resetsAt }),
        windowDurationMins: WEEK_MINS,
      });
    }
  }
  return windows;
}

// Z.ai's limit units: 3 hours, 6 weeks, 5 months.
const ZAI_UNIT_MINS: Readonly<Record<number, number>> = {
  3: HOUR_MINS,
  4: 24 * HOUR_MINS,
  5: 30 * 24 * HOUR_MINS,
  6: WEEK_MINS,
};

/** `data.limits[]` of Z.ai's quota endpoint: token windows, then the monthly web tool allowance. */
export function parseZaiCodingUsage(payload: unknown): ReadonlyArray<ServerProviderUsageWindow> {
  const limits = asRecord(asRecord(payload)?.data)?.limits;
  if (!Array.isArray(limits)) return [];
  const windows: Array<ServerProviderUsageWindow> = [];
  for (const entry of limits) {
    const limit = asRecord(entry);
    const percent = asNumber(limit?.percentage);
    const unitMins = ZAI_UNIT_MINS[asNumber(limit?.unit) ?? -1];
    const count = asNumber(limit?.number) ?? 1;
    if (limit === undefined || percent === undefined || unitMins === undefined) continue;
    const mins = unitMins * count;
    const resetsAt = isoFrom(limit.nextResetTime);
    const tools = limit.type === "TIME_LIMIT";
    const kind = tools
      ? "other"
      : mins === 5 * HOUR_MINS
        ? "session"
        : mins === WEEK_MINS
          ? "weekly"
          : mins >= 28 * 24 * HOUR_MINS
            ? "monthly"
            : "other";
    const span =
      kind === "session"
        ? "5-hour"
        : kind === "weekly"
          ? "weekly"
          : kind === "monthly"
            ? "monthly"
            : `${mins / HOUR_MINS}-hour`;
    windows.push({
      id: tools ? "glm-tools" : `glm-${kind === "other" ? mins : kind}`,
      kind,
      label: tools ? "GLM web tools monthly" : `GLM ${span}`,
      usedPercent: clampPercent(percent),
      ...(resetsAt === undefined ? {} : { resetsAt }),
      windowDurationMins: mins,
    });
  }
  return windows;
}

const PiAuthKey = (auth: UnknownRecord | undefined, provider: string): string | undefined => {
  const key = asRecord(auth?.[provider])?.key;
  return typeof key === "string" && key.trim() !== "" ? key.trim() : undefined;
};

/** Model families whose bars show; a Pi setup offering one or two of them (a local model) has no plan. */
const PI_USAGE_MIN_FAMILY_MODELS = 3;

export function piUsageFamilies(modelSlugs: ReadonlyArray<string>): {
  readonly kimi: boolean;
  readonly glm: boolean;
} {
  const count = (family: string) =>
    new Set(
      modelSlugs
        .filter((slug) => slug.toLowerCase().includes(family))
        .map((slug) => slug.slice(slug.lastIndexOf("/") + 1).toLowerCase()),
    ).size >= PI_USAGE_MIN_FAMILY_MODELS;
  return { kimi: count("kimi"), glm: count("glm") };
}

/** Kimi and GLM quota when Pi is set up for their subscriptions; undefined when it is not. */
export const probePiSubscriptionUsage = Effect.fn("PiSubscriptionUsage.probe")(function* (
  environment: NodeJS.ProcessEnv,
  modelSlugs: ReadonlyArray<string>,
  usageAccess: Effect.Effect<boolean>,
) {
  const families = piUsageFamilies(modelSlugs);
  if (!families.kimi && !families.glm) return undefined;
  // Reads Pi's auth.json, so it waits for the user's usage access.
  if (!(yield* usageAccess)) return yield* needsUsageAccessLimits;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const client = yield* HttpClient.HttpClient;
  const directory =
    environment.PI_CODING_AGENT_DIR?.trim() || path.join(NodeOS.homedir(), ".pi", "agent");
  const auth = yield* fileSystem.readFileString(path.join(directory, "auth.json")).pipe(
    Effect.map((text) => asRecord(JSON.parse(text))),
    Effect.orElseSucceed(() => undefined),
  );
  const enabled = yield* readPiEnabledModels(environment);
  // With no enabledModels, every model Pi's credentials reach is offered.
  const uses = (provider: string) =>
    PiAuthKey(auth, provider) !== undefined &&
    (enabled.length === 0 || enabled.some((pattern) => pattern.startsWith(`${provider}/`)));

  const fetchJson = (url: string, authorization: string) =>
    client
      .execute(
        HttpClientRequest.get(url).pipe(
          HttpClientRequest.setHeader("Authorization", authorization),
          HttpClientRequest.acceptJson,
        ),
      )
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap((response) => response.json),
        Effect.timeout("10 seconds"),
        Effect.orElseSucceed(() => undefined),
      );

  const sources: Array<{
    readonly name: string;
    readonly windows: ReadonlyArray<ServerProviderUsageWindow>;
  }> = [];
  if (families.kimi && uses("kimi-coding")) {
    const payload = yield* fetchJson(KIMI_USAGE_URL, `Bearer ${PiAuthKey(auth, "kimi-coding")}`);
    sources.push({ name: "Kimi", windows: parseKimiCodeUsage(payload) });
  }
  if (families.glm && uses("zai")) {
    // The coding plan key goes in raw, as Z.ai's own tools send it.
    const payload = yield* fetchJson(ZAI_USAGE_URL, PiAuthKey(auth, "zai") ?? "");
    sources.push({ name: "GLM", windows: parseZaiCodingUsage(payload) });
  }
  if (sources.length === 0) return undefined;
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  const windows = sources.flatMap((source) => source.windows);
  if (windows.length === 0) {
    return makeUnavailableUsageLimits({
      checkedAt,
      reason: "probeFailed",
      message: `Could not read ${sources.map((source) => source.name).join(" or ")} quota.`,
    }) satisfies ServerProviderUsageLimits;
  }
  return makeUsageLimits({ checkedAt, windows });
});
