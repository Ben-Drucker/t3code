import type { AcpSpawnInput } from "@t3tools/provider-acp/server/AcpSessionRuntime";
import {
  clampPercent,
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { readCopilotSdkResponse } from "./copilotSdk.ts";

const billingPage = { label: "GitHub Copilot usage", url: "https://github.com/settings/copilot" };
const quotaResponse = Schema.Struct({
  id: Schema.Literal(1),
  result: Schema.Struct({
    quotaSnapshots: Schema.Struct({
      premium_interactions: Schema.optionalKey(
        Schema.Struct({
          isUnlimitedEntitlement: Schema.optionalKey(Schema.Boolean),
          hasQuota: Schema.optionalKey(Schema.Boolean),
          entitlementRequests: Schema.optionalKey(Schema.Int),
          remainingPercentage: Schema.optionalKey(Schema.Finite),
          resetDate: Schema.optionalKey(Schema.String),
        }),
      ),
    }),
  }),
});
const decodeQuota = Schema.decodeUnknownOption(Schema.fromJsonString(quotaResponse));

export function copilotQuotaLimits(body: string | undefined, checkedAt: string) {
  const response = body === undefined ? undefined : Option.getOrUndefined(decodeQuota(body));
  if (response === undefined) {
    return {
      ...makeUnavailableUsageLimits({ checkedAt, reason: "probeFailed" }),
      externalUsage: billingPage,
    };
  }
  const plan = response.result.quotaSnapshots.premium_interactions;
  if (
    plan === undefined ||
    plan.isUnlimitedEntitlement === true ||
    plan.entitlementRequests === -1
  ) {
    return {
      ...makeUnavailableUsageLimits({ checkedAt, reason: "unsupported" }),
      externalUsage: billingPage,
    };
  }
  if (
    plan.remainingPercentage === undefined ||
    (plan.entitlementRequests === 0 && plan.hasQuota === false)
  ) {
    return {
      ...makeUnavailableUsageLimits({ checkedAt, reason: "probeFailed" }),
      externalUsage: billingPage,
    };
  }
  const reset = DateTime.make(plan.resetDate ?? "");
  return {
    ...makeUsageLimits({
      checkedAt,
      windows: [
        {
          id: "copilot-plan",
          kind: "monthly",
          label: "Plan",
          usedPercent: clampPercent(100 - plan.remainingPercentage),
          ...(Option.isSome(reset)
            ? {
                resetsAt: DateTime.formatIso(reset.value),
                windowDurationMins: Math.round(
                  (DateTime.toEpochMillis(reset.value) -
                    DateTime.toEpochMillis(DateTime.subtract(reset.value, { months: 1 }))) /
                    60_000,
                ),
              }
            : {}),
        },
      ],
    }),
    externalUsage: billingPage,
  };
}

export const readCopilotQuota = (spawn: AcpSpawnInput) =>
  readCopilotSdkResponse(spawn, "account.getQuota");
