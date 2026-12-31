import type { PiTool, PiToolChoice, PiToolChoices } from "@t3tools/contracts/composerTools";
import { piToolPath } from "./piToolExposure.ts";

/** Harnesses whose threads can choose which tools load up front, wait, or are removed. */
export const TOOL_PICKER_DRIVERS: ReadonlySet<string> = new Set([
  "pi",
  "antigravity",
  "claudeAgent",
  "codex",
]);

const BUILTIN_SOURCE: Partial<Record<string, string>> = {
  claudeAgent: "Claude",
  codex: "Codex",
  antigravity: "Antigravity",
};

/** The folder name for a harness's own built-in tools. */
export function builtinToolSource(driver: string): string {
  return BUILTIN_SOURCE[driver] ?? "Pi";
}

export interface PiToolNode {
  readonly id: string;
  readonly label: string;
  readonly tool: PiTool | null;
  readonly children: ReadonlyArray<PiToolNode>;
}

const SOURCE_ORDER = ["T3", "Pi", "Claude", "Codex", "Antigravity"];

function sortNodes(nodes: Array<PiToolNode>): Array<PiToolNode> {
  return [...nodes].sort((left, right) => {
    const leftRank = SOURCE_ORDER.indexOf(left.label);
    const rightRank = SOURCE_ORDER.indexOf(right.label);
    if (leftRank !== rightRank) {
      return (
        (leftRank === -1 ? SOURCE_ORDER.length : leftRank) -
        (rightRank === -1 ? SOURCE_ORDER.length : rightRank)
      );
    }
    // Folders before tools, then by name.
    if ((left.tool === null) !== (right.tool === null)) return left.tool === null ? -1 : 1;
    return left.label.localeCompare(right.label);
  });
}

function groupBy<T>(items: ReadonlyArray<T>, key: (item: T) => string): Map<string, Array<T>> {
  const groups = new Map<string, Array<T>>();
  for (const item of items) {
    const name = key(item);
    const group = groups.get(name);
    if (group === undefined) groups.set(name, [item]);
    else group.push(item);
  }
  return groups;
}

const leafNode = (tool: PiTool, label: string): PiToolNode => ({
  id: tool.name,
  label,
  tool,
  children: [],
});

/**
 * Folds tools by their first name word, widened to every word the group shares,
 * then folds each group's remainders the same way. A word only one tool has
 * stays a plain row.
 */
function groupByPrefix(
  parentId: string,
  entries: ReadonlyArray<{ readonly tool: PiTool; readonly name: string }>,
): Array<PiToolNode> {
  const nodes: Array<PiToolNode> = [];
  for (const [first, group] of groupBy(entries, (entry) => entry.name.split("_")[0]!)) {
    if (group.length === 1) {
      nodes.push(leafNode(group[0]!.tool, group[0]!.name));
      continue;
    }
    const words = group.map((entry) => entry.name.split("_"));
    let shared = 1;
    while (
      words.every((parts) => parts.length > shared + 1 && parts[shared] === words[0]![shared])
    ) {
      shared += 1;
    }
    const label = words[0]!.slice(0, shared).join("_") || first;
    const id = `${parentId}\u0000${label}`;
    const rest = group.map((entry, index) => ({
      tool: entry.tool,
      name: words[index]!.slice(shared).join("_"),
    }));
    nodes.push({
      id,
      label,
      tool: null,
      children: sortNodes([
        // A tool named just the prefix sits beside the tools that extend it.
        ...rest.filter((entry) => entry.name === "").map((entry) => leafNode(entry.tool, label)),
        ...groupByPrefix(
          id,
          rest.filter((entry) => entry.name !== ""),
        ),
      ]),
    });
  }
  return sortNodes(nodes);
}

/** One source's tools folded by shared name prefix, as the tool picker shows them. */
export function buildPrefixTree(
  parentId: string,
  tools: ReadonlyArray<{ readonly tool: PiTool; readonly name: string }>,
): ReadonlyArray<PiToolNode> {
  return groupByPrefix(parentId, tools);
}

/** Keeps the tools that match `query` by name or description, and the folders that hold them. */
export function filterPiToolTree(
  nodes: ReadonlyArray<PiToolNode>,
  query: string,
): ReadonlyArray<PiToolNode> {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return nodes;
  const matches = (node: PiToolNode, path: string) => {
    const text = `${path} ${node.tool?.name ?? ""} ${node.tool?.description ?? ""}`
      .toLowerCase()
      .replace(/_/g, " ");
    return terms.every((term) => text.includes(term.replace(/_/g, " ")));
  };
  const walk = (list: ReadonlyArray<PiToolNode>, path: string): PiToolNode[] =>
    list.flatMap((node) => {
      const here = `${path} ${node.label}`;
      if (node.tool !== null) return matches(node, here) ? [node] : [];
      const children = walk(node.children, here);
      return children.length > 0 ? [{ ...node, children }] : [];
    });
  return walk(nodes, "");
}

/** Every folder id in the tree, for opening all of them while searching. */
export function piToolFolderIds(nodes: ReadonlyArray<PiToolNode>): string[] {
  return nodes.flatMap((node) =>
    node.tool === null ? [node.id, ...piToolFolderIds(node.children)] : [],
  );
}

/** Folds tools into source > shared name prefix > tool. */
export function buildPiToolTree(
  tools: ReadonlyArray<PiTool>,
  builtinSource = "Pi",
): ReadonlyArray<PiToolNode> {
  const bySource = groupBy(tools, (tool) => {
    const source = piToolPath(tool.name)[0]!;
    return source === "Pi" ? builtinSource : source;
  });
  return sortNodes(
    [...bySource].map(([source, sourceTools]) => ({
      id: source,
      label: source,
      tool: null,
      children: groupByPrefix(
        source,
        sourceTools.map((tool) => ({ tool, name: tool.name.replace(/^mcp__.+?__/, "") })),
      ),
    })),
  );
}

export function piToolsUnder(node: PiToolNode): ReadonlyArray<PiTool> {
  return node.tool !== null ? [node.tool] : node.children.flatMap(piToolsUnder);
}

/** A choice the thread made, else what the session did on its latest turn. */
export function piToolState(tool: PiTool, choices: PiToolChoices): PiToolChoice {
  return choices[tool.name] ?? (tool.loaded ? "direct" : tool.deferrable ? "deferred" : "off");
}

export function piToolAllows(tool: PiTool, state: PiToolChoice): boolean {
  return state === "deferred" ? tool.deferrable : state === "off" ? tool.removable !== false : true;
}

/** The one state every tool under a folder shares, else `mixed`. */
export function piToolsState(
  tools: ReadonlyArray<PiTool>,
  choices: PiToolChoices,
): PiToolChoice | "mixed" {
  const states = new Set(tools.map((tool) => piToolState(tool, choices)));
  const [only] = states;
  return states.size === 1 && only !== undefined ? only : "mixed";
}

/** Sets each tool that allows the state; the others keep theirs. */
export function withPiToolsState(
  choices: PiToolChoices,
  tools: ReadonlyArray<PiTool>,
  state: PiToolChoice,
): PiToolChoices {
  const next: Record<string, PiToolChoice> = { ...choices };
  for (const tool of tools) {
    if (piToolAllows(tool, state)) next[tool.name] = state;
  }
  return next;
}
