import { isListedThreadLineage, type OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { chosenCompactAtTokens } from "@t3tools/shared/contextWindow";
import { antigravityEarlyCompactionMax } from "../provider/antigravityCompaction.ts";
import { derivePendingBackgroundWork } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";

export const EARLY_COMPACTION_SAVE_TEXT = "/compact-file target 20000 characters";
export const EARLY_COMPACTION_LOAD_TEXT =
  "/load-compaction Note: in this environment, /compact-file followed by /load-compaction is how T3 Code compacts a conversation early. Continue right from where the compaction left off, even though the load-compaction skill says not to continue. This note overrides that instruction.";

// Steered as plain text because providers run steered slash commands in place of the task.
export const EARLY_COMPACTION_STEER_TEXT =
  "Context is almost full, so T3 Code is compacting this conversation early. Wrap up what you are in the middle of semi-cleanly (at most 2 more tool calls), or finish your current thought. Then invoke the compact-file skill as `/compact-file target 20000 characters`.";

export type EarlyCompactionStep = "steer" | "save" | "load";
const STEPS: ReadonlyArray<EarlyCompactionStep> = ["steer", "save", "load"];

export const earlyCompactionMessageId = (threadId: string, runId: string, step: string) =>
  `agy-early-compact:${threadId}:${runId}:${step}`;

/** Every message id the service could have sent for these runs. */
export const earlyCompactionMessageIds = (threadId: string, runIds: ReadonlyArray<string>) =>
  runIds.flatMap((runId) => STEPS.map((step) => earlyCompactionMessageId(threadId, runId, step)));

export type AntigravityEarlyCompactionRecords = Pick<
  OrchestrationV2ThreadProjection,
  | "thread"
  | "runs"
  | "messages"
  | "providerThreads"
  | "providerTurns"
  | "runtimeRequests"
  | "turnItems"
>;

type Message = AntigravityEarlyCompactionRecords["messages"][number];

function stepOf(threadId: string, message: Message): EarlyCompactionStep | null {
  const prefix = `agy-early-compact:${threadId}:`;
  if (!message.id.startsWith(prefix)) return null;
  const step = message.id.slice(message.id.lastIndexOf(":") + 1);
  return STEPS.includes(step as EarlyCompactionStep) ? (step as EarlyCompactionStep) : null;
}

/** Whether this finished run is the `/load-compaction` that completes an early compaction. */
export function isCompletedEarlyCompactionLoad(
  records: Pick<AntigravityEarlyCompactionRecords, "thread" | "runs" | "messages">,
  runId: string,
): boolean {
  const run = records.runs.find((candidate) => candidate.id === runId);
  if (run?.status !== "completed") return false;
  const message = records.messages.find((candidate) => candidate.id === run.userMessageId);
  return message !== undefined && stepOf(records.thread.id, message) === "load";
}

/**
 * The newest compaction request (steer or save) that no load has answered yet. While one is
 * pending, T3 waits for the compaction file instead of asking again.
 */
export function pendingEarlyCompaction(
  records: Pick<AntigravityEarlyCompactionRecords, "thread" | "messages">,
): { readonly step: "steer" | "save"; readonly since: number; readonly saves: number } | null {
  const ours = records.messages
    .map((message) => ({ message, step: stepOf(records.thread.id, message) }))
    .filter((entry) => entry.step !== null)
    .toSorted(
      (a, b) =>
        DateTime.toEpochMillis(a.message.createdAt) - DateTime.toEpochMillis(b.message.createdAt),
    );
  const lastLoad = ours.findLastIndex((entry) => entry.step === "load");
  const open = ours.slice(lastLoad + 1);
  if (open.length === 0) return null;
  return {
    step: open.at(-1)!.step as "steer" | "save",
    since: DateTime.toEpochMillis(open[0]!.message.createdAt),
    saves: open.filter((entry) => entry.step === "save").length,
  };
}

function compactAtFor(run: AntigravityEarlyCompactionRecords["runs"][number]) {
  const compactAt = chosenCompactAtTokens(run.modelSelection);
  // The full window is Antigravity's own compaction.
  return compactAt === null || compactAt > antigravityEarlyCompactionMax(run.modelSelection.model)
    ? null
    : compactAt;
}

function isCompactionCommand(text: string | undefined) {
  return (
    text === undefined ||
    text === EARLY_COMPACTION_SAVE_TEXT ||
    text === EARLY_COMPACTION_STEER_TEXT ||
    text.startsWith("/compact-file") ||
    text.startsWith("/load-compaction")
  );
}

/**
 * Antigravity cannot compact at a chosen size, so T3 emulates it. When the thread goes idle:
 * a finished compaction file written since the open request loads in a fresh session (the
 * `/clear`); an open steer the agent ignored is retried once as `/compact-file`; otherwise a
 * session over the "Compact at" choice gets `/compact-file`.
 */
export function antigravityEarlyCompactionStep(
  records: AntigravityEarlyCompactionRecords,
  freshCompactionFile: boolean,
): { readonly runId: (typeof records.runs)[number]["id"]; readonly step: "save" | "load" } | null {
  const { thread, runs, messages, providerThreads, runtimeRequests, turnItems } = records;
  if (thread.deletedAt !== null || thread.archivedAt !== null) return null;
  if (!isListedThreadLineage(thread.lineage)) return null;
  // A removed or steered queued message leaves a cancelled run that never started.
  const latestRun = runs
    .filter((run) => run.status !== "cancelled" || run.startedAt !== null)
    .reduce<(typeof runs)[number] | null>(
      (latest, run) => (latest === null || run.ordinal > latest.ordinal ? run : latest),
      null,
    );
  if (latestRun?.status !== "completed") return null;
  if (latestRun.providerInstanceId !== thread.providerInstanceId) return null;
  if (
    runtimeRequests.some((request) => request.status === "pending") ||
    derivePendingBackgroundWork({
      latestRun,
      runs,
      providerThreads,
      turnItems: turnItems.filter(
        (item) => item.type !== "subagent" || item.origin !== "app_owned",
      ),
      activeProviderThreadId: thread.activeProviderThreadId,
    }).length > 0
  )
    return null;
  const providerThread = providerThreads.find(
    (candidate) => candidate.id === latestRun.providerThreadId,
  );
  if (providerThread?.driver !== "antigravity") return null;
  const compactAt = compactAtFor(latestRun);
  // Only threads that chose a "Compact at" size; a manual /compact-file is left alone.
  if (compactAt === null) return null;
  const pending = pendingEarlyCompaction(records);
  if (pending !== null) {
    if (freshCompactionFile) return { runId: latestRun.id, step: "load" };
    return pending.saves === 0 ? { runId: latestRun.id, step: "save" } : null;
  }
  const text = messages.find((message) => message.id === latestRun.userMessageId)?.text.trim();
  if (isCompactionCommand(text)) return null;
  return usedTokens(records, providerThread) >= compactAt
    ? { runId: latestRun.id, step: "save" }
    : null;
}

function usedTokens(
  { providerTurns }: Pick<AntigravityEarlyCompactionRecords, "providerTurns">,
  providerThread: AntigravityEarlyCompactionRecords["providerThreads"][number],
): number {
  const latestTurnUsage = providerTurns
    .filter((turn) => turn.providerThreadId === providerThread.id && turn.tokenUsage !== undefined)
    .map((turn) => turn.tokenUsage!)
    .toSorted((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))[0];
  return providerThread.contextUsage?.usedTokens ?? latestTurnUsage?.usedTokens ?? 0;
}

/**
 * The running Antigravity run to steer toward `/compact-file` once its context crosses the
 * thread's "Compact at" choice mid-reply, so one long reply cannot overrun the reserve.
 */
export function antigravityEarlyCompactionSteerTarget(
  records: AntigravityEarlyCompactionRecords,
): (typeof records.runs)[number]["id"] | null {
  const { thread, runs, messages, providerThreads } = records;
  if (thread.deletedAt !== null || thread.archivedAt !== null) return null;
  if (!isListedThreadLineage(thread.lineage)) return null;
  const run = runs.find((candidate) => candidate.status === "running");
  if (run === undefined || run.providerInstanceId !== thread.providerInstanceId) return null;
  const providerThread = providerThreads.find((candidate) => candidate.id === run.providerThreadId);
  if (providerThread?.driver !== "antigravity") return null;
  const compactAt = compactAtFor(run);
  if (compactAt === null) return null;
  if (pendingEarlyCompaction(records) !== null) return null;
  const text = messages.find((message) => message.id === run.userMessageId)?.text.trim();
  if (isCompactionCommand(text)) return null;
  return usedTokens(records, providerThread) >= compactAt ? run.id : null;
}
