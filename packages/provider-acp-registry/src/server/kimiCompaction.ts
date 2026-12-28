import type { ModelCapabilities } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  CONTEXT_LIMIT_OPTION,
  chosenCompactAtTokens,
  contextLimitDescriptor,
} from "@t3tools/shared/contextWindow";

/** Kimi compacts this far short of its window when `reserved_context_size` is not configured. */
export const KIMI_DEFAULT_RESERVED_TOKENS = 50_000;
const KIMI_MAX_WINDOW_TOKENS = 375_000;

/** `reserved_context_size` from the `[loop_control]` table of Kimi's config.toml, if set. */
export function parseKimiReservedTokens(configText: string): number | undefined {
  let inLoopControl = false;
  for (const line of configText.split("\n")) {
    if (/^\s*\[/.test(line)) inLoopControl = /^\s*\[loop_control\]\s*$/.test(line);
    else if (inLoopControl) {
      const match = /^\s*reserved_context_size\s*=\s*(\d+)/.exec(line);
      if (match !== null) return Number(match[1]);
    }
  }
  return undefined;
}

/** The compaction point chosen for the thread, or null when it is left on Default. */
export const kimiChosenLimit = chosenCompactAtTokens;

/**
 * Kimi compacts at its window minus `reserved_context_size`, and reads the window from
 * `KIMI_MODEL_MAX_CONTEXT_SIZE` when it launches, so the window is the chosen point plus the reserve.
 */
export function kimiLaunchEnvironment(
  selection: ModelSelection | undefined,
  reservedTokens: number,
): Readonly<Record<string, string>> {
  const compactAt = kimiChosenLimit(selection);
  if (compactAt === null) return {};
  return {
    KIMI_MODEL_MAX_CONTEXT_SIZE: String(
      Math.min(compactAt + reservedTokens, KIMI_MAX_WINDOW_TOKENS),
    ),
  };
}

/** Appends the context control, which only takes effect when the thread's Kimi process launches. */
export function withKimiContextControls(capabilities: ModelCapabilities): ModelCapabilities {
  const descriptors = (capabilities.optionDescriptors ?? []).filter(
    (descriptor) => descriptor.id !== "compactBuffer",
  );
  if (descriptors.some((descriptor) => descriptor.id === CONTEXT_LIMIT_OPTION))
    return { ...capabilities, optionDescriptors: descriptors };
  return {
    ...capabilities,
    optionDescriptors: [
      ...descriptors,
      contextLimitDescriptor({
        max: KIMI_MAX_WINDOW_TOKENS - KIMI_DEFAULT_RESERVED_TOKENS,
        defaultDescription: "Kimi's own reserve",
        lockedOnceStarted: true,
      }),
    ],
  };
}
