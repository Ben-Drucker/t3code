import {
  SPOKEN_OUTPUT_MAX_TEXT_LENGTH,
  SPOKEN_OUTPUT_THINKING_SPEED,
} from "@t3tools/contracts/speech";
import { type OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";

export type SpokenSegment = { readonly text: string; readonly speed: number };

export type SpokenOutputUpdate = {
  /** Speech already queued no longer applies: a new message started or the turn stopped. */
  readonly cancel: boolean;
  readonly segments: ReadonlyArray<SpokenSegment>;
};

const SENTENCE_END = /[.!?…:;](?=["')\]*_]*(?:\s|$))|\n\s*\n/g;

/** Turns streamed markdown into plain words a voice can read. Code is skipped. */
export function speakableText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/`([^`\n]*)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, "")
    .replace(/^\s*\|.*\|\s*$/gm, " ")
    .replace(/[*_~]{1,3}([^*_~\n]+)[*_~]{1,3}/g, "$1")
    .replace(/<[^>\n]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Splits off the complete sentences at the start of `text`. With `final`, the rest is one
 * more sentence. Returns the sentences and how many characters they used.
 */
export function takeSentences(
  text: string,
  final: boolean,
): { readonly sentences: string[]; readonly consumed: number } {
  const sentences: string[] = [];
  let start = 0;
  // An unclosed code fence holds back everything after it until it closes.
  const fences = [...text.matchAll(/```/g)];
  const limit = fences.length % 2 === 1 && !final ? fences.at(-1)!.index : text.length;
  for (const match of text.slice(0, limit).matchAll(SENTENCE_END)) {
    const end = match.index + match[0].length;
    // A period at the very end may still be "3." of "3.5"; wait for what follows.
    if (!final && end === limit && match[0] !== "\n\n") continue;
    if (insideCodeFence(text, end)) continue;
    sentences.push(text.slice(start, end));
    start = end;
  }
  if (final && start < text.length) {
    sentences.push(text.slice(start));
    start = text.length;
  }
  return {
    sentences: sentences.flatMap(splitLong).map(speakableText).filter(hasWords),
    consumed: start,
  };
}

const insideCodeFence = (text: string, offset: number) =>
  (text.slice(0, offset).match(/```/g)?.length ?? 0) % 2 === 1;

const hasWords = (text: string) => /[\p{L}\p{N}]/u.test(text);

function splitLong(sentence: string): string[] {
  if (sentence.length <= SPOKEN_OUTPUT_MAX_TEXT_LENGTH) return [sentence];
  const parts: string[] = [];
  let rest = sentence;
  while (rest.length > SPOKEN_OUTPUT_MAX_TEXT_LENGTH) {
    const cut = rest.lastIndexOf(" ", SPOKEN_OUTPUT_MAX_TEXT_LENGTH);
    const at = cut > 0 ? cut : SPOKEN_OUTPUT_MAX_TEXT_LENGTH;
    parts.push(rest.slice(0, at));
    rest = rest.slice(at);
  }
  return [...parts, rest];
}

type Tracked = { consumed: number; done: boolean };

/**
 * Follows one thread's visible turn items and reports the new sentences to speak. Text that
 * existed when tracking started is history and is never spoken.
 */
export class SpokenOutputTracker {
  private readonly items = new Map<string, Tracked>();
  private started = false;

  update(
    items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
    options: { readonly speakThinking: boolean },
  ): SpokenOutputUpdate {
    const segments: SpokenSegment[] = [];
    let cancel = false;
    for (const { item } of items) {
      if (item.type === "user_message") {
        if (this.started && !this.items.has(item.id)) {
          cancel = true;
          segments.length = 0;
        }
        this.items.set(item.id, { consumed: 0, done: true });
        continue;
      }
      if (item.type !== "assistant_message" && item.type !== "reasoning") continue;
      const tracked = this.items.get(item.id);
      if (!this.started) {
        this.items.set(item.id, { consumed: item.text.length, done: !item.streaming });
        continue;
      }
      if (tracked?.done) continue;
      const state = tracked ?? { consumed: 0, done: false };
      this.items.set(item.id, state);
      const stopped = item.status === "interrupted" || item.status === "cancelled";
      if (stopped) {
        state.done = true;
        cancel = true;
        segments.length = 0;
        continue;
      }
      const final = !item.streaming;
      const speaks = item.type === "assistant_message" || options.speakThinking;
      const { sentences, consumed } = takeSentences(item.text.slice(state.consumed), final);
      state.consumed += consumed;
      state.done = final;
      if (!speaks) continue;
      const speed = item.type === "reasoning" ? SPOKEN_OUTPUT_THINKING_SPEED : 1;
      for (const text of sentences) segments.push({ text, speed });
    }
    this.started = true;
    return { cancel, segments };
  }
}
