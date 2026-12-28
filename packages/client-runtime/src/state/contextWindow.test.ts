import { CONTEXT_LIMIT_OPTION } from "@t3tools/shared/contextWindow";
import { ProviderThreadId, RunId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import {
  CLAUDE_RESUME_COMPACTION_NEVER_ANSWER,
  formatClaudeResumeCompactionQuestion,
} from "@t3tools/shared/claudeCompaction";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  compactBeforeSendTokens,
  countCompletedCompactions,
  latestProviderTurnTokenUsage,
  withChosenCompactAt,
} from "./contextWindow.ts";
import type { ThreadStructure } from "./models.ts";
import { v2Projection } from "./orchestrationV2TestFixtures.ts";

const claude = ProviderInstanceId.make("claudeAgent");
const claudeWork = ProviderInstanceId.make("claude_work");
const claudeOtherHome = ProviderInstanceId.make("claude_other_home");
const codex = ProviderInstanceId.make("codex");
const lastTurnAt = "2026-10-30T14:23:02.000Z";
const returnedAt = "2026-10-30T23:03:21.000Z";

function sendInput(
  overrides: {
    readonly usedTokens?: number;
    readonly promptCacheTtlMs?: number;
    readonly now?: string;
    readonly settings?: Partial<ServerSettings>;
    readonly source?: ProviderInstanceId;
    readonly selected?: ProviderInstanceId;
    readonly onlyEarlierConversationUsage?: boolean;
    readonly unstartedFork?: boolean;
    readonly slashCommands?: ReadonlyArray<string>;
    readonly dismissed?: boolean;
    readonly heldQueue?: boolean;
    readonly pendingRequest?: boolean;
    readonly onlyCompactMessages?: boolean;
    readonly promptOutsideWindow?: boolean;
    readonly text?: string;
    readonly threadIdle?: boolean;
    readonly rewound?: boolean;
  } = {},
) {
  const source = overrides.source ?? claude;
  const sourceSelection = {
    instanceId: source,
    model: source === codex ? "gpt-5.4" : "claude-opus-4-6",
  };
  const providers = [
    { instanceId: claude, driver: "claudeAgent", groupKey: "claude:~/.claude" },
    { instanceId: claudeWork, driver: "claudeAgent", groupKey: "claude:~/.claude" },
    { instanceId: claudeOtherHome, driver: "claudeAgent", groupKey: "claude:~/.claude-other" },
    { instanceId: codex, driver: "codex", groupKey: "codex:~/.codex" },
  ].map(({ instanceId, driver, groupKey }) => ({
    instanceId,
    driver: ProviderDriverKind.make(driver),
    continuation: { groupKey },
    slashCommands: (overrides.slashCommands ?? ["compact"]).map((name) => ({ name })),
  })) as unknown as ReadonlyArray<ServerProvider>;
  const providerThread = (id: string) => ({
    id: ProviderThreadId.make(id),
    driver: providers.find((provider) => provider.instanceId === source)!.driver,
    providerInstanceId: source,
    contextUsage: null,
    updatedAt: DateTime.makeUnsafe(lastTurnAt),
  });
  const visibleTurnItems =
    overrides.promptOutsideWindow === true
      ? [{ item: { type: "assistant_message", text: "Build fixed" } }]
      : [
          {
            item: {
              type: "user_message",
              runId: RunId.make("run-1"),
              text: overrides.onlyCompactMessages === true ? "/compact" : "Fix the build",
              attachments: [],
            },
          },
        ];
  const projection = {
    ...v2Projection,
    thread: {
      ...v2Projection.thread,
      providerInstanceId: source,
      modelSelection: sourceSelection,
      activeProviderThreadId: ProviderThreadId.make("provider-thread-current"),
    },
    providerThreads: [
      providerThread("provider-thread-earlier"),
      providerThread("provider-thread-current"),
    ],
    providerTurns: [
      {
        providerThreadId: ProviderThreadId.make(
          overrides.onlyEarlierConversationUsage === true
            ? "provider-thread-earlier"
            : "provider-thread-current",
        ),
        runAttemptId: "attempt-1",
        tokenUsage: {
          usedTokens: overrides.usedTokens ?? 293_611,
          updatedAt: lastTurnAt,
          ...(overrides.promptCacheTtlMs === undefined
            ? {}
            : { promptCacheTtlMs: overrides.promptCacheTtlMs }),
        },
      },
    ],
    runs: [
      {
        id: RunId.make("run-1"),
        ordinal: 1,
        providerInstanceId: source,
        modelSelection: sourceSelection,
        status: overrides.rewound === true ? "rolled_back" : "completed",
        startedAt: "2026-10-30T14:20:00.000Z",
        contextHandoffId: null,
      },
      ...(overrides.heldQueue === true
        ? [{ id: RunId.make("queued-run"), status: "queued", queueHeld: true, startedAt: null }]
        : []),
    ],
    attempts: [{ id: "attempt-1", runId: RunId.make("run-1") }],
    runtimeRequests: [
      ...(overrides.dismissed === true
        ? [
            {
              kind: "user_input",
              status: "resolved",
              answers: {
                [formatClaudeResumeCompactionQuestion({
                  ageMinutes: 90,
                  estimatedTokens: 250_000,
                })]: CLAUDE_RESUME_COMPACTION_NEVER_ANSWER,
              },
            },
          ]
        : []),
      ...(overrides.pendingRequest === true ? [{ kind: "approval", status: "pending" }] : []),
    ],
    visibleTurnItems,
  } as unknown as ThreadStructure;
  if (overrides.unstartedFork === true) {
    Object.assign(projection, {
      thread: {
        ...projection.thread,
        activeProviderThreadId: null,
        forkedFrom: { type: "run", threadId: "source-thread", runId: "source-run" },
      },
      runs: [],
      providerThreads: [],
      providerTurns: [],
      contextTransfers: [
        {
          type: "fork",
          targetThreadId: projection.thread.id,
          sourceThreadId: "source-thread",
          sourcePoint: { runId: "source-run" },
          sourceProviderInstanceId: source,
          status: "pending",
          sourceTokenUsage: { usedTokens: 293_611, updatedAt: lastTurnAt },
        },
      ],
    });
  }
  const selected = overrides.selected ?? claude;
  return {
    projection,
    visibleTurnItems: visibleTurnItems as never,
    selection: {
      instanceId: selected,
      model: selected === codex ? "gpt-5.4" : "claude-opus-4-6",
    },
    providers,
    settings: { ...DEFAULT_SERVER_SETTINGS, ...overrides.settings },
    text: overrides.text ?? "back again",
    threadIdle: overrides.threadIdle ?? true,
    now: overrides.now ?? returnedAt,
  };
}

