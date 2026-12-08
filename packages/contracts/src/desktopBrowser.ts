import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

const TabKey = {
  threadId: TrimmedNonEmptyString,
  tabId: TrimmedNonEmptyString,
};

export const DesktopBrowserEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("attached"), ...TabKey }),
  /** Its `<webview>` went away: closed, crashed, swapped, or devtools took the debugger. */
  Schema.Struct({ type: Schema.Literal("detached"), ...TabKey }),
  Schema.Struct({ type: Schema.Literal("cdp"), ...TabKey, message: Schema.String }),
  /**
   * The tab's page failed to load. The desktop starts a tab's first load before
   * the server connects, so the server cannot always observe the failure itself.
   */
  Schema.Struct({
    type: Schema.Literal("loadFailed"),
    ...TabKey,
    url: Schema.String,
    code: Schema.Int,
    description: Schema.String,
  }),
  /** Its `<webview>` started or stopped being on screen in a desktop window. */
  Schema.Struct({ type: Schema.Literal("shown"), ...TabKey, shown: Schema.Boolean }),
  /** The user closed the docked browser window, so the preview tab goes with it. */
  Schema.Struct({ type: Schema.Literal("dockClosed"), ...TabKey }),
  /** The docked browser window cannot be positioned. */
  Schema.Struct({
    type: Schema.Literal("dockFailed"),
    ...TabKey,
    reason: Schema.Literals(["no-permission", "no-window", "unsupported"]),
  }),
]);
export type DesktopBrowserEvent = typeof DesktopBrowserEvent.Type;

export const DesktopBrowserCommand = Schema.Union([
  Schema.Struct({ type: Schema.Literal("cdp"), ...TabKey, message: Schema.String }),
  Schema.Struct({ type: Schema.Literal("release"), ...TabKey }),
  Schema.Struct({
    type: Schema.Literal("pointer"),
    ...TabKey,
    phase: Schema.Literals(["move", "click"]),
    x: Schema.Finite,
    y: Schema.Finite,
  }),
  /** Browser process `pid` owns the window that should follow this tab's preview panel. */
  Schema.Struct({
    type: Schema.Literal("dock"),
    ...TabKey,
    pid: Schema.Int,
    titleMarker: Schema.optional(Schema.String),
  }),
  Schema.Struct({ type: Schema.Literal("undock"), ...TabKey }),
  /** Whether an agent turn runs on the thread, so the tabs it uses stay focused between steps. */
  Schema.Struct({
    type: Schema.Literal("turn"),
    threadId: TrimmedNonEmptyString,
    active: Schema.Boolean,
  }),
  /** Temporarily bypasses JS PasskeyBridge so a CDP WebAuthn virtual authenticator handles the ceremony. */
  Schema.Struct({
    type: Schema.Literal("setVirtualPasskeyBypass"),
    ...TabKey,
    active: Schema.Boolean,
  }),
]);
export type DesktopBrowserCommand = typeof DesktopBrowserCommand.Type;
