import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { chosenCompactAtTokens } from "@t3tools/shared/contextWindow";

/**
 * Claude Code 2.1.337 compacts once context reaches `window - min(maxOutputTokens, 20K) - 13K`;
 * every catalog model allows at least 20K output tokens.
 */
export const CLAUDE_AUTO_COMPACT_RESERVE_TOKENS = 33_000;
/** Claude raises a configured window below this up to it. */
const CLAUDE_MIN_AUTO_COMPACT_WINDOW = 100_000;
/** Claude's window less the output reserve, which `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` is a share of. */
const CLAUDE_OUTPUT_RESERVE_TOKENS = 20_000;
const FALLBACK_WINDOW_TOKENS = 1_000_000;

export interface ClaudeCompaction {
  /** What the meter measures against. */
  readonly maxTokens: number;
  /** The auto-compact window to give Claude. */
  readonly window: number;
  /**
   * `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE`, for a compaction point below what the minimum window
   * reaches; Claude compacts at `floor(effectiveWindow * pct / 100)` when that is lower.
   */
  readonly pctOverride: string | null;
  readonly autoCompactThreshold: number;
}

/** The largest compaction point Claude can honor on a model with this window. */
export function claudeMaxCompactAt(catalogTokens: number | null): number {
  return (catalogTokens ?? FALLBACK_WINDOW_TOKENS) - CLAUDE_AUTO_COMPACT_RESERVE_TOKENS;
}

/** Settings that make Claude compact on the first request after context reaches `compactAt`. */
export function resolveClaudeCompaction(input: {
  readonly compactAt: number;
  readonly catalogTokens: number | null;
}): ClaudeCompaction {
  const cap = input.catalogTokens ?? FALLBACK_WINDOW_TOKENS;
  const compactAt = Math.min(input.compactAt, claudeMaxCompactAt(input.catalogTokens));
  const window = Math.min(
    Math.max(compactAt + CLAUDE_AUTO_COMPACT_RESERVE_TOKENS, CLAUDE_MIN_AUTO_COMPACT_WINDOW),
    cap,
  );
  const reached = window - CLAUDE_AUTO_COMPACT_RESERVE_TOKENS;
  const effective = window - CLAUDE_OUTPUT_RESERVE_TOKENS;
  return {
    maxTokens: compactAt,
    window,
    // Half a token above the target keeps Claude's floor() on it despite float rounding.
    pctOverride: compactAt < reached ? String(((compactAt + 0.5) * 100) / effective) : null,
    autoCompactThreshold: compactAt,
  };
}

/** The thread's chosen compaction point, or null to leave Claude's own. */
export function claudeSelectedCompactAt(selection: ModelSelection | undefined) {
  return chosenCompactAtTokens(selection);
}
