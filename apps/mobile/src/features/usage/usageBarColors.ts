import { useAtomValue } from "@effect/atom-react";
import type { PiLimitFamily } from "@t3tools/shared/usageLimits";
import { usageBarColorOverride } from "@t3tools/shared/usageBarColors";

import { usageBarColorsAtom } from "../../state/preferences";

/** The user's color for one usage bar, or undefined until preferences load or when it has none. */
export function useUsageBarColorOverride(
  driver: string,
  family?: PiLimitFamily | null,
): string | undefined {
  const colors = useAtomValue(usageBarColorsAtom);
  return colors === null ? undefined : usageBarColorOverride(colors, driver, family);
}
