import { useAtomValue } from "@effect/atom-react";
import { getProviderClient } from "@t3tools/client-runtime/provider-clients";
import { piModelFamilyMarks } from "@t3tools/shared/piModelFamilyMarks";
import { usageBarColorTargets, type UsageBarColorTarget } from "@t3tools/shared/usageBarColors";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../../../components/ui/AppText";
import { ListInputRow } from "../../../../components/ui/ListInputRow";
import { environmentServerConfigsAtom } from "../../../../state/server";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../../../state/preferences";
import { useAtomCommand } from "../../../../state/use-atom-command";
import { SettingsSection } from "../../components/SettingsSection";
import { SettingsSwitchRow } from "../../components/SettingsSwitchRow";

const HEX_COLOR = /^#[\da-f]{6}$/iu;

function targetLabel(target: UsageBarColorTarget) {
  return target.family
    ? piModelFamilyMarks[target.family].label
    : (getProviderClient(target.driver)?.label ?? target.driver);
}

export function UsageBarsAppearanceSection() {
  const gt = useGT();
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const loaded = AsyncResult.isSuccess(preferences) && !preferences.waiting;
  const colors = loaded ? (preferences.value.usageBarColors ?? {}) : {};
  const configs = useAtomValue(environmentServerConfigsAtom);
  const targets = usageBarColorTargets(
    [...configs.values()].flatMap((config) => config.providers.map((provider) => provider.driver)),
  );
  const setColor = (key: string, color: string) => {
    const next: Record<string, string> = { ...colors };
    if (color) next[key] = color;
    else delete next[key];
    void savePreferences({ usageBarColors: next });
  };
  return (
    <View className="gap-3">
      <SettingsSection separated>
        <SettingsSwitchRow
          label={gt`Use provider colors on usage bars`}
          subtitle={gt`Keeps each provider's color on its usage bars when usage runs low, instead of switching to warning colors.`}
          disabled={!loaded}
          value={loaded && preferences.value.usageBarProviderColors === true}
          onValueChange={(value) => void savePreferences({ usageBarProviderColors: value })}
        />
        {targets.map((target) => (
          <UsageBarColorRow
            key={target.key}
            label={targetLabel(target)}
            value={colors[target.key]}
            disabled={!loaded}
            onSave={(color) => setColor(target.key, color)}
          />
        ))}
      </SettingsSection>
      <Text className="px-2 text-sm text-foreground-muted">
        <T>
          Usage bars take each provider's accent color unless you set one here. Enter a color as six
          hex digits, such as #2563eb; clear it to go back to the accent color.
        </T>
      </Text>
    </View>
  );
}

function UsageBarColorRow(props: {
  readonly label: string;
  readonly value: string | undefined;
  readonly disabled: boolean;
  readonly onSave: (color: string) => void;
}) {
  const gt = useGT();
  const saved = props.value ?? "";
  // Holds the text being typed; null shows the saved color. Anything that is not six hex
  // digits is dropped when editing ends.
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (text: string) => {
    const trimmed = text.trim();
    setDraft(null);
    if (trimmed === "") {
      if (saved !== "") props.onSave("");
      return;
    }
    const color = HEX_COLOR.test(trimmed) ? trimmed.toLowerCase() : null;
    if (color !== null && color !== saved) props.onSave(color);
  };
  return (
    <ListInputRow
      label={props.label}
      accessibilityLabel={gt`Usage bar color for ${{ provider: props.label }}`}
      placeholder="#2563eb"
      value={draft ?? saved}
      keyboard="verbatim"
      disabled={props.disabled}
      onChangeText={setDraft}
      onEndEditing={commit}
      onSubmit={commit}
    />
  );
}
