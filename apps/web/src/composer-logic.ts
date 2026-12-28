import "./composer-markdown-math";
import type { ClientSettings } from "@t3tools/contracts/settings";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import { composerRequiresModifier } from "@t3tools/client-runtime/composer-shortcut-context";
import type { ComposerPathSearchTarget } from "@t3tools/client-runtime/state/threads";
import {
  collectAssistantCitations,
  serializeAssistantCitation,
  withAssistantCitationComment,
} from "@t3tools/shared/assistantCitations";
import type { ComposerContextReferenceOccurrence } from "@t3tools/shared/composerContextReferences";
import {
  detectComposerTrigger as detectSharedComposerTrigger,
  type ComposerTrigger as SharedComposerTrigger,
} from "@t3tools/shared/composerTrigger";
import {
  splitPromptIntoComposerSegments,
  type ComposerPromptSegment,
} from "@t3tools/client-runtime/composer-editor/mentions";

import {
  resolveShortcutCommand,
  type ShortcutEventLike,
  type ShortcutMatchContext,
} from "./keybindings";

export type ComposerTriggerKind = SharedComposerTrigger["kind"] | "emoji";
export type ComposerTrigger =
  | SharedComposerTrigger
  | (Omit<SharedComposerTrigger, "kind"> & { kind: "emoji" });
export type ComposerSlashCommand =
  | "model"
  | "secret"
  | "side"
  | "btw"
  | "clear"
  | "fork"
  | "wrapped";
export type ComposerSubmissionIntent = "foreground" | "background" | "next" | "alternate";

/** Past a space, an `@` search that no name fits may be prose, so it shows no menu and owns no keys. */
export function isComposerMenuShown(trigger: ComposerTrigger | null, itemCount: number): boolean {
  return (
    trigger !== null && (itemCount > 0 || trigger.kind !== "path" || !/\s/u.test(trigger.query))
  );
}

export function isPathSuggestionCurrent(
  searchTarget: ComposerPathSearchTarget,
  trigger: ComposerTrigger | null,
  environmentId: EnvironmentId | null,
  cwd: string | null,
) {
  return (
    trigger?.kind === "path" &&
    searchTarget.environmentId === environmentId &&
    searchTarget.cwd === cwd &&
    // Past a space the menu only offers names that contain the query, whichever search found them.
    (searchTarget.query === trigger.query.trim() || /\s/u.test(trigger.query))
  );
}

export function formatAssistantCitationForComposer(citation: AssistantCitation, comment = "") {
  return `${serializeAssistantCitation(withAssistantCitationComment(citation, comment))}\n`;
}

export function insertAssistantCitationIntoPrompt(
  prompt: string,
  cursorInput: number,
  citation: AssistantCitation,
): { text: string; cursor: number } {
  const boundedCursor = clampCursor(prompt, cursorInput);
  const containingCitation = collectAssistantCitations(prompt).find(
    (entry) => boundedCursor > entry.start && boundedCursor < entry.end,
  );
  const cursor = containingCitation?.end ?? boundedCursor;
  const serialized = serializeAssistantCitation(citation);
  const leadingNewline = cursor > 0 && prompt[cursor - 1] !== "\n" ? "\n" : "";
  const skipSpacesEnd =
    prompt[cursor] === " " && (cursor === 0 || prompt[cursor - 1] === "\n") ? cursor + 1 : cursor;
  const hasTrailingNewline = prompt[skipSpacesEnd] === "\n";
  const trailingNewline = hasTrailingNewline ? "" : "\n";
  const inserted = `${leadingNewline}${serialized}${trailingNewline}`;
  const text = `${prompt.slice(0, cursor)}${inserted}${prompt.slice(skipSpacesEnd)}`;
  const nextCursor =
    cursor +
    leadingNewline.length +
    citationCommentOffsets(serialized, citation.comment ?? "").at(-1)!;
  return { text, cursor: nextCursor };
}

