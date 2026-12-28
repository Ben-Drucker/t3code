import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  type ServerProvider,
  ServerProvider as ServerProviderSchema,
} from "@t3tools/contracts/server";
import { causeErrorTag } from "@t3tools/shared/observability";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";

const decodeProviderStatusCache = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ServerProviderSchema),
);

export const retainProviderCapabilityCacheKey = (
  previous: string | undefined,
  next: string | undefined,
): string | undefined => {
  const [configuration, executable] = next?.split(":") ?? [];
  // An unreadable installation cannot disprove its last verified identity.
  return executable === "pending" && previous?.startsWith(`${configuration}:`) ? previous : next;
};

/**
 * Whether `next` describes the installation `previous` was verified against. An unreadable
 * executable (`pending`) has no identity, so resolving it later disproves nothing; any
 * other difference in configuration or executable does.
 */
export const isSameProviderCapabilityIdentity = (
  previous: string | undefined,
  next: string | undefined,
): boolean => {
  if (previous === undefined || next === undefined) return false;
  if (previous === next) return true;
  const [previousConfiguration, previousExecutable] = previous.split(":");
  const [nextConfiguration, nextExecutable] = next.split(":");
  return (
    previousConfiguration === nextConfiguration &&
    (previousExecutable === "pending" || nextExecutable === "pending")
  );
};

const mergeProviderModels = (
  fallbackModels: ReadonlyArray<ServerProvider["models"][number]>,
  cachedModels: ReadonlyArray<ServerProvider["models"][number]>,
): ReadonlyArray<ServerProvider["models"][number]> => {
  const fallbackSlugs = new Set(fallbackModels.map((model) => model.slug));
  // Settings already supply current custom models; cached rows could resurrect removed ones.
  return [
    ...fallbackModels,
    ...cachedModels.filter((model) => !model.isCustom && !fallbackSlugs.has(model.slug)),
  ];
};

const BUILT_IN_DRIVER_ORDER: ReadonlyArray<string> = [
  "codex",
  "claudeAgent",
  "cursor",
  "opencode",
  "githubCopilot",
  "antigravity",
  "fx",
  "kiro",
];

const driverRank = (driver: string): number => {
  const index = BUILT_IN_DRIVER_ORDER.indexOf(driver);
  return index === -1 ? BUILT_IN_DRIVER_ORDER.length : index;
};

export const orderProviderSnapshots = (
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<ServerProvider> =>
  [...providers].toSorted(
    (left, right) =>
      driverRank(left.driver) - driverRank(right.driver) ||
      left.driver.localeCompare(right.driver) ||
      (left.displayName ?? "").localeCompare(right.displayName ?? "") ||
      left.instanceId.localeCompare(right.instanceId),
  );

export const isCachedProviderCorrelated = (input: {
  readonly cachedProvider: ServerProvider;
  readonly fallbackProvider: ServerProvider;
}): boolean =>
  input.cachedProvider.instanceId === input.fallbackProvider.instanceId &&
  input.cachedProvider.driver === input.fallbackProvider.driver;

export const hydrateCachedProvider = (input: {
  readonly cachedProvider: ServerProvider;
  readonly fallbackProvider: ServerProvider;
}): ServerProvider => {
  if (!isCachedProviderCorrelated(input)) {
    return input.fallbackProvider;
  }

  if (
    !input.fallbackProvider.enabled ||
    input.cachedProvider.enabled !== input.fallbackProvider.enabled ||
    input.cachedProvider.auth.subscriptionSharing !==
      input.fallbackProvider.auth.subscriptionSharing
  ) {
    return input.fallbackProvider;
  }

  const { message: _fallbackMessage, ...fallbackWithoutMessage } = input.fallbackProvider;
  const models = mergeProviderModels(input.fallbackProvider.models, input.cachedProvider.models);
  const hydratedProvider: ServerProvider = {
    ...fallbackWithoutMessage,
    models: input.fallbackProvider.auth.subscriptionSharing
      ? models.map((model) =>
          model.supportsAudioInput ? { ...model, supportsAudioInput: false } : model,
        )
      : models,
    installed: input.cachedProvider.installed,
    version: input.cachedProvider.version,
    status: input.cachedProvider.status,
    auth: input.cachedProvider.auth,
    checkedAt: input.cachedProvider.checkedAt,
    slashCommands: input.cachedProvider.slashCommands,
    skills: input.cachedProvider.skills,
    // Not from a probe of this run. An older build can have saved it without an endpoint marker,
    // so analytics does not trust its model names. The first probe replaces it.
    modelsIncomplete: true,
  };

  if (input.fallbackProvider.driver === "antigravity") {
    const sameExecutable = isSameProviderCapabilityIdentity(
      input.cachedProvider.capabilityCacheKey,
      input.fallbackProvider.capabilityCacheKey,
    );
    return {
      ...hydratedProvider,
      capabilityCacheKey: retainProviderCapabilityCacheKey(
        input.cachedProvider.capabilityCacheKey,
        input.fallbackProvider.capabilityCacheKey,
      ),
      models: sameExecutable ? hydratedProvider.models : input.fallbackProvider.models,
      supportedRuntimeModes: sameExecutable
        ? input.cachedProvider.supportedRuntimeModes
        : input.fallbackProvider.supportedRuntimeModes,
      ...(input.cachedProvider.message ? { message: input.cachedProvider.message } : {}),
    };
  }

  return input.cachedProvider.message
    ? { ...hydratedProvider, message: input.cachedProvider.message }
    : hydratedProvider;
};

/** Require matching instanceId and driver before hydration; filenames alone cannot authorize routing. */
export const resolveProviderStatusCachePath = Effect.fn("resolveProviderStatusCachePath")(
  function* (input: {
    readonly cacheDir: string;
    readonly instanceId: ProviderInstanceId;
  }): Effect.fn.Return<string, never, Path.Path> {
    const path = yield* Path.Path;
    return path.join(input.cacheDir, `${input.instanceId}.json`);
  },
);

export const readProviderStatusCache = Effect.fn("providerStatusCache.readProviderStatusCache")(
  function* (filePath: string) {
    const fs = yield* FileSystem.FileSystem;
    const exists = yield* fs.exists(filePath).pipe(Effect.orElseSucceed(() => false));
    if (!exists) {
      return undefined;
    }

    const raw = yield* fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      return undefined;
    }

    return yield* decodeProviderStatusCache(trimmed).pipe(
      Effect.matchCauseEffect({
        onFailure: (cause) =>
          Effect.logWarning("failed to parse provider status cache, ignoring", {
            path: filePath,
            errorTag: causeErrorTag(cause),
          }).pipe(Effect.as(undefined)),
        onSuccess: Effect.succeed,
      }),
    );
  },
);

export const writeProviderStatusCache = (input: {
  readonly filePath: string;
  readonly provider: ServerProvider;
}) => {
  const { updateState: _updateState, ...cacheableProvider } = input.provider;
  return writeFileStringAtomically({
    filePath: input.filePath,
    contents: `${JSON.stringify(cacheableProvider, null, 2)}\n`,
  });
};
