import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderOptionSelection } from "@t3tools/contracts/model";
import { createModelSelection } from "@t3tools/shared/model";
import { useAtomValue } from "@effect/atom-react";
import { T } from "gt-react";
import { msg, useMessages } from "gt-react";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

/** Saves the picker's current model and options as the model new Quick Question threads use. */
export function QuickQuestionDefaultControl(props: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  readonly options: ReadonlyArray<ProviderOptionSelection> | undefined;
}) {
  const m = useMessages();
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(props.environmentId));
  const save = useAtomCommand(serverEnvironment.updateSettings, "quick question default model");
  if (!settings || props.model === "") return null;
  const selection = createModelSelection(props.instanceId, props.model, props.options);
  const current = settings.quickQuestionModelSelection;
  const isDefault =
    current !== null &&
    JSON.stringify(createModelSelection(current.instanceId, current.model, current.options)) ===
      JSON.stringify(selection);
  return (
    <div className="flex items-center justify-between gap-4 border-t px-3 py-2">
      <span className="text-xs text-muted-foreground">
        {isDefault ? <T>This configuration is the QQ default</T> : <T>Quick Question default</T>}
      </span>
      <Button
        size="xs"
        variant="outline"
        disabled={isDefault}
        onClick={async () => {
          const result = await save({
            environmentId: props.environmentId,
            input: { patch: { quickQuestionModelSelection: selection } },
          });
          if (result._tag === "Success") {
            toastManager.add({ type: "success", title: m(msg("Set as QQ default")) });
          }
        }}
      >
        <T>Set as QQ default</T>
      </Button>
    </div>
  );
}
