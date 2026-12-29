import * as Schema from "effect/Schema";

import { ThreadId } from "./baseSchemas.ts";
import { ProviderDriverKind } from "./providerInstance.ts";

export const ComposerToolsListInput = Schema.Struct({
  threadId: Schema.NullOr(ThreadId),
  driver: Schema.NullOr(ProviderDriverKind),
  cwd: Schema.NullOr(Schema.String),
});
export type ComposerToolsListInput = typeof ComposerToolsListInput.Type;

export const ComposerToolStatus = Schema.Literals(["ready", "checking", "down", "needs-auth"]);
export type ComposerToolStatus = typeof ComposerToolStatus.Type;

export const ComposerToolEntry = Schema.Struct({
  name: Schema.String,
  description: Schema.NullOr(Schema.String),
  /** Set only where the source reports it: Claude names from `deferred_tools_delta`. */
  deferred: Schema.optional(Schema.Boolean),
});
export type ComposerToolEntry = typeof ComposerToolEntry.Type;

/** `T3` and the provider's own names are `t3` and `provider`; configured servers are `mcp`. */
export const ComposerToolGroup = Schema.Struct({
  source: Schema.String,
  kind: Schema.Literals(["t3", "provider", "mcp"]),
  status: ComposerToolStatus,
  tools: Schema.Array(ComposerToolEntry),
});
export type ComposerToolGroup = typeof ComposerToolGroup.Type;

/** Each emission is the whole list so far; the last one is complete. */
export const ComposerToolsSnapshot = Schema.Struct({
  groups: Schema.Array(ComposerToolGroup),
});
export type ComposerToolsSnapshot = typeof ComposerToolsSnapshot.Type;

/** `direct` loads up front, `deferred` waits for tool_search, `off` removes the tool. */
export const PiToolChoice = Schema.Literals(["direct", "deferred", "off"]);
export type PiToolChoice = typeof PiToolChoice.Type;
export const PiToolChoices = Schema.Record(Schema.String, PiToolChoice);
export type PiToolChoices = typeof PiToolChoices.Type;

/** `driver` picks whose picker this is; without it, Pi's. */
export const PiToolsInput = Schema.Struct({
  threadId: ThreadId,
  driver: Schema.optionalKey(ProviderDriverKind),
});
export type PiToolsInput = typeof PiToolsInput.Type;

export const PiTool = Schema.Struct({
  name: Schema.String,
  description: Schema.NullOr(Schema.String),
  /** Declared to the model on the latest turn. */
  loaded: Schema.Boolean,
  /** tool_search can reach it, so it can wait to be loaded. Pi's own tools cannot. */
  deferrable: Schema.Boolean,
  /** The harness can remove it; absent means it can. */
  removable: Schema.optionalKey(Schema.Boolean),
});
export type PiTool = typeof PiTool.Type;

export const ToolsetSummary = Schema.Struct({
  name: Schema.String,
  /** Built in: computed per harness, cannot be overwritten or deleted. */
  builtIn: Schema.Boolean,
});
export type ToolsetSummary = typeof ToolsetSummary.Type;

/** Empty `tools` until the thread's Pi session has started a turn. */
export const PiToolsSnapshot = Schema.Struct({
  tools: Schema.Array(PiTool),
  choices: PiToolChoices,
  /** Pi has reported this thread's own tools, so the session has run and has cached context. */
  started: Schema.Boolean,
  toolsets: Schema.optionalKey(Schema.Array(ToolsetSummary)),
  /** MCP servers whose tools are still to come; ask again shortly. */
  checking: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type PiToolsSnapshot = typeof PiToolsSnapshot.Type;

/** Saves the thread's current choices under `name`, replacing a saved set of that name. */
export const ToolsetSaveInput = Schema.Struct({
  threadId: ThreadId,
  driver: Schema.optionalKey(ProviderDriverKind),
  name: Schema.String,
});
export type ToolsetSaveInput = typeof ToolsetSaveInput.Type;

/** Applies a set's choices for the tools this thread's harness shares with it. */
export const ToolsetApplyInput = ToolsetSaveInput;
export type ToolsetApplyInput = typeof ToolsetApplyInput.Type;

export const ToolsetDeleteInput = Schema.Struct({ name: Schema.String });
export type ToolsetDeleteInput = typeof ToolsetDeleteInput.Type;

export const PiToolsSetChoicesInput = Schema.Struct({
  threadId: ThreadId,
  driver: Schema.optionalKey(ProviderDriverKind),
  choices: PiToolChoices,
});
export type PiToolsSetChoicesInput = typeof PiToolsSetChoicesInput.Type;