export function removeAssistantCitationRange(
  prompt: string,
  startInput: number,
  endInput: number,
): { text: string; cursor: number } {
  const start = clampCursor(prompt, startInput);
  const end = Math.max(start, clampCursor(prompt, endInput));
  const atLineStart = start === 0 || prompt[start - 1] === "\n";
  const hasTrailingNewline = prompt[end] === "\n";
  if (atLineStart && hasTrailingNewline) {
    if (end + 1 === prompt.length && start > 0) {
      const from = start - 1;
      return { text: prompt.slice(0, from), cursor: from };
    }
    return {
      text: `${prompt.slice(0, start)}${prompt.slice(end + 1)}`,
      cursor: start,
    };
  }
  if (atLineStart && end === prompt.length && start > 0) {
    const from = start - 1;
    return { text: prompt.slice(0, from), cursor: from };
  }
  const removeAfter = prompt[end] === " " ? end + 1 : end;
  const removeBefore =
    removeAfter === end && start > 0 && prompt[start - 1] === " " ? start - 1 : start;
  return {
    text: `${prompt.slice(0, removeBefore)}${prompt.slice(removeAfter)}`,
    cursor: removeBefore,
  };
}

export function resolveComposerCitationEdges(input: { beforeText: string; afterText: string }): {
  leading: boolean;
  trailing: boolean;
} {
  return {
    leading: input.beforeText.trim().length === 0 && !input.beforeText.includes("\n"),
    trailing: input.afterText.trim().length === 0 && !input.afterText.includes("\n"),
  };
}

/**
 * What else a send-and-next chord means in the same thread. A key bound only to send-and-next
 * means nothing else and always leaves.
 */
export function sendAndNextChordMeanings(
  input: Parameters<typeof composerSubmissionIntentForKey>[0],
): { readonly sendsQueuedMessage: boolean; readonly followsUp: boolean } {
  const sendsQueuedMessage =
    resolveShortcutCommand(input.event, input.keybindings, {
      ...(input.platform === undefined ? {} : { platform: input.platform }),
      // The queued row resolves the chord it shows with this same context. Left out, editableFocus
      // would be read from the focused composer.
      context: { terminalFocus: false, editableFocus: false },
    }) === "thread.steerQueuedMessage";
  return {
    sendsQueuedMessage,
    followsUp:
      sendsQueuedMessage ||
      composerSubmissionIntentForKey({ ...input, isRunning: true }) === "alternate",
  };
}

export function composerSubmissionIntentForKey(input: {
  event: ShortcutEventLike & { isComposing?: boolean; keyCode?: number; repeat?: boolean };
  keybindings: ResolvedKeybindingsConfig;
  /** The when-clause context ChatView's shortcut listeners see, so both resolve Enter alike. */
  context: Partial<ShortcutMatchContext> | (() => Partial<ShortcutMatchContext>);
  platform?: string;
  isSoftwareKeyboardOpen: boolean;
  /** Whether the client can show a software keyboard at all, open or not. */
  hasSoftwareKeyboard: boolean;
  isDraftThread: boolean;
  isRunning?: boolean;
  sendShortcut?: ClientSettings["sendShortcut"];
  prompt?: string;
}): ComposerSubmissionIntent | null {
  const { event } = input;
  if (event.isComposing || event.keyCode === 229 || event.repeat) return null;
  // A software keyboard's Enter has no physical key behind it, so its `code` is empty. Android
  // resizes both viewports for the keyboard, which the viewport check reads as a window resize.
  // Dictation and macro tools on a computer inject Enter with an empty `code` too, and theirs sends.
  const isSoftwareKeyboardEnter =
    input.isSoftwareKeyboardOpen || (input.hasSoftwareKeyboard && event.code === "");
  if (isSoftwareKeyboardEnter && event.key === "Enter" && !event.metaKey && !event.ctrlKey)
    return null;
  const command = resolveShortcutCommand(event, input.keybindings, {
    ...(input.platform === undefined ? {} : { platform: input.platform }),
    ...(event.key === "Enter"
      ? {}
      : {
          matchCommand: (candidate) =>
            candidate === "composer.sendAlternate" ||
            candidate === "composer.sendBackground" ||
            candidate === "composer.sendAndNewThread" ||
            candidate === "composer.sendAndNextThread",
        }),
    readContext: () => ({
      ...(typeof input.context === "function" ? input.context() : input.context),
      composerFocus: true,
      editableFocus: true,
      draftThreadRoute: input.isDraftThread,
      turnRunning: input.isRunning === true,
      composerRequiresModifier: composerRequiresModifier(input.sendShortcut, input.prompt ?? ""),
    }),
  });
  if (command === "composer.sendAlternate" && input.isRunning) return "alternate";
  if (command === "composer.sendBackground" && input.isDraftThread) return "background";
  if (command === "composer.sendAndNewThread" && !input.isDraftThread) return "background";
  if (command === "composer.sendAndNextThread" && !input.isDraftThread) return "next";
  // `useChatShortcuts` consumes `thread.steerQueuedMessage` whenever a queued message exists,
  // so reaching here means the queue is empty.
  if (
    (command !== null && command !== "thread.steerQueuedMessage") ||
    event.key !== "Enter" ||
    event.shiftKey ||
    event.altKey
  )
    return null;
  if (
    composerRequiresModifier(input.sendShortcut, input.prompt ?? "") &&
    !event.metaKey &&
    !event.ctrlKey
  )
    return null;
  return "foreground";
}

