import { useAtomValue } from "@effect/atom-react";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import type { EnvironmentId } from "@t3tools/contracts";
import { remainingPercent } from "@t3tools/shared/usageLimits";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { environmentServerConfigsAtom } from "../../state/server";
import { usageProviderKind, useProviderColors } from "../usage/usageProviders";

/** One mini bar per provider: its tightest limit's room left, colored as on the Usage screen. */
export function ThreadAllUsage(props: { readonly environmentId: EnvironmentId | null }) {
  const gt = useGT();
  const colors = useProviderColors();
  const configs = useAtomValue(environmentServerConfigsAtom);
  const providers =
    props.environmentId === null ? [] : (configs.get(props.environmentId)?.providers ?? []);
  const rows = providers.flatMap((provider) => {
    const limits = provider.usageLimits;
    if (!provider.enabled || !limits || limitsNotice(limits) !== null) return [];
    if (limits.windows.length === 0) return [];
    const left = Math.min(...limits.windows.map(remainingPercent));
    const kind = usageProviderKind(provider.driver);
    return [
      {
        key: provider.instanceId,
        name: provider.displayName ?? provider.driver,
        left,
        color:
          normalizeProviderAccentColor(provider.accentColor) ??
          (kind ? colors[kind] : null) ??
          undefined,
      },
    ];
  });
  if (rows.length === 0) return null;
  return (
    <View
      accessibilityLabel={gt("All providers' usage")}
      className="mx-4 mb-1 mt-3 flex-row flex-wrap gap-x-4 gap-y-1 px-1"
    >
      {rows.map((row) => (
        <View
          key={row.key}
          accessible
          accessibilityLabel={gt("{name}: {left}% left", { name: row.name, left: row.left })}
          className="flex-row items-center gap-1"
        >
          <Text numberOfLines={1} className="max-w-24 text-xs text-foreground-muted">
            {row.name}
          </Text>
          <View className="h-1.5 w-12 overflow-hidden rounded-full bg-subtle">
            <View
              className="h-full rounded-full bg-foreground"
              style={{
                width: `${row.left}%`,
                ...(row.color ? { backgroundColor: row.color } : {}),
              }}
            />
          </View>
        </View>
      ))}
    </View>
  );
}
