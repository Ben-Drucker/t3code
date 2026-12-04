import type { AntigravitySettings, ServerProviderUsageWindow } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";

const WINDOW_MINS = new Map([
  ["5h", 5 * 60],
  ["weekly", 7 * 24 * 60],
]);

const Bucket = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.optional(Schema.String),
  window: Schema.optional(Schema.String),
  remaining_fraction: Schema.optional(Schema.Number),
  reset_time: Schema.optional(Schema.String),
});
const UsageOutput = Schema.Struct({
  status: Schema.optional(Schema.String),
  command: Schema.optional(
    Schema.Struct({
      data: Schema.optional(
        Schema.Struct({
          groups: Schema.optional(
            Schema.Array(
              Schema.Struct({
                name: Schema.optional(Schema.String),
                buckets: Schema.optional(Schema.Array(Bucket)),
              }),
            ),
          ),
        }),
      ),
    }),
  ),
});
const decodeUsageOutput = Schema.decodeEffect(Schema.fromJsonString(UsageOutput));

function family(bucketId: string, groupName: string | undefined): string {
  if (bucketId.startsWith("gemini-argon-")) return groupName?.trim() || "Gemini Argon";
  if (bucketId.startsWith("gemini-carbon-")) return groupName?.trim() || "Gemini Carbon";
  if (bucketId.startsWith("gemini-")) return "Gemini";
  if (bucketId.startsWith("3p-")) return "Claude & GPT (shared)";
  return groupName?.trim() || bucketId;
}

// An untouched 5-hour bucket reports the Unix epoch as its reset time.
function resetTime(value: string | undefined): string | undefined {
  const parsed = value ? DateTime.make(value) : Option.none();
  return Option.isSome(parsed) && DateTime.toEpochMillis(parsed.value) > 0
    ? DateTime.formatIso(parsed.value)
    : undefined;
}

const antigravityUsageWindows = Effect.fn("antigravityUsageWindows")(function* (stdout: string) {
  const output = yield* decodeUsageOutput(stdout);
  const windows = new Map<string, ServerProviderUsageWindow>();
  for (const group of output.command?.data?.groups ?? []) {
    for (const bucket of group.buckets ?? []) {
      const remaining = bucket.remaining_fraction;
      if (remaining === undefined || !Number.isFinite(remaining)) continue;
      const weekly = bucket.window === "weekly";
      const session = bucket.window === "5h";
      const windowDurationMins = WINDOW_MINS.get(bucket.window ?? "");
      const resetsAt = resetTime(bucket.reset_time);
      windows.set(bucket.id, {
        id: bucket.id,
        label: `${family(bucket.id, group.name)} · ${
          weekly ? "Weekly" : session ? "5-hour" : bucket.name?.trim() || "Quota"
        }`,
        kind: weekly ? "weekly" : session ? "session" : "other",
        usedPercent: (1 - Math.max(0, Math.min(1, remaining))) * 100,
        ...(resetsAt ? { resetsAt } : {}),
        ...(windowDurationMins === undefined ? {} : { windowDurationMins }),
      });
    }
  }
  return [...windows.values()];
});

/**
 * Reads quota through `agy usage --json`, the CLI's supported quota command (1.5.22+).
 * The command reads the CLI's own sign-in, not a T3 profile directory.
 */
export const makeAntigravityUsageProbe = (input: {
  readonly authMethod: AntigravitySettings["authMethod"];
  readonly runUsageCommand: Effect.Effect<string, unknown>;
}) => {
  const unavailable = Effect.fn("antigravityUsageUnavailable")(function* (
    reason: "unsupported" | "probeFailed",
    message?: string,
  ) {
    return makeUnavailableUsageLimits({
      checkedAt: DateTime.formatIso(yield* DateTime.now),
      reason,
      ...(message === undefined ? {} : { message }),
    });
  });
  const probe = Effect.gen(function* () {
    if (input.authMethod !== "oauth-personal" && input.authMethod !== "oauth-business") {
      return yield* unavailable("unsupported");
    }
    const stdout = yield* input.runUsageCommand.pipe(Effect.timeout("30 seconds"), Effect.option);
    if (Option.isNone(stdout)) {
      return yield* unavailable(
        "probeFailed",
        "Could not read Antigravity limits. Sign in with `agy`, or update it to 1.5.22 or later.",
      );
    }
    const windows = yield* antigravityUsageWindows(stdout.value).pipe(
      Effect.orElseSucceed(() => []),
    );
    if (windows.length === 0) {
      return yield* unavailable("probeFailed", "Antigravity did not report usable quota.");
    }
    return makeUsageLimits({ checkedAt: DateTime.formatIso(yield* DateTime.now), windows });
  });
  return { probe, clear: Effect.void };
};