function clampCursor(text: string, cursor: number): number {
  if (!Number.isFinite(cursor)) return text.length;
  return Math.max(0, Math.min(text.length, Math.floor(cursor)));
}

function isWhitespace(char: string): boolean {
  return /\s/.test(char);
}

function tokenStartForCursor(text: string, cursor: number): number {
  let index = cursor - 1;
  while (index >= 0 && !isWhitespace(text[index] ?? "")) {
    index -= 1;
  }
  return index + 1;
}

// URLSearchParams encodes spaces as + and counts astral characters as one UTF-8 sequence.
export function citationCommentOffsets(source: string, comment: string): number[] {
  const start = source.lastIndexOf("&comment=");
  const offsets = [start < 0 ? source.length : start + "&comment=".length];
  for (const character of comment) {
    const encoded = new URLSearchParams({ c: character }).toString().slice(2);
    const end = offsets.at(-1)! + encoded.length;
    if (character.length === 2) offsets.push(end);
    offsets.push(end);
  }
  return offsets;
}

export function expandCollapsedComposerCursor(
  text: string,
  cursorInput: number,
  literalText = false,
): number {
  if (literalText) return clampCursor(text, cursorInput);
  const collapsedCursor = clampCursor(text, cursorInput);
  const segments = splitPromptIntoComposerSegments(text);
  if (segments.length === 0) {
    return collapsedCursor;
  }

  let remaining = collapsedCursor;
  let expandedCursor = 0;

  for (const segment of segments) {
    if (segment.type === "citation") {
      const offsets = citationCommentOffsets(segment.source, segment.citation.comment ?? "");
      if (remaining === 0) return expandedCursor;
      if (remaining <= offsets.length) return expandedCursor + offsets[remaining - 1]!;
      remaining -= offsets.length;
      expandedCursor += segment.source.length;
      continue;
    }
    if (segment.type === "mention" || segment.type === "context-reference") {
      const expandedLength = segment.source.length;
      if (remaining <= 1) {
        return expandedCursor + (remaining === 0 ? 0 : expandedLength);
      }
      remaining -= 1;
      expandedCursor += expandedLength;
      continue;
    }
    if (segment.type !== "text") {
      const expandedLength = segment.source.length;
      if (remaining <= 1) {
        return expandedCursor + (remaining === 0 ? 0 : expandedLength);
      }
      remaining -= 1;
      expandedCursor += expandedLength;
      continue;
    }

    const segmentLength = segment.text.length;
    if (remaining <= segmentLength) {
      return expandedCursor + remaining;
    }
    remaining -= segmentLength;
    expandedCursor += segmentLength;
  }

  return expandedCursor;
}

function collapsedSegmentLength(segment: ComposerPromptSegment): number {
  if (segment.type === "citation") return 1 + (segment.citation.comment?.length ?? 0);
  if (segment.type === "text") {
    return segment.text.length;
  }
  return 1;
}

function clampCollapsedComposerCursorForSegments(
  segments: ReadonlyArray<ComposerPromptSegment>,
  cursorInput: number,
): number {
  const collapsedLength = segments.reduce(
    (total, segment) => total + collapsedSegmentLength(segment),
    0,
  );
  if (!Number.isFinite(cursorInput)) {
    return collapsedLength;
  }
  return Math.max(0, Math.min(collapsedLength, Math.floor(cursorInput)));
}

