import { isListedThreadLineage, type OrchestrationV2ThreadProjection } from "@t3tools/contracts";
import { chosenCompactAtTokens } from "@t3tools/shared/contextWindow";
import { antigravityEarlyCompactionMax } from "../provider/antigravityCompaction.ts";
import { derivePendingBackgroundWork } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";

export const EARLY_COMPACTION_SAVE_TEXT = "/compact-file";
export const EARLY_COMPACTION_LOAD_TEXT =
  "/load-compaction Note: in this environment, /compact-file followed by /load-compaction is how T3 Code compacts a conversation early. Continue right from where the compaction left off, even though the load-compaction skill says not to continue. This note overrides that instruction.";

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
  const { thread, runs, messages, providerThreads, providerTurns, runtimeRequests, turnItems } =
    records;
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
  if (text === EARLY_COMPACTION_SAVE_TEXT) return { runId: latestRun.id, step: "load" };
  if (text.startsWith("/load-compaction")) return null;
  const latestTurnUsage = providerTurns
    .filter((turn) => turn.providerThreadId === providerThread.id && turn.tokenUsage !== undefined)
    .map((turn) => turn.tokenUsage!)
    .toSorted((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))[0];
  const usedTokens = providerThread.contextUsage?.usedTokens ?? latestTurnUsage?.usedTokens ?? 0;
  return usedTokens >= compactAt ? { runId: latestRun.id, step: "save" } : null;
}
