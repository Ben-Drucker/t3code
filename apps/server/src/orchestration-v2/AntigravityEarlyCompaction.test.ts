import { describe, expect, it } from "vite-plus/test";

import {
  antigravityEarlyCompactionSteerTarget,
  antigravityEarlyCompactionStep,
  earlyCompactionMessageId,
  type AntigravityEarlyCompactionRecords,
} from "./AntigravityEarlyCompaction.ts";

function records(input: {
  readonly text: string;
  readonly compactAt?: string;
  readonly usedTokens: number;
  readonly driver?: string;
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
        status: "completed",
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
    messages: [{ id: "m1", text: input.text }],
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

describe("antigravityEarlyCompactionStep", () => {
  it("saves a compaction once the context reaches the chosen size", () => {
    expect(
      antigravityEarlyCompactionStep(
        records({ text: "hi", compactAt: "300000", usedTokens: 310_000 }),
      ),
    ).toEqual({ runId: "r1", step: "save" });
    expect(
      antigravityEarlyCompactionStep(
        records({ text: "hi", compactAt: "300000", usedTokens: 200_000 }),
      ),
    ).toBe(null);
  });

  it("loads the saved compaction after /compact-file, and stops after loading", () => {
    expect(
      antigravityEarlyCompactionStep(
        records({ text: "/compact-file", compactAt: "300000", usedTokens: 320_000 }),
      ),
    ).toEqual({ runId: "r1", step: "load" });
    expect(
      antigravityEarlyCompactionStep(
        records({ text: "/load-compaction Note", compactAt: "300000", usedTokens: 400_000 }),
      ),
    ).toBe(null);
  });

  it("leaves Default, the full window, and other harnesses to their own compaction", () => {
    expect(antigravityEarlyCompactionStep(records({ text: "hi", usedTokens: 500_000 }))).toBe(null);
    expect(
      antigravityEarlyCompactionStep(
        records({ text: "hi", compactAt: "512000", usedTokens: 512_000 }),
      ),
    ).toBe(null);
    expect(
      antigravityEarlyCompactionStep(
        records({ text: "hi", compactAt: "300000", usedTokens: 310_000, driver: "claudeAgent" }),
      ),
    ).toBe(null);
  });
});

describe("antigravityEarlyCompactionSteerTarget", () => {
  const running = (input: Parameters<typeof records>[0]) => {
    const base = records(input);
    return { ...base, runs: base.runs.map((run) => ({ ...run, status: "running" })) } as typeof base;
  };
  const steerMessage = { id: earlyCompactionMessageId("t", "r1", "steer"), text: "x" };

  it("steers a running reply once it crosses the chosen size, only once", () => {
    const over = running({ text: "hi", compactAt: "300000", usedTokens: 310_000 });
    expect(antigravityEarlyCompactionSteerTarget(over)).toBe("r1");
    expect(
      antigravityEarlyCompactionSteerTarget(
        running({ text: "hi", compactAt: "300000", usedTokens: 200_000 }),
      ),
    ).toBe(null);
    expect(
      antigravityEarlyCompactionSteerTarget({
        ...over,
        messages: [...over.messages, steerMessage],
      } as typeof over),
    ).toBe(null);
  });

  it("loads after a run that took the steer, and does not save again", () => {
    const done = records({ text: "hi", compactAt: "300000", usedTokens: 330_000 });
    expect(
      antigravityEarlyCompactionStep({
        ...done,
        messages: [...done.messages, steerMessage],
      } as typeof done),
    ).toEqual({ runId: "r1", step: "load" });
  });
});
