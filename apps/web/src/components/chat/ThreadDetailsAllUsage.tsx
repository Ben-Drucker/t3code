import type {
  ServerProvider,
  ServerProviderUsageWindow,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import { remainingPercent } from "@t3tools/shared/usageLimits";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";

import { useNowMinute } from "../../hooks/useNowMinute";
import { barColor } from "../usage/UsageLimits";
import { LimitRow } from "./ThreadDetailsUsage";
import { resolveThreadDetailsLimits, resolveThreadHttpQuotas } from "./ThreadDetailsUsage.logic";

const tightest = (windows: ReadonlyArray<ServerProviderUsageWindow>) =>
  windows.reduce((low, window) =>
    remainingPercent(window) < remainingPercent(low) ? window : low,
  );

/**
 * One row per model family when a provider reports several, as Pi does for GLM and Kimi
 * (`glm-weekly`, `kimi-session`); otherwise one row for the provider.
 */
function familyRows(
  instanceId: string,
  name: string,
  windows: ReadonlyArray<ServerProviderUsageWindow>,
) {
  const families = new Map<string, ServerProviderUsageWindow[]>();
  for (const window of windows) {
    const family = window.id.includes("-") ? window.id.split("-")[0]! : "";
    families.set(family, [...(families.get(family) ?? []), window]);
  }
  if (families.size < 2 || families.has("")) {
    return [{ key: instanceId, label: name, window: tightest(windows) }];
  }
  return [...families].map(([family, members]) => ({
    key: `${instanceId}:${family}`,
    label: members[0]!.label.split(" ")[0] ?? family,
    window: tightest(members),
  }));
}

/**
 * Every provider's tightest limit, one stacked row each, in its usage-page color. Accounts a
 * provider reads from other services (such as GLM or Kimi behind Pi) get rows of their own.
 */
export function ThreadDetailsAllUsage(props: {
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
}) {
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const rows = props.providers.flatMap((provider) => {
    if (!provider.enabled) return [];
    const name = provider.displayName ?? provider.driver;
    const color = normalizeProviderAccentColor(provider.accentColor) ?? barColor(provider.driver);
    const resolved = resolveThreadDetailsLimits(
      provider.instanceId,
      null,
      props.providers,
      props.sources,
      now,
    );
    const own =
      resolved?.kind === "instance" &&
      limitsNotice(resolved.limits) === null &&
      resolved.limits.windows.length > 0
        ? familyRows(provider.instanceId, name, resolved.limits.windows)
        : [];
    const byAccount = new Map<string, ServerProviderUsageWindow[]>();
    for (const quota of resolveThreadHttpQuotas(provider.instanceId, props.sources)) {
      byAccount.set(quota.accountLabel, [
        ...(byAccount.get(quota.accountLabel) ?? []),
        quota.window,
      ]);
    }
    const accounts = [...byAccount].map(([accountLabel, windows]) => ({
      key: `${provider.instanceId}:${accountLabel}`,
      label: accountLabel,
      window: tightest(windows),
    }));
    return [...own, ...accounts].map((row) => ({ ...row, color, provider: name }));
  });
  if (rows.length === 0) return null;
  return (
    <div className="grid grid-cols-[auto_minmax(3rem,1fr)_auto] gap-x-3 text-xs">
      {rows.map((row) => (
        <LimitRow
          key={row.key}
          window={row.window}
          now={now}
          label={row.label}
          color={row.color}
          accountLabel={
            row.label === row.provider ? row.provider : `${row.provider} · ${row.label}`
          }
        />
      ))}
    </div>
  );
}
