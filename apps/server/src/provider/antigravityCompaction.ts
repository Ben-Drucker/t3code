import type { ModelCapabilities } from "@t3tools/contracts";
import { contextLimitDescriptor } from "@t3tools/shared/contextWindow";

export function antigravityContextWindow(model: string): number {
  return /(?:^|[^a-z0-9])gemini[- _.]?4(?:[^0-9]|$)/i.test(model) ? 512_000 : 256_000;
}

/** Room left for the agent to write its /compact-file summary before the native limit. */
export const ANTIGRAVITY_COMPACT_FILE_RESERVE_TOKENS = 48_000;

/** The largest "Compact at" T3 emulates; the window itself leaves Antigravity's own compaction. */
export function antigravityEarlyCompactionMax(model: string): number {
  return antigravityContextWindow(model) - ANTIGRAVITY_COMPACT_FILE_RESERVE_TOKENS;
}

export function withAntigravityContextControls(
  capabilities: ModelCapabilities,
  model: string,
): ModelCapabilities {
  const contextWindow = antigravityContextWindow(model);
  return {
    ...capabilities,
    optionDescriptors: [
      ...(capabilities.optionDescriptors ?? []).filter(
        (descriptor) => descriptor.id !== "contextLimit" && descriptor.id !== "compactBuffer",
      ),
      // T3 emulates this with /compact-file and /load-compaction; see AntigravityEarlyCompaction.
      contextLimitDescriptor({
        max: contextWindow,
        jumpAbove: antigravityEarlyCompactionMax(model),
        defaultDescription: "Antigravity's own compaction",
      }),
    ],
  };
}
