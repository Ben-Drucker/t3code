import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "vite-plus/test";

import { SpokenOutputTracker, speakableText, takeSentences } from "./spokenOutput.ts";

type Kind = "assistant_message" | "reasoning" | "user_message";
const item = (
  id: string,
  type: Kind,
  text: string,
  streaming = true,
  status = "running",
): OrchestrationV2ProjectedTurnItem =>
  ({ item: { id, type, text, streaming, status } }) as unknown as OrchestrationV2ProjectedTurnItem;

describe("takeSentences", () => {
  it("holds back an unfinished sentence until more text or the end arrives", () => {
    expect(takeSentences("First one. Second", false)).toEqual({
      sentences: ["First one."],
      consumed: 10,
    });
    expect(takeSentences("Version 3.", false).sentences).toEqual([]);
    expect(takeSentences("Second", true).sentences).toEqual(["Second"]);
  });

  it("skips code blocks and keeps the words around markdown", () => {
    expect(
      takeSentences("Run **this** with `vp test`:\n\n```sh\nvp test. x\n```\n\nDone.", true)
        .sentences,
    ).toEqual(["Run this with vp test:", "Done."]);
    expect(takeSentences("Look:\n```ts\nconst a = 1. b", false).sentences).toEqual(["Look:"]);
  });

  it("drops links and headings to their words", () => {
    expect(speakableText("## See [the docs](https://x.dev) now")).toBe("See the docs now");
  });
});

describe("SpokenOutputTracker", () => {
  it("never speaks text that existed before tracking started", () => {
    const tracker = new SpokenOutputTracker();
    const options = { speakThinking: false };
    expect(tracker.update([item("a", "assistant_message", "Old. Text.", false)], options)).toEqual({
      cancel: false,
      segments: [],
    });
    expect(
      tracker.update(
        [
          item("a", "assistant_message", "Old. Text.", false),
          item("b", "assistant_message", "New. Wor"),
        ],
        options,
      ).segments,
    ).toEqual([{ text: "New.", speed: 1 }]);
  });

  it("speaks a streaming message sentence by sentence, then its tail when it ends", () => {
    const tracker = new SpokenOutputTracker();
    const options = { speakThinking: false };
    tracker.update([], options);
    expect(tracker.update([item("a", "assistant_message", "One. Tw")], options).segments).toEqual([
      { text: "One.", speed: 1 },
    ]);
    expect(
      tracker.update([item("a", "assistant_message", "One. Two. Three")], options).segments,
    ).toEqual([{ text: "Two.", speed: 1 }]);
    expect(
      tracker.update(
        [item("a", "assistant_message", "One. Two. Three", false, "completed")],
        options,
      ).segments,
    ).toEqual([{ text: "Three", speed: 1 }]);
  });

  it("speaks thinking faster only when asked", () => {
    const quiet = new SpokenOutputTracker();
    quiet.update([], { speakThinking: false });
    expect(
      quiet.update([item("r", "reasoning", "Hmm. Ok.", false)], { speakThinking: false }).segments,
    ).toEqual([]);
    const spoken = new SpokenOutputTracker();
    spoken.update([], { speakThinking: true });
    expect(
      spoken.update([item("r", "reasoning", "Hmm.", false)], { speakThinking: true }).segments,
    ).toEqual([{ text: "Hmm.", speed: 1.4 }]);
  });

  it("cancels queued speech when the turn stops or a new message starts", () => {
    const tracker = new SpokenOutputTracker();
    const options = { speakThinking: false };
    tracker.update([], options);
    tracker.update([item("a", "assistant_message", "One. Tw")], options);
    expect(
      tracker.update([item("a", "assistant_message", "One. Two.", false, "interrupted")], options),
    ).toEqual({ cancel: true, segments: [] });
    expect(
      tracker.update(
        [
          item("a", "assistant_message", "One. Two.", false, "interrupted"),
          item("u", "user_message", "next"),
          item("b", "assistant_message", "Fresh. "),
        ],
        options,
      ),
    ).toEqual({ cancel: true, segments: [{ text: "Fresh.", speed: 1 }] });
  });
});
