import { T, useGT } from "gt-react";
import { BrainIcon, Volume2Icon } from "lucide-react";

import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { Switch } from "../ui/switch";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
} from "./threadDetailsPanelStyles";

export function ThreadSpokenOutputPanel() {
  const gt = useGT();
  const enabled = useClientSettings((settings) => settings.spokenOutputEnabled);
  const speakThinking = useClientSettings((settings) => settings.spokenOutputSpeakThinking);
  return (
    <ThreadDetailsSection
      headingId="thread-details-spoken-output-heading"
      title={gt`Spoken output`}
    >
      <div>
        <label
          className={cn(
            "flex items-center rounded-lg py-1.5",
            THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
          )}
        >
          <Volume2Icon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-foreground/80">
              <T>Spoken output mode</T>
            </span>
            {enabled ? (
              <span className="block truncate text-2xs text-muted-foreground">
                <T>Uses your Read Aloud voice from Settings → Voice</T>
              </span>
            ) : null}
          </span>
          <Switch
            checked={enabled}
            aria-label={gt`Spoken output mode`}
            onCheckedChange={(checked) =>
              void updateClientSettings({ spokenOutputEnabled: checked })
            }
          />
        </label>
        <label
          className={cn(
            "flex items-center rounded-lg py-1.5 pl-6",
            THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
            !enabled && "opacity-50",
          )}
        >
          <BrainIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground/80">
            <T>Speak thinking</T>
          </span>
          <Switch
            checked={speakThinking}
            disabled={!enabled}
            aria-label={gt`Speak thinking`}
            onCheckedChange={(checked) =>
              void updateClientSettings({ spokenOutputSpeakThinking: checked })
            }
          />
        </label>
      </div>
    </ThreadDetailsSection>
  );
}
