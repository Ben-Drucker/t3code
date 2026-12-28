import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import {
  getSpeechSynthesisModels,
  SpokenOutputTracker,
  type SpokenSegment,
} from "@t3tools/client-runtime/voice-input";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ReadAloudSettings } from "@t3tools/contracts/readAloud";
import * as Option from "effect/Option";
import { useEffect, useRef } from "react";

import { useClientSettings } from "../hooks/useSettings";
import { useLiveVisibleTurnItems } from "../state/entities";
import { usePreparedConnection } from "../state/session";
import { readAloudController } from "./readAloud";
import { runEnvironmentSpeech } from "./runEnvironmentSpeech";

const SPOKEN_OUTPUT_ID = "spoken-output";

/** The user's Read Aloud voice; without one, Kokoro on the thread's environment once downloaded. */
async function spokenSettings(
  saved: ReadAloudSettings,
  prepared: PreparedConnection,
): Promise<ReadAloudSettings | null> {
  if (saved.provider !== "off") {
    return { ...saved, environmentId: saved.environmentId ?? prepared.environmentId };
  }
  const catalog = await runEnvironmentSpeech(getSpeechSynthesisModels(prepared, "local"));
  const kokoro = catalog.models.find((model) => model.id === "kokoro-82m");
  if (kokoro?.install?.state !== "installed") return null;
  return {
    ...saved,
    provider: "local",
    environmentId: prepared.environmentId,
    model: kokoro.id,
    voice: "puck",
  };
}

/** Feeds new sentences to the Read Aloud player, one passage at a time. */
function createSpeaker(prepared: PreparedConnection) {
  let queue: SpokenSegment[] = [];
  let draining = false;
  let generation = 0;
  const cancel = () => {
    generation++;
    queue = [];
    if (readAloudController.getSnapshot().id === SPOKEN_OUTPUT_ID) readAloudController.stop();
  };
  const drain = async (saved: ReadAloudSettings) => {
    if (draining) return;
    draining = true;
    const owner = generation;
    try {
      const settings = await spokenSettings(saved, prepared);
      while (settings && owner === generation && queue.length > 0) {
        const { speed } = queue[0]!;
        const end = queue.findIndex((segment) => segment.speed !== speed);
        const passage = queue.splice(0, end === -1 ? queue.length : end);
        await readAloudController.start(
          SPOKEN_OUTPUT_ID,
          passage.map((segment) => segment.text).join(" "),
          { ...settings, speed: Math.min(1.5, settings.speed * speed) },
        );
        // Stopped, failed, or replaced by a manual read: the rest is not wanted.
        if (!readAloudController.hasFinished(SPOKEN_OUTPUT_ID)) break;
      }
    } catch {
      // Speech is optional; the reply stays on screen.
    } finally {
      draining = false;
      queue = [];
    }
  };
  return {
    cancel,
    enqueue: (segments: ReadonlyArray<SpokenSegment>, saved: ReadAloudSettings) => {
      if (segments.length === 0) return;
      queue.push(...segments);
      void drain(saved);
    },
  };
}

/** Reads the active thread's new replies aloud. Renders nothing. */
export function SpokenOutputSpeaker({ threadRef }: { threadRef: ScopedThreadRef | null }) {
  const enabled = useClientSettings((settings) => settings.spokenOutputEnabled);
  const speakThinking = useClientSettings((settings) => settings.spokenOutputSpeakThinking);
  const readAloud = useClientSettings((settings) => settings.readAloud);
  const prepared = Option.getOrNull(usePreparedConnection(threadRef?.environmentId ?? null));
  const active = enabled && threadRef !== null && prepared !== null;
  const items = useLiveVisibleTurnItems(active ? threadRef : null);
  const speaker = useRef<{
    key: string;
    tracker: SpokenOutputTracker;
    player: ReturnType<typeof createSpeaker>;
  } | null>(null);
  const key = active ? `${threadRef.environmentId}\\u0000${threadRef.threadId}` : null;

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
        player: createSpeaker(prepared),
      };
    }
    const update = speaker.current.tracker.update(items, { speakThinking });
    if (update.cancel) speaker.current.player.cancel();
    speaker.current.player.enqueue(update.segments, readAloud);
  }, [items, key, prepared, speakThinking, readAloud]);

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
