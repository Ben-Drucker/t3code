import { formatProviderSkillDisplayName } from "@t3tools/shared/inlineSkills";
import type { ComposerPathSearchTarget } from "@t3tools/client-runtime/state/threads";
import {
  resolveProviderSkillSourceKind,
  type ProviderSkillSourceKind,
} from "@t3tools/client-runtime/providerSkills";
import {
  type EnvironmentId,
  type EnvironmentMachineKind,
  type ProjectEntry,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type PullRequestContextMetadata,
  type ScopedThreadRef,
  type ServerProviderSkill,
  type ServerProviderSlashCommand,
  type ComposerToolGroup,
} from "@t3tools/contracts";
import {
  BlocksIcon,
  CheckIcon,
  ChevronRightIcon,
  ClockIcon,
  FolderIcon,
  MessagesSquareIcon,
  MinusIcon,
  PackageIcon,
  SettingsIcon,
  SlidersHorizontalIcon,
  UserRoundIcon,
  WrenchIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { T, msg, useGT, useMessages } from "gt-react";
import { Fragment, memo, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import { type ComposerSlashCommand, type ComposerTriggerKind } from "../../composer-logic";
import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Command, CommandGroup, CommandGroupLabel, CommandItem, CommandList } from "../ui/command";
import { Collapsible, CollapsiblePanel } from "../ui/collapsible";
import { Input } from "../ui/input";
import { AgentToolSourceIcon } from "./AgentConfigChip";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { PierreEntryIcon } from "./PierreEntryIcon";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { ComposerBanner } from "./ComposerBanner";
import { resolvePullRequestState } from "../pullRequest/pullRequestPresentation";

export type ComposerCommandItem =
  | {
      id: string;
      type: "path";
      path: string;
      pathKind: ProjectEntry["kind"];
      searchTarget: ComposerPathSearchTarget;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "slash-command";
      command: ComposerSlashCommand;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "provider-slash-command";
      provider: ProviderDriverKind;
      command: ServerProviderSlashCommand;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "skill";
      provider: ProviderDriverKind;
      skill: ServerProviderSkill;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "pull-request";
      pullRequest: PullRequestContextMetadata;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "thread";
      thread: ScopedThreadRef;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "environment";
      environmentId: EnvironmentId;
      machine: EnvironmentMachineKind;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "agent-model";
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "agent-section";
      source: string;
      kind: ComposerToolGroup["kind"];
      status: ComposerToolGroup["status"];
      toolCount: number;
      expanded: boolean;
      /** 0 for a tool source; deeper for a shared-name folder inside it. */
      depth: number;
      /** The tools' state for this thread, as the tools button sets it; null where it has none. */
      toolState: AgentToolState | null;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "agent-tool";
      source: string;
      /** Null for a server row with no tool to insert: checking. */
      tool: string | null;
      status: ComposerToolGroup["status"];
      deferred: boolean;
      depth: number;
      toolState: AgentToolState | null;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "emoji";
      emoji: string;
      shortcode: string;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "model";
      instanceId: ProviderInstanceId;
      model: string;
      driverKind: ProviderDriverKind;
      providerDisplayName: string;
      acpRegistryAgentId: string | undefined;
      acpRegistryIconUrl: string | undefined;
      label: string;
      description: string;
    };

export type AgentToolState = "direct" | "deferred" | "off" | "mixed";

/** Read-only: the tools button changes these. */
function AgentToolStateIcon(props: { readonly state: AgentToolState }) {
  const gt = useGT();
  const { Icon, label } =
    props.state === "direct"
      ? { Icon: CheckIcon, label: gt("On") }
      : props.state === "deferred"
        ? { Icon: ClockIcon, label: gt("Deferred") }
        : props.state === "off"
          ? { Icon: XIcon, label: gt("Off") }
          : { Icon: MinusIcon, label: gt("Mixed") };
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={cn(
        "ms-auto inline-flex size-4 shrink-0 items-center justify-center",
        props.state === "off" ? "text-destructive-foreground" : "text-secondary-label",
      )}
    >
      <Icon aria-hidden="true" className="size-3.5" />
    </span>
  );
}

