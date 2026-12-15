import { speakEnvironmentText, type SpokenSegment } from "@t3tools/client-runtime/voice-input";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { SPOKEN_OUTPUT_SAMPLE_RATE } from "@t3tools/contracts";

import { runEnvironmentSpeech } from "./runEnvironmentSpeech";

let context: AudioContext | null = null;
const audioContext = () => {
  context ??= new AudioContext({ sampleRate: SPOKEN_OUTPUT_SAMPLE_RATE });
  return context;
};

// Browsers start audio only after a user gesture; sending a message is one.
if (typeof window !== "undefined") {
  const unlock = () => {
    void audioContext()
      .resume()
      .catch(() => undefined);
  };
  window.addEventListener("pointerdown", unlock, { capture: true });
  window.addEventListener("keydown", unlock, { capture: true });
}

const toAudioBuffer = (pcm: Uint8Array) => {
  const samples = new Int16Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.byteLength / 2));
  const buffer = audioContext().createBuffer(
    1,
    Math.max(samples.length, 1),
    SPOKEN_OUTPUT_SAMPLE_RATE,
  );
  const channel = buffer.getChannelData(0);
  for (let index = 0; index < samples.length; index += 1) channel[index] = samples[index]! / 32768;
  return buffer;
};

/**
 * Synthesizes segments one at a time on the environment and plays them back to back. The
 * next segment renders while the current one plays; `cancel` drops all of it at once.
 */
export class SpokenOutputPlayer {
  private queue: SpokenSegment[] = [];
  private generation = 0;
  private synthesizing = false;
  private playingUntil = 0;
  private readonly sources = new Set<AudioBufferSourceNode>();

  constructor(private readonly prepared: PreparedConnection) {}

  enqueue(segments: ReadonlyArray<SpokenSegment>) {
    if (segments.length === 0) return;
    this.queue.push(...segments);
    void this.drain();
  }

  cancel() {
    this.generation += 1;
    this.queue = [];
    this.playingUntil = 0;
    for (const source of this.sources) {
      try {
        source.stop();
      } catch {
        // Already ended.
      }
    }
    this.sources.clear();
  }

  private async drain() {
    if (this.synthesizing) return;
    this.synthesizing = true;
    const generation = this.generation;
    try {
      while (this.queue.length > 0 && generation === this.generation) {
        const segment = this.queue.shift()!;
        const pcm = await runEnvironmentSpeech(
          speakEnvironmentText(
            this.prepared,
            segment.text,
            segment.speed,
            () => generation === this.generation,
          ),
        ).catch(() => null);
        if (generation !== this.generation) break;
        if (pcm) this.play(Uint8Array.from(atob(pcm.pcm), (char) => char.charCodeAt(0)));
      }
    } finally {
      this.synthesizing = false;
      // A cancel during synthesis may have left new segments for the next generation.
      if (this.queue.length > 0) void this.drain();
    }
  }

  private play(pcm: Uint8Array) {
    const audio = audioContext();
    const source = audio.createBufferSource();
    source.buffer = toAudioBuffer(pcm);
    source.connect(audio.destination);
    // Each segment starts when the previous one ends, so they never overlap.
    const startAt = Math.max(audio.currentTime, this.playingUntil);
    this.playingUntil = startAt + source.buffer.duration;
    this.sources.add(source);
    source.onended = () => this.sources.delete(source);
    source.start(startAt);
  }
}
