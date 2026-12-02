import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { expect, it, vi } from "vite-plus/test";

import { composerCommandKeyHandler } from "./composerCommandKey";
import type { ComposerCommandItem } from "./ComposerCommandMenu";

it.each(["file", "directory"] as const)(
  "handles Enter and Tab on a highlighted %s and sends when the menu closes",
  (kind) => {
    const item: ComposerCommandItem = {
      id: "path:selected",
      type: "path",
      path: "src/example",
      pathKind: kind,
      label: "example",
      description: "src",
      searchTarget: { environmentId: EnvironmentId.make("local"), cwd: "/repo", query: "ex" },
    };
    const menuOpen = { current: true };
    const onSelectComposerItem = vi.fn();
    const submitComposer = vi.fn();
    const handler = composerCommandKeyHandler({
      keybindings: DEFAULT_RESOLVED_KEYBINDINGS,
      getShortcutContext: () => ({
        terminalFocus: false,
        terminalOpen: false,
        previewFocus: false,
        previewOpen: false,
        isWeb: true,
        isDesktop: false,
      }),
      sendShortcut: "enter",
      routeKind: "server",
      phase: "ready",
      canSteer: false,
      followUpBehavior: "queue",
      isSoftwareKeyboardOpen: false,
      isLiteralPendingAnswer: false,
      composerRichTextEnabled: false,
      pendingUserInputs: [],
      promptHistoryEntries: [],
      promptHistoryPositionRef: { current: null },
      composerDraftTarget: {
        threadId: ThreadId.make("thread"),
        environmentId: EnvironmentId.make("local"),
      },
      promptRef: { current: "@ex" },
      composerImagesRef: { current: [] },
      composerFilesRef: { current: [] },
      composerTerminalContextsRef: { current: [] },
      composerPreviewAnnotations: [],
      composerReviewComments: [],
      composerEditorRef: { current: null },
      composerMenuItemsRef: { current: [{ ...item, id: "first" }, item] },
      activeComposerMenuItemRef: { current: item },
      setComposerDraftPrompt: vi.fn(),
      setComposerDraftThreadContexts: vi.fn(),
      setComposerDraftEnvironmentContexts: vi.fn(),
      setComposerCursor: vi.fn(),
      setComposerTrigger: vi.fn(),
      setComposerHighlightedItemId: vi.fn(),
      dismissComposerTrigger: vi.fn(),
      nudgeComposerMenuHighlight: vi.fn(),
      onSelectComposerItem,
      resolveActiveComposerTrigger: () => ({
        trigger: menuOpen.current
          ? { kind: "path", query: "ex", rangeStart: 0, rangeEnd: 3 }
          : null,
      }),
      readComposerSnapshot: () => ({ value: "@ex" }),
      applyPromptReplacement: vi.fn(),
      submitComposer,
      promptSuggestion: null,
      dismissPromptSuggestion: vi.fn(),
    });

    for (const key of ["Enter", "Tab"]) {
      expect(handler(key, { key } as KeyboardEvent)).toBe(true);
      expect(onSelectComposerItem).toHaveBeenLastCalledWith(
        ...(key === "Tab" && kind === "directory" ? [item, true] : [item]),
      );
      expect(submitComposer).not.toHaveBeenCalled();
    }
    menuOpen.current = false;
    expect(handler("Enter", { key: "Enter" } as KeyboardEvent)).toBe(true);
    expect(submitComposer).toHaveBeenCalledOnce();
  },
);
