import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";

import { leadingBoundary } from "./inlineContextReferences.ts";

export function buildCitationInsertion(
  text: string,
  range: { readonly start: number; readonly end: number },
  citation: AssistantCitation,
) {
  const boundary = leadingBoundary(text, range.start);
  const source = serializeAssistantCitation(citation);
  const value = `${boundary}${source} `;
  const start = range.start + boundary.length;
  return {
    value,
    source,
    start,
    end: start + source.length,
    original: text.slice(0, range.start) + value + text.slice(range.end),
  };
}
