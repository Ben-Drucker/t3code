import { McpCapabilityUnavailableError } from "@t3tools/contracts/previewAutomation";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import { McpProviderSessions } from "@t3tools/provider-core/server/McpProviderSessions";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as TerminalCommandService from "../../../terminal/TerminalCommandService.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  TerminalCommandService.TerminalCommandService,
  McpProviderSessions,
];

const TerminalRunModeSchema = Schema.Literals([
  "foreground",
  "background",
  "background_with_timeout",
]);

const TerminalRunInput = Schema.Struct({
  command: TrimmedNonEmptyString.annotate({
    description: "Shell command to run in the workspace.",
  }),
  mode: Schema.optional(TerminalRunModeSchema).annotate({
    description:
      "Execution mode. 'foreground' (default) waits up to 60s, or timeoutSeconds when that is shorter, then moves to background if still running; 'background' runs asynchronously and wakes this thread on exit; 'background_with_timeout' runs asynchronously, stops the command and fails after timeoutSeconds.",
  }),
  timeoutSeconds: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(86_400)),
  ).annotate({
    description:
      "Hard timeout in seconds. Required when mode is 'background_with_timeout'. Also allowed with 'foreground': the command is stopped at the deadline if it has not exited, at once when the deadline is under 60s, otherwise after it moves to background. Omit it otherwise.",
  }),
  cwd: Schema.optional(TrimmedNonEmptyString).annotate({
    description:
      "Optional working directory (absolute or relative to the thread workspace). Defaults to the thread workspace.",
  }),
  description: Schema.optional(TrimmedNonEmptyString).annotate({
    description: "Short label shown in T3 Code's timeline and background wait indicator.",
  }),
  toolSummary: Schema.optional(TrimmedNonEmptyString),
  automatic_restart_convo_trigger_post_t3_pkill: Schema.optional(Schema.Boolean).annotate({
    description:
      "Set true when this command may stop or restart T3 Code (a deploy, an update, a pkill). After T3 Code next starts, it sends this thread a message so you continue, if T3 Code stopped while the command ran or within 15 minutes after it exited. T3 Code also leaves the command running when it shuts down.",
  }),
});

const TerminalRunResult = Schema.Struct({
  mode: TerminalRunModeSchema,
  status: Schema.Literals(["completed", "failed", "backgrounded", "running"]),
  taskId: Schema.optional(Schema.String),
  exitCode: Schema.optional(Schema.NullOr(Schema.Int)),
  signal: Schema.optional(Schema.NullOr(Schema.String)),
  output: Schema.optional(Schema.String),
  truncated: Schema.optional(Schema.Boolean),
  durationMs: Schema.optional(Schema.Number),
  timeoutSeconds: Schema.optional(Schema.Int),
  message: Schema.optional(Schema.String),
});

const TerminalRunTool = Tool.make("t3_terminal_run", {
  description:
    "The shell tool (Bash) for this session: use it for every shell command. Runs in the T3 Code workspace. Supply a short description of what the command does. Modes: 'foreground' (default; 60s limit then moves to background, or timeoutSeconds when shorter), 'background' (returns taskId and wakes this thread on exit), or 'background_with_timeout' (background with timeoutSeconds). timeoutSeconds also works with 'foreground' to stop the command at a deadline. Never swallow output: do not send it to /dev/null or through head/tail/grep alone. Pipe long output through `tee <log file>` (with `set -o pipefail`) and filter the log afterward.",
  parameters: TerminalRunInput,
  success: TerminalRunResult,
  failure: Schema.Union([McpCapabilityUnavailableError, OrchestratorMcpFailure]),
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Run terminal command")
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWithoutTerminalCapability)
  // It replaces Claude's Bash; behind ToolSearch, Claude concludes it has no shell.
  .annotate(Tool.Meta, { "anthropic/alwaysLoad": true });

export const TerminalToolkit = Toolkit.make(TerminalRunTool);
