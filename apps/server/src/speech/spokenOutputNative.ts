// @effect-diagnostics nodeBuiltinImport:off - synthesis runs in a killable child process outside the Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeSea from "node:sea";

export const SPOKEN_OUTPUT_VOICE = "am_puck";
/** The folder name the engine looks up under the model root. */
export const SPOKEN_OUTPUT_MODEL_FOLDER = "kokoro";

// The ES module builds are loaded by file URL so Node SEA and Electron's ASAR can reach them.
// The CommonJS build's phonemizer exits the process on load, so it is never used.
const entry = `
  const { findPackageJSON } = await import("node:module");
  const { realpathSync } = await import("node:fs");
  const { dirname, join } = await import("node:path");
  const { pathToFileURL } = await import("node:url");
  const found = findPackageJSON("kokoro-js", baseUrl);
  if (!found) throw new Error("The spoken output engine is unavailable.");
  const kokoroPath = realpathSync(found);
  const transformersPath = findPackageJSON("@huggingface/transformers", pathToFileURL(kokoroPath).href);
  if (!transformersPath) throw new Error("The spoken output engine is unavailable.");
  const { KokoroTTS } = await import(pathToFileURL(join(dirname(kokoroPath), "dist/kokoro.js")).href);
  const { env } = await import(pathToFileURL(join(dirname(transformersPath), "dist/transformers.node.mjs")).href);
  let engine;
  const reply = (message) => process.send({ type: "t3-spoken-output-reply", ...message });
  process.on("message", async (message) => {
    if (typeof message !== "object" || message === null || message.type !== "t3-spoken-output") return;
    try {
      if (message.kind === "load") {
        // Only the files T3 Code downloaded and verified are ever read.
        env.allowRemoteModels = false;
        env.allowLocalModels = true;
        env.localModelPath = message.root;
        engine = await KokoroTTS.from_pretrained(${JSON.stringify(SPOKEN_OUTPUT_MODEL_FOLDER)}, { dtype: "fp32", device: "cpu" });
        reply({ ok: true });
      } else {
        const audio = await engine.generate(message.text, { voice: ${JSON.stringify(SPOKEN_OUTPUT_VOICE)}, speed: message.speed });
        reply({ ok: true, samples: audio.audio });
      }
    } catch (error) {
      reply({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  });
`;

export async function runSpokenOutputWorker() {
  if (!process.send) throw new Error("Spoken output workers require an IPC channel.");
  const run = new Function("baseUrl", `return (async () => {${entry}})();`) as (
    baseUrl: string,
  ) => Promise<void>;
  await run(import.meta.url);
}

function workerArgs() {
  if (NodeSea.isSea()) return ["__spoken-output-worker"];
  return [
    "--input-type=module",
    "-e",
    `const baseUrl = ${JSON.stringify(import.meta.url)};${entry}`,
  ];
}

type Reply = {
  readonly ok: boolean;
  readonly error?: string;
  readonly samples?: unknown;
};

export type SpokenOutputEngine = {
  /** Mono samples at 24 kHz. */
  readonly speak: (text: string, speed: number) => Promise<Float32Array>;
  readonly dispose: () => Promise<void>;
};

/** Loads the model under `root` in an isolated process. */
export async function loadSpokenOutputEngine(root: string): Promise<SpokenOutputEngine> {
  const child = NodeChildProcess.spawn(process.execPath, workerArgs(), {
    stdio: ["ignore", "ignore", "inherit", "ipc"],
    serialization: "advanced",
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  });
  let stopped = false;
  let pending: ReturnType<typeof Promise.withResolvers<Reply>> | undefined;
  const exited = Promise.withResolvers<void>();
  const fail = (error: Error) => {
    stopped = true;
    pending?.reject(error);
    pending = undefined;
  };
  child.on("error", (error) => {
    fail(error);
    exited.resolve();
  });
  child.on("exit", (code, signal) => {
    fail(new Error(`Spoken output process exited (${signal ?? code}).`));
    exited.resolve();
  });
  child.on("message", (message: unknown) => {
    if (
      typeof message !== "object" ||
      message === null ||
      !("type" in message) ||
      message.type !== "t3-spoken-output-reply"
    )
      return;
    const reply = message as Reply;
    const request = pending;
    pending = undefined;
    if (reply.ok) request?.resolve(reply);
    else request?.reject(new Error(reply.error ?? "Spoken output failed."));
  });
  const send = (message: object) => {
    if (stopped) return Promise.reject(new Error("Spoken output process stopped."));
    if (pending) return Promise.reject(new Error("Spoken output process is busy."));
    const request = Promise.withResolvers<Reply>();
    pending = request;
    child.send({ type: "t3-spoken-output", ...message }, (error) => {
      if (error) {
        request.reject(error);
        if (pending === request) pending = undefined;
      }
    });
    return request.promise;
  };
  const dispose = async () => {
    fail(new Error("Spoken output process stopped."));
    // The OS owns cleanup of the isolated process; native inference may still be running.
    child.kill("SIGKILL");
    await exited.promise;
  };
  try {
    await send({ kind: "load", root });
  } catch (error) {
    await dispose();
    throw error;
  }
  return {
    speak: async (text, speed) => {
      const reply = await send({ kind: "speak", text, speed });
      if (!(reply.samples instanceof Float32Array))
        throw new Error("Invalid spoken output response.");
      return reply.samples;
    },
    dispose,
  };
}

/** 16-bit little-endian PCM, the format the clients play. */
export function encodeSpokenOutputPcm(samples: Float32Array): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < samples.length; index += 1) {
    const sample = Math.max(-1, Math.min(1, samples[index] ?? 0));
    view.setInt16(index * 2, Math.round(sample * 32767), true);
  }
  return bytes;
}