export function clampCollapsedComposerCursor(
  text: string,
  cursorInput: number,
  literalText = false,
): number {
  if (literalText) return clampCursor(text, cursorInput);
  return clampCollapsedComposerCursorForSegments(
    splitPromptIntoComposerSegments(text),
    cursorInput,
  );
}

export function collapseExpandedComposerCursor(
  text: string,
  cursorInput: number,
  literalText = false,
  contextReferences?: ReadonlyArray<ComposerContextReferenceOccurrence>,
): number {
  if (literalText) return clampCursor(text, cursorInput);
  const expandedCursor = clampCursor(text, cursorInput);
  const segments = splitPromptIntoComposerSegments(text, contextReferences);
  if (segments.length === 0) {
    return expandedCursor;
  }

  let remaining = expandedCursor;
  let collapsedCursor = 0;

  for (const segment of segments) {
    if (segment.type === "citation") {
      const offsets = citationCommentOffsets(segment.source, segment.citation.comment ?? "");
      if (remaining === 0) return collapsedCursor;
      if (remaining <= segment.source.length) {
        const index = offsets.findLastIndex((offset) => offset <= remaining);
        return collapsedCursor + 1 + Math.max(0, index);
      }
      remaining -= segment.source.length;
      collapsedCursor += offsets.length;
      continue;
    }
    if (segment.type === "mention" || segment.type === "context-reference") {
      const expandedLength = segment.source.length;
      if (remaining === 0) {
        return collapsedCursor;
      }
      if (remaining <= expandedLength) {
        return collapsedCursor + 1;
      }
      remaining -= expandedLength;
      collapsedCursor += 1;
      continue;
    }
    if (segment.type !== "text") {
      const expandedLength = segment.source.length;
      if (remaining === 0) {
        return collapsedCursor;
      }
      if (remaining <= expandedLength) {
        return collapsedCursor + 1;
      }
      remaining -= expandedLength;
      collapsedCursor += 1;
      continue;
    }

    const segmentLength = segment.text.length;
    if (remaining <= segmentLength) {
      return collapsedCursor + remaining;
    }
    remaining -= segmentLength;
    collapsedCursor += segmentLength;
  }

  return collapsedCursor;
}

export function canOpenAgentConfigTrigger(text: string, cursorInput: number): boolean {
  const cursor = clampCursor(text, cursorInput);
  return cursor === 0 || /\s/.test(text[cursor - 1] ?? "");
}

/** The shared trigger, except that `:name` opens the emoji picker; a bare `:` still lists skills. */
export function detectComposerTrigger(text: string, cursorInput: number): ComposerTrigger | null {
  const trigger = detectSharedComposerTrigger(text, cursorInput);
  if (trigger?.kind !== "skill") return trigger;
  const token = text.slice(trigger.rangeStart, trigger.rangeEnd);
  // A bare colon and a closed `:name:` are punctuation here; `:name` opens the emoji picker.
  if (token === ":" || /^:[a-z0-9_+-]+:$/i.test(token)) return null;
  return /^:[a-z][a-z0-9_+-]*$/.test(token) ? { ...trigger, kind: "emoji" } : trigger;
}

export function pastedPathQueryLength(
  lineBefore: string,
  pasted: string,
  pathQueryActive = true,
): number {
  if (!pathQueryActive) return 0;
  if (detectComposerTrigger(lineBefore, lineBefore.length)?.kind !== "path") return 0;
  return /^\S*/.exec(pasted)![0].length;
}

export function composerStateAtPromptEnd(
  text: string,
  literalText = false,
): {
  cursor: number;
  trigger: ComposerTrigger | null;
} {
  const cursor = collapseExpandedComposerCursor(text, text.length, literalText);
  return {
    cursor,
    trigger: literalText ? null : detectComposerTrigger(text, text.length),
  };
}

/**
 * A replacement ending in a space swallows one space already after the range, so inserting
 * `@file ` before existing text does not leave a double space.
 */
export function extendReplacementRangeForTrailingSpace(
  text: string,
  rangeEnd: number,
  replacement: string,
): number {
  if (!replacement.endsWith(" ")) {
    return rangeEnd;
  }
  return text[rangeEnd] === " " ? rangeEnd + 1 : rangeEnd;
}

export { replaceCitationCommentText as replaceTextRange } from "@t3tools/shared/assistantCitations";
