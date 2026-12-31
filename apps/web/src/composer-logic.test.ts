import { type AssistantCitation } from "@t3tools/contracts/assistantCitations";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  serializeAssistantCitation,
  collectAssistantCitations,
  expandAssistantCitationsForProvider,
} from "@t3tools/shared/assistantCitations";
import {
  DEFAULT_RESOLVED_KEYBINDINGS,
  compileResolvedKeybindingsConfig,
  mergeWithDefaultKeybindings,
} from "@t3tools/shared/keybindings";
import { describe, expect, it } from "vite-plus/test";
import {
  clampCollapsedComposerCursor,
  collapseExpandedComposerCursor,
  composerSubmissionIntentForKey,
  sendAndNextChordMeanings,
  composerStateAtPromptEnd,
  detectComposerTrigger,
  expandCollapsedComposerCursor,
  canOpenAgentConfigTrigger,
  formatAssistantCitationForComposer,
  insertAssistantCitationIntoPrompt,
  removeAssistantCitationRange,
  resolveComposerCitationEdges,
} from "./composer-logic";
import { carryDisplacedCustomAnswerIntoPrompt } from "./pendingUserInput";
import { formatTerminalContextReference } from "./lib/terminalContext";

const terminalReference = formatTerminalContextReference({
  id: "ctx-1",
  terminalLabel: "Terminal 1",
  lineStart: 3,
  lineEnd: 4,
});

const citation: AssistantCitation = {
  version: 1,
  environmentId: EnvironmentId.make("environment-1"),
  threadId: ThreadId.make("thread-1"),
  messageId: MessageId.make("message-1"),
  text: "Keep Unicode 👋 and punctuation (here).",
  start: 3,
  end: 40,
  prefix: "前: ",
  suffix: " 後",
};

const citationSource = serializeAssistantCitation(citation).replaceAll("+", "%20");

describe("formatAssistantCitationForComposer", () => {
  it("places the serialized citation on its own line ready for composer commentary beneath it", () => {
    const comment = 'What does "keep" mean? 👋\n  Please show an example.';
    const text = formatAssistantCitationForComposer(citation, `  ${comment}\n`);
    const boundCitation = { ...citation, comment };
    expect(text).toBe(`${serializeAssistantCitation(boundCitation)}\n`);
    expect(collectAssistantCitations(text).map((entry) => entry.citation)).toEqual([boundCitation]);
    expect(expandAssistantCitationsForProvider(text)).toMatch(/^\[assistant-quote-1\]\n\n/);
  });
});

describe("assistant citation draft helpers", () => {
  const secondCitation: AssistantCitation = {
    ...citation,
    messageId: MessageId.make("message-2"),
    text: "Second quoted passage",
    prefix: "before ",
    suffix: " after",
  };

  it("inserts single and multiple cites with the caret inside each bound comment", () => {
    const first = insertAssistantCitationIntoPrompt("", 0, citation);
    const firstToken = serializeAssistantCitation(citation);
    expect(first).toEqual({
      text: `${firstToken}\n`,
      cursor: firstToken.length,
      citationStart: 0,
    });

    const commented = { ...citation, comment: "Check **this** in @app.ts" };
    const withComment = `${serializeAssistantCitation(commented)}\n`;
    const second = insertAssistantCitationIntoPrompt(
      withComment,
      withComment.length,
      secondCitation,
    );
    const secondToken = serializeAssistantCitation(secondCitation);
    expect(second).toEqual({
      text: `${serializeAssistantCitation(commented)}\n${secondToken}\n`,
      cursor: `${serializeAssistantCitation(commented)}\n${secondToken}`.length,
      citationStart: withComment.length,
    });

    const parsed = collectAssistantCitations(second.text);
    expect(parsed.map((entry) => entry.citation)).toEqual([commented, secondCitation]);
    expect(expandAssistantCitationsForProvider(`${second.text}And compare here.`)).toContain(
      "[assistant-quote-1]\n[assistant-quote-2]\nAnd compare here.",
    );
    expect(
      insertAssistantCitationIntoPrompt(
        withComment,
        withComment.indexOf("&comment=") + 10,
        secondCitation,
      ),
    ).toEqual(second);
  });

  it("removes a sole or multi-cite quote cleanly from the draft", () => {
    const firstToken = serializeAssistantCitation(citation);
    const secondToken = serializeAssistantCitation(secondCitation);

    const sole = `${firstToken}\n`;
    expect(removeAssistantCitationRange(sole, 0, firstToken.length)).toEqual({
      text: "",
      cursor: 0,
    });

    const multi = `${firstToken}\nFirst comment\n${secondToken}\nSecond comment`;
    const withoutFirst = removeAssistantCitationRange(multi, 0, firstToken.length);
    expect(withoutFirst).toEqual({
      text: `First comment\n${secondToken}\nSecond comment`,
      cursor: 0,
    });

    const trailingUncommented = `${firstToken}\nFirst comment\n${secondToken}\n`;
    const secondStart = `${firstToken}\nFirst comment\n`.length;
    expect(
      removeAssistantCitationRange(
        trailingUncommented,
        secondStart,
        secondStart + secondToken.length,
      ),
    ).toEqual({
      text: `${firstToken}\nFirst comment`,
      cursor: `${firstToken}\nFirst comment`.length,
    });
  });

  it("computes leading and trailing block edges matching sent-message ResponseCard spacing", () => {
    expect(resolveComposerCitationEdges({ beforeText: "", afterText: "\nCommentary" })).toEqual({
      leading: true,
      trailing: false,
    });
    expect(resolveComposerCitationEdges({ beforeText: "", afterText: "\n" })).toEqual({
      leading: true,
      trailing: false,
    });
    expect(
      resolveComposerCitationEdges({ beforeText: "Intro\n", afterText: "\nCommentary" }),
    ).toEqual({
      leading: false,
      trailing: false,
    });
    expect(resolveComposerCitationEdges({ beforeText: "Intro\n", afterText: "" })).toEqual({
      leading: false,
      trailing: true,
    });
  });
});

