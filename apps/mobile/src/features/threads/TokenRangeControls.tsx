import type { SelectProviderOptionDescriptor } from "@t3tools/contracts";
import { formatContextWindowTokens } from "@t3tools/shared/contextWindow";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppTextInput } from "../../components/ui/AppText";
import { SliderRow } from "../../components/ui/SliderRow";

/** A drag that ends this close to a snap point lands on it, as a share of the track. */
const SNAP_SHARE = 0.02;
const DRAG_STEP_TOKENS = 1_000;

/**
 * A track from the minimum to the model's maximum plus a field for an exact count. The rows below
 * it keep Default and the snap points one tap away.
 */
export function TokenRangeControls(props: {
  descriptor: SelectProviderOptionDescriptor & {
    readonly tokenRange: { readonly min: number; readonly max: number };
  };
  value: string | undefined;
  onChange: (value: string) => void;
}) {
  const gt = useGT();
  const { min, max } = props.descriptor.tokenRange;
  const snaps = props.descriptor.options.flatMap((option) =>
    /^\d+$/.test(option.id) ? [Number(option.id)] : [],
  );
  const chosen = props.value && /^\d+$/.test(props.value) ? Number(props.value) : null;
  const [typed, setTyped] = useState<string | null>(null);
  const clamp = (tokens: number) => Math.min(max, Math.max(min, Math.round(tokens)));
  const commit = (tokens: number) => {
    const next = String(clamp(tokens));
    if (next !== props.value) props.onChange(next);
  };
  const shown = chosen ?? max;

  return (
    <View className="mb-4 overflow-hidden rounded-2xl bg-grouped-card">
      <SliderRow
        icon="arrow.down.right.and.arrow.up.left"
        label={props.descriptor.label}
        valueLabel={
          chosen === null
            ? gt("Default", { $context: "marks the default option" })
            : formatContextWindowTokens(chosen)
        }
        disabled={props.descriptor.disabledReason !== undefined}
        min={min}
        max={max}
        step={DRAG_STEP_TOKENS}
        value={shown}
        onChange={(tokens) => {
          const nearest = snaps.reduce(
            (best, snap) => (Math.abs(snap - tokens) < Math.abs(best - tokens) ? snap : best),
            snaps[0] ?? tokens,
          );
          commit(Math.abs(nearest - tokens) <= (max - min) * SNAP_SHARE ? nearest : tokens);
        }}
      />
      <View className="px-4 pb-4">
        <AppTextInput
          className="rounded-xl bg-sheet px-3 py-2 text-base text-foreground"
          keyboardType="number-pad"
          returnKeyType="done"
          accessibilityLabel={gt("{label} in tokens", { label: props.descriptor.label })}
          placeholder={gt("Exact count, {min} to {max}", {
            min: formatContextWindowTokens(min),
            max: formatContextWindowTokens(max),
          })}
          value={typed ?? (chosen === null ? "" : String(chosen))}
          onChangeText={setTyped}
          onEndEditing={() => {
            const tokens = Number((typed ?? "").replaceAll(/[,_\s]/g, ""));
            if (typed !== null && typed.trim() !== "" && Number.isInteger(tokens)) commit(tokens);
            setTyped(null);
          }}
        />
      </View>
    </View>
  );
}
