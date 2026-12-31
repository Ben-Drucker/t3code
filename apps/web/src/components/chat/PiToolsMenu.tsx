import { composerFloatingLayerProps } from "./composerEventScope";
import { useRefreshWhileChecking } from "./useRefreshWhileChecking";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  PiTool,
  PiToolChoice,
  PiToolChoices,
  ToolsetSummary,
} from "@t3tools/contracts/composerTools";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { useGT } from "gt-react";
import { CheckIcon, ChevronRightIcon, ClockIcon, WrenchIcon, XIcon } from "lucide-react";
import { memo, useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { composerToolsEnvironment } from "~/state/composerTools";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { useAtomValue } from "@effect/atom-react";
import { serverEnvironment } from "~/state/server";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Spinner } from "../ui/spinner";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { AgentToolSourceIcon } from "./AgentConfigChip";
import {
  buildPiToolTree,
  builtinToolSource,
  filterPiToolTree,
  piToolFolderIds,
  piToolAllows,
  piToolsState,
  piToolsUnder,
  withPiToolsState,
  type PiToolNode,
} from "@t3tools/shared/piToolTree";

/** Chooses which of a thread's tools load up front, wait for tool_search, or are removed. */
export const PiToolsMenu = memo(function PiToolsMenu(props: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  driver: ProviderDriverKind;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const label = gt`Tools: on, deferred, or off`;
  // Asked as soon as the chat or harness is picked, so tool servers are started before the menu opens.
  const prefetch = useEnvironmentQuery(
    composerToolsEnvironment.piTools({
      environmentId: props.environmentId,
      input: { threadId: props.threadId, driver: props.driver },
    }),
  );
  useRefreshWhileChecking(prefetch.data, prefetch.refresh);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) prefetch.refresh();
        setOpen(next);
      }}
    >
      <PopoverTrigger
        render={
          <Button
            size="sm"
            variant="outline"
            aria-label={label}
            title={label}
            data-testid="composer-pi-tools-button"
          />
        }
      >
        <WrenchIcon aria-hidden="true" className="size-3.5" />
        {gt({ context: "button, opens the thread's tool choices" })`Tools`}
      </PopoverTrigger>
      <PopoverPopup
        {...composerFloatingLayerProps}
        side="top"
        align="start"
        width="lg"
        padding="none"
      >
        {open ? (
          <PiToolsPanel
            environmentId={props.environmentId}
            threadId={props.threadId}
            driver={props.driver}
          />
        ) : null}
      </PopoverPopup>
    </Popover>
  );
});

function PiToolsPanel(props: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  driver: ProviderDriverKind;
}) {
  const gt = useGT();
  const input = { threadId: props.threadId, driver: props.driver };
  const query = useEnvironmentQuery(
    composerToolsEnvironment.piTools({ environmentId: props.environmentId, input }),
  );
  const save = useAtomCommand(composerToolsEnvironment.setPiToolChoices, {
    label: gt`Save tool choices`,
  });
  const [edited, setEdited] = useState<PiToolChoices | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  useRefreshWhileChecking(query.data, query.refresh);
  const tools = query.data?.tools ?? [];
  const choices = edited ?? query.data?.choices ?? {};

  const change = (next: PiToolChoices) => {
    setEdited(next);
    // Refetch once saved: the cached answer would show the old choices the next time this opens.
    void save({
      environmentId: props.environmentId,
      input: { ...input, choices: next },
    }).then(() => query.refresh());
  };
  const reload = () => {
    setEdited(null);
    query.refresh();
  };

  if (!query.data && query.isPending) {
    return <p className="px-3 py-3 text-secondary-label text-xs">{gt`Loading tools…`}</p>;
  }
  if (query.data !== null && query.data !== undefined && tools.length === 0) {
    return <p className="px-3 py-3 text-secondary-label text-xs">{gt`No tools to choose from.`}</p>;
  }
  const locked = query.data?.started === true && !acknowledged;
  return (
    <div className="relative flex max-h-96 flex-col">
      {locked ? (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-background/80 px-6 text-center backdrop-blur-xs">
          <p className="text-xs">
            {gt`This thread has already started. Changing its tools can make the next message reprocess the whole conversation, at full price, for models that cannot take the change mid-conversation.`}
          </p>
          <Button size="xs" variant="outline" onClick={() => setAcknowledged(true)}>
            {gt`Change tools anyway`}
          </Button>
        </div>
      ) : null}
      <ToolChoicesTree
        checking={query.data?.checking}
        className={cn(locked && "pointer-events-none opacity-40")}
        locked={locked}
        tools={tools}
        driver={props.driver}
        choices={choices}
        onChange={change}
        header={
          <>
            <ToolsetMenu
              environmentId={props.environmentId}
              threadId={props.threadId}
              driver={props.driver}
              toolsets={query.data?.toolsets ?? []}
              onApplied={reload}
            />
            <span className="flex-1 text-secondary-label">{gt`Applies from the next message`}</span>
          </>
        }
      />
    </div>
  );
}

