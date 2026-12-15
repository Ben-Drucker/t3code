import type { EnvironmentSpokenOutputStatus } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import tokenizer from "./kokoroTokenizer.json" with { type: "json" };
import * as SpeechModelStore from "./SpeechModelStore.ts";
import {
  encodeSpokenOutputPcm,
  loadSpokenOutputEngine,
  SPOKEN_OUTPUT_MODEL_FOLDER,
  type SpokenOutputEngine,
} from "./spokenOutputNative.ts";

/** Kokoro-82M v1.0 as ONNX, Apache 2.0. Its voices ship inside the kokoro-js package. */
export const SPOKEN_OUTPUT_MODEL = {
  id: "onnx-community/Kokoro-82M-v1.0-ONNX",
  revision: "1939ad2a8e416c0acfeecc08a694d14ef25f2231",
  filename: "kokoro-82m-v1.0.onnx",
  remoteFilename: "onnx/model.onnx",
  size: 325_532_232,
  sha256: "8fbea51ea711f2af382e88c833d9e288c6dc82ce5e98421ea61c058ce21a34cb",
} as const;

const IDLE_UNLOAD_MILLISECONDS = 10 * 60_000;

export class SpokenOutputError extends Schema.TaggedError<SpokenOutputError>()(
  "SpokenOutputError",
  {
    reason: Schema.Literals(["missing-model", "failed"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.reason === "missing-model"
      ? "The Kokoro voice model is not downloaded."
      : "Spoken output failed.";
  }
}

export class SpokenOutput extends Context.Service<
  SpokenOutput,
  {
    readonly status: Effect.Effect<EnvironmentSpokenOutputStatus>;
    /** Starts the download and returns at once; `status` reports its progress. */
    readonly download: Effect.Effect<EnvironmentSpokenOutputStatus>;
    readonly remove: Effect.Effect<EnvironmentSpokenOutputStatus, SpokenOutputError>;
    /** Mono 16-bit little-endian PCM at 24 kHz. One request is synthesized at a time. */
    readonly speak: (text: string, speed: number) => Effect.Effect<Uint8Array, SpokenOutputError>;
  }
>()("t3/speech/SpokenOutput") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const store = yield* SpeechModelStore.SpeechModelStore;
  const config = yield* ServerConfig.ServerConfig;
  const scope = yield* Effect.scope;
  const clock = yield* Clock.Clock;
  const turn = yield* Semaphore.make(1);
  const root = path.join(config.stateDir, "speech", "spoken-output");

  let downloading: { downloaded: number } | undefined;
  let downloadError: string | undefined;
  let engine: Promise<SpokenOutputEngine> | undefined;
  let lastUsed = 0;

  const unload = Effect.promise(async () => {
    const loaded = engine;
    engine = undefined;
    await loaded?.then((value) => value.dispose()).catch(() => undefined);
  });
  yield* Effect.addFinalizer(() => unload);
  yield* Effect.gen(function* () {
    yield* Effect.sleep("1 minute");
    if (engine && clock.currentTimeMillisUnsafe() - lastUsed > IDLE_UNLOAD_MILLISECONDS)
      yield* turn.withPermits(1)(unload);
  }).pipe(Effect.forever, Effect.forkScoped);

  const status: SpokenOutput["Service"]["status"] = Effect.gen(function* () {
    if (downloading)
      return {
        state: "downloading" as const,
        downloadedBytes: downloading.downloaded,
        totalBytes: SPOKEN_OUTPUT_MODEL.size,
      };
    const ready = yield* store.isReady(SPOKEN_OUTPUT_MODEL);
    return {
      state: ready ? ("ready" as const) : ("missing-model" as const),
      downloadedBytes: ready ? SPOKEN_OUTPUT_MODEL.size : 0,
      totalBytes: SPOKEN_OUTPUT_MODEL.size,
      ...(downloadError === undefined || ready ? {} : { downloadError }),
    };
  });

  const download: SpokenOutput["Service"]["download"] = Effect.gen(function* () {
    if (downloading || (yield* store.isReady(SPOKEN_OUTPUT_MODEL))) return yield* status;
    const transfer = { downloaded: 0 };
    downloading = transfer;
    downloadError = undefined;
    yield* store
      .download(SPOKEN_OUTPUT_MODEL, {
        onProgress: (downloaded) => {
          transfer.downloaded = downloaded;
        },
      })
      .pipe(
        Effect.onExit((exit) =>
          Effect.sync(() => {
            downloading = undefined;
            if (Exit.isFailure(exit)) downloadError = "The download did not finish.";
          }),
        ),
        Effect.ignore,
        Effect.forkIn(scope),
      );
    return yield* status;
  }).pipe(Effect.uninterruptible);

  // The engine reads a Hugging Face folder layout, so the stored model is linked into one.
  const prepareRoot = Effect.fn("SpokenOutput.prepareRoot")(function* (modelPath: string) {
    const folder = path.join(root, SPOKEN_OUTPUT_MODEL_FOLDER);
    const linked = path.join(folder, "onnx", "model.onnx");
    yield* fs.makeDirectory(path.dirname(linked), { recursive: true });
    yield* fs.writeFileString(
      path.join(folder, "config.json"),
      JSON.stringify({ model_type: "style_text_to_speech_2" }),
    );
    yield* fs.writeFileString(path.join(folder, "tokenizer.json"), JSON.stringify(tokenizer));
    yield* fs.writeFileString(
      path.join(folder, "tokenizer_config.json"),
      JSON.stringify({
        model_max_length: 512,
        pad_token: "$",
        tokenizer_class: "PreTrainedTokenizer",
        unk_token: "$",
      }),
    );
    yield* fs.remove(linked, { force: true });
    // Windows grants symlinks only to privileged accounts; a hard link also shares the bytes.
    yield* fs.symlink(modelPath, linked).pipe(Effect.catch(() => fs.link(modelPath, linked)));
    return `${root}${path.sep}`;
  });

  const synthesize = Effect.fn("SpokenOutput.speak")(function* (text: string, speed: number) {
    const modelPath = yield* store.installedPath(SPOKEN_OUTPUT_MODEL);
    if (!modelPath) return yield* new SpokenOutputError({ reason: "missing-model" });
    if (!engine) {
      const modelRoot = yield* prepareRoot(modelPath).pipe(
        Effect.mapError((cause) => new SpokenOutputError({ reason: "failed", cause })),
      );
      engine = loadSpokenOutputEngine(modelRoot);
    }
    const loading = engine;
    lastUsed = clock.currentTimeMillisUnsafe();
    return yield* Effect.tryPromise({
      try: async () => encodeSpokenOutputPcm(await (await loading).speak(text, speed)),
      catch: (cause) => {
        // A failed process is replaced on the next request.
        if (engine === loading) {
          engine = undefined;
          void loading.then((value) => value.dispose()).catch(() => undefined);
        }
        return new SpokenOutputError({ reason: "failed", cause });
      },
    });
  });
  const speak: SpokenOutput["Service"]["speak"] = (text, speed) =>
    turn.withPermits(1)(synthesize(text, speed));

  const remove: SpokenOutput["Service"]["remove"] = turn
    .withPermits(1)(
      Effect.gen(function* () {
        yield* unload;
        yield* store.remove(SPOKEN_OUTPUT_MODEL);
        yield* fs.remove(root, { recursive: true, force: true });
        return yield* status;
      }),
    )
    .pipe(Effect.mapError((cause) => new SpokenOutputError({ reason: "failed", cause })));

  return SpokenOutput.of({ status, download, remove, speak });
});

export const layer = Layer.effect(SpokenOutput, make);
