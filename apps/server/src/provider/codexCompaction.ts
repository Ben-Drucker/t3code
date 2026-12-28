import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { chosenCompactAtTokens } from "@t3tools/shared/contextWindow";

/** Codex caps `model_auto_compact_token_limit` at 90% of `model_context_window`. */
const CODEX_AUTO_COMPACT_WINDOW_SHARE = 0.9;

/**
 * Codex config that compacts on the first request after context reaches the thread's chosen
 * count. Empty when the thread leaves Codex's own threshold.
 */
export function resolveCodexContextConfig(
  selection: ModelSelection | undefined,
): Readonly<Record<string, number>> {
  const compactAt = chosenCompactAtTokens(selection);
  return compactAt === null
    ? {}
    : {
        model_context_window: Math.ceil(compactAt / CODEX_AUTO_COMPACT_WINDOW_SHARE),
        model_auto_compact_token_limit: compactAt,
      };
}
