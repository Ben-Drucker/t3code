import type { PiLimitFamily } from "./usageLimits.ts";

/** The pickers write `#rrggbb`; any other value is ignored when a bar picks its color. */
const HEX_COLOR = /^#[\da-f]{6}$/iu;

/**
 * Which bars a usage bar color applies to. Keys are provider kinds as usage rows name them
 * (`codex`, `claude`, `pi`, …); Pi's GLM and Kimi families get their own keys under `pi/`.
 */
export function usageBarColorKey(driver: string, family?: PiLimitFamily | null): string {
  const kind = driver === "claudeAgent" ? "claude" : driver;
  return family ? `${kind}/${family}` : kind;
}

/** The Pi family a Pi usage window belongs to, from its id prefix; null for other windows. */
export function piUsageFamily(windowId: string): PiLimitFamily | null {
  if (windowId.startsWith("glm-")) return "glm";
  if (windowId.startsWith("kimi-")) return "kimi";
  return null;
}

export type UsageBarColors = Readonly<Record<string, string>>;

/** The user's color for one bar, or undefined when it has none. */
export function usageBarColorOverride(
  colors: UsageBarColors | undefined,
  driver: string,
  family?: PiLimitFamily | null,
): string | undefined {
  const color = colors?.[usageBarColorKey(driver, family)];
  return color !== undefined && HEX_COLOR.test(color) ? color : undefined;
}

export interface UsageBarColorTarget<Driver extends string = string> {
  readonly key: string;
  readonly driver: Driver;
  readonly family: PiLimitFamily | null;
}

/** One color target per provider kind among `drivers`, with GLM and Kimi listed under Pi. */
export function usageBarColorTargets<Driver extends string>(
  drivers: Iterable<Driver>,
): readonly UsageBarColorTarget<Driver>[] {
  const targets: UsageBarColorTarget<Driver>[] = [];
  const seen = new Set<string>();
  for (const driver of drivers) {
    const key = usageBarColorKey(driver);
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push({ key, driver, family: null });
    if (driver !== "pi") continue;
    for (const family of ["glm", "kimi"] as const) {
      const familyKey = usageBarColorKey(driver, family);
      seen.add(familyKey);
      targets.push({ key: familyKey, driver, family });
    }
  }
  return targets;
}
