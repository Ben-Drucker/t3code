import { collectComposerContextReferences } from "./composerContextReferences.ts";
import { composerFileLinkPath } from "./composerTrigger.ts";
import { fileBasename } from "./path.ts";

/** The formulas a Markdown parser finds in text, as source offsets. */
export type FindMathRanges = (
  text: string,
) => ReadonlyArray<{ readonly start: number; readonly end: number }>;

export type ComposerInlineToken =
  | {
      readonly type: "mention";
      readonly value: string;
      readonly source: string;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly type: "skill";
      readonly value: string;
      readonly source: string;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly type: "agent-config";
      readonly value: string;
      readonly source: string;
      readonly start: number;
      readonly end: number;
    };

export type AgentToolChoice = "direct" | "deferred" | "off";
export type AgentToolChoices = Readonly<Record<string, AgentToolChoice>>;

export interface AgentConfigChip {
  readonly instanceId: string;
  readonly model: string;
  readonly options: ReadonlyArray<{ readonly id: string; readonly value: string | boolean }>;
  /** A saved toolset's name, applied to the child's tools before `tools`. */
  readonly toolset?: string;
  /** Picker keys to states, applied to the child's tools when the agent delegates with this chip. */
  readonly tools?: AgentToolChoices;
}

const TOOLSET_FIELD = "toolset: ";
const TOOLS_FIELD = "tools: ";
const TOOL_CHOICE_STATES: ReadonlySet<string> = new Set(["direct", "deferred", "off"]);

/** `key=state key=state`, the form a chip's `tools:` field and delegate_task's `tools` take. */
function formatAgentToolChoices(tools: AgentToolChoices): string {
  return Object.entries(tools)
    .filter(([key]) => /^[^\s=[\],]+$/u.test(key))
    .map(([key, state]) => `${key}=${state}`)
    .join(" ");
}

/** Null when any pair is not `key=direct|deferred|off`. */
export function parseAgentToolChoices(text: string): AgentToolChoices | null {
  const choices: Record<string, AgentToolChoice> = {};
  for (const pair of text.trim().split(/\s+/u).filter(Boolean)) {
    const separator = pair.lastIndexOf("=");
    const key = pair.slice(0, separator);
    const state = pair.slice(separator + 1);
    if (separator <= 0 || !TOOL_CHOICE_STATES.has(state)) return null;
    choices[key] = state as AgentToolChoice;
  }
  return choices;
}

const AGENT_CONFIG_TOKEN_REGEX = /(^|\s)%\[((?:model|tool): [^\]\n]*)\](?=\s|$)/gu;

function cleanAgentConfigField(value: string): string {
  return value.replace(/[[\],\r\n]+/g, " ").trim();
}

/** A toolset name as a chip can carry it; the server matches saved names the same way. */
export function agentConfigToolsetName(name: string): string {
  return cleanAgentConfigField(name).replace(/\s+/gu, " ");
}

/** `%[tool: <source> > <tool>]`, the tool the agent should use, shown as `source > tool`. */
export function formatAgentToolChip(tool: {
  readonly source: string;
  readonly tool: string;
}): string {
  return `%[tool: ${cleanAgentConfigField(tool.source)} > ${cleanAgentConfigField(tool.tool)}]`;
}

/** Reads the text between `%[` and `]` for a tool chip. Null when the head is not `tool: <source> > <tool>`. */
export function parseAgentToolChip(
  inner: string,
): { readonly source: string; readonly tool: string } | null {
  const match = /^tool: (.+?) > (.+)$/.exec(inner);
  return match ? { source: match[1]!, tool: match[2]! } : null;
}

/** `%[model: <instanceId>/<model>, <option>=<value>, ..., toolset: <name>, tools: <key>=<state> ...]`, the form the agent reads. */
export function formatAgentConfigChip(config: AgentConfigChip): string {
  const tools = config.tools === undefined ? "" : formatAgentToolChoices(config.tools);
  const toolset = agentConfigToolsetName(config.toolset ?? "");
  const fields = [
    `model: ${cleanAgentConfigField(config.instanceId)}/${cleanAgentConfigField(config.model)}`,
    ...config.options.map(
      (option) =>
        `${cleanAgentConfigField(option.id)}=${cleanAgentConfigField(String(option.value))}`,
    ),
    ...(toolset === "" ? [] : [`${TOOLSET_FIELD}${toolset}`]),
    ...(tools === "" ? [] : [`${TOOLS_FIELD}${tools}`]),
  ];
  return `%[${fields.join(", ")}]`;
}

