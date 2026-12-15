import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import {
  downloadEnvironmentSpokenOutput,
  getEnvironmentSpokenOutputStatus,
  removeEnvironmentSpokenOutput,
  SpokenOutputTracker,
} from "@t3tools/client-runtime/voice-input";
import type { EnvironmentSpokenOutputStatus, ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { useEffect, useRef, useSyncExternalStore } from "react";

import { useClientSettings } from "../hooks/useSettings";
import { useLiveVisibleTurnItems } from "../state/entities";
import { usePreparedConnection } from "../state/session";
import { runEnvironmentSpeech } from "./runEnvironmentSpeech";
import { SpokenOutputPlayer } from "./spokenOutputPlayer";

// One status per environment, shared by the speaker and the details panel.
const statuses = new Map<string, EnvironmentSpokenOutputStatus | null>();
const listeners = new Set<() => void>();
const polling = new Set<string>();
const publish = (environmentId: string, status: EnvironmentSpokenOutputStatus | null) => {
  statuses.set(environmentId, status);
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export async function refreshSpokenOutputStatus(prepared: PreparedConnection) {
  const status = await runEnvironmentSpeech(getEnvironmentSpokenOutputStatus(prepared)).catch(
    () => null,
  );
  publish(prepared.environmentId, status);
  if (status?.state === "downloading" && !polling.has(prepared.environmentId)) {
    polling.add(prepared.environmentId);
    setTimeout(() => {
      polling.delete(prepared.environmentId);
      void refreshSpokenOutputStatus(prepared);
    }, 1_000);
  }
  return status;
}

export async function downloadSpokenOutput(prepared: PreparedConnection) {
  publish(
    prepared.environmentId,
    await runEnvironmentSpeech(downloadEnvironmentSpokenOutput(prepared)),
  );
  await refreshSpokenOutputStatus(prepared);
}

export async function removeSpokenOutput(prepared: PreparedConnection) {
  publish(
    prepared.environmentId,
    await runEnvironmentSpeech(removeEnvironmentSpokenOutput(prepared)),
  );
}

/** The environment's Kokoro state, or null until it loads or when it cannot be read. */
export function useSpokenOutputStatus(
  prepared: PreparedConnection | null,
): EnvironmentSpokenOutputStatus | null {
  const environmentId = prepared?.environmentId ?? null;
  const status = useSyncExternalStore(subscribe, () =>
    environmentId === null ? null : (statuses.get(environmentId) ?? null),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the model state from the environment once per connection
  useEffect(() => {
    if (prepared && !statuses.has(prepared.environmentId)) void refreshSpokenOutputStatus(prepared);
  }, [prepared]);
  return status;
}

/** Reads the active thread's new replies aloud. Renders nothing. */
export function SpokenOutputSpeaker({ threadRef }: { threadRef: ScopedThreadRef | null }) {
  const enabled = useClientSettings((settings) => settings.spokenOutputEnabled);
  const speakThinking = useClientSettings((settings) => settings.spokenOutputSpeakThinking);
  const prepared = Option.getOrNull(usePreparedConnection(threadRef?.environmentId ?? null));
  const ready = useSpokenOutputStatus(enabled ? prepared : null)?.state === "ready";
  const active = enabled && ready && threadRef !== null && prepared !== null;
  const items = useLiveVisibleTurnItems(active ? threadRef : null);
  const speaker = useRef<{
    key: string;
    tracker: SpokenOutputTracker;
    player: SpokenOutputPlayer;
  } | null>(null);
  const key = active ? `${threadRef.environmentId}\u0000${threadRef.threadId}` : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- feeds streamed text to the audio output, an external system
  useEffect(() => {
    if (key === null || prepared === null) {
      speaker.current?.player.cancel();
      speaker.current = null;
      return;
    }
    if (speaker.current?.key !== key) {
      speaker.current?.player.cancel();
      speaker.current = {
        key,
        tracker: new SpokenOutputTracker(),
        player: new SpokenOutputPlayer(prepared),
      };
    }
    const update = speaker.current.tracker.update(items, { speakThinking });
    if (update.cancel) speaker.current.player.cancel();
    speaker.current.player.enqueue(update.segments);
  }, [items, key, prepared, speakThinking]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops audio when the chat view goes away
  useEffect(
    () => () => {
      speaker.current?.player.cancel();
      speaker.current = null;
    },
    [],
  );
  return null;
}
