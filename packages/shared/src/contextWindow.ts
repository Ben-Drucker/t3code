import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  ProviderOptionDescriptor,
  ProviderOptionSelection,
  SelectProviderOptionDescriptor,
} from "@t3tools/contracts/model";

import { getModelSelectionStringOptionValue } from "./model.ts";

export const CONTEXT_LIMIT_OPTION = "contextLimit";
/** The slider snaps at multiples of this. */
const CONTEXT_LIMIT_SNAP_TOKENS = 50_000;
const CONTEXT_LIMIT_MIN_TOKENS = 10_000;

/** Snap points below `max`, then `max` itself. */
function contextLimitSnapPoints(max: number, jumpAbove?: number): number[] {
  const top = jumpAbove ?? max;
  const points: number[] = [];
  for (let tokens = CONTEXT_LIMIT_SNAP_TOKENS; tokens < top; tokens += CONTEXT_LIMIT_SNAP_TOKENS)
    points.push(tokens);
  return jumpAbove === undefined ? [...points, max] : [...points, jumpAbove, max];
}

/** Moves a count inside a descriptor's gap to the nearer edge. */
export function contextLimitAcrossGap(
  tokens: number,
  range: { readonly max: number; readonly jumpAbove?: number | undefined },
): number {
  const { max, jumpAbove } = range;
  if (jumpAbove === undefined || tokens <= jumpAbove || tokens >= max) return tokens;
  return tokens - jumpAbove < max - tokens ? jumpAbove : max;
}

/**
 * The one context control: the thread compacts on the first request after its context reaches
 * the chosen count. Default leaves the agent's own threshold.
 */
export function contextLimitDescriptor(input: {
  readonly max: number;
  readonly defaultDescription?: string;
  readonly lockedOnceStarted?: boolean;
  /** Offer nothing between this and `max`, which then means the agent's own threshold. */
  readonly jumpAbove?: number;
}): SelectProviderOptionDescriptor {
  const max = Math.max(CONTEXT_LIMIT_MIN_TOKENS, Math.floor(input.max));
  const jumpAbove =
    input.jumpAbove !== undefined &&
    input.jumpAbove > CONTEXT_LIMIT_MIN_TOKENS &&
    input.jumpAbove < max
      ? Math.floor(input.jumpAbove)
      : undefined;
  return {
    id: CONTEXT_LIMIT_OPTION,
    label: "Compact at",
    type: "select",
    ...(input.lockedOnceStarted ? { lockedOnceStarted: true } : {}),
    tokenRange: {
      min: CONTEXT_LIMIT_MIN_TOKENS,
      max,
      ...(jumpAbove === undefined ? {} : { jumpAbove }),
    },
    options: [
      {
        id: "default",
        label: "Default",
        isDefault: true,
        ...(input.defaultDescription ? { description: input.defaultDescription } : {}),
      },
      ...contextLimitSnapPoints(max, jumpAbove).map((tokens) => ({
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

/**
 * A thread's own "Compact at" outlives a model change on the same harness. The new model's
 * remembered options would otherwise put the thread back on that model's Default. A count the
 * new model cannot offer is left to those options.
 */
export function carryCompactAt(
  options: ReadonlyArray<ProviderOptionSelection> | undefined,
  from: ModelSelection | undefined,
  descriptors: ReadonlyArray<ProviderOptionDescriptor> | undefined,
): ReadonlyArray<ProviderOptionSelection> | undefined {
  const chosen = chosenCompactAtTokens(from);
  const range = descriptors?.find(
    (descriptor): descriptor is SelectProviderOptionDescriptor =>
      descriptor.id === CONTEXT_LIMIT_OPTION && descriptor.type === "select",
  )?.tokenRange;
  if (chosen === null || range === undefined || chosen < range.min || chosen > range.max)
    return options;
  return [
    ...(options ?? []).filter((option) => option.id !== CONTEXT_LIMIT_OPTION),
    { id: CONTEXT_LIMIT_OPTION, value: String(contextLimitAcrossGap(chosen, range)) },
  ];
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