/** Rows of one tool source, shown under its header while the header is open. */
type MenuBlock =
  | { readonly kind: "item"; readonly item: ComposerCommandItem }
  | {
      readonly kind: "section";
      readonly header: Extract<ComposerCommandItem, { type: "agent-section" }>;
      readonly rows: ComposerCommandItem[];
    };

function menuBlocks(items: ReadonlyArray<ComposerCommandItem>): MenuBlock[] {
  const blocks: MenuBlock[] = [];
  for (const item of items) {
    if (item.type === "agent-section") {
      blocks.push({ kind: "section", header: item, rows: [] });
      continue;
    }
    const last = blocks.at(-1);
    if (item.type === "agent-tool" && last?.kind === "section") {
      last.rows.push(item);
    } else {
      blocks.push({ kind: "item", item });
    }
  }
  return blocks;
}

export const ComposerCommandMenu = memo(function ComposerCommandMenu(props: {
  listId: string;
  items: ComposerCommandItem[];
  resolvedTheme: "light" | "dark";
  isLoading: boolean;
  triggerKind: ComposerTriggerKind | null;
  emptyStateText?: string;
  /** The `%` query as the search field shows it; null outside the `%` menu. */
  agentToolQuery: string | null;
  onAgentToolQueryChange: (query: string) => void;
  onAgentToolQueryKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  onDismissAgentToolMenu?: (options: { readonly restoreFocus: boolean }) => void;
  activeItemId: string | null;
  onHighlightedItemChange: (itemId: string | null) => void;
  onSelect: (item: ComposerCommandItem, dive?: boolean) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const listRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const onDismissRef = useRef(props.onDismissAgentToolMenu);
  const isAgentToolMenu = props.agentToolQuery !== null;
  const isEmojiMenu = props.triggerKind === "emoji";
  const firstSectionId = props.items.find((item) => item.type === "agent-section")?.id;
  const renderItem = (item: ComposerCommandItem) => (
    <Fragment key={item.id}>
      {item.id === firstSectionId ? (
        <CommandGroupLabel>
          <T>Tools</T>
        </CommandGroupLabel>
      ) : null}
      {item.type === "agent-model" ? (
        <CommandGroupLabel>
          <T>Agent configuration</T>
        </CommandGroupLabel>
      ) : null}
      <ComposerCommandMenuItem
        optionId={composerSuggestionOptionId(props.listId, item.id)}
        item={item}
        triggerKind={props.triggerKind}
        resolvedTheme={props.resolvedTheme}
        isActive={props.activeItemId === item.id}
        descriptionDismissed={props.activeItemId === item.id && descriptionDismissed}
        onHighlight={props.onHighlightedItemChange}
        onSelect={props.onSelect}
      />
    </Fragment>
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps capture-phase Escape/outside listeners pointed at the latest dismiss callback without re-focusing the search input
  useLayoutEffect(() => {
    onDismissRef.current = props.onDismissAgentToolMenu;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses the portaled `%` search input on open and closes on Escape or outside pointerdown
  useLayoutEffect(() => {
    if (!isAgentToolMenu) return;
    searchInputRef.current?.focus({ preventScroll: true });

    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      onDismissRef.current?.({ restoreFocus: true });
    };
    const onPointerDown = (event: PointerEvent) => {
      const surface = listRef.current;
      if (!surface || event.composedPath().includes(surface)) return;
      onDismissRef.current?.({ restoreFocus: false });
    };

    window.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [isAgentToolMenu]);
  const highlightScrollTopRef = useRef<number | null>(null);
  const [descriptionDismissed, setDescriptionDismissed] = useState(false);
  const [highlightedItemId, setHighlightedItemId] = useState(props.activeItemId);
  if (highlightedItemId !== props.activeItemId) {
    setHighlightedItemId(props.activeItemId);
    setDescriptionDismissed(false);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the highlighted menu item's DOM node into view
  useLayoutEffect(() => {
    if (!props.activeItemId || !listRef.current) return;
    const el = listRef.current.querySelector<HTMLElement>(
      `[data-composer-item-id="${CSS.escape(props.activeItemId)}"]`,
    );
    el?.scrollIntoView({ block: "nearest" });
    highlightScrollTopRef.current =
      el?.closest('[data-slot="scroll-area-viewport"]')?.scrollTop ?? null;
  }, [props.activeItemId]);

  return (
    <Command
      autoHighlight={false}
      mode="none"
      onItemHighlighted={(highlightedValue) => {
        props.onHighlightedItemChange(
          typeof highlightedValue === "string" ? highlightedValue : null,
        );
      }}
    >
      <ComposerBanner.Surface
        ref={listRef}
        detached={isEmojiMenu}
        className={cn(
          "flex min-h-0 w-full flex-col overflow-hidden **:data-[slot=command-item]:rounded-lg **:data-[slot=scroll-area-scrollbar]:data-[orientation=vertical]:my-4",
          isEmojiMenu ? "pb-0" : "pb-(--chat-composer-attachment-overlap)",
        )}
        data-composer-command-drawer="true"
        onScrollCapture={(event) => {
          // Keeping the highlighted row in view must not close the tooltip it just opened.
          if (
            event.target instanceof HTMLElement &&
            event.target.scrollTop === highlightScrollTopRef.current
          ) {
            return;
          }
          setDescriptionDismissed(true);
        }}
      >
        {props.agentToolQuery !== null ? (
          <div className="px-3 pt-3">
            <Input
              ref={searchInputRef}
              type="search"
              size="sm"
              aria-label={gt("Search tools")}
              placeholder={gt("Search tools")}
              autoComplete="off"
              spellCheck={false}
              value={props.agentToolQuery}
              onChange={(event) => props.onAgentToolQueryChange(event.target.value)}
              onKeyDown={props.onAgentToolQueryKeyDown}
            />
          </div>
        ) : null}
        {props.items.length > 0 ? (
          <CommandList
            id={props.listId}
            aria-label={
              props.triggerKind ? m(LISTBOX_LABEL_BY_TRIGGER[props.triggerKind]) : undefined
            }
            className="min-h-0 scroll-pb-6"
            scrollAreaClassName={isEmojiMenu ? "max-h-56" : "max-h-72"}
          >
            <CommandGroup>
              {menuBlocks(props.items).map((block) =>
                block.kind === "item" ? (
                  renderItem(block.item)
                ) : (
                  <Collapsible key={block.header.id} open={block.header.expanded}>
                    {renderItem(block.header)}
                    <CollapsiblePanel animate={false}>
                      {block.rows.map(renderItem)}
                    </CollapsiblePanel>
                  </Collapsible>
                ),
              )}
            </CommandGroup>
          </CommandList>
        ) : (
          <div className={cn("px-5 pt-3.5", isEmojiMenu ? "pb-3.5" : "pb-7")}>
            <p className="text-secondary-label text-xs">
              {props.isLoading
                ? props.triggerKind === "emoji"
                  ? gt("Loading emoji...")
                  : props.triggerKind === "skill" || props.triggerKind === "slash-command"
                    ? gt("Searching workspace skills...")
                    : props.triggerKind === "pull-request"
                      ? gt("Finding pull request...")
                      : gt("Searching workspace files...")
                : (props.emptyStateText ??
                  (props.triggerKind === "emoji"
                    ? gt("No matching emoji.")
                    : props.triggerKind === "skill"
                      ? gt("No skills found. Try / to browse provider commands.")
                      : props.triggerKind === "path"
                        ? gt("No matching files or folders.")
                        : gt("No matching command.")))}
            </p>
          </div>
        )}
      </ComposerBanner.Surface>
    </Command>
  );
});

const ComposerCommandMenuItem = memo(function ComposerCommandMenuItem(props: {
  optionId: string;
  item: ComposerCommandItem;
  triggerKind: ComposerTriggerKind | null;
  resolvedTheme: "light" | "dark";
  isActive: boolean;
  descriptionDismissed: boolean;
  onHighlight: (itemId: string | null) => void;
  onSelect: (item: ComposerCommandItem, dive?: boolean) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const isDirectory = props.item.type === "path" && props.item.pathKind === "directory";
  const skillSourceKind =
    props.item.type === "skill" ? resolveProviderSkillSourceKind(props.item.skill) : null;
  const isSlashSkill =
    props.triggerKind === "slash-command" && props.item.type === "skill" ? props.item.skill : null;
  const pullRequestPresentation =
    props.item.type === "pull-request" ? resolvePullRequestState(props.item.pullRequest, m) : null;
  const descriptionRef = useRef<HTMLSpanElement>(null);
  const [descriptionTruncated, setDescriptionTruncated] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the rendered description so only cut-off text gets a tooltip
  useLayoutEffect(() => {
    const description = descriptionRef.current;
    setDescriptionTruncated(
      props.isActive && !!description && description.scrollWidth > description.clientWidth,
    );
  }, [props.isActive]);

  const row = (
    <CommandItem
      render={<div id={props.optionId} />}
      aria-selected={props.isActive}
      value={props.item.id}
      data-composer-item-id={props.item.id}
      active={props.isActive}
      className={isDirectory ? "pe-8" : undefined}
      style={
        (props.item.type === "agent-section" || props.item.type === "agent-tool") &&
        props.item.depth > 0
          ? { paddingInlineStart: `${0.5 + props.item.depth * 1}rem` }
          : undefined
      }
      onMouseMove={() => {
        if (!props.isActive) props.onHighlight(props.item.id);
      }}
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      onClick={() => {
        props.onSelect(props.item);
      }}
    >
      {props.item.type === "emoji" ? (
        <span aria-hidden="true" className="shrink-0 text-base leading-none">
          {props.item.emoji}
        </span>
      ) : null}
      {props.item.type === "path" ? (
        <PierreEntryIcon
          pathValue={props.item.path}
          kind={props.item.pathKind}
          theme={props.resolvedTheme}
        />
      ) : null}
      {props.item.type === "thread" ? (
        <MessagesSquareIcon aria-hidden="true" className="size-4 shrink-0 text-secondary-label" />
      ) : null}
      {props.item.type === "environment" ? (
        <EnvironmentMachineIcon
          kind={props.item.machine}
          aria-hidden="true"
          className="size-4 shrink-0 text-secondary-label"
        />
      ) : null}
      {props.item.type === "agent-model" ? (
        <SlidersHorizontalIcon
          aria-hidden="true"
          className="size-4 shrink-0 text-secondary-label"
        />
      ) : null}
      {props.item.type === "agent-section" ? (
        <ChevronRightIcon
          aria-hidden="true"
          className={cn(
            "size-4 shrink-0 text-secondary-label transition-transform motion-reduce:transition-none",
            props.item.expanded && "rotate-90",
          )}
        />
      ) : null}
      {props.item.type === "agent-section" && props.item.depth === 0 ? (
        <AgentToolSourceIcon
          source={props.item.source}
          className="size-4 shrink-0 text-secondary-label"
        />
      ) : null}
      {props.item.type === "agent-tool" && props.item.tool !== null ? (
        <WrenchIcon aria-hidden="true" className="size-4 shrink-0 text-secondary-label" />
      ) : null}
      {props.item.type === "model" ? (
        <ProviderInstanceIcon
          driverKind={props.item.driverKind}
          displayName={props.item.providerDisplayName}
          acpRegistryAgentId={props.item.acpRegistryAgentId}
          acpRegistryIconUrl={props.item.acpRegistryIconUrl}
          className="size-4 shrink-0"
          iconClassName="size-4"
        />
      ) : null}
      {pullRequestPresentation ? (
        <pullRequestPresentation.Icon
          role="img"
          aria-label={pullRequestPresentation.label}
          className={cn("size-4 shrink-0", pullRequestPresentation.toneClassName)}
        />
      ) : null}
      <span className="flex min-w-0 flex-1 items-center gap-2">
        <span
          className={cn(
            "min-w-0 shrink-0 truncate text-xs font-medium",
            props.item.type === "emoji" ? "max-w-full font-mono" : "max-w-[45%] font-sans",
          )}
        >
          {isSlashSkill ? (
            <>
              <span className="text-secondary-label">/skill:</span>
              {formatProviderSkillDisplayName(isSlashSkill)}
            </>
          ) : (
            props.item.label
          )}
        </span>
        <Tooltip open={descriptionTruncated && !props.descriptionDismissed}>
          <TooltipTrigger
            tabIndex={-1}
            render={
              <span
                ref={descriptionRef}
                className="min-w-0 flex-1 truncate text-left text-secondary-label text-xs"
              />
            }
          >
            {props.item.description}
          </TooltipTrigger>
          <TooltipPopup>{props.item.description}</TooltipPopup>
        </Tooltip>
        {skillSourceKind ? (
          <SkillSourceBadge
            kind={skillSourceKind}
            showSkillSuffix={props.triggerKind === "skill"}
          />
        ) : null}
        {props.item.type === "agent-section" ? (
          <AgentSectionBadge status={props.item.status} toolCount={props.item.toolCount} />
        ) : null}
        {props.item.type === "agent-tool" &&
        props.item.tool !== null &&
        props.item.toolState === null &&
        props.item.deferred ? (
          <Badge className="ms-auto" size="sm" variant="outline">
            deferred
          </Badge>
        ) : null}
        {(props.item.type === "agent-section" || props.item.type === "agent-tool") &&
        props.item.toolState !== null ? (
          <AgentToolStateIcon state={props.item.toolState} />
        ) : null}
      </span>
    </CommandItem>
  );
  if (!isDirectory) return row;
  return (
    <div className="relative">
      {row}
      <Button
        type="button"
        variant="ghost-muted"
        size="icon-micro"
        tabIndex={-1}
        className="absolute end-1 top-1/2 -translate-y-1/2"
        aria-label={gt("Browse folder")}
        title={gt("Browse folder (Tab)")}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => props.onSelect(props.item, true)}
      >
        <ChevronRightIcon aria-hidden="true" />
      </Button>
    </div>
  );
});

const AGENT_SECTION_STATUS_BADGE: Record<Exclude<ComposerToolGroup["status"], "ready">, string> = {
  checking: "checking…",
  down: "unreachable",
  "needs-auth": "needs auth",
};

/** The tool count for a ready source, or the status that replaces it. */
function AgentSectionBadge(props: { status: ComposerToolGroup["status"]; toolCount: number }) {
  if (props.status === "ready") {
    return (
      <Badge className="ms-auto" size="sm" variant="secondary">
        {props.toolCount}
      </Badge>
    );
  }
  return (
    <Badge className="ms-auto" size="sm" variant="outline">
      {AGENT_SECTION_STATUS_BADGE[props.status]}
    </Badge>
  );
}

export function composerSuggestionOptionId(listId: string, itemId: string): string {
  // JSON escapes lone UTF-16 surrogates before URI encoding without losing identity.
  return `${listId}-${encodeURIComponent(JSON.stringify(itemId))}`;
}

const LISTBOX_LABEL_BY_TRIGGER: Record<ComposerTriggerKind, string> = {
  "agent-config": msg("Agent configuration"),
  emoji: msg("Emoji"),
  path: msg("Files and folders"),
  "pull-request": msg("Pull requests"),
  "slash-command": msg("Commands"),
  skill: msg("Skills"),
};

const SKILL_SOURCE_ICON_BY_KIND: Record<ProviderSkillSourceKind, LucideIcon> = {
  app: BlocksIcon,
  repo: FolderIcon,
  project: FolderIcon,
  personal: UserRoundIcon,
  system: SettingsIcon,
  other: PackageIcon,
};

const SKILL_SOURCE_LABEL_BY_KIND: Record<
  ProviderSkillSourceKind,
  { readonly label: string; readonly skillLabel: string }
> = {
  app: {
    label: msg("App", { $context: "skill source badge" }),
    skillLabel: msg("App Skill"),
  },
  repo: {
    label: msg("Repo", { $context: "skill source badge" }),
    skillLabel: msg("Repo Skill"),
  },
  project: {
    label: msg("Project", { $context: "skill source badge" }),
    skillLabel: msg("Project Skill"),
  },
  personal: {
    label: msg("Personal", { $context: "skill source badge" }),
    skillLabel: msg("Personal Skill"),
  },
  system: {
    label: msg("System", { $context: "skill source badge" }),
    skillLabel: msg("System Skill"),
  },
  other: {
    label: msg("Provider", { $context: "skill source badge" }),
    skillLabel: msg("Provider Skill"),
  },
};

function SkillSourceBadge(props: { kind: ProviderSkillSourceKind; showSkillSuffix: boolean }) {
  const m = useMessages();
  const Icon = SKILL_SOURCE_ICON_BY_KIND[props.kind];
  const labels = SKILL_SOURCE_LABEL_BY_KIND[props.kind];
  return (
    <Badge className="ms-auto" variant="secondary">
      <Icon aria-hidden="true" className="text-current" />
      {m(props.showSkillSuffix ? labels.skillLabel : labels.label)}
    </Badge>
  );
}
