import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const SecondaryBrowserTabSchema = Schema.Struct({
  id: Schema.Number,
  windowId: Schema.Number,
  active: Schema.Boolean,
  title: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
});

const SecondaryBrowserTool = Tool.make("t3_secondary_browser", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [McpInvocationContext.McpInvocationContext],
  description:
    "Drive the user's real Google Chrome via the local T3 Chrome Mirror extension without focusing Chrome or attaching CDP. Prefer T3 Code's built-in `preview_*` browser whenever possible; use this secondary browser only when a site requires the user's real Chrome profile, extensions, or fails in the built-in preview. Actions: `health` (check bridge/extension status), `tabs` (list open Chrome tabs), `js` (run JavaScript in a tab via `code`, optional `tabId` and `allFrames`), `start_stream` / `stop_stream` (control live tab frame streaming), `credential_fill` (pipe 1Password credentials from op-access in volatile RAM straight into Chrome form fields without exposing secrets), `imessage_otp` (pipe iMessage OTP digits from op-access in volatile RAM straight into Chrome OTP fields).",
  parameters: Schema.Struct({
    action: Schema.Literals([
      "health",
      "tabs",
      "js",
      "start_stream",
      "stop_stream",
      "credential_fill",
      "imessage_otp",
    ]),
    tabId: Schema.optionalKey(
      Schema.Number.annotate({ description: "Target Chrome tab id (defaults to active web tab)." }),
    ),
    windowId: Schema.optionalKey(
      Schema.Number.annotate({ description: "Target Chrome window id for start_stream." }),
    ),
    code: Schema.optionalKey(
      Schema.String.annotate({ description: "JavaScript source to evaluate when action is `js`." }),
    ),
    allFrames: Schema.optionalKey(
      Schema.Boolean.annotate({ description: "Run JS in all frames when action is `js`." }),
    ),
    fps: Schema.optionalKey(
      Schema.Number.annotate({ description: "Stream frames per second (1-20, default 12)." }),
    ),
    quality: Schema.optionalKey(
      Schema.Number.annotate({ description: "JPEG quality (20-95, default 70)." }),
    ),
    approvedScope: Schema.optionalKey(
      Schema.String.annotate({
        description: "Exact verbatim op-access --approved-scope for credential_fill/imessage_otp.",
      }),
    ),
    purpose: Schema.optionalKey(
      Schema.String.annotate({
        description: "Short purpose string for op-access credential_fill/imessage_otp.",
      }),
    ),
    grant: Schema.optionalKey(
      Schema.String.annotate({ description: "Existing op-access 30-min grant quasi-key." }),
    ),
    item: Schema.optionalKey(
      Schema.String.annotate({ description: "1Password item title or ID for credential_fill." }),
    ),
    url: Schema.optionalKey(
      Schema.String.annotate({
        description: "Target URL to match in 1Password for credential_fill.",
      }),
    ),
    username: Schema.optionalKey(
      Schema.String.annotate({ description: "Optional username filter for credential_fill." }),
    ),
    fields: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          opField: Schema.Literals(["username", "password", "totp"]),
          selector: Schema.String,
        }),
      ).annotate({
        description:
          "Required for credential_fill: explicit { opField, selector } pairs. No heuristics; refuses to fill password into a non-password input.",
      }),
    ),
    includeTotp: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Whether to include TOTP when available (default true).",
      }),
    ),
    submit: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Whether to click submitSelector after filling (default false).",
      }),
    ),
    submitSelector: Schema.optionalKey(
      Schema.String.annotate({ description: "Optional exact CSS selector for submit button." }),
    ),
    since: Schema.optionalKey(
      Schema.Number.annotate({ description: "Unix epoch seconds when SMS OTP was requested." }),
    ),
    timeoutSeconds: Schema.optionalKey(
      Schema.Number.annotate({ description: "Seconds to wait for iMessage OTP (default 90)." }),
    ),
    keywords: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description: "Optional iMessage OTP sender/body keywords.",
      }),
    ),
  }),
  success: Schema.Struct({
    ok: Schema.Boolean,
    action: Schema.String,
    bridgeUrl: Schema.String,
    connected: Schema.optionalKey(Schema.Boolean),
    lastFrameTs: Schema.optionalKey(Schema.Number),
    tabs: Schema.optionalKey(Schema.Array(SecondaryBrowserTabSchema)),
    data: Schema.optionalKey(Schema.Unknown),
  }),
})
  .annotate(Tool.Title, "Control secondary Chrome browser")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const SecondaryBrowserToolkit = Toolkit.make(SecondaryBrowserTool);
