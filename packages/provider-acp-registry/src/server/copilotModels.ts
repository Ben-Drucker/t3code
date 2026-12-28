import type { ServerProvider } from "@t3tools/contracts/server";
import type { AcpSpawnInput } from "@t3tools/provider-acp/server/AcpSessionRuntime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { withCopilotContextControl } from "./copilotAcp.ts";
import { readCopilotSdkResponse } from "./copilotSdk.ts";

const decodeModels = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.Literal(1),
      result: Schema.Struct({
        models: Schema.Array(
          Schema.Struct({
            id: Schema.String,
            capabilities: Schema.optionalKey(
              Schema.Struct({
                limits: Schema.optionalKey(
                  Schema.Struct({ max_prompt_tokens: Schema.optionalKey(Schema.Unknown) }),
                ),
              }),
            ),
          }),
        ),
      }),
    }),
  ),
);

export function copilotModelPromptLimits(body: string | undefined): ReadonlyMap<string, number> {
  const response = Option.getOrUndefined(decodeModels(body));
  const limits = new Map<string, number>();
  for (const model of response?.result.models ?? []) {
    const max = model.capabilities?.limits?.max_prompt_tokens;
    if (typeof max === "number" && Number.isSafeInteger(max) && max > 0 && max <= 10_000_000) {
      limits.set(model.id, max);
    }
  }
  return limits;
}

export const readCopilotModelPromptLimits = (spawn: AcpSpawnInput) =>
  readCopilotSdkResponse(spawn, "models.list").pipe(Effect.map(copilotModelPromptLimits));

export function withCopilotModelPromptLimits(
  provider: ServerProvider,
  limits: ReadonlyMap<string, number>,
): ServerProvider {
  if (limits.size === 0) return provider;
  return {
    ...provider,
    models: provider.models.map((model) => {
      const max = limits.get(model.slug);
      return max === undefined || model.capabilities == null
        ? model
        : {
            ...model,
            capabilities: withCopilotContextControl(model.capabilities, max),
          };
    }),
  };
}
