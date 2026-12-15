import type { EnvironmentId } from "@t3tools/contracts";
import { AuthSettingsWriteScope } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { BrainIcon, DownloadIcon, Trash2Icon, Volume2Icon } from "lucide-react";
import * as Option from "effect/Option";
import { useState } from "react";

import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import {
  downloadSpokenOutput,
  removeSpokenOutput,
  useSpokenOutputStatus,
} from "../../speech/spokenOutput";
import { useEnvironmentScope, usePreparedConnection } from "../../state/session";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
} from "./threadDetailsPanelStyles";

const megabytes = (bytes: number) => Math.round(bytes / 1_000_000);

export function ThreadSpokenOutputPanel({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const enabled = useClientSettings((settings) => settings.spokenOutputEnabled);
  const speakThinking = useClientSettings((settings) => settings.spokenOutputSpeakThinking);
  const prepared = Option.getOrNull(usePreparedConnection(environmentId));
  const status = useSpokenOutputStatus(prepared);
  const canManage = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const [busy, setBusy] = useState(false);
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  };
  const missing = status?.state === "missing-model";
  const downloading = status?.state === "downloading";
  const ready = status?.state === "ready";

  return (
    <ThreadDetailsSection
      headingId="thread-details-spoken-output-heading"
      title={gt("Spoken output")}
      actions={
        ready && canManage && prepared ? (
          <SharedTooltipTrigger
            render={
              <ThreadDetailsControl
                size="icon-xs"
                variant="ghost"
                part="icon"
                aria-label={gt("Remove the Kokoro voice")}
                disabled={busy}
                onClick={() => void run(() => removeSpokenOutput(prepared))}
              >
                <Trash2Icon className="size-3.5" />
              </ThreadDetailsControl>
            }
            label={<T>Remove the Kokoro voice</T>}
          />
        ) : null
      }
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
            {enabled && !ready ? (
              <span className="block truncate text-2xs text-muted-foreground">
                {downloading
                  ? gt("Downloading Kokoro voice… {percent}%", {
                      percent: Math.floor(
                        (100 * (status?.downloadedBytes ?? 0)) / (status?.totalBytes || 1),
                      ),
                    })
                  : missing
                    ? (status?.downloadError ?? gt("Needs the Kokoro voice. Download it below."))
                    : status === null
                      ? gt("Not available on this environment")
                      : gt("Not available on this platform")}
              </span>
            ) : null}
          </span>
          <Switch
            checked={enabled}
            aria-label={gt("Spoken output mode")}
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
            aria-label={gt("Speak thinking")}
            onCheckedChange={(checked) =>
              void updateClientSettings({ spokenOutputSpeakThinking: checked })
            }
          />
        </label>
        {missing && prepared ? (
          <ThreadDetailsControl
            size="xs"
            variant="ghost"
            part="row"
            panel
            disabled={busy || !canManage}
            onClick={() => void run(() => downloadSpokenOutput(prepared))}
          >
            <DownloadIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
            <span className="ml-0.5 truncate">
              {gt("Download Kokoro + voices ({size} MB)", {
                size: megabytes(status.totalBytes),
              })}
            </span>
          </ThreadDetailsControl>
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}
