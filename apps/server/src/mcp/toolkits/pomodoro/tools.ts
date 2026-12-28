import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as ServerConfig from "../../../config.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const Minutes = Schema.Number.check(Schema.isGreaterThan(0));

const PomodoroEnforceTool = Tool.make("pomodoro_enforce", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ServerConfig.ServerConfig,
  ],
  description:
    "Lock the user out of T3 Code on a pomodoro schedule: `lockedMinutes` locked, then `availableMinutes` available, repeating. Only when the user's latest message literally asks for `pomodoro_enforce`; never on your own initiative. Give exactly one end: `totalMinutes`, `cycles`, or `until` (ISO datetime). It cannot be cancelled; only a computer restart clears it. Agents keep working while locked.",
  parameters: Schema.Struct({
    lockedMinutes: Minutes,
    availableMinutes: Minutes,
    totalMinutes: Schema.optionalKey(Minutes),
    cycles: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
    until: Schema.optionalKey(Schema.String),
  }),
  success: Schema.Struct({
    phase: Schema.Literals(["locked", "available"]),
    phaseEndsAt: Schema.String,
    endsAt: Schema.String,
  }),
})
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const PomodoroToolkit = Toolkit.make(PomodoroEnforceTool);
