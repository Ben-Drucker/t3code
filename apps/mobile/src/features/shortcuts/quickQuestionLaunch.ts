import type { QuickQuestionPreset } from "./quickQuestionPresets";

type Opener = (preset: QuickQuestionPreset) => void;

let opener: Opener | null = null;
let pending: QuickQuestionPreset | null = null;
let focusDraftKey: string | null = null;

/** A home screen action can arrive before the workspace mounts; it then opens on registration. */
export function registerQuickQuestionOpener(next: Opener): () => void {
  opener = next;
  if (pending !== null) {
    const preset = pending;
    pending = null;
    next(preset);
  }
  return () => {
    if (opener === next) opener = null;
  };
}

export function requestQuickQuestion(preset: QuickQuestionPreset): void {
  if (opener) opener(preset);
  else pending = preset;
}

export function requestComposerFocus(draftKey: string): void {
  focusDraftKey = draftKey;
}

/** True once for the draft a quick action opened, so only that composer raises the keyboard. */
export function takeComposerFocus(draftKey: string): boolean {
  if (focusDraftKey !== draftKey) return false;
  focusDraftKey = null;
  return true;
}
