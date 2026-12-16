import type { ServerProvider, UsageLimitSourceSnapshots } from "@t3tools/contracts";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import { remainingPercent } from "@t3tools/shared/usageLimits";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { barColor } from "../usage/UsageLimits";
import { resolveThreadDetailsLimits } from "./ThreadDetailsUsage.logic";

/** One mini bar per provider: its tightest limit's room left, colored as on the Usage page. */
export function ThreadDetailsAllUsage(props: {
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
}) {
  const gt = useGT();
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const rows = props.providers.flatMap((provider) => {
    if (!provider.enabled) return [];
    const resolved = resolveThreadDetailsLimits(
      provider.instanceId,
      null,
      props.providers,
      props.sources,
      now,
    );
    if (resolved?.kind !== "instance" || limitsNotice(resolved.limits) !== null) return [];
    const windows = resolved.limits.windows;
    if (windows.length === 0) return [];
    const tightest = windows.reduce((low, window) =>
      remainingPercent(window) < remainingPercent(low) ? window : low,
    );
    return [
      {
        key: provider.instanceId,
        name: provider.displayName ?? provider.driver,
        left: remainingPercent(tightest),
        windowLabel: tightest.label,
        color: normalizeProviderAccentColor(provider.accentColor) ?? barColor(provider.driver),
      },
    ];
  });
  if (rows.length === 0) return null;
  return (
    <Link
      to="/usage"
      aria-label={gt("All providers' usage")}
      className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md px-2.5 py-1.5 hover:bg-accent"
    >
      {rows.map((row) => (
        <Tooltip key={row.key}>
          <TooltipTrigger
            render={<span className="flex items-center gap-1 text-2xs text-muted-foreground" />}
          >
            <span className="max-w-20 truncate">{row.name}</span>
            <span className="relative h-1.5 w-12 overflow-hidden rounded-full bg-muted">
              <span
                className="absolute inset-y-0 left-0 rounded-full"
                style={{ width: `${row.left}%`, backgroundColor: row.color }}
              />
            </span>
          </TooltipTrigger>
          <TooltipPopup side="top">
            {gt("{name}: {left}% left ({window})", {
              name: row.name,
              left: row.left,
              window: row.windowLabel,
            })}
          </TooltipPopup>
        </Tooltip>
      ))}
    </Link>
  );
}