describe("composerSubmissionIntentForKey", () => {
  const input = {
    keybindings: DEFAULT_RESOLVED_KEYBINDINGS,
    context: {},
    platform: "Linux",
    isSoftwareKeyboardOpen: false,
    hasSoftwareKeyboard: false,
    isDraftThread: false,
  };
  const enter = {
    key: "Enter",
    code: "Enter",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
  };

  it.each([
    ["enter", "one line", false, "foreground"],
    ["enter", "one line", true, "next"],
    ["mod-enter-multiline", "one line", false, "foreground"],
    ["mod-enter-multiline", "two\nlines", false, null],
    ["mod-enter-multiline", "two\nlines", true, "foreground"],
    ["mod-enter", "one line", false, null],
    ["mod-enter", "one line", true, "foreground"],
  ] as const)("honors %s for %j", (sendShortcut, prompt, ctrlKey, expected) => {
    expect(
      composerSubmissionIntentForKey({
        ...input,
        event: { ...enter, ctrlKey },
        sendShortcut,
        prompt,
      }),
    ).toBe(expected);
  });

  it("lets only a key of its own always send and go to the next thread", () => {
    const keybindings = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([
        {
          key: "alt+enter",
          command: "composer.sendAndNextThread",
          when: "composerFocus && !draftThreadRoute && !turnRunning",
        },
      ]),
    );
    const own = { ...input, keybindings, event: { ...enter, altKey: true } };
    expect(composerSubmissionIntentForKey(own)).toBe("next");
    expect(sendAndNextChordMeanings(own)).toEqual({ sendsQueuedMessage: false, followsUp: false });
    expect(sendAndNextChordMeanings({ ...input, event: { ...enter, ctrlKey: true } })).toEqual({
      sendsQueuedMessage: true,
      followsUp: true,
    });
    expect(
      sendAndNextChordMeanings({
        ...input,
        platform: "MacIntel",
        event: { ...enter, metaKey: true },
      }),
    ).toEqual({ sendsQueuedMessage: false, followsUp: true });
  });

  it.each([["mod-enter", "one line"]] as const)(
    "starts a new thread in the foreground on Mod+Enter with %s",
    (sendShortcut, prompt) => {
      const draft = { ...input, isDraftThread: true, sendShortcut, prompt };
      expect(composerSubmissionIntentForKey({ ...draft, event: { ...enter, ctrlKey: true } })).toBe(
        "foreground",
      );
      expect(
        composerSubmissionIntentForKey({
          ...draft,
          event: { ...enter, ctrlKey: true, altKey: true },
        }),
      ).toBe("background");
    },
  );

  it.each(["enter"] as const)(
    "uses remapped keys and removes the old action bindings with %s",
    (sendShortcut) => {
      const keybindings = mergeWithDefaultKeybindings(
        compileResolvedKeybindingsConfig([
          {
            key: "alt+q",
            command: "composer.sendAlternate",
            when: "composerFocus && turnRunning",
          },
          {
            key: "alt+b",
            command: "composer.sendBackground",
            when: "composerFocus && draftThreadRoute",
          },
        ]),
      );
      const custom = { ...input, keybindings, sendShortcut, prompt: "two\nlines" };
      expect(
        composerSubmissionIntentForKey({
          ...custom,
          isRunning: true,
          event: { ...enter, key: "q", altKey: true },
        }),
      ).toBe("alternate");
      expect(
        composerSubmissionIntentForKey({
          ...custom,
          isDraftThread: true,
          event: { ...enter, key: "b", altKey: true },
        }),
      ).toBe("background");
      expect(
        composerSubmissionIntentForKey({
          ...custom,
          isRunning: true,
          event: { ...enter, ctrlKey: true },
        }),
      ).toBe("foreground");
      expect(
        composerSubmissionIntentForKey({
          ...custom,
          isDraftThread: true,
          event: { ...enter, ctrlKey: true, shiftKey: true },
        }),
      ).toBeNull();
      expect(
        composerSubmissionIntentForKey({
          ...custom,
          isRunning: true,
          event: { ...enter, ctrlKey: true, shiftKey: true },
        }),
      ).toBeNull();
      expect(
        composerSubmissionIntentForKey({ ...custom, event: { ...enter, key: "b", altKey: true } }),
      ).toBeNull();
    },
  );

  it.each(["MacIntel", "Linux"])(
    "keeps modifier submission available with the software keyboard open on %s",
    (platform) => {
      const modEnter = {
        ...enter,
        metaKey: platform === "MacIntel",
        ctrlKey: platform !== "MacIntel",
      };
      const keyboardOpen = { ...input, platform, isSoftwareKeyboardOpen: true };
      expect(composerSubmissionIntentForKey({ ...keyboardOpen, event: modEnter })).toBe("next");
      expect(
        composerSubmissionIntentForKey({ ...keyboardOpen, isRunning: true, event: modEnter }),
      ).toBe("alternate");
      expect(
        composerSubmissionIntentForKey({ ...keyboardOpen, isDraftThread: true, event: modEnter }),
      ).toBe("background");
    },
  );

  it.each([
    { isSoftwareKeyboardOpen: true },
    { hasSoftwareKeyboard: true, event: { ...enter, code: "" } },
    { event: { ...enter, isComposing: true } },
    { event: { ...enter, keyCode: 229 } },
    { event: { ...enter, repeat: true } },
  ])("does not submit with %j", (override) => {
    expect(composerSubmissionIntentForKey({ ...input, event: enter, ...override })).toBeNull();
  });

  it("submits an Enter that a dictation or macro tool injects with an empty code", () => {
    expect(composerSubmissionIntentForKey({ ...input, event: { ...enter, code: "" } })).toBe(
      "foreground",
    );
  });

  it("falls through Ctrl+Enter to foreground submit when no queued message intercepted it", () => {
    const cases = [
      ["MacIntel", { composerEmpty: false }, "enter", "hello", { ctrlKey: true }, "foreground"],
      ["MacIntel", { composerEmpty: false }, "mod-enter", "hello", { ctrlKey: true }, "foreground"],
      ["Linux", { composerEmpty: true }, "mod-enter", "", { ctrlKey: true }, "foreground"],
      [
        "MacIntel",
        { composerEmpty: true },
        "enter",
        "hello",
        { metaKey: true, shiftKey: true },
        null,
      ],
      ["Linux", { composerEmpty: true }, "enter", "hello", { ctrlKey: true, shiftKey: true }, null],
    ] as const;
    for (const [platform, context, sendShortcut, prompt, mods, expected] of cases) {
      expect(
        composerSubmissionIntentForKey({
          ...input,
          platform,
          context,
          sendShortcut,
          prompt,
          event: { ...enter, ...mods },
        }),
      ).toBe(expected);
    }
  });
});

