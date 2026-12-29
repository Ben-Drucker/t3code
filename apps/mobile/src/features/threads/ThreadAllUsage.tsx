import { useAtomValue } from "@effect/atom-react";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  paceRemainingPercent,
  remainingPercent,
  longWindowUsageSummary,
} from "@t3tools/shared/usageLimits";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { piUsageFamily, usageBarColorOverride } from "@t3tools/shared/usageBarColors";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { useNowMinuteMs } from "../../lib/clock";
import { environmentServerConfigsAtom } from "../../state/server";
import { usageBarColorsAtom, usageBarProviderColorsAtom } from "../../state/preferences";
import { usageProviderKind, useProviderColors } from "../usage/usageProviders";

export function ThreadAllUsage(props: { readonly environmentId: EnvironmentId | null }) {
  const gt = useGT();
  const colors = useProviderColors();
  const now = useNowMinuteMs();
  const configs = useAtomValue(environmentServerConfigsAtom);
  const barColors = useAtomValue(usageBarColorsAtom);
  const providerColors = useAtomValue(usageBarProviderColorsAtom) === true;
  const providers =
    props.environmentId === null ? [] : (configs.get(props.environmentId)?.providers ?? []);
  const rows = providers.flatMap((provider) => {
    const limits = provider.usageLimits;
    if (!provider.enabled || !limits || limitsNotice(limits) !== null) return [];
    const kind = usageProviderKind(provider.driver);
    const color =
      normalizeProviderAccentColor(provider.accentColor) ?? (kind ? colors[kind] : null);
    return longWindowUsageSummary(limits.windows, provider.driver).map(({ family, window }) => ({
      key: `${provider.instanceId}:${family}`,
      label: family || provider.displayName || provider.driver,
      window,
      color:
        (barColors &&
          usageBarColorOverride(
            barColors,
            provider.driver,
            provider.driver === "pi" ? piUsageFamily(window.id) : null,
          )) ??
        color,
    }));
  });
  if (rows.length === 0) return null;
  return (
    <View accessibilityLabel={gt`All providers' usage`} className="mx-4 mb-1 mt-3 gap-1.5 px-1">
      {rows.map((row) => {
        const left = remainingPercent(row.window);
        const tick = paceRemainingPercent(row.window, now);
        // Provider colors keep the bar in its provider's color when usage runs low.
        const low = !providerColors && left <= 10;
        return (
          <View
            key={row.key}
            accessible
            accessibilityLabel={gt`${{ name: row.label }}: ${{ left }}% left`}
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
