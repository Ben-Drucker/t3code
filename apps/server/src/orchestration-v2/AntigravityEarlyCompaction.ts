import { isListedThreadLineage, type OrchestrationV2ThreadProjection } from "@t3tools/contracts";
import { chosenCompactAtTokens } from "@t3tools/shared/contextWindow";
import { antigravityEarlyCompactionMax } from "../provider/antigravityCompaction.ts";
import { derivePendingBackgroundWork } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";

export const EARLY_COMPACTION_SAVE_TEXT = "/compact-file";
export const EARLY_COMPACTION_LOAD_TEXT =
  "/load-compaction Note: in this environment, /compact-file followed by /load-compaction is how T3 Code compacts a conversation early. Continue right from where the compaction left off, even though the load-compaction skill says not to continue. This note overrides that instruction.";

// Steered as plain text because providers run steered slash commands in place of the task.
export const EARLY_COMPACTION_STEER_TEXT =
  "Context is almost full, so T3 Code is compacting this conversation early. Wrap up what you are in the middle of semi-cleanly (at most 2 more tool calls), or finish your current thought. Then invoke the compact-file skill (/compact-file) with no arguments.";

export const earlyCompactionMessageId = (threadId: string, runId: string, step: string) =>
  `agy-early-compact:${threadId}:${runId}:${step}`;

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

/**
 * Antigravity cannot compact at a chosen size, so T3 emulates it: once a completed run leaves the
 * session at or above the thread's "Compact at" choice, it sends `/compact-file`; when that run
 * completes, it sends `/load-compaction` in a fresh session (the `/clear`).
 */
export function antigravityEarlyCompactionStep(
  records: AntigravityEarlyCompactionRecords,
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
  // Only threads that chose a "Compact at" size; a manual /compact-file is left alone.
  const compactAt = chosenCompactAtTokens(latestRun.modelSelection);
  // The full window is Antigravity's own compaction.
  if (
    compactAt === null ||
    compactAt > antigravityEarlyCompactionMax(latestRun.modelSelection.model)
  )
    return null;
  const text = messages.find((message) => message.id === latestRun.userMessageId)?.text.trim();
  if (text === undefined) return null;
  if (text === EARLY_COMPACTION_SAVE_TEXT || text === EARLY_COMPACTION_STEER_TEXT)
    return { runId: latestRun.id, step: "load" };
  if (text.startsWith("/load-compaction")) return null;
  // A mid-reply steer that joined this run already asked for the compaction file.
  const steerId = earlyCompactionMessageId(thread.id, latestRun.id, "steer");
  if (messages.some((message) => message.id === steerId)) {
    const queuedAsOwnRun = runs.some((run) => run.userMessageId === steerId);
    return queuedAsOwnRun ? null : { runId: latestRun.id, step: "load" };
  }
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
  const compactAt = chosenCompactAtTokens(run.modelSelection);
  if (compactAt === null || compactAt > antigravityEarlyCompactionMax(run.modelSelection.model))
    return null;
  const text = messages.find((message) => message.id === run.userMessageId)?.text.trim();
  if (
    text === undefined ||
    text === EARLY_COMPACTION_SAVE_TEXT ||
    text === EARLY_COMPACTION_STEER_TEXT ||
    text.startsWith("/load-compaction")
  )
    return null;
  const steerId = earlyCompactionMessageId(thread.id, run.id, "steer");
  if (messages.some((message) => message.id === steerId)) return null;
  return usedTokens(records, providerThread) >= compactAt ? run.id : null;
}