describe("detectComposerTrigger", () => {
  it("opens the emoji picker for a Unicode-spaced `:name`", () => {
    expect(detectComposerTrigger("日本語\u3000:review", 11)?.kind).toBe("emoji");
  });

  it("checks whether % can open the detached agent configuration popover without matching % in text", () => {
    expect(canOpenAgentConfigTrigger("", 0)).toBe(true);
    expect(canOpenAgentConfigTrigger("Use ", 4)).toBe(true);
    expect(canOpenAgentConfigTrigger("Use\n", 4)).toBe(true);
    expect(canOpenAgentConfigTrigger("Use\t", 4)).toBe(true);
    expect(canOpenAgentConfigTrigger("Use 50", 6)).toBe(false);
    expect(canOpenAgentConfigTrigger("foo", 3)).toBe(false);
    expect(canOpenAgentConfigTrigger("Use %[model: x/y]", 17)).toBe(false);
    expect(canOpenAgentConfigTrigger("Use %[model: x/y] ", 18)).toBe(true);

    expect(detectComposerTrigger("Use %", 5)).toBeNull();
    expect(detectComposerTrigger("Use %mo", 7)).toBeNull();
    expect(detectComposerTrigger("Use #12", 7)?.kind).toBe("pull-request");
    expect(detectComposerTrigger("Use 50%", 7)).toBeNull();
    expect(detectComposerTrigger("Use %[model: x/y]", 17)).toBeNull();
  });
});

