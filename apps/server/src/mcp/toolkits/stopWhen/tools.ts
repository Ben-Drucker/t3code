import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as StopWhen from "../../../usage/StopWhen.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const StopWhenTool = Tool.make("t3_stop_when", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    StopWhen.StopWhen,
  ],
  description:
    "Watch this thread's own usage limits and pause the thread at a point you choose. When a watch's `stop` is reached on this thread's provider, T3 stops the conversation and all its subagents; with `resume`, T3 restarts it once that is reached, with a message saying what happened. Limits come from the provider, as `t3_usage_read` shows them. A stop fires at or past its percent: `used` at or above, `remaining` at or below, `pace` at or above. A resume fires on the safe side: `used` at or below, `remaining` at or above, `pace` at or below (0 is back on steady pace). A thread can hold several watches; each call with `stop` adds one and returns its id. Put anything the restarted agent must do in `note`. `cancel` takes a watch id, or `all`; no arguments lists the watches. Examples: stop at 55% weekly used, no resume: `stop:{window:'weekly',measure:'used',percent:55}`. Stop 1 point above weekly pace, resume 10 under: `stop:{window:'weekly',measure:'pace',percent:1}, resume:{window:'weekly',measure:'pace',percent:-10}`.",
  parameters: Schema.Struct({
    stop: Schema.optionalKey(StopWhen.StopWhenConditionSchema),
    resume: Schema.optionalKey(StopWhen.StopWhenConditionSchema),
    note: Schema.optionalKey(
      Schema.String.annotate({
        description: "Added to the restart message, for example a reminder to arm the next stop.",
      }),
    ),
    cancel: Schema.optionalKey(
      Schema.String.annotate({ description: "A watch id to remove, or `all`." }),
    ),
  }),
  success: Schema.Struct({
    status: Schema.Literals(["armed", "listed", "cancelled", "none"]),
    now: Schema.optionalKey(Schema.Array(Schema.String)),
    cancelled: Schema.optionalKey(Schema.Number),
    watches: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        state: Schema.Literals(["watching", "stopped_waiting_to_resume"]),
        stop: StopWhen.StopWhenConditionSchema,
        resume: Schema.NullOr(StopWhen.StopWhenConditionSchema),
        note: Schema.NullOr(Schema.String),
      }),
    ),
  }),
})
  .annotate(Tool.Title, "Stop this thread at a usage limit")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const StopWhenToolkit = Toolkit.make(StopWhenTool);
