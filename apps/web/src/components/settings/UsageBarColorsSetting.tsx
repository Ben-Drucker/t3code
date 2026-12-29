import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { DEFAULT_UNIFIED_SETTINGS, type ClientSettings } from "@t3tools/contracts/settings";
import { piModelFamilyMarks } from "@t3tools/shared/piModelFamilyMarks";
import { usageBarColorTargets, type UsageBarColorTarget } from "@t3tools/shared/usageBarColors";
import { T, useGT } from "gt-react";

import { PiFamilyMarkIcon } from "../chat/PiModelFamilyIcon";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { serverEnvironment } from "../../state/server";
import { providerClients } from "../settings/providerDriverMeta";
import { ProviderAccentColorPicker } from "./ProviderAccentColorPicker";
import { useSettingsScope } from "./SettingsScopeContext";
import type { SettingsSearchItemId } from "./settingsSearch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import type { useUpdateScopedSettings } from "./useScopedSettings";

function targetLabel<Driver extends ProviderDriverKind>(target: UsageBarColorTarget<Driver>) {
  return target.family
    ? piModelFamilyMarks[target.family].label
    : (providerClients.get(target.driver)?.label ?? target.driver);
}

/** One color picker per provider's usage bars; GLM and Kimi get their own under Pi. */
export function UsageBarColorsSetting(props: {
  readonly settings: Pick<ClientSettings, "usageBarColors">;
  readonly updateSettings: ReturnType<typeof useUpdateScopedSettings>;
  readonly setting: (id: SettingsSearchItemId) => {
    readonly id: string;
    readonly title: string;
  };
}) {
  const gt = useGT();
  const scope = useSettingsScope();
  // Colors follow the providers of the environment whose settings are shown.
  const environmentId = scope.target?.environmentId ?? scope.environments[0]?.environmentId ?? null;
  const colors = props.settings.usageBarColors;
  const setColor = (key: string, color: string) => {
    const next: Record<string, string> = { ...colors };
    if (color) next[key] = color;
    else delete next[key];
    props.updateSettings({ usageBarColors: next });
  };
  return (
    <SettingsRow
      {...props.setting("usage-bar-colors")}
      description={<T>Usage bars take each provider's accent color unless you pick one here.</T>}
      resetAction={
        Object.keys(colors).length > 0 ? (
          <SettingResetButton
            ariaLabel={gt`Reset usage bar colors to default`}
            onClick={() =>
              props.updateSettings({
                usageBarColors: DEFAULT_UNIFIED_SETTINGS.usageBarColors,
              })
            }
          />
        ) : null
      }
    >
      {environmentId === null ? null : (
        <UsageBarColorRows environmentId={environmentId} colors={colors} setColor={setColor} />
      )}
    </SettingsRow>
  );
}

function UsageBarColorRows(props: {
  readonly environmentId: EnvironmentId;
  readonly colors: Readonly<Record<string, string>>;
  readonly setColor: (key: string, color: string) => void;
}) {
  const providers = useAtomValue(serverEnvironment.providersValueAtom(props.environmentId)) ?? [];
  const targets = usageBarColorTargets(providers.map((provider) => provider.driver));
  return (
    <div className="grid gap-x-8 pb-2 sm:grid-cols-2">
      {targets.map((entry) => {
        const label = targetLabel(entry);
        return (
          <div key={entry.key} className="flex items-center gap-2 py-1">
            {entry.family ? (
              <PiFamilyMarkIcon family={entry.family} className="size-4" />
            ) : (
              <ProviderInstanceIcon
                driverKind={entry.driver}
                displayName={label}
                iconClassName="size-4"
              />
            )}
            <span className="flex-1 truncate text-sm text-foreground">{label}</span>
            <ProviderAccentColorPicker
              layout="inline"
              purpose="usageBar"
              displayName={label}
              value={props.colors[entry.key]}
              onCommit={(color) => props.setColor(entry.key, color)}
            />
          </div>
        );
      })}
    </div>
  );
}
