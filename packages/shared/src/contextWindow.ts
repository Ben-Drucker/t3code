import type { ModelSelection, SelectProviderOptionDescriptor } from "@t3tools/contracts";

import { getModelSelectionStringOptionValue } from "./model.ts";

export const CONTEXT_LIMIT_OPTION = "contextLimit";
/** The slider snaps at multiples of this. */
const CONTEXT_LIMIT_SNAP_TOKENS = 50_000;
const CONTEXT_LIMIT_MIN_TOKENS = 10_000;

/** Snap points below `max`, then `max` itself. */
function contextLimitSnapPoints(max: number): number[] {
  const points: number[] = [];
  for (let tokens = CONTEXT_LIMIT_SNAP_TOKENS; tokens < max; tokens += CONTEXT_LIMIT_SNAP_TOKENS)
    points.push(tokens);
  return [...points, max];
}

/**
 * The one context control: the thread compacts on the first request after its context reaches
 * the chosen count. Default leaves the agent's own threshold.
 */
export function contextLimitDescriptor(input: {
  readonly max: number;
  readonly defaultDescription?: string;
  readonly lockedOnceStarted?: boolean;
}): SelectProviderOptionDescriptor {
  const max = Math.max(CONTEXT_LIMIT_MIN_TOKENS, Math.floor(input.max));
  return {
    id: CONTEXT_LIMIT_OPTION,
    label: "Compact at",
    type: "select",
    ...(input.lockedOnceStarted ? { lockedOnceStarted: true } : {}),
    tokenRange: { min: CONTEXT_LIMIT_MIN_TOKENS, max },
    options: [
      {
        id: "default",
        label: "Default",
        isDefault: true,
        ...(input.defaultDescription ? { description: input.defaultDescription } : {}),
      },
      ...contextLimitSnapPoints(max).map((tokens) => ({
        id: String(tokens),
        label: formatContextWindowTokens(tokens),
      })),
    ],
  };
}

/** The token count a thread chose to compact at, or null for the agent's own threshold. */
export function chosenCompactAtTokens(selection: ModelSelection | undefined): number | null {
  const value = Number(getModelSelectionStringOptionValue(selection, CONTEXT_LIMIT_OPTION));
  return Number.isInteger(value) && value > 0 ? value : null;
}

export function formatContextWindowTokens(value: number | null): string {
  if (value === null || !Number.isFinite(value)) {
    return "0";
  }
  if (value < 1_000) {
    return `${Math.round(value)}`;
  }
  if (value < 10_000) {
    return `${(value / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  }
  if (value < 999_500) {
    return `${Math.round(value / 1_000)}K`;
  }
  return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}
