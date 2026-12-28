import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderOptionSelection } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import type { ReactNode } from "react";
import { createModelSelection } from "@t3tools/shared/model";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT } from "gt-react";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

/** Saves the picker's current model and options as a default for new threads. */
export function ModelDefaultControls(props: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind | undefined;
  readonly model: string;
  readonly options: ReadonlyArray<ProviderOptionSelection> | undefined;
}) {
  const gt = useGT();
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(props.environmentId));
  const save = useAtomCommand(serverEnvironment.updateSettings, "default model");
  if (!settings || props.model === "") return null;
  const selection = createModelSelection(props.instanceId, props.model, props.options);
  const key = (value: ModelSelection | null | undefined) =>
    value
      ? JSON.stringify(createModelSelection(value.instanceId, value.model, value.options))
      : null;
  const { driver } = props;
  const harnessModels = settings.harnessModelSelections ?? {};
  const destinations: ReadonlyArray<{
    readonly id: string;
    readonly label: ReactNode;
    readonly current: ModelSelection | null | undefined;
    readonly patch: ServerSettingsPatch;
  }> = [
    {
      id: "overall",
      label: <T>Overall</T>,
      current: settings.defaultModelSelection,
      patch: { defaultModelSelection: selection },
    },
    ...(driver === undefined
      ? []
      : [
          {
            id: "harness",
            label: <T>This harness</T>,
            current: harnessModels[driver],
            patch: { harnessModelSelections: { ...harnessModels, [driver]: selection } },
          },
        ]),
    {
      id: "qq",
      label: <T>Quick Question</T>,
      current: settings.quickQuestionModelSelection,
      patch: { quickQuestionModelSelection: selection },
    },
  ];
  return (
    <div className="flex flex-wrap items-center gap-2 border-t px-3 py-2">
      <span className="text-xs text-muted-foreground">
        <T>Set as default</T>
      </span>
      {destinations.map((destination) => (
        <Button
          key={destination.id}
          size="xs"
          variant="outline"
          disabled={key(destination.current) === key(selection)}
          onClick={async () => {
            const result = await save({
              environmentId: props.environmentId,
              input: { patch: destination.patch },
            });
            if (result._tag === "Success") {
              toastManager.add({ type: "success", title: gt`Default saved` });
            }
          }}
        >
          {destination.label}
        </Button>
      ))}
    </div>
  );
}