/** Reads the text between `%[` and `]`. Null when the head is not `model: <instanceId>/<model>`. */
export function parseAgentConfigChip(inner: string): {
  readonly instanceId: string;
  readonly model: string;
  readonly options: ReadonlyArray<{ readonly id: string; readonly value: string }>;
  readonly toolset: string | null;
  readonly tools: AgentToolChoices;
} | null {
  const [head = "", ...fields] = inner.split(", ");
  const match = /^model: ([^/]+)\/(.+)$/.exec(head);
  if (!match) return null;
  let tools: AgentToolChoices = {};
  const picked: { toolset: string | null } = { toolset: null };
  const options = fields.flatMap((field) => {
    if (field.startsWith(TOOLSET_FIELD)) {
      picked.toolset = field.slice(TOOLSET_FIELD.length).trim() || null;
      return [];
    }
    if (field.startsWith(TOOLS_FIELD)) {
      tools = parseAgentToolChoices(field.slice(TOOLS_FIELD.length)) ?? {};
      return [];
    }
    const separator = field.indexOf("=");
    return separator > 0
      ? [{ id: field.slice(0, separator), value: field.slice(separator + 1) }]
      : [];
  });
  return { instanceId: match[1]!, model: match[2]!, options, toolset: picked.toolset, tools };
}

function collectAgentConfigTokens(text: string): ComposerInlineToken[] {
  const matches: ComposerInlineToken[] = [];
  for (const match of text.matchAll(AGENT_CONFIG_TOKEN_REGEX)) {
    const prefix = match[1] ?? "";
    const source = match[0].slice(prefix.length);
    const start = (match.index ?? 0) + prefix.length;
    matches.push({
      type: "agent-config",
      value: match[2] ?? "",
      source,
      start,
      end: start + source.length,
    });
  }
  return matches;
}

export interface CollectComposerInlineTokensOptions {
  readonly preserveTrailingFrom?: ReadonlyArray<ComposerInlineToken>;
  /** Enable model and tool reference chips. */
  readonly agentConfigs?: boolean;
  /** Formulas keep their literal tokens; without it, nothing is read as math. */
  readonly findMath?: FindMathRanges;
}

const SKILL_MENTION_SOURCE =
  /(^|\s)\p{Sc}(?![0-9][0-9_]*(?:[kKmMbBtT]|[eE][0-9]+)?(?:\s|$))(?=[a-zA-Z0-9:_-]*[a-zA-Z])([a-zA-Z0-9][a-zA-Z0-9:_-]*)/u
    .source;