describe("expandCollapsedComposerCursor", () => {
  it("maps collapsed mention cursor to expanded text cursor", () => {
    const text = "what's in my @AGENTS.md fsfdas";
    const collapsedCursorAfterMention = "what's in my ".length + 2;
    const expandedCursorAfterMention = "what's in my @AGENTS.md ".length;

    expect(expandCollapsedComposerCursor(text, collapsedCursorAfterMention)).toBe(
      expandedCursorAfterMention,
    );
  });

  it("allows path trigger detection to close after selecting a mention", () => {
    const text = "what's in my [AGENTS.md](AGENTS.md) ";
    const collapsedCursorAfterMention = "what's in my ".length + 2;
    const expandedCursor = expandCollapsedComposerCursor(text, collapsedCursorAfterMention);

    expect(detectComposerTrigger(text, expandedCursor)).toBeNull();
  });
});

describe("composerStateAtPromptEnd", () => {
  it("collapses mention chips so the next keystroke lands after the draft", () => {
    const prompt = carryDisplacedCustomAnswerIntoPrompt("", "see @AGENTS.md please");

    expect(composerStateAtPromptEnd(prompt).cursor).toBe("see ".length + 1 + " please".length);
    expect(composerStateAtPromptEnd(prompt).cursor).not.toBe(0);
    expect(composerStateAtPromptEnd(prompt).cursor).not.toBe(prompt.length);
  });

  it("detects a trigger at the end of the draft after a mention chip", () => {
    const prompt = "see @AGENTS.md @src/comp";

    expect(composerStateAtPromptEnd(prompt).trigger).toEqual({
      kind: "path",
      query: "src/comp",
      rangeStart: "see @AGENTS.md ".length,
      rangeEnd: prompt.length,
    });
    expect(composerStateAtPromptEnd(prompt, true).trigger).toBeNull();
  });
});

describe("assistant citation cursor offsets", () => {
  it("roundtrips editable comment offsets through URL encoding and rich-text markers", () => {
    const comment = "Check **雪** + & % then 👋";
    const source = serializeAssistantCitation({ ...citation, comment });
    for (let offset = 0; offset <= comment.length; offset += 1) {
      if (offset === comment.length - 1) continue;
      const expanded = expandCollapsedComposerCursor(source, 1 + offset);
      expect(collapseExpandedComposerCursor(source, expanded)).toBe(1 + offset);
    }
    expect(clampCollapsedComposerCursor(source, Infinity)).toBe(1 + comment.length);
  });

  it("roundtrips every collapsed offset across citations, mentions, skills, and Unicode", () => {
    const prefix = "👋(";
    const between = "),雪";
    const after = " @AGENTS.md $review ";
    const text = `${prefix}${citationSource}${between}${citationSource}${after}${terminalReference}!`;
    const collapsedLength = `${prefix}□${between}□ □ □ □!`.length;
    const boundaries = [
      [prefix.length, prefix.length],
      [prefix.length + 1, prefix.length + citationSource.length],
      [prefix.length + 1 + between.length, prefix.length + citationSource.length + between.length],
      [
        prefix.length + 2 + between.length,
        prefix.length + citationSource.length * 2 + between.length,
      ],
      [collapsedLength, text.length],
    ] as const;

    for (const [collapsed, expanded] of boundaries) {
      expect(expandCollapsedComposerCursor(text, collapsed)).toBe(expanded);
      expect(collapseExpandedComposerCursor(text, expanded)).toBe(collapsed);
    }
    for (let cursor = 0; cursor <= collapsedLength; cursor += 1) {
      expect(
        collapseExpandedComposerCursor(text, expandCollapsedComposerCursor(text, cursor)),
      ).toBe(cursor);
    }
    expect(clampCollapsedComposerCursor(text, Number.POSITIVE_INFINITY)).toBe(collapsedLength);
  });
});
