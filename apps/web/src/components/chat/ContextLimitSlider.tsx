import type { SelectProviderOptionDescriptor } from "@t3tools/contracts";
import { contextLimitAcrossGap, formatContextWindowTokens } from "@t3tools/shared/contextWindow";
import { useGT } from "gt-react";
import { type CSSProperties, type KeyboardEvent, useState } from "react";

import { cn } from "~/lib/utils";

type TokenRangeDescriptor = SelectProviderOptionDescriptor & {
  readonly tokenRange: { readonly min: number; readonly max: number };
};

export const hasTokenRange = (
  descriptor: SelectProviderOptionDescriptor,
): descriptor is TokenRangeDescriptor => descriptor.tokenRange !== undefined;

/** A drag ends this close to a snap point lands on it, as a share of the track. */
const SNAP_SHARE = 0.02;
const DRAG_STEP_TOKENS = 1_000;

/** Menus take arrow keys and typed letters for navigation; the controls need them. */
const keepKeys = (event: KeyboardEvent) => {
  if (event.key !== "Escape") event.stopPropagation();
};

/** A token choice as the pickers show it: the snap label, or the custom count formatted. */
export function tokenRangeValueLabel(descriptor: SelectProviderOptionDescriptor, value: string) {
  return (
    descriptor.options.find((option) => option.id === value)?.label ??
    (/^\d+$/.test(value) ? formatContextWindowTokens(Number(value)) : value)
  );
}

/**
 * One track from the minimum to the model's maximum. It snaps at the descriptor's options and
 * takes any whole count dragged or typed between them.
 */
export function ContextLimitSlider(props: {
  descriptor: TokenRangeDescriptor;
  value: string;
  /** The thread's current window, where the thumb rests while Default is chosen. */
  currentLimit: number | null;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const gt = useGT();
  const { descriptor, value, disabled, onChange } = props;
  const { min, max } = descriptor.tokenRange;
  const snaps = descriptor.options.flatMap((option) =>
    /^\d+$/.test(option.id) ? [Number(option.id)] : [],
  );
  const defaultOption = descriptor.options.find((option) => option.isDefault);
  const chosen = /^\d+$/.test(value) ? Number(value) : null;
  const [dragged, setDragged] = useState<number | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const clamp = (tokens: number) =>
    contextLimitAcrossGap(Math.min(max, Math.max(min, Math.round(tokens))), descriptor.tokenRange);
  const shown = dragged ?? chosen ?? clamp(props.currentLimit ?? max);

  const snapped = (tokens: number) => {
    const nearest = snaps.reduce(
      (best, snap) => (Math.abs(snap - tokens) < Math.abs(best - tokens) ? snap : best),
      snaps[0] ?? tokens,
    );
    return Math.abs(nearest - tokens) <= (max - min) * SNAP_SHARE ? nearest : tokens;
  };
  const commit = (tokens: number | null) => {
    setDragged(null);
    setTyped(null);
    if (tokens === null || !Number.isFinite(tokens)) return;
    const next = String(clamp(tokens));
    if (next !== value) onChange(next);
  };
  const commitTyped = () => {
    if (typed === null) return;
    const tokens = Number(typed.replaceAll(/[,_\s]/g, ""));
    commit(typed.trim() === "" || !Number.isInteger(tokens) ? null : tokens);
  };

  const ratio = (shown - min) / (max - min || 1);
  const style = {
    "--settings-slider-progress": `${ratio * 100}%`,
    "--settings-slider-fill-offset": `${0.5 - ratio}rem`,
  } as CSSProperties;

  return (
    <div className="flex w-64 flex-col gap-2 px-2 pt-1 pb-2">
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={disabled}
          aria-pressed={chosen === null}
          className={cn(
            "rounded-md px-2 py-1 text-xs",
            chosen === null
              ? "bg-foreground/[0.09] font-medium text-foreground"
              : "text-muted-foreground hover:bg-foreground/[0.05]",
          )}
          onClick={() => {
            setDragged(null);
            setTyped(null);
            if (value !== "default") onChange("default");
          }}
        >
          {gt("Default", { $context: "marks the default option" })}
        </button>
        <input
          type="text"
          inputMode="numeric"
          disabled={disabled}
          aria-label={gt("{label} in tokens", { label: descriptor.label })}
          className="min-w-0 flex-1 rounded-md bg-muted px-2 py-1 text-right font-mono text-xs tabular-nums"
          value={typed ?? (chosen === null && dragged === null ? "" : String(shown))}
          placeholder={String(shown)}
          onChange={(event) => setTyped(event.currentTarget.value)}
          onBlur={commitTyped}
          onKeyDown={(event) => {
            keepKeys(event);
            if (event.key === "Enter") {
              event.preventDefault();
              commitTyped();
            }
          }}
        />
        <output className="min-w-10 text-right font-medium text-xs tabular-nums">
          {formatContextWindowTokens(shown)}
        </output>
      </div>
      <input
        type="range"
        className="settings-slider w-full"
        aria-label={descriptor.label}
        disabled={disabled}
        min={min}
        max={max}
        step={DRAG_STEP_TOKENS}
        value={shown}
        style={style}
        onChange={(event) =>
          setDragged(
            contextLimitAcrossGap(
              snapped(Number(event.currentTarget.value)),
              descriptor.tokenRange,
            ),
          )
        }
        onPointerUp={() => commit(dragged)}
        onKeyDown={keepKeys}
        onKeyUp={() => commit(dragged)}
        onBlur={() => commit(dragged)}
      />
      <div className="flex justify-between text-3xs text-muted-foreground/70 tabular-nums">
        <span>{formatContextWindowTokens(min)}</span>
        <span>{formatContextWindowTokens(max)}</span>
      </div>
      {chosen === null && defaultOption?.description ? (
        <div className="text-muted-foreground/80 text-xs">{defaultOption.description}</div>
      ) : null}
    </div>
  );
}
