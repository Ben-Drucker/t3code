import { useAtomValue } from "@effect/atom-react";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import type { EnvironmentId, ServerProviderUsageWindow } from "@t3tools/contracts";
import { paceRemainingPercent, remainingPercent } from "@t3tools/shared/usageLimits";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { useNowMinuteMs } from "../../lib/clock";
import { environmentServerConfigsAtom } from "../../state/server";
import { usageProviderKind, useProviderColors } from "../usage/usageProviders";

const tightest = (windows: ReadonlyArray<ServerProviderUsageWindow>) =>
  windows.reduce((low, window) =>
    remainingPercent(window) < remainingPercent(low) ? window : low,
  );

/** One row per model family when a provider reports several, as Pi does for GLM and Kimi. */
function familyRows(name: string, windows: ReadonlyArray<ServerProviderUsageWindow>) {
  const families = new Map<string, ServerProviderUsageWindow[]>();
  for (const window of windows) {
    const family = window.id.includes("-") ? window.id.split("-")[0]! : "";
    families.set(family, [...(families.get(family) ?? []), window]);
  }
  if (families.size < 2 || families.has("")) return [{ label: name, window: tightest(windows) }];
  return [...families].map(([family, members]) => ({
    label: members[0]!.label.split(" ")[0] ?? family,
    window: tightest(members),
  }));
}

/** Every provider's tightest limit, stacked, with the pace mark, in its usage-screen color. */
export function ThreadAllUsage(props: { readonly environmentId: EnvironmentId | null }) {
  const gt = useGT();
  const colors = useProviderColors();
  const now = useNowMinuteMs();
  const configs = useAtomValue(environmentServerConfigsAtom);
  const providers =
    props.environmentId === null ? [] : (configs.get(props.environmentId)?.providers ?? []);
  const rows = providers.flatMap((provider) => {
    const limits = provider.usageLimits;
    if (!provider.enabled || !limits || limitsNotice(limits) !== null) return [];
    if (limits.windows.length === 0) return [];
    const kind = usageProviderKind(provider.driver);
    const color =
      normalizeProviderAccentColor(provider.accentColor) ?? (kind ? colors[kind] : null);
    return familyRows(provider.displayName ?? provider.driver, limits.windows).map((row) => ({
      ...row,
      key: `${provider.instanceId}:${row.label}`,
      color,
    }));
  });
  if (rows.length === 0) return null;
  return (
    <View accessibilityLabel={gt("All providers' usage")} className="mx-4 mb-1 mt-3 gap-1.5 px-1">
      {rows.map((row) => {
        const left = remainingPercent(row.window);
        const tick = paceRemainingPercent(row.window, now);
        const low = left <= 10;
        return (
          <View
            key={row.key}
            accessible
            accessibilityLabel={gt("{name}: {left}% left", { name: row.label, left })}
            className="h-5 flex-row items-center gap-3"
          >
            <Text numberOfLines={1} className="w-24 text-xs text-foreground-muted">
              {row.label}
            </Text>
            <View className="h-[3px] flex-1 rounded-full bg-subtle">
              <View
                className={
                  low ? "h-full rounded-full bg-error" : "h-full rounded-full bg-foreground"
                }
                style={{
                  width: `${Math.max(left, 2)}%`,
                  ...(row.color && !low ? { backgroundColor: row.color } : {}),
                }}
              />
              {tick !== null ? (
                <View
                  className="absolute -top-[3px] h-[9px] w-px bg-foreground"
                  style={{ left: `${Math.min(Math.max(tick, 0), 100)}%` }}
                />
              ) : null}
            </View>
            <Text
              className={
                low
                  ? "w-9 text-right text-xs font-t3-medium text-error"
                  : "w-9 text-right text-xs font-t3-medium text-foreground"
              }
            >
              {left}%
            </Text>
          </View>
        );
      })}
    </View>
  );
}
