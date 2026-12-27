import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  antigravityEarlyCompactionSteerTarget,
  antigravityEarlyCompactionStep,
  earlyCompactionMessageId,
  isCompletedEarlyCompactionLoad,
  pendingEarlyCompaction,
  type AntigravityEarlyCompactionRecords,
} from "./AntigravityEarlyCompaction.ts";

const at = (seconds: number) => DateTime.makeUnsafe(Date.UTC(2026, 11, 8, 0, 0, seconds));

function records(input: {
  readonly text: string;
  readonly compactAt?: string;
  readonly usedTokens: number;
  readonly driver?: string;
  readonly status?: string;
  readonly sent?: ReadonlyArray<readonly [step: string, seconds: number]>;
}): AntigravityEarlyCompactionRecords {
  return {
    thread: {
      id: "t",
      deletedAt: null,
      archivedAt: null,
      lineage: { kind: "root" },
      providerInstanceId: "antigravity",
      activeProviderThreadId: "pt",
    },
    runs: [
      {
        id: "r1",
        ordinal: 1,
        status: input.status ?? "completed",
        startedAt: "2026-12-08T00:00:00Z",
        providerInstanceId: "antigravity",
        providerThreadId: "pt",
        userMessageId: "m1",
        modelSelection: {
          instanceId: "antigravity",
          model: "gemini-4-hydrogen",
          ...(input.compactAt ? { options: [{ id: "contextLimit", value: input.compactAt }] } : {}),
        },
      },
    ],
    messages: [
      { id: "m1", text: input.text, createdAt: at(0) },
      ...(input.sent ?? []).map(([step, seconds]) => ({
        id: earlyCompactionMessageId("t", `r${seconds}`, step),
        text: step,
        createdAt: at(seconds),
      })),
    ],
    providerThreads: [
      {
        id: "pt",
        driver: input.driver ?? "antigravity",
        contextUsage: { usedTokens: input.usedTokens },
      },
    ],
    providerTurns: [],
    runtimeRequests: [],
    turnItems: [],
  } as unknown as AntigravityEarlyCompactionRecords;
}

const over = { text: "hi", compactAt: "300000", usedTokens: 310_000 } as const;

describe("antigravityEarlyCompactionStep", () => {
  it("saves a compaction once the context reaches the chosen size", () => {
    expect(antigravityEarlyCompactionStep(records(over), false)).toEqual({
      runId: "r1",
      step: "save",
    });
    expect(antigravityEarlyCompactionStep(records({ ...over, usedTokens: 200_000 }), false)).toBe(
      null,
    );
  });

  it("loads in a fresh session only once a finished compaction file exists", () => {
    const steered = records({ ...over, sent: [["steer", 5]] });
    expect(antigravityEarlyCompactionStep(steered, true)).toEqual({ runId: "r1", step: "load" });
  });

  it("waits through user replies that land before the compaction, then loads", () => {
    // The user's own message ran after the steer; the steer is still open.
    const later = records({ ...over, text: "user follow-up", sent: [["steer", 5]] });
    expect(antigravityEarlyCompactionStep(later, true)).toEqual({ runId: "r1", step: "load" });
  });

  it("retries an ignored steer once as /compact-file, then stops asking", () => {
    expect(
      antigravityEarlyCompactionStep(records({ ...over, sent: [["steer", 5]] }), false),
    ).toEqual({ runId: "r1", step: "save" });
    expect(
      antigravityEarlyCompactionStep(
        records({
          ...over,
          sent: [
            ["steer", 5],
            ["save", 9],
          ],
        }),
        false,
      ),
    ).toBe(null);
  });

  it("starts over after a load", () => {
    const loaded = records({
      ...over,
      sent: [
        ["steer", 5],
        ["load", 9],
      ],
    });
    expect(pendingEarlyCompaction(loaded)).toBe(null);
    expect(antigravityEarlyCompactionStep(loaded, false)).toEqual({ runId: "r1", step: "save" });
  });

  it("leaves Default, the full window, other harnesses, and manual commands alone", () => {
    expect(antigravityEarlyCompactionStep(records({ text: "hi", usedTokens: 500_000 }), true)).toBe(
      null,
    );
    expect(
      antigravityEarlyCompactionStep(
        records({ ...over, compactAt: "512000", usedTokens: 512_000 }),
        false,
      ),
    ).toBe(null);
    expect(antigravityEarlyCompactionStep(records({ ...over, driver: "claudeAgent" }), false)).toBe(
      null,
    );
    expect(
      antigravityEarlyCompactionStep(records({ ...over, text: "/load-compaction x" }), false),
    ).toBe(null);
  });
});

describe("antigravityEarlyCompactionSteerTarget", () => {
  it("steers a running reply once it crosses the chosen size", () => {
    expect(antigravityEarlyCompactionSteerTarget(records({ ...over, status: "running" }))).toBe(
      "r1",
    );
    expect(
      antigravityEarlyCompactionSteerTarget(
        records({ ...over, status: "running", usedTokens: 200_000 }),
      ),
    ).toBe(null);
  });

  it("does not steer the next reply while a compaction is still open", () => {
    expect(
      antigravityEarlyCompactionSteerTarget(
        records({ ...over, status: "running", sent: [["steer", 5]] }),
      ),
    ).toBe(null);
  });
});

describe("isCompletedEarlyCompactionLoad", () => {
  it("counts only a finished load run", () => {
    const base = records({ ...over, sent: [["load", 9]] });
    const load = base.messages.at(-1)!.id;
    const answering = (status: string) =>
      ({
        ...base,
        runs: [{ ...base.runs[0]!, status, userMessageId: load }],
      }) as unknown as AntigravityEarlyCompactionRecords;
    expect(isCompletedEarlyCompactionLoad(answering("completed"), "r1")).toBe(true);
    expect(isCompletedEarlyCompactionLoad(answering("failed"), "r1")).toBe(false);
    expect(isCompletedEarlyCompactionLoad(base, "r1")).toBe(false);
  });
});