/**
 * Tools for the agent a `%` model chip delegates to. The picks ride in the chip, so nothing
 * is saved here; the thread only supplies which tools that harness has.
 */
export function AgentConfigToolsButton(props: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  driver: ProviderDriverKind;
  toolset: string | null;
  choices: PiToolChoices;
  onChange: (next: PiToolChoices) => void;
  onToolsetChange: (toolset: string | null) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const changed = Object.keys(props.choices).length;
  const label =
    props.toolset === null
      ? changed === 0
        ? gt({ context: "button, opens the delegated agent's tool choices" })`Tools`
        : gt`Tools (${{ count: changed }})`
      : changed === 0
        ? gt`Tools: ${{ toolset: props.toolset }}`
        : gt`Tools: ${{ toolset: props.toolset }} (${{ count: changed }})`;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={<Button size="sm" variant="outline" data-testid="agent-config-tools-button" />}
      >
        <WrenchIcon aria-hidden="true" className="size-3.5" />
        {label}
      </PopoverTrigger>
      <PopoverPopup
        {...composerFloatingLayerProps}
        side="top"
        align="start"
        width="lg"
        padding="none"
      >
        {open ? <AgentConfigToolsPanel {...props} /> : null}
      </PopoverPopup>
    </Popover>
  );
}

