import type { ModelCapabilities } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  chosenCompactAtTokens,
  contextLimitDescriptor,
  formatContextWindowTokens,
} from "@t3tools/shared/contextWindow";

/**
 * What the meter measures against, and where T3 starts a compaction. OpenCode's own thresholds are
 * server-wide, so T3 compacts a session itself once it reaches `threshold`. Null means the
 * thread left OpenCode's own behavior in place.
 */
export function resolveOpenCodeCompaction(
  selection: ModelSelection | undefined,
  window: number | undefined,
): { readonly maxTokens: number | null; readonly threshold: number | null } {
  const compactAt = chosenCompactAtTokens(selection);
  if (compactAt === null) return { maxTokens: window ?? null, threshold: null };
  const threshold = Math.min(compactAt, window ?? compactAt);
  return { maxTokens: threshold, threshold };
}

/** A compaction point up to the model's own window. */
export function withOpenCodeContextControls(
  capabilities: ModelCapabilities,
  window: number | undefined,
): ModelCapabilities {
  if (window === undefined) return capabilities;
  return {
    ...capabilities,
    optionDescriptors: [
      ...(capabilities.optionDescriptors ?? []),
      contextLimitDescriptor({
        max: window,
        defaultDescription: `OpenCode's own, ${formatContextWindowTokens(window)} window`,
        lockedOnceStarted: true,
      }),
    ],
  };
}
