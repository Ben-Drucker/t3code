import type { AcpSpawnInput } from "@t3tools/provider-acp/server/AcpSessionRuntime";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const maxResponseBytes = 512 * 1024;

// The account and model catalog RPCs do not start a session.
export const readCopilotSdkResponse = Effect.fn("Copilot.readSdkResponse")(
  function* (spawn: AcpSpawnInput, method: "account.getQuota" | "models.list") {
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
    const request = `{"jsonrpc":"2.0","id":1,"method":"${method}","params":{}}`;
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
    // The reply is the first SDK frame; stop reading as soon as it is complete.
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