function AgentConfigToolsPanel(props: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  driver: ProviderDriverKind;
  toolset: string | null;
  choices: PiToolChoices;
  onChange: (next: PiToolChoices) => void;
  onToolsetChange: (toolset: string | null) => void;
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    composerToolsEnvironment.piTools({
      environmentId: props.environmentId,
      input: { threadId: props.threadId, driver: props.driver },
    }),
  );
  useRefreshWhileChecking(query.data, query.refresh);
  const tools = query.data?.tools ?? [];
  if (!query.data && query.isPending) {
    return <p className="px-3 py-3 text-secondary-label text-xs">{gt`Loading tools…`}</p>;
  }
  if (query.data !== null && query.data !== undefined && tools.length === 0) {
    return <p className="px-3 py-3 text-secondary-label text-xs">{gt`No tools to choose from.`}</p>;
  }
  return (
    <div className="flex max-h-96 flex-col">
      <ToolChoicesTree
        checking={query.data?.checking}
        tools={tools}
        driver={props.driver}
        choices={props.choices}
        onChange={props.onChange}
        header={
          <>
            <Menu>
              <MenuTrigger render={<Button size="xs" variant="outline" />}>
                {props.toolset ?? gt`Toolset`}
              </MenuTrigger>
              <MenuPopup {...composerFloatingLayerProps} align="start">
                <MenuItem onClick={() => props.onToolsetChange(null)}>
                  {gt({ context: "menu item, pick tools one by one" })`No toolset`}
                </MenuItem>
                <MenuSeparator />
                {(query.data?.toolsets ?? []).map((toolset) => (
                  <MenuItem key={toolset.name} onClick={() => props.onToolsetChange(toolset.name)}>
                    {toolset.name}
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
            <span className="flex-1 text-secondary-label">
              {props.toolset === null
                ? gt`For the agent this chip starts`
                : gt`Picks below adjust the toolset`}
            </span>
            {Object.keys(props.choices).length > 0 ? (
              <Button size="xs" variant="ghost" onClick={() => props.onChange({})}>
                {gt({ context: "verb, clears the tool choices" })`Reset`}
              </Button>
            ) : null}
          </>
        }
      />
    </div>
  );
}

function ToolChoicesTree(props: {
  tools: ReadonlyArray<PiTool>;
  driver: ProviderDriverKind;
  choices: PiToolChoices;
  onChange: (next: PiToolChoices) => void;
  header: ReactNode;
  checking?: ReadonlyArray<string> | undefined;
  className?: string;
  locked?: boolean;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set(["T3"]));
  const [search, setSearch] = useState("");
  const { choices } = props;
  const tree = filterPiToolTree(
    buildPiToolTree(props.tools, builtinToolSource(props.driver)),
    search,
  );
  // Every folder holding a match opens while searching.
  const visibleTools = tree.flatMap(piToolsUnder);
  const shownExpanded = search.trim() === "" ? expanded : new Set(piToolFolderIds(tree));
  const toggleFolder = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  return (
    <div
      className={cn("flex min-h-0 flex-1 flex-col", props.className)}
      aria-hidden={props.locked}
      inert={props.locked}
    >
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2 text-xs">
        {props.header}
        <ToolStateToggle
          labeled
          label={search.trim() === "" ? gt`All tools` : gt`All matching tools`}
          state={piToolsState(visibleTools, choices)}
          allows={() => true}
          onChange={(state) => props.onChange(withPiToolsState(choices, visibleTools, state))}
        />
      </div>
      <div className="border-b px-3 py-1.5">
        <Input
          size="sm"
          type="search"
          className="h-6"
          placeholder={gt`Search tools`}
          aria-label={gt`Search tools`}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>
      {props.checking?.length ? (
        <div role="status" className="flex items-center gap-2 border-b px-3 py-2 text-xs">
          <Spinner className="size-3.5 shrink-0" />
          <p className="min-w-0 text-secondary-label">
            {gt`Starting tool servers: ${{ servers: props.checking.join(", ") }}. The first load can take a few seconds. Later loads are instant.`}
          </p>
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden py-1">
        {tree.length === 0 ? (
          <p className="px-3 py-2 text-secondary-label text-xs">{gt`No matching tools.`}</p>
        ) : null}
        {tree.map((node) => (
          <PiToolRow
            key={node.id}
            node={node}
            depth={0}
            choices={choices}
            expanded={shownExpanded}
            onToggleFolder={toggleFolder}
            onChange={props.onChange}
          />
        ))}
      </div>
    </div>
  );
}

/** Rows show icons; the header's labeled toggle doubles as their legend. */
function ToolStateToggle(props: {
  label: string;
  state: PiToolChoice | "mixed";
  allows: (state: PiToolChoice) => boolean;
  onChange: (state: PiToolChoice) => void;
  labeled?: boolean;
}) {
  const gt = useGT();
  const options = [
    { value: "direct" as const, text: gt`On`, Icon: CheckIcon },
    { value: "deferred" as const, text: gt`Deferred`, Icon: ClockIcon },
    { value: "off" as const, text: gt`Off`, Icon: XIcon },
  ];
  return (
    <ToggleGroup
      aria-label={props.label}
      size={props.labeled ? "xs" : "icon-xs"}
      className="shrink-0"
      value={props.state === "mixed" ? [] : [props.state]}
      onValueChange={(next) => {
        const value = next[0];
        if (value === "direct" || value === "deferred" || value === "off") props.onChange(value);
      }}
    >
      {options.map(({ value, text, Icon }) => (
        <Toggle
          key={value}
          value={value}
          disabled={!props.allows(value)}
          aria-label={text}
          title={text}
        >
          {props.labeled ? text : <Icon aria-hidden="true" />}
        </Toggle>
      ))}
    </ToggleGroup>
  );
}

function ToolsetMenu(props: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  driver: ProviderDriverKind;
  toolsets: ReadonlyArray<ToolsetSummary>;
  onApplied: () => void;
}) {
  const gt = useGT();
  const input = { threadId: props.threadId, driver: props.driver };
  const apply = useAtomCommand(composerToolsEnvironment.applyToolset, {
    label: gt`Apply toolset`,
  });
  const saveSet = useAtomCommand(composerToolsEnvironment.saveToolset, {
    label: gt`Save toolset`,
  });
  const remove = useAtomCommand(composerToolsEnvironment.deleteToolset, {
    label: gt`Delete toolset`,
  });
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(props.environmentId));
  const saveSettings = useAtomCommand(serverEnvironment.updateSettings, "default toolsets");
  const setDefault = (key: "defaultToolset" | "quickQuestionToolset", value: string | null) =>
    void saveSettings({ environmentId: props.environmentId, input: { patch: { [key]: value } } });
  const setHarnessDefault = (value: string | null) => {
    const others = Object.fromEntries(
      Object.entries(settings?.harnessToolsets ?? {}).filter(([driver]) => driver !== props.driver),
    );
    void saveSettings({
      environmentId: props.environmentId,
      input: {
        patch: {
          harnessToolsets: value === null ? others : { ...others, [props.driver]: value },
        },
      },
    });
  };
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [asDefault, setAsDefault] = useState(false);
  const [asQuickQuestionDefault, setAsQuickQuestionDefault] = useState(false);
  const [asHarnessDefault, setAsHarnessDefault] = useState(false);
  const submit = () => {
    const trimmed = name.trim();
    if (trimmed === "") return;
    setNaming(false);
    setName("");
    void saveSet({ environmentId: props.environmentId, input: { ...input, name: trimmed } }).then(
      () => {
        if (asDefault) setDefault("defaultToolset", trimmed);
        if (asQuickQuestionDefault) setDefault("quickQuestionToolset", trimmed);
        if (asHarnessDefault) setHarnessDefault(trimmed);
        setAsHarnessDefault(false);
        setAsDefault(false);
        setAsQuickQuestionDefault(false);
        props.onApplied();
      },
    );
  };
  const defaultSubmenu = (
    label: string,
    current: string | null | undefined,
    onChange: (value: string | null) => void,
  ) => (
    <MenuSub>
      <MenuSubTrigger>{label}</MenuSubTrigger>
      <MenuSubPopup>
        <MenuRadioGroup
          value={current ?? ""}
          onValueChange={(value: string) => onChange(value === "" ? null : value)}
        >
          <MenuRadioItem value="">{gt({ context: "no default toolset" })`None`}</MenuRadioItem>
          {props.toolsets.map((toolset) => (
            <MenuRadioItem key={toolset.name} value={toolset.name}>
              {toolset.name}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuSubPopup>
    </MenuSub>
  );
  if (naming) {
    return (
      <form
        className="flex basis-full flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Input
          size="sm"
          autoFocus
          className="h-6 basis-full"
          placeholder={gt`Toolset name`}
          value={name}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") setNaming(false);
          }}
        />
        <label className="flex items-center gap-1 whitespace-nowrap text-2xs text-muted-foreground">
          <input
            type="checkbox"
            checked={asDefault}
            onChange={(event) => setAsDefault(event.target.checked)}
          />
          {gt`Default`}
        </label>
        <label className="flex items-center gap-1 whitespace-nowrap text-2xs text-muted-foreground">
          <input
            type="checkbox"
            checked={asQuickQuestionDefault}
            onChange={(event) => setAsQuickQuestionDefault(event.target.checked)}
          />
          {gt`QQ default`}
        </label>
        <label className="flex items-center gap-1 whitespace-nowrap text-2xs text-muted-foreground">
          <input
            type="checkbox"
            checked={asHarnessDefault}
            onChange={(event) => setAsHarnessDefault(event.target.checked)}
          />
          {gt`This harness`}
        </label>
        <Button size="xs" type="submit" className="ms-auto" disabled={name.trim() === ""}>
          {gt`Save`}
        </Button>
      </form>
    );
  }
  return (
    <Menu>
      <MenuTrigger render={<Button size="xs" variant="outline" />}>{gt`Toolsets`}</MenuTrigger>
      <MenuPopup {...composerFloatingLayerProps} align="start">
        {props.toolsets.map((toolset) => (
          <MenuItem
            key={toolset.name}
            onClick={() =>
              void apply({
                environmentId: props.environmentId,
                input: { ...input, name: toolset.name },
              }).then(props.onApplied)
            }
          >
            <span className="flex-1">{toolset.name}</span>
            {toolset.builtIn ? (
              <Badge size="sm" variant="outline">
                {gt`built in`}
              </Badge>
            ) : (
              <button
                type="button"
                className="text-secondary-label text-2xs hover:text-foreground"
                onClick={(event) => {
                  event.stopPropagation();
                  void remove({
                    environmentId: props.environmentId,
                    input: { name: toolset.name },
                  }).then(props.onApplied);
                }}
              >
                {gt`Delete`}
              </button>
            )}
          </MenuItem>
        ))}
        <MenuSeparator />
        <MenuItem onClick={() => setNaming(true)}>{gt`Save current as toolset…`}</MenuItem>
        <MenuSeparator />
        {defaultSubmenu(gt`Default for new threads`, settings?.defaultToolset, (value) =>
          setDefault("defaultToolset", value),
        )}
        {defaultSubmenu(
          gt`Default for this harness`,
          settings?.harnessToolsets?.[props.driver],
          setHarnessDefault,
        )}
        {defaultSubmenu(gt`Default for Quick Questions`, settings?.quickQuestionToolset, (value) =>
          setDefault("quickQuestionToolset", value),
        )}
      </MenuPopup>
    </Menu>
  );
}

function PiToolRow(props: {
  node: PiToolNode;
  depth: number;
  choices: PiToolChoices;
  expanded: ReadonlySet<string>;
  onToggleFolder: (id: string) => void;
  onChange: (next: PiToolChoices) => void;
}) {
  const gt = useGT();
  const { node } = props;
  const tools = piToolsUnder(node);
  const isOpen = props.expanded.has(node.id);
  const indent = { paddingInlineStart: `${0.75 + props.depth * 1}rem` };
  const toggle = (
    <ToolStateToggle
      label={node.tool === null ? gt`All in ${{ name: node.label }}` : node.label}
      state={piToolsState(tools, props.choices)}
      allows={(state) => tools.some((tool) => piToolAllows(tool, state))}
      onChange={(state) => props.onChange(withPiToolsState(props.choices, tools, state))}
    />
  );
  if (node.tool !== null) {
    return (
      <div
        className="flex min-h-7 items-center gap-2 pe-3 text-xs hover:bg-accent/50"
        style={indent}
      >
        <span className="min-w-0 max-w-1/2 truncate font-medium">{node.label}</span>
        <span className="min-w-0 flex-1 truncate text-secondary-label">
          {node.tool.description}
        </span>
        {toggle}
      </div>
    );
  }
  return (
    <>
      <div
        className="flex min-h-7 items-center gap-2 pe-3 text-xs hover:bg-accent/50"
        style={indent}
      >
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left font-medium"
          aria-expanded={isOpen}
          onClick={() => props.onToggleFolder(node.id)}
        >
          <ChevronRightIcon
            aria-hidden="true"
            className={cn(
              "size-3.5 shrink-0 text-secondary-label transition-transform motion-reduce:transition-none",
              isOpen && "rotate-90",
            )}
          />
          {props.depth === 0 ? (
            <AgentToolSourceIcon source={node.label} className="size-3.5 shrink-0" />
          ) : null}
          <span className="truncate">{node.label}</span>
          <Badge className="ms-auto" size="sm" variant="secondary">
            {tools.length}
          </Badge>
        </button>
        {toggle}
      </div>
      {isOpen
        ? node.children.map((child) => (
            <PiToolRow key={child.id} {...props} node={child} depth={props.depth + 1} />
          ))
        : null}
    </>
  );
}