const SKILL_TOKEN_REGEX = new RegExp(`${SKILL_MENTION_SOURCE}(?=\\s)`, "gu");
export const SKILL_MENTION_PATTERN = new RegExp(`${SKILL_MENTION_SOURCE}(?=\\s|$)`, "gu");
const MENTION_TOKEN_REGEX = /(^|\s)@(?:"((?:\\.|[^"\\])*)"|([^\s@"]+))(?=\s)/g;
// Bound unmatched-bracket rescans to avoid quadratic work; only basenames survive, and common filesystems cap them at 255.
const MAX_FILE_LINK_LABEL_LENGTH = 512;
const FILE_LINK_TOKEN_REGEX = new RegExp(
  `(^|\\s)\\[((?:\\\\.|&#9[13];|&(?!#9[13];)|[^[\\]\\\\&]){0,${MAX_FILE_LINK_LABEL_LENGTH}})\\]\\(([^)\\s]+)\\)(?=\\s)`,
  "g",
);
const URI_SCHEME_REGEX = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const WINDOWS_DRIVE_PATH_REGEX = /^[A-Za-z]:[\\/]/;
const SCOPED_PACKAGE_REFERENCE_REGEX =
  /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*(?:\/[^\s@"]+)*$/;
const DECORATOR_CALL_REFERENCE_REGEX = /^[\p{ID_Start}_$][\p{ID_Continue}.$\u200c\u200d]*\(/u;

function collectMentionTokens(text: string): ComposerInlineToken[] {
  const matches: ComposerInlineToken[] = [];

  for (const match of text.matchAll(FILE_LINK_TOKEN_REGEX)) {
    const fullMatch = match[0];
    const prefix = match[1] ?? "";
    const label = (match[2] ?? "").replace(
      /\\(.)|&#9(1|3);/g,
      (_match, escaped?: string, code?: string) => escaped ?? (code === "1" ? "[" : "]"),
    );
    const encodedPath = match[3] ?? "";
    if (encodedPath.startsWith("//")) {
      continue;
    }
    let path = encodedPath;
    try {
      path = decodeURIComponent(encodedPath);
    } catch {}
    const hasExternalScheme = URI_SCHEME_REGEX.test(path) && !WINDOWS_DRIVE_PATH_REGEX.test(path);
    path = composerFileLinkPath(encodedPath, path);
    const separatorIndex = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
    const basename = separatorIndex >= 0 ? path.slice(separatorIndex + 1) : path;
    if (!path || hasExternalScheme || label !== basename) {
      continue;
    }
    const start = (match.index ?? 0) + prefix.length;
    const end = start + fullMatch.length - prefix.length;
    matches.push({
      type: "mention",
      value: path,
      source: text.slice(start, end),
      start,
      end,
    });
  }

  for (const match of text.matchAll(MENTION_TOKEN_REGEX)) {
    const fullMatch = match[0];
    const prefix = match[1] ?? "";
    const quotedPath = match[2];
    const path =
      quotedPath !== undefined ? quotedPath.replace(/\\(["\\])/g, "$1") : (match[3] ?? "");
    if (
      !path ||
      (quotedPath === undefined &&
        (SCOPED_PACKAGE_REFERENCE_REGEX.test(path) || DECORATOR_CALL_REFERENCE_REGEX.test(path)))
    ) {
      continue;
    }
    const start = (match.index ?? 0) + prefix.length;
    const end = start + fullMatch.length - prefix.length;
    matches.push({
      type: "mention",
      value: path,
      source: text.slice(start, end),
      start,
      end,
    });
  }

  return matches;
}

/**
 * Formulas in composer text, ignoring `$` and `\[` inside file links such as `posts.$postId.tsx`
 * and `t3-context://` references. Links are masked with letters, not spaces, so a leading link
 * cannot become an indented code block. Bare `@path` mentions stay unmasked so `@README.md$` can
 * still close a formula.
 */
export function composerMathRanges(
  text: string,
  findMath: FindMathRanges,
  mentions: ReadonlyArray<ComposerInlineToken> = collectMentionTokens(text),
) {
  const links = [
    ...mentions.filter((mention) => mention.type === "mention" && mention.source.startsWith("[")),
    ...collectComposerContextReferences(text),
  ];
  let masked = text;
  for (const { start, end } of links) {
    masked = masked.slice(0, start) + "x".repeat(end - start) + masked.slice(end);
  }
  return findMath(masked).map(({ start, end }) => ({
    start,
    end,
    source: text.slice(start, end),
  }));
}

const SLASH_QQ_TOKEN_REGEX = /(^|\s)\/(qq)(?=\s)/g;

export function composerQuickQuestionTokens(text: string) {
  return collectComposerInlineTokens(`${text} `).filter(
    (token) => token.type === "skill" && token.value === "qq" && token.source === "/qq",
  );
}

export const QUICK_QUESTION_DOUBLE_PRESS_MS = 275;

export function toggleComposerQuickQuestion(text: string): string {
  const tokens = composerQuickQuestionTokens(text);
  if (tokens.length === 0) return `/qq ${text}`;
  let value = text;
  for (const token of [...tokens].reverse()) {
    const end = token.end + (value[token.end] === " " ? 1 : 0);
    value = value.slice(0, token.start) + value.slice(end);
  }
  return value;
}

export function collectComposerInlineTokens(
  text: string,
  options: CollectComposerInlineTokensOptions = {},
): ReadonlyArray<ComposerInlineToken> {
  const matches = collectMentionTokens(text);

  for (const match of text.matchAll(SKILL_TOKEN_REGEX)) {
    const fullMatch = match[0];
    const prefix = match[1] ?? "";
    const value = match[2] ?? "";
    if (!value) {
      continue;
    }
    const start = (match.index ?? 0) + prefix.length;
    const end = start + fullMatch.length - prefix.length;
    matches.push({
      type: "skill",
      value,
      source: text.slice(start, end),
      start,
      end,
    });
  }

  for (const match of text.matchAll(SLASH_QQ_TOKEN_REGEX)) {
    const fullMatch = match[0];
    const prefix = match[1] ?? "";
    const value = match[2] ?? "";
    if (!value) {
      continue;
    }
    const start = (match.index ?? 0) + prefix.length;
    const end = start + fullMatch.length - prefix.length;
    matches.push({
      type: "skill",
      value,
      source: text.slice(start, end),
      start,
      end,
    });
  }

  if (options.agentConfigs) matches.push(...collectAgentConfigTokens(text));

  for (const token of options.preserveTrailingFrom ?? []) {
    if (
      token.end === text.length &&
      text.slice(token.start, token.end) === token.source &&
      !matches.some(
        (match) =>
          match.type === token.type && match.start === token.start && match.end === token.end,
      )
    ) {
      matches.push(token);
    }
  }

  // TeX can contain literal skill and file tokens, especially inside \text{}.
  // They remain formula source rather than becoming composer context chips.
  // Confirmed trailing file links are masked too, so a kept chip is not read as TeX.
  const math =
    matches.length > 0 && options.findMath
      ? composerMathRanges(text, options.findMath, matches)
      : [];
  const sorted = matches
    .filter(
      (match) => !math.some((formula) => match.start < formula.end && match.end > formula.start),
    )
    .sort((left, right) => left.start - right.start || right.end - left.end);
  const resolved: ComposerInlineToken[] = [];
  let cursor = 0;
  for (const token of sorted) {
    if (token.start < cursor) {
      continue;
    }
    resolved.push(token);
    cursor = token.end;
  }
  return resolved;
}

/** Shows each `@`-file link by its file name, as its composer chip does, for one-line previews. */
export function composerFileLinksToPlainText(text: string): string {
  let result = "";
  let cursor = 0;
  // The composer reads a link as a mention only before whitespace, so one may end the text.
  for (const token of collectMentionTokens(`${text} `)) {
    if (!token.source.startsWith("[")) continue;
    result += text.slice(cursor, token.start) + fileBasename(token.value);
    cursor = token.end;
  }
  return result + text.slice(cursor);
}
