import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { parseAgentConfigChip, parseAgentToolChip } from "@t3tools/shared/composerInlineTokens";
import { Atom } from "effect/reactivity";
import { ChevronRightIcon, PlugIcon } from "lucide-react";
import { createContext, memo, use, type SVGProps } from "react";

import { brandProviderInstanceEntries, deriveProviderInstanceEntries } from "~/providerInstances";
import { serverEnvironment } from "~/state/server";
import { ContextChip, ContextChipLabel } from "../ContextChip";
import {
  type ChipCatalogEntry,
  type ParsedAgentModelChip,
  modelChipView,
  toolSourceKind,
} from "./agentConfigChipModel";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";

/** The provider catalog the `%` chips resolve model names, icons, and badges from. */
export const AgentConfigCatalogContext = createContext<ReadonlyArray<ChipCatalogEntry>>([]);

const EMPTY_CATALOG: ReadonlyArray<ChipCatalogEntry> = [];

const environmentChipCatalogAtom = Atom.family((environmentId: string) =>
  Atom.make((get): ReadonlyArray<ChipCatalogEntry> => {
    if (!environmentId) return EMPTY_CATALOG;
    const config = get(serverEnvironment.configValueAtom(environmentId as EnvironmentId));
    if (!config) return EMPTY_CATALOG;
    return brandProviderInstanceEntries(
      deriveProviderInstanceEntries(config.providers),
      config.settings,
    );
  }).pipe(Atom.withLabel("agent-config-chip-catalog")),
);

/** One `%[model: ...]` or `%[tool: ...]` chip. `raw` is the serialized text, copied as-is. */
export const AgentConfigChip = memo(function AgentConfigChip(props: {
  readonly raw: string;
  readonly environmentId?: EnvironmentId | null | undefined;
}) {
  const inner = props.raw.slice(2, -1);
  const tool = parseAgentToolChip(inner);
  if (tool) return <AgentToolChip raw={props.raw} source={tool.source} tool={tool.tool} />;
  const model = parseAgentConfigChip(inner);
  if (model) {
    return <AgentModelChip raw={props.raw} chip={model} environmentId={props.environmentId} />;
  }
  return (
    <ContextChip kind="neutral" data-markdown-copy={props.raw}>
      <ContextChipLabel>{props.raw}</ContextChipLabel>
    </ContextChip>
  );
});

function AgentModelChip(props: {
  readonly raw: string;
  readonly chip: ParsedAgentModelChip;
  readonly environmentId?: EnvironmentId | null | undefined;
}) {
  const contextEntries = use(AgentConfigCatalogContext);
  const fallbackEntries = useAtomValue(
    environmentChipCatalogAtom(contextEntries.length === 0 ? (props.environmentId ?? "") : ""),
  );
  const entries = contextEntries.length > 0 ? contextEntries : fallbackEntries;
  const view = modelChipView(props.chip, entries);
  return (
    <ContextChip kind="neutral" data-markdown-copy={props.raw}>
      {view.kind === "model" ? (
        <>
          <ProviderInstanceIcon
            driverKind={view.entry.driverKind}
            displayName={view.entry.displayName}
            accentColor={view.entry.accentColor}
            acpRegistryAgentId={view.entry.acpRegistryAgentId}
            acpRegistryIconUrl={view.entry.acpRegistryIconUrl}
            customIconUrl={view.entry.customIconUrl}
            className="mt-[0.15em] size-[1em] self-start"
            iconClassName="size-[1em]"
          />
          {/* Settings lists run long, so the chip wraps where one-line chips truncate. */}
          <ContextChipLabel className="whitespace-normal [overflow-wrap:anywhere]">
            {[view.modelLabel, ...view.badges].join(" • ")}
          </ContextChipLabel>
        </>
      ) : (
        <ContextChipLabel>{view.text}</ContextChipLabel>
      )}
    </ContextChip>
  );
}

function AgentToolChip(props: {
  readonly raw: string;
  readonly source: string;
  readonly tool: string;
}) {
  return (
    <ContextChip kind="neutral" data-markdown-copy={props.raw}>
      <AgentToolSourceIcon source={props.source} />
      <span className="shrink-0">{props.source}</span>
      <ChevronRightIcon aria-hidden="true" />
      <ContextChipLabel>{props.tool}</ContextChipLabel>
    </ContextChip>
  );
}

/** The icon for a tool source: the T3 mark, the provider's icon, or a plug for an MCP server. */
export function AgentToolSourceIcon(props: {
  readonly source: string;
  readonly className?: string;
}) {
  const source = toolSourceKind(props.source);
  const className = props.className ?? "size-[1em]";
  if (source.kind === "t3") return <T3Mark aria-hidden="true" className={className} />;
  if (source.kind === "provider") {
    return (
      <ProviderInstanceIcon
        driverKind={source.driverKind}
        displayName={props.source}
        className={className}
        iconClassName={className}
      />
    );
  }
  return <PlugIcon aria-hidden="true" className={className} />;
}

/** The T3 mark, drawn from `assets/prod/logo.svg`. */
function T3Mark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="0 0 128 128" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path
        d="M0 10C0 4.47715 4.47715 0 10 0H118C123.523 0 128 4.47715 128 10V118C128 123.523 123.523 128 118 128H10C4.47715 128 0 123.523 0 118V10Z"
        fill="currentColor"
      />
      <path
        d="M33.4509 93V47.56H15.5309V37H64.3309V47.56H46.4109V93H33.4509ZM86.7253 93.96C82.832 93.96 78.9653 93.4533 75.1253 92.44C71.2853 91.3733 68.032 89.88 65.3653 87.96L70.4053 78.04C72.5386 79.5867 75.0186 80.8133 77.8453 81.72C80.672 82.6267 83.5253 83.08 86.4053 83.08C89.6586 83.08 92.2186 82.44 94.0853 81.16C95.952 79.88 96.8853 78.12 96.8853 75.88C96.8853 73.7467 96.0586 72.0667 94.4053 70.84C92.752 69.6133 90.0853 69 86.4053 69H80.4853V60.44L96.0853 42.76L97.5253 47.4H68.1653V37H107.365V45.4L91.8453 63.08L85.2853 59.32H89.0453C95.9253 59.32 101.125 60.8667 104.645 63.96C108.165 67.0533 109.925 71.0267 109.925 75.88C109.925 79.0267 109.099 81.9867 107.445 84.76C105.792 87.48 103.259 89.6933 99.8453 91.4C96.432 93.1067 92.0586 93.96 86.7253 93.96Z"
        className="fill-(--background)"
      />
    </svg>
  );
}
