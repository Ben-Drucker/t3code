import { useAtomValue } from "@effect/atom-react";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  isAntigravityClaudeWindow,
  paceRemainingPercent,
  remainingPercent,
  longWindowUsageSummary,
} from "@t3tools/shared/usageLimits";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { piUsageFamily, usageBarColorOverride } from "@t3tools/shared/usageBarColors";
import { useGT } from "gt-react-native";
import { useId } from "react";
import { View } from "react-native";
import Svg, { Defs, Path, Pattern, Rect } from "react-native-svg";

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
      stripeColor: isAntigravityClaudeWindow(provider.driver, window)
        ? ((barColors && usageBarColorOverride(barColors, "claudeAgent")) ?? colors.claude)
        : null,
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
            <Text numberOfLines={1} className="w-32 text-xs text-foreground-muted">
              {row.label}
            </Text>
            <View className="h-[3px] flex-1 rounded-full bg-subtle">
              <View
                className={
                  low
                    ? "h-full overflow-hidden rounded-full bg-error"
                    : "h-full overflow-hidden rounded-full bg-foreground"
                }
                style={{
                  width: `${Math.max(left, 2)}%`,
                  ...(row.color && !low ? { backgroundColor: row.color } : {}),
                }}
              >
                {row.stripeColor && !low ? <BarStripes color={row.stripeColor} /> : null}
              </View>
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

/** Diagonal stripes over a bar's own color, for a limit two providers share. */
function BarStripes({ color }: { readonly color: string }) {
  const id = useId().replace(/:/g, "");
  return (
    <Svg width="100%" height="100%" accessible={false}>
      <Defs>
        <Pattern id={id} width={12} height={12} patternUnits="userSpaceOnUse">
          <Path d="M0 6 L6 0 H12 L0 12 Z M6 12 L12 6 V12 Z" fill={color} />
        </Pattern>
      </Defs>
      <Rect width="100%" height="100%" fill={`url(#${id})`} />
    </Svg>
  );
}
