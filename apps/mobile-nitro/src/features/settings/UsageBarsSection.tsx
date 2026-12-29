import { useAtomValue } from "@effect/atom-react";
import { getProviderClient } from "@t3tools/client-runtime/provider-clients";
import { piModelFamilyMarks } from "@t3tools/shared/piModelFamilyMarks";
import { usageBarColorTargets, type UsageBarColorTarget } from "@t3tools/shared/usageBarColors";
import { msg } from "gt-i18n";

import { useMessages } from "../../i18n/messages.ts";
import {
  preferencesAtom,
  preferencesLoadedAtom,
  savePreferences,
} from "../../state/preferences.ts";
import { environmentServerConfigsAtom } from "../../state/threadList.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { FieldRow, ToggleRow } from "./controls.tsx";

const HEX_COLOR = /^#[\da-f]{6}$/iu;

function targetLabel(target: UsageBarColorTarget) {
  return target.family
    ? piModelFamilyMarks[target.family].label
    : (getProviderClient(target.driver)?.label ?? target.driver);
}

/** The provider colors toggle and one hex field per usage bar color target. */
export function UsageBarsSection() {
  const m = useMessages();
  const preferences = useAtomValue(preferencesAtom);
  const loaded = useAtomValue(preferencesLoadedAtom);
  const configs = useAtomValue(environmentServerConfigsAtom);
  const targets = usageBarColorTargets(
    [...configs.values()].flatMap((config) => config.providers.map((provider) => provider.driver)),
  );
  const colors = preferences.usageBarColors;
  const setColor = (key: string, color: string) => {
    const next: Record<string, string> = { ...colors };
    if (color) next[key] = color;
    else delete next[key];
    void savePreferences({ usageBarColors: next });
  };
  return (
    <GroupedSection key="usage-bar-colors" title={m(msg("Usage bars"))} separated>
      <ToggleRow
        title={m(msg("Use provider colors on usage bars"))}
        description={m(
          msg(
            "Keeps each provider's color on its usage bars when usage runs low, instead of switching to warning colors.",
          ),
        )}
        value={loaded ? preferences.usageBarProviderColors : null}
        disabled={!loaded}
        onChange={(usageBarProviderColors) => void savePreferences({ usageBarProviderColors })}
      />
      {targets.map((target) => {
        const key = target.key;
        const value = colors[key] ?? "";
        return (
          <FieldRow
            key={`bar-color:${key}:${value}`}
            label={targetLabel(target)}
            placeholder="#2563eb"
            defaultValue={value}
            verbatim
            disabled={!loaded}
            takesEdit={(_, next) => next !== "" && !/^#[\da-f]{0,6}$/iu.test(next)}
            onChange={(text) => {
              const color = text.trim();
              if (color === "" ? value !== "" : HEX_COLOR.test(color) && color !== value)
                setColor(key, color.toLowerCase());
            }}
          />
        );
      })}
    </GroupedSection>
  );
}
