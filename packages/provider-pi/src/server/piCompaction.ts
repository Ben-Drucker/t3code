import type { ModelCapabilities } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  chosenCompactAtTokens,
  contextLimitDescriptor,
  formatContextWindowTokens,
} from "@t3tools/shared/contextWindow";

/**
 * What the meter measures against, and the token count where Pi should compact. Null threshold
 * means the thread left Pi's own `contextWindow - reserveTokens` in place.
 */
export function resolvePiCompaction(
  selection: ModelSelection | undefined,
  window: number | null,
): { readonly maxTokens: number | null; readonly threshold: number | null } {
  const compactAt = chosenCompactAtTokens(selection);
  if (compactAt === null) return { maxTokens: window, threshold: null };
  const threshold = Math.min(compactAt, window ?? compactAt);
  return { maxTokens: threshold, threshold };
}

/** A compaction point up to the model's own window. */
export function withPiContextControls(
  capabilities: ModelCapabilities,
  window: number | undefined,
): ModelCapabilities {
  if (window === undefined || window <= 0) return capabilities;
  return {
    ...capabilities,
    optionDescriptors: [
      ...(capabilities.optionDescriptors ?? []),
      contextLimitDescriptor({
        max: window,
        defaultDescription: `Pi's own, ${formatContextWindowTokens(window)} window`,
      }),
    ],
  };
}

/** A Pi model record's positive `contextWindow`. */
export function piModelContextWindow(model: unknown): number | undefined {
  if (typeof model !== "object" || model === null) return undefined;
  const value = (model as { readonly contextWindow?: unknown }).contextWindow;
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}
