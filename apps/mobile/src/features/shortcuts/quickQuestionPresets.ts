import type { ProviderOptionSelection } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProvider } from "@t3tools/contracts/server";

export const QUICK_QUESTION_PRESETS = ["hydrogen", "sonnet", "kimi"] as const;
export type QuickQuestionPreset = (typeof QUICK_QUESTION_PRESETS)[number];

const CONTEXT_TOKENS = "262144";

const PRESETS: Record<
  QuickQuestionPreset,
  {
    readonly driver: string;
    readonly matches: (model: ServerProvider["models"][number]) => boolean;
    readonly options: ReadonlyArray<ProviderOptionSelection>;
  }
> = {
  hydrogen: {
    driver: "antigravity",
    matches: (model) => /hydrogen/i.test(model.slug) && !/orchestrator/i.test(model.slug),
    options: [{ id: "contextLimit", value: CONTEXT_TOKENS }],
  },
  sonnet: {
    driver: "claudeAgent",
    matches: (model) => /sonnet/i.test(`${model.slug} ${model.name}`),
    options: [
      { id: "effort", value: "medium" },
      { id: "fastMode", value: false },
      { id: "contextLimit", value: CONTEXT_TOKENS },
    ],
  },
  kimi: {
    driver: "pi",
    matches: (model) => /(^|\/)k3\.1-pro$/i.test(model.slug),
    options: [
      { id: "thinking", value: "high" },
      { id: "contextLimit", value: CONTEXT_TOKENS },
    ],
  },
};

export function isQuickQuestionPreset(value: string): value is QuickQuestionPreset {
  return (QUICK_QUESTION_PRESETS as ReadonlyArray<string>).includes(value);
}

/** Keeps only the preset options the model offers, so a catalog change cannot send a bad value. */
function supportedOptions(
  model: ServerProvider["models"][number],
  options: ReadonlyArray<ProviderOptionSelection>,
): ProviderOptionSelection[] {
  const descriptors = model.capabilities?.optionDescriptors ?? [];
  return options.filter((option) => {
    const descriptor = descriptors.find((candidate) => candidate.id === option.id);
    if (!descriptor || ("disabledReason" in descriptor && descriptor.disabledReason)) return false;
    if (descriptor.type === "boolean") return typeof option.value === "boolean";
    if (descriptor.type !== "select" || typeof option.value !== "string") return false;
    if (descriptor.options.some((choice) => choice.id === option.value)) return true;
    const range = descriptor.tokenRange;
    const tokens = Number(option.value);
    return range !== undefined && tokens >= range.min && tokens <= range.max;
  });
}

/** The newest usable model for the preset, preferring non-legacy models in catalog order. */
export function resolveQuickQuestionSelection(
  providers: ReadonlyArray<ServerProvider>,
  preset: QuickQuestionPreset,
): ModelSelection | null {
  const spec = PRESETS[preset];
  const usable = providers.filter(
    (provider) =>
      provider.driver === spec.driver &&
      provider.enabled &&
      provider.installed &&
      provider.auth.status !== "unauthenticated",
  );
  for (const legacy of [false, true]) {
    for (const provider of usable) {
      const model = provider.models.find(
        (candidate) => spec.matches(candidate) && (candidate.isLegacy === true) === legacy,
      );
      if (!model) continue;
      const options = supportedOptions(model, spec.options);
      return {
        instanceId: provider.instanceId,
        model: model.slug,
        ...(options.length > 0 ? { options } : {}),
      };
    }
  }
  return null;
}
