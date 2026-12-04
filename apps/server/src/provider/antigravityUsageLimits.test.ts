import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { makeAntigravityUsageProbe } from "./antigravityUsageLimits.ts";

const bucket = (id: string, window: string, remaining: number, reset: string) => ({
  id,
  name: window === "weekly" ? "Weekly Limit Remaining" : "Five Hour Limit Remaining",
  window,
  remaining_fraction: remaining,
  reset_time: reset,
});

// Shape of `agy usage --json` from CLI 1.5.22.
const usageOutput = JSON.stringify({
  conversation_id: "",
  status: "SUCCESS",
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            bucket("gemini-weekly", "weekly", 0.75, "2026-12-08T07:50:05Z"),
            bucket("gemini-5h", "5h", 0.9, "2026-12-04T05:25:54Z"),
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            bucket("3p-weekly", "weekly", 1, "2026-12-05T00:50:08Z"),
            bucket("3p-5h", "5h", 1, "1970-01-01T00:00:00Z"),
          ],
        },
      ],
    },
  },
});

describe("makeAntigravityUsageProbe", () => {
  it.effect("maps each quota bucket to a usage window", () =>
    Effect.gen(function* () {
      const limits = yield* makeAntigravityUsageProbe({
        authMethod: "oauth-personal",
        runUsageCommand: Effect.succeed(usageOutput),
      }).probe;
      expect(limits.unavailable).toBeUndefined();
      expect(limits.windows).toHaveLength(4);
      expect(limits.windows).toEqual(
        expect.arrayContaining([
          {
            id: "gemini-weekly",
            label: "Gemini · Weekly",
            kind: "weekly",
            usedPercent: 25,
            resetsAt: "2026-12-08T07:50:05.000Z",
            windowDurationMins: 10_080,
          },
          {
            id: "gemini-5h",
            label: "Gemini · 5-hour",
            kind: "session",
            usedPercent: expect.closeTo(10, 6),
            resetsAt: "2026-12-04T05:25:54.000Z",
            windowDurationMins: 300,
          },
          {
            id: "3p-weekly",
            label: "Claude & GPT (shared) · Weekly",
            kind: "weekly",
            usedPercent: 0,
            resetsAt: "2026-12-05T00:50:08.000Z",
            windowDurationMins: 10_080,
          },
          {
            id: "3p-5h",
            label: "Claude & GPT (shared) · 5-hour",
            kind: "session",
            usedPercent: 0,
            windowDurationMins: 300,
          },
        ]),
      );
    }),
  );

  it.effect("reports a failed or signed-out command as unavailable", () =>
    Effect.gen(function* () {
      const limits = yield* makeAntigravityUsageProbe({
        authMethod: "oauth-personal",
        runUsageCommand: Effect.fail(new Error("exit 1")),
      }).probe;
      expect(limits.unavailable?.reason).toBe("probeFailed");
      expect(limits.windows).toEqual([]);
    }),
  );

  it.effect("reports output without quota as unavailable", () =>
    Effect.gen(function* () {
      const limits = yield* makeAntigravityUsageProbe({
        authMethod: "oauth-personal",
        runUsageCommand: Effect.succeed("Error: Please sign in to view account usage."),
      }).probe;
      expect(limits.unavailable?.reason).toBe("probeFailed");
    }),
  );

  it.effect("does not run the command for API-key sign-ins", () =>
    Effect.gen(function* () {
      let ran = false;
      const limits = yield* makeAntigravityUsageProbe({
        authMethod: "gemini-api-key",
        runUsageCommand: Effect.sync(() => {
          ran = true;
          return usageOutput;
        }),
      }).probe;
      expect(ran).toBe(false);
      expect(limits.unavailable?.reason).toBe("unsupported");
    }),
  );
});
