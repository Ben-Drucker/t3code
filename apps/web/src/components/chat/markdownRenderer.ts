import type { Element, ElementContent, Nodes, Root, Text } from "hast";
import { toJsxRuntime, type Components } from "hast-util-to-jsx-runtime";
import { findAutoLinkUrls } from "@t3tools/shared/markdownAutolinkUrls";
import { urlAttributes } from "html-url-attributes";
import type { ReactElement } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";

import { wordsHast, type WordsHastOptions } from "../../markdown/wordsHast";
import { rehypeSpeechOffsets } from "../../speech/rehypeSpeechOffsets";

export type MarkdownUrlTransform = (url: string, key: string, node: Element) => string;

export interface MarkdownParseOptions extends WordsHastOptions {
  readonly speechOffsets?: boolean;
}

interface MarkdownRendererOptions {
  readonly markdown: MarkdownParseOptions;
  readonly components: Partial<Components>;
  readonly urlTransform: MarkdownUrlTransform;
}

// Elements are immutable, so a remount (a thread switch, a row scrolled back into view)
// reuses one instead of parsing again. Parsing is most of the cost of rendering markdown.
// An element and the hast it keeps hold about 20 bytes per source character, so ~10 MB.
const MAX_CACHED_CHARS = 500_000;
interface Rendered {
  readonly key: string;
  readonly tree: Root;
  element?: ReactElement;
}
const rendered = new Map<string, Rendered>();
let cachedChars = 0;
let nextRendererId = 0;
const addSpeechOffsets = rehypeSpeechOffsets();

// A short block still holds a whole element tree.
const ENTRY_OVERHEAD_CHARS = 200;
const entrySize = (key: string) => key.length + ENTRY_OVERHEAD_CHARS;

function remember(key: string, entry: Rendered) {
  // One huge message would otherwise evict everything else.
  if (entrySize(key) > MAX_CACHED_CHARS / 4) return;
  rendered.set(key, entry);
  cachedChars += entrySize(key);
  for (const oldest of rendered.keys()) {
    if (cachedChars <= MAX_CACHED_CHARS) break;
    rendered.delete(oldest);
    cachedChars -= entrySize(oldest);
  }
}

/** Passes every URL attribute in `node` through `urlTransform`, as react-markdown did. */
export function transformMarkdownUrls(node: Nodes, urlTransform: MarkdownUrlTransform) {
  if (!("children" in node)) return;
  for (const child of node.children) {
    if (child.type !== "element") continue;
    const { properties } = child;
    for (const key in properties) {
      if (!Object.hasOwn(urlAttributes, key)) continue;
      const tags = urlAttributes[key];
      if (tags === null || tags?.includes(child.tagName)) {
        properties[key] = urlTransform(String(properties[key] || ""), key, child);
      }
    }
    transformMarkdownUrls(child, urlTransform);
  }
}

/** Links the bare domains (`docs.python.org/3/`) that the parser leaves as text. */
function linkBareUrls(node: Nodes) {
  if (!("children" in node)) return;
  for (let index = node.children.length - 1; index >= 0; index -= 1) {
    const child = node.children[index]!;
    if (child.type === "element") {
      if (child.tagName !== "a" && child.tagName !== "code" && child.tagName !== "pre") {
        linkBareUrls(child);
      }
    } else if (child.type === "text") {
      const parts = splitAtUrls(child);
      if (parts) node.children.splice(index, 1, ...parts);
    }
  }
}

function splitAtUrls(node: Text): ElementContent[] | null {
  const matches = findAutoLinkUrls(node.value);
  if (matches.length === 0) return null;
  const { position } = node;
  const from = position?.start.offset;
  // Offsets carry over only when the text is its source verbatim.
  const exact = from !== undefined && position!.end.offset! - from === node.value.length;
  const text = (start: number, end: number): Text => ({
    type: "text",
    value: node.value.slice(start, end),
    ...(exact
      ? {
          position: {
            start: { ...position!.start, offset: from + start },
            end: { ...position!.end, offset: from + end },
          },
        }
      : {}),
  });
  const parts: ElementContent[] = [];
  let cursor = 0;
  for (const match of matches) {
    if (match.start > cursor) parts.push(text(cursor, match.start));
    const label = text(match.start, match.end);
    parts.push({
      type: "element",
      tagName: "a",
      properties: { href: match.href },
      children: [label],
      ...(label.position ? { position: label.position } : {}),
    });
    cursor = match.end;
  }
  if (cursor < node.value.length) parts.push(text(cursor, node.value.length));
  return parts;
}

/** Renders markdown with Words, keeping one parse cache per option set. */
export function createMarkdownRenderer({
  markdown,
  components,
  urlTransform,
}: MarkdownRendererOptions) {
  const keyPrefix = `${nextRendererId++}\u0000`;

  const parse = (text: string, offset = 0): Rendered => {
    // Read Aloud addresses the entire reply, even when this tree covers just one block.
    const key = keyPrefix + offset + "\u0000" + text;
    const cached = rendered.get(key);
    if (cached !== undefined) {
      // Refresh its place in the eviction order.
      rendered.delete(key);
      rendered.set(key, cached);
      return cached;
    }
    const tree = wordsHast(text, markdown);
    linkBareUrls(tree);
    if (markdown.speechOffsets) addSpeechOffsets(tree, offset);
    transformMarkdownUrls(tree, urlTransform);
    return { key, tree };
  };

  return {
    /** A cached entry, or a fresh one that `remember` can keep. Cached trees are shared, so callers must not change them. */
    parse,
    element: (entry: Rendered): ReactElement =>
      (entry.element ??= toJsxRuntime(entry.tree, {
        Fragment,
        components,
        ignoreInvalidStyle: true,
        jsx,
        jsxs,
        passKeys: true,
        passNode: true,
      })),
    remember(entry: Rendered) {
      if (!rendered.has(entry.key)) remember(entry.key, entry);
    },
  };
}
