import type { AcpSpawnInput } from "@t3tools/provider-acp/server/AcpSessionRuntime";
import {
  clampPercent,
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const billingPage = { label: "GitHub Copilot usage", url: "https://github.com/settings/copilot" };
const maxResponseBytes = 64 * 1024;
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
  const reset = Option.map(DateTime.make(plan.resetDate ?? ""), DateTime.formatIso);
  return {
    ...makeUsageLimits({
      checkedAt,
      windows: [
        {
          id: "copilot-plan",
          kind: "monthly",
          label: "Plan",
          usedPercent: clampPercent(100 - plan.remainingPercentage),
          ...(Option.isSome(reset) ? { resetsAt: reset.value } : {}),
        },
      ],
    }),
    externalUsage: billingPage,
  };
}

// The Copilot SDK serves this account RPC without creating an agent session or using inference.
export const readCopilotQuota = Effect.fn("Copilot.readQuota")(
  function* (spawn: AcpSpawnInput) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const args = [
      ...spawn.args.filter((arg) => arg !== "--acp" && arg !== "--stdio"),
      "--server",
      "--stdio",
    ];
    const extendEnv = spawn.extendEnv ?? spawn.env === undefined;
    const command = yield* resolveSpawnCommand(spawn.command, args, {
      ...(spawn.env === undefined ? {} : { env: spawn.env }),
      extendEnv,
    });
    const request = '{"jsonrpc":"2.0","id":1,"method":"account.getQuota","params":{}}';
    const bytes = new TextEncoder().encode(`Content-Length: ${request.length}\r\n\r\n${request}`);
    const child = yield* spawner.spawn(
      ChildProcess.make(command.command, command.args, {
        cwd: spawn.cwd,
        env: spawn.env,
        extendEnv,
        stdin: { stream: Stream.make(bytes), endOnDone: false },
        stderr: "ignore",
        forceKillAfter: "1 second",
      }),
    );
    // The account reply is the first SDK frame; stop reading as soon as it is complete.
    const frame = yield* child.stdout.pipe(
      Stream.scan(
        () => new Uint8Array(0),
        (buffer, chunk) => {
          if (buffer.length + chunk.length > maxResponseBytes)
            return new Uint8Array(maxResponseBytes);
          const received = new Uint8Array(buffer.length + chunk.length);
          received.set(buffer);
          received.set(chunk, buffer.length);
          return received;
        },
      ),
      Stream.map((buffer) => {
        if (buffer.length >= maxResponseBytes) return { body: undefined };
        const text = new TextDecoder().decode(buffer);
        const end = text.indexOf("\r\n\r\n");
        if (end === -1) return undefined;
        const length = Number(/^Content-Length: (\d+)$/im.exec(text.slice(0, end))?.[1]);
        if (!Number.isSafeInteger(length) || length <= 0 || length + end + 4 >= maxResponseBytes)
          return { body: undefined };
        return buffer.length - end - 4 < length
          ? undefined
          : { body: new TextDecoder().decode(buffer.subarray(end + 4, end + 4 + length)) };
      }),
      Stream.filter((frame) => frame !== undefined),
      Stream.runHead,
    );
    return Option.getOrUndefined(frame)?.body;
  },
  Effect.scoped,
  Effect.timeoutOption("5 seconds"),
  Effect.map(Option.getOrUndefined),
  Effect.orElseSucceed(() => undefined),
);