describe("compactBeforeSendTokens", () => {
  it.each(["onReturn", "beforeCacheExpires"] as const)(
    "never offers to compact, even with %s saved",
    (idleCompaction) => {
      expect(compactBeforeSendTokens(sendInput({ settings: { idleCompaction } }))).toBeNull();
    },
  );
});

it("keeps newer child usage out of the active parent meter", () => {
  const parent = ProviderThreadId.make("parent");
  const parentUsage = { usedTokens: 100, updatedAt: lastTurnAt };
  expect(
    latestProviderTurnTokenUsage(
      [
        { providerThreadId: parent, tokenUsage: parentUsage },
        {
          providerThreadId: ProviderThreadId.make("child"),
          tokenUsage: { usedTokens: 900, updatedAt: returnedAt },
        },
      ],
      { ...v2Projection, thread: { ...v2Projection.thread, activeProviderThreadId: parent } },
    ),
  ).toEqual(parentUsage);
});

describe("countCompletedCompactions", () => {
  it("counts completed compactions from every provider thread and nothing else", () => {
    const entries = [
      { item: { type: "compaction", status: "completed", providerThreadId: "a", ordinal: 1 } },
      { item: { type: "compaction", status: "running", providerThreadId: "b", ordinal: 2 } },
      { item: { type: "compaction", status: "completed", providerThreadId: "b", ordinal: 3 } },
      { item: { type: "assistant_message", status: "completed", ordinal: 4 } },
    ] as unknown as Parameters<typeof countCompletedCompactions>[0];
    expect(countCompletedCompactions(entries)).toBe(2);
  });

  it("adds only compactions past the server's tally", () => {
    const entries = [
      { item: { type: "compaction", status: "completed", ordinal: 3 } },
      { item: { type: "compaction", status: "completed", ordinal: 9 } },
    ] as unknown as Parameters<typeof countCompletedCompactions>[0];
    expect(countCompletedCompactions(entries, { count: 5, throughOrdinal: 7 })).toBe(6);
  });
});

describe("withChosenCompactAt", () => {
  const reported = { autoCompactThreshold: 400_000 } as NonNullable<
    Parameters<typeof withChosenCompactAt>[0]
  >;
  const selection = (value?: string) => ({
    instanceId: claude,
    model: "claude-opus-4-6",
    ...(value ? { options: [{ id: CONTEXT_LIMIT_OPTION, value }] } : {}),
  });

  it.each([
    { name: "takes a newly chosen count", now: "200000", sent: "400000", expected: 200_000 },
    { name: "drops the old choice on Default", now: undefined, sent: "400000", expected: null },
    { name: "keeps the agent's own threshold", now: undefined, sent: undefined, expected: 400_000 },
  ])("$name", ({ now, sent, expected }) => {
    expect(
      withChosenCompactAt(reported, selection(now), selection(sent))?.autoCompactThreshold,
    ).toBe(expected);
  });
});
