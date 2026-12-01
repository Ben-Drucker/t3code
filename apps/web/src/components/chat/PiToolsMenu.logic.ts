import type { PiTool, PiToolChoice, PiToolChoices } from "@t3tools/contracts";
import { piToolPath } from "@t3tools/shared/piToolExposure";

export interface PiToolNode {
  readonly id: string;
  readonly label: string;
  readonly tool: PiTool | null;
  readonly children: ReadonlyArray<PiToolNode>;
}

const SOURCE_ORDER = ["T3", "Pi", "Claude", "Codex"];

function sortNodes(nodes: Array<PiToolNode>): Array<PiToolNode> {
  return nodes.toSorted((left, right) => {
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

/** Folds tools into source > group > tool, as `piToolPath` places them. */
export function buildPiToolTree(
  tools: ReadonlyArray<PiTool>,
  builtinSource = "Pi",
): ReadonlyArray<PiToolNode> {
  interface Mutable {
    id: string;
    label: string;
    tool: PiTool | null;
    children: Map<string, Mutable>;
  }
  const root = new Map<string, Mutable>();
  for (const tool of tools) {
    const path = piToolPath(tool.name).map((segment, index) =>
      index === 0 && segment === "Pi" ? builtinSource : segment,
    );
    let level = root;
    let id = "";
    path.forEach((segment, index) => {
      id = id === "" ? segment : `${id}\u0000${segment}`;
      const leaf = index === path.length - 1;
      const key = leaf ? `tool:${tool.name}` : `group:${segment}`;
      let node = level.get(key);
      if (node === undefined) {
        node = {
          id: leaf ? tool.name : id,
          label: segment,
          tool: leaf ? tool : null,
          children: new Map(),
        };
        level.set(key, node);
      }
      level = node.children;
    });
  }
  const freeze = (nodes: Map<string, Mutable>): Array<PiToolNode> =>
    sortNodes(
      [...nodes.values()].map((node) => ({
        id: node.id,
        label: node.label,
        tool: node.tool,
        children: freeze(node.children),
      })),
    );
  return freeze(root);
}

export function piToolsUnder(node: PiToolNode): ReadonlyArray<PiTool> {
  return node.tool !== null ? [node.tool] : node.children.flatMap(piToolsUnder);
}

/** A choice the thread made, else what the session did on its latest turn. */
export function piToolState(tool: PiTool, choices: PiToolChoices): PiToolChoice {
  return choices[tool.name] ?? (tool.loaded ? "direct" : "deferred");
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
