import type { ModelCapabilities } from "@t3tools/contracts/model";
import { contextLimitDescriptor } from "@t3tools/shared/contextWindow";

export function antigravityContextWindow(model: string): number {
  return /(?:^|[^a-z0-9])gemini[- _.]?4(?:[^0-9]|$)/i.test(model) ? 512_000 : 256_000;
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
      // Applied at launch through AGY_CLI_AUTO_COMPACT_OVERRIDE; see AntigravityAdapterV2.
      contextLimitDescriptor({
        max: contextWindow,
        defaultDescription: "Antigravity's own compaction",
      }),
    ],
  };
}
