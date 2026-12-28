import type { ComposerTrigger as SharedComposerTrigger } from "@t3tools/shared/composerTrigger";
import { projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import { msg, useGT, useMessages } from "gt-react";
import {
  legacyThreadPullRequestKey,
  threadPullRequestKeyOf,
} from "@t3tools/client-runtime/thread-pull-requests";
import {
  matchComposerEnvironmentItems,
  matchComposerProjectItems,
  matchComposerThreadItems,
} from "@t3tools/client-runtime/composerThreadItems";
import {
  composerSearchQuery,
  settleComposerSearch,
} from "@t3tools/client-runtime/composer-editor/trigger-continuation";
import { useAtomValue } from "@effect/atom-react";
import { useEffect, useState } from "react";
import {
  getCachedEmojiShortcodeEntries,
  loadEmojiShortcodeEntries,
  rankEmojiShortcodes,
  type EmojiShortcodeEntry,
} from "./composerEmojiMenu";
import type { ComposerToolGroup, PiToolsSnapshot } from "@t3tools/contracts/composerTools";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { PullRequestListInput } from "@t3tools/contracts/pullRequest";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import {
  composerPullRequestsFromLinks,
  filterComposerPullRequestMatches,
  withLinkedComposerPullRequestsFirst,
} from "@t3tools/shared/composerPullRequestMatches";
import { formatProviderSkillDisplayName } from "@t3tools/shared/inlineSkills";
import { matchesPullRequestQuery } from "@t3tools/shared/pullRequestComposerTrigger";

import type { ComposerTrigger } from "../../composer-logic";
import type { DraftId } from "../../composerDraftStore";
import { basenameOfPath } from "../../pierre-icons";
import {
  dedupeSlashMenuItems,
  getProviderSkillsForSlashMenu,
  getProviderSlashCommandsForSlashMenu,
} from "@t3tools/client-runtime/providerSkills";
import { searchProviderSkills } from "../../providerSkillSearch";
import { useProjects, useVisibleThreadShells } from "~/state/entities";
import { useEnvironmentIdentities, useEnvironmentMachines } from "~/state/environments";
import { offersLinkedEnvironmentsAtom } from "~/state/peerLinks";
import {
  pullRequestEnvironment,
  usePullRequestList,
  type EnvironmentQueryTarget,
} from "~/state/pullRequests";
import { composerToolsEnvironment } from "~/state/composerTools";
import { useEnvironmentQuery } from "~/state/query";
import { filesystemEnvironment, useFilesystemReadAccess } from "~/state/filesystem";
import { useComposerPathSearch, useDebouncedValue, useThreadSearch } from "~/state/queries";
import { rankPullRequestMatches } from "../pullRequest/pullRequestList.logic";
import type { ComposerCommandItem, AgentToolState } from "./ComposerCommandMenu";
import {
  buildPrefixTree,
  piToolState,
  piToolsUnder,
  TOOL_PICKER_DRIVERS,
  type PiToolNode,
} from "@t3tools/shared/piToolTree";
import {
  buildAgentToolSections,
  matchesAgentModelRow,
} from "@t3tools/client-runtime/agent-tool-menu";
import { isFilesystemPathQuery } from "./composerFilesystemPath";
import { matchComposerModelItems } from "./composerModelMentions";
import type { ModelEsque } from "./providerIconUtils";
import type { ProviderInstanceEntry } from "../../providerInstances";
import {
  searchSlashCommandItems,
  slashCommandItemsForPromptPosition,
} from "./composerSlashCommandSearch";
import { threadOpens } from "~/state/threadOpens";

const COMPOSER_PULL_REQUEST_LIST_LIMIT = 99;
const COMPOSER_PULL_REQUEST_RESULT_LIMIT = 12;
// React Compiler will not cache `items` around inline gt`` calls, which re-rendered every row per keypress.
const MODEL_COMMAND_DESCRIPTION = msg("Switch response model for this thread");
const SECRET_COMMAND_DESCRIPTION = msg("Add a key or password, kept out of chat");
const SIDE_COMMAND_DESCRIPTION = msg("Ask a side question in a new side chat");
const BTW_COMMAND_DESCRIPTION = msg("Same as /side");
const FORK_COMMAND_DESCRIPTION = msg("Fork from the last response");
const CLEAR_COMMAND_DESCRIPTION = msg("Start a fresh session; earlier messages stay visible");
const WRAPPED_COMMAND_DESCRIPTION = msg("Open your T3 Code Wrapped 2026");
const EMPTY_PULL_REQUEST_LIST_TARGETS: ReadonlyArray<EnvironmentQueryTarget<PullRequestListInput>> =
  [];

const AGENT_TOOL_STATUS_LABEL = {
  checking: "(checking…)",
  down: "(unreachable)",
  "needs-auth": "(needs auth)",
} as const;

const EMPTY_SECTION_OVERRIDES: ReadonlyMap<string, boolean> = new Map();

/**
 * The `%` menu's model row, then one header per tool source with its tools under it when open.
 * Headers are items too, so arrow keys reach them and Enter opens or closes them.
 */
function agentConfigMenuItems(
  groups: ReadonlyArray<ComposerToolGroup>,
  query: string,
  overrides: ReadonlyMap<string, boolean>,
  hasModelMatches: boolean,
  toolStates: AgentToolStates | null,
  gt: ReturnType<typeof useGT>,
): ComposerCommandItem[] {
  const items: ComposerCommandItem[] =
    matchesAgentModelRow(query) || hasModelMatches
      ? [
          {
            id: "agent-model",
            type: "agent-model",
            label: gt`Model`,
            description: gt`Choose a model and its options`,
          },
        ]
      : [];
  const filtering = query.trim() !== "";
  for (const section of buildAgentToolSections(groups, query, overrides)) {
    const { group } = section;
    const stateOf = (name: string) => toolStates?.stateOf(group, name) ?? null;
    const sectionTools = filtering ? section.tools : group.tools;
    items.push({
      id: section.id,
      type: "agent-section",
      source: group.source,
      kind: group.kind,
      status: group.status,
      toolCount: group.tools.length,
      expanded: section.expanded,
      depth: 0,
      toolState: combineToolStates(sectionTools.map((tool) => stateOf(tool.name))),
      label: group.source,
      description: "",
    });
    if (!section.expanded) continue;
    if (group.status === "checking") {
      items.push({
        id: `agent-tool:${JSON.stringify([group.source, null])}`,
        type: "agent-tool",
        source: group.source,
        tool: null,
        status: group.status,
        deferred: false,
        depth: 1,
        toolState: null,
        label: `${group.source} > ${AGENT_TOOL_STATUS_LABEL.checking}`,
        description: "",
      });
    }
    const toolItem = (tool: (typeof group.tools)[number], depth: number, label: string) => {
      const toolState = stateOf(tool.name);
      return {
        id: `agent-tool:${JSON.stringify([group.source, tool.name])}`,
        type: "agent-tool" as const,
        source: group.source,
        tool: tool.name,
        status: group.status,
        deferred: tool.deferred === true,
        depth,
        toolState,
        label,
        description: tool.description ?? "",
      };
    };
    // Matches stay flat and ranked while filtering; otherwise tools fold like the tools button.
    if (filtering) {
      for (const tool of section.tools) {
        items.push(toolItem(tool, 1, `${group.source} > ${tool.name}`));
      }
      continue;
    }
    const byName = new Map(group.tools.map((tool) => [tool.name, tool]));
    const tree = buildPrefixTree(
      section.id,
      group.tools.map((tool) => ({
        tool: { name: tool.name, description: tool.description, loaded: true, deferrable: true },
        name: tool.name,
      })),
    );
    const walk = (nodes: ReadonlyArray<PiToolNode>, depth: number) => {
      for (const node of nodes) {
        if (node.tool !== null) {
          const tool = byName.get(node.tool.name);
          if (tool !== undefined) items.push(toolItem(tool, depth, node.label));
          continue;
        }
        const under = piToolsUnder(node);
        const folderId = `agent-folder:${JSON.stringify(node.id)}`;
        const expanded = overrides.get(folderId) ?? false;
        items.push({
          id: folderId,
          type: "agent-section",
          source: group.source,
          kind: group.kind,
          status: "ready",
          toolCount: under.length,
          expanded,
          depth,
          toolState: combineToolStates(under.map((tool) => stateOf(tool.name))),
          label: node.label,
          description: "",
        });
        if (expanded) walk(node.children, depth + 1);
      }
    };
    walk(tree, 1);
  }
  return items;
}

type AgentToolStates = {
  readonly stateOf: (group: ComposerToolGroup, tool: string) => AgentToolState | null;
};

function combineToolStates(states: ReadonlyArray<AgentToolState | null>): AgentToolState | null {
  const known = new Set(states.filter((state): state is AgentToolState => state !== null));
  if (known.size === 0) return null;
  const [only] = known;
  return known.size === 1 && only !== undefined ? only : "mixed";
}

/** The picker names tools the way the harness calls them; the `%` menu groups them by source. */
function pickerToolName(group: ComposerToolGroup, tool: string): string {
  if (group.kind === "t3") return `mcp__t3-code__${tool}`;
  if (group.kind === "mcp") return `mcp__${group.source}__${tool}`;
  return tool;
}

function agentToolStates(snapshot: PiToolsSnapshot | null | undefined): AgentToolStates | null {
  if (snapshot === null || snapshot === undefined) return null;
  const tools = new Map(snapshot.tools.map((tool) => [tool.name, tool]));
  return {
    stateOf: (group, name) => {
      const tool = tools.get(pickerToolName(group, name));
      return tool === undefined ? null : piToolState(tool, snapshot.choices);
    },
  };
}

/** Builds the @, /, $ and # suggestion lists, running the searches each trigger needs. */
export function useComposerMenuItems({
  composerTrigger,
  environmentId,
  linkedEnvironments,
  gitCwd,
  activeThreadId,
  pullRequestProjectId,
  pullRequestRepository,
  threadPullRequests,
  sideChatAvailable,
  sideChatDisabledReason,
  freshSessionAvailable,
  forkAvailable,
  secretAvailable,
  compactSlashCommandAvailable,
  slashCommandAtPromptStart,
  selectedProvider,
  selectedProviderSkills,
  selectedProviderSlashCommands,
  showSkillsInSlashMenu,
  workspaceSkillsScanning,
  questionAttachmentTarget,
  modelMentions,
}: {
  readonly composerTrigger: ComposerTrigger | null;
  readonly environmentId: EnvironmentId;
  readonly linkedEnvironments: ReadonlyMap<EnvironmentId, string>;
  readonly gitCwd: string | null;
  readonly activeThreadId: ThreadId | null;
  readonly pullRequestProjectId: ProjectId | null;
  readonly pullRequestRepository: string | null;
  readonly threadPullRequests: ReadonlyArray<ThreadPullRequestLink> | undefined;
  readonly sideChatAvailable: boolean;
  readonly sideChatDisabledReason: string | null;
  readonly freshSessionAvailable: boolean;
  readonly forkAvailable: boolean;
  readonly secretAvailable: boolean;
  readonly compactSlashCommandAvailable: boolean;
  readonly slashCommandAtPromptStart: boolean;
  readonly selectedProvider: ProviderDriverKind;
  readonly selectedProviderSkills: ServerProvider["skills"];
  readonly selectedProviderSlashCommands: ServerProvider["slashCommands"];
  readonly showSkillsInSlashMenu: boolean;
  readonly workspaceSkillsScanning: boolean;
  readonly questionAttachmentTarget: DraftId | null;
  readonly modelMentions: {
    readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
    readonly modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  };
}) {
  const gt = useGT();
  const messages = useMessages();
  // Thread mentions rank by recency as of when the composer mounted.
  const [now] = useState(() => Date.now());
  const composerTriggerKind = composerTrigger?.kind ?? null;
  const [emojiEntries, setEmojiEntries] = useState<ReadonlyArray<EmojiShortcodeEntry> | null>(() =>
    getCachedEmojiShortcodeEntries(),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lazily loads the emoji shortcode dataset on first open of the `:` picker
  useEffect(() => {
    if (composerTriggerKind !== "emoji" || emojiEntries !== null) return;
    let cancelled = false;
    void loadEmojiShortcodeEntries().then((loaded) => {
      if (!cancelled) setEmojiEntries(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [composerTriggerKind, emojiEntries]);
  // Open or closed choices for tool sections, kept for the `%` query that made them.
  const [agentSectionState, setAgentSectionState] = useState<{
    readonly rangeStart: number;
    readonly expanded: ReadonlyMap<string, boolean>;
  } | null>(null);
  const agentSectionOverrides =
    composerTrigger?.kind === "agent-config" &&
    agentSectionState?.rangeStart === composerTrigger.rangeStart
      ? agentSectionState.expanded
      : EMPTY_SECTION_OVERRIDES;
  const toggleAgentToolSection = (sectionId: string, expanded: boolean) => {
    if (composerTrigger?.kind !== "agent-config") return;
    const { rangeStart } = composerTrigger;
    setAgentSectionState((current) => {
      const base = current?.rangeStart === rangeStart ? current.expanded : EMPTY_SECTION_OVERRIDES;
      return { rangeStart, expanded: new Map(base).set(sectionId, !expanded) };
    });
  };
  // Opened with the `%` menu only, so tools are probed once per open rather than per keystroke.
  const composerToolsQuery = useEnvironmentQuery(
    composerTriggerKind === "agent-config"
      ? composerToolsEnvironment.list({
          environmentId,
          input: { threadId: activeThreadId, driver: selectedProvider, cwd: gitCwd },
        })
      : null,
  );
  // The tools button's choices, shown read-only beside each tool.
  const piToolsQuery = useEnvironmentQuery(
    composerTriggerKind === "agent-config" &&
      activeThreadId !== null &&
      TOOL_PICKER_DRIVERS.has(selectedProvider)
      ? composerToolsEnvironment.piTools({
          environmentId,
          input: { threadId: activeThreadId, driver: selectedProvider },
        })
      : null,
  );
  const pathTriggerQuery =
    composerTrigger?.kind === "path" ? composerSearchQuery(composerTrigger) : "";
  const pullRequestTriggerQuery =
    composerTrigger?.kind === "pull-request" ? composerTrigger.query : "";
  const pullRequestTextQuery =
    composerTriggerKind === "pull-request" &&
    pullRequestTriggerQuery.length > 0 &&
    !/^\d+$/u.test(pullRequestTriggerQuery)
      ? pullRequestTriggerQuery
      : null;
  const debouncedPullRequestTextQuery = useDebouncedValue(pullRequestTextQuery, 180);
  const settledPullRequestTextQuery =
    pullRequestTextQuery === debouncedPullRequestTextQuery ? pullRequestTextQuery : null;
  const isPathTrigger = composerTriggerKind === "path";
  const environmentThreadShells = useVisibleThreadShells(isPathTrigger);
  const projects = useProjects();
  // Mounts older settled threads matching the mention, here and on linked machines, which shells
  // may leave out.
  const { isPending: isThreadSearchPending } = useThreadSearch(
    isPathTrigger ? [environmentId, ...linkedEnvironments.keys()] : [],
    pathTriggerQuery,
    { titlesOnly: true },
  );
  // The user's machines feed `@` machine matches; the catalog summary is cheap and stable.
  const environmentIdentities = useEnvironmentIdentities();
  const environmentMachines = useEnvironmentMachines();
  const offersMachines = useAtomValue(offersLinkedEnvironmentsAtom(environmentId));
  // A query that starts like a disk path (`/`, `~`, `./`, `../`) lists that folder directly.
  const diskPathQuery = isPathTrigger && isFilesystemPathQuery(pathTriggerQuery);
  const workspaceEntries = useComposerPathSearch(
    {
      environmentId,
      cwd: isPathTrigger && !diskPathQuery ? gitCwd : null,
      query: isPathTrigger && !diskPathQuery ? pathTriggerQuery : null,
    },
    messages,
  );
  const debouncedDiskPath = useDebouncedValue(diskPathQuery ? pathTriggerQuery.trim() : null, 40);
  const diskPathAccess = useFilesystemReadAccess(diskPathQuery ? environmentId : null);
  const diskPathListing = useEnvironmentQuery(
    debouncedDiskPath !== null && diskPathAccess.canReadFiles
      ? filesystemEnvironment.browse({
          environmentId,
          input: {
            partialPath: debouncedDiskPath,
            includeFiles: true,
            ...(gitCwd ? { cwd: gitCwd } : {}),
          },
        })
      : null,
  );
  const diskPathItems: ComposerCommandItem[] =
    diskPathQuery && debouncedDiskPath !== null
      ? (diskPathListing.data?.entries ?? []).map((entry) => {
          const kind = entry.kind ?? "directory";
          return {
            id: `disk:${kind}:${entry.fullPath}`,
            type: "path" as const,
            path: entry.fullPath,
            pathKind: kind,
            searchTarget: { environmentId, cwd: gitCwd, query: debouncedDiskPath },
            label: entry.name,
            description: entry.fullPath.slice(0, Math.max(0, entry.fullPath.lastIndexOf("/"))),
          };
        })
      : [];

  const pullRequestListTargets =
    composerTriggerKind !== "pull-request" ||
    pullRequestProjectId === null ||
    (pullRequestTextQuery !== null && settledPullRequestTextQuery === null)
      ? EMPTY_PULL_REQUEST_LIST_TARGETS
      : [
          {
            environmentId,
            input: {
              state: "all" as const,
              projectId: pullRequestProjectId,
              limit: COMPOSER_PULL_REQUEST_LIST_LIMIT,
              ...(settledPullRequestTextQuery === null
                ? {}
                : { query: settledPullRequestTextQuery }),
            },
          },
        ];
  const pullRequestLookup = usePullRequestList(pullRequestListTargets);
  const pullRequestTriggerNumber = (() => {
    if (composerTrigger?.kind !== "pull-request" || composerTrigger.query.length === 0) {
      return null;
    }
    const number = Number(composerTrigger.query);
    return Number.isSafeInteger(number) && number > 0 ? number : null;
  })();
  const debouncedPullRequestNumber = useDebouncedValue(pullRequestTriggerNumber, 180);
  const settledPullRequestNumber =
    pullRequestTriggerNumber === debouncedPullRequestNumber ? pullRequestTriggerNumber : null;
  const recentHasExactPullRequest =
    settledPullRequestNumber !== null &&
    pullRequestLookup.data?.entries.some(
      (entry) =>
        entry.projectId === pullRequestProjectId &&
        entry.repository.trim().toLowerCase() === pullRequestRepository?.trim().toLowerCase() &&
        entry.number === settledPullRequestNumber,
    ) === true;
  const exactPullRequestLookup = useEnvironmentQuery(
    settledPullRequestNumber === null ||
      pullRequestProjectId === null ||
      pullRequestRepository === null ||
      recentHasExactPullRequest
      ? null
      : pullRequestEnvironment.detail({
          environmentId,
          input: {
            projectId: pullRequestProjectId,
            repository: pullRequestRepository,
            number: settledPullRequestNumber,
          },
        }),
  );

  const linkedPullRequests =
    pullRequestProjectId === null
      ? []
      : composerPullRequestsFromLinks(threadPullRequests ?? [], pullRequestProjectId);

  const mentionableEnvironments = environmentIdentities.map((identity) => ({
    ...identity,
    machine: environmentMachines.get(identity.environmentId) ?? ("server" as const),
  }));

  const results = ((): ComposerCommandItem[] => {
    if (!composerTrigger) return [];
    if (composerTrigger.kind === "agent-config") {
      return agentConfigMenuItems(
        composerToolsQuery.data?.groups ?? [],
        composerTrigger.query,
        agentSectionOverrides,
        composerTrigger.query.trim() !== "" &&
          matchComposerModelItems({
            instanceEntries: modelMentions.instanceEntries,
            modelOptionsByInstance: modelMentions.modelOptionsByInstance,
            query: composerTrigger.query,
          }).length > 0,
        agentToolStates(piToolsQuery.data),
        gt,
      );
    }
    if (composerTrigger.kind === "path" && diskPathQuery) return diskPathItems;
    if (composerTrigger.kind === "path") {
      return [
        ...matchComposerThreadItems(
          {
            shells: environmentThreadShells,
            environmentId,
            linkedEnvironments,
            excludeThreadId: activeThreadId,
            query: pathTriggerQuery,
            now,
            threadOpens,
          },
          messages,
        ),
        // An answer to an agent's question carries thread links, not machines.
        ...(questionAttachmentTarget === null && offersMachines
          ? matchComposerEnvironmentItems(
              {
                environments: mentionableEnvironments,
                linkedEnvironments,
                environmentId,
                query: pathTriggerQuery,
              },
              messages,
            )
          : []),
        ...matchComposerModelItems({
          instanceEntries: modelMentions.instanceEntries,
          modelOptionsByInstance: modelMentions.modelOptionsByInstance,
          query: pathTriggerQuery,
        }),
        ...matchComposerProjectItems({
          projects,
          environmentId,
          query: pathTriggerQuery,
        }).map((item) => ({
          ...item,
          pathKind: "directory" as const,
          searchTarget: { environmentId, cwd: gitCwd, query: pathTriggerQuery.trim() },
        })),
        ...workspaceEntries.entries.map((entry) => ({
          id: `path:${entry.kind}:${entry.path}`,
          type: "path" as const,
          path: projectPanelPath(entry.path),
          pathKind: entry.kind,
          searchTarget: workspaceEntries.searchedTarget,
          label: basenameOfPath(entry.path).normalize("NFC"),
          description: entry.path
            .slice(0, Math.max(0, entry.path.lastIndexOf("/")))
            .normalize("NFC"),
        })),
      ];
    }
    if (composerTrigger.kind === "slash-command") {
      const builtInSlashCommandItems = [
        {
          id: "slash:model",
          type: "slash-command",
          command: "model",
          label: "/model",
          description: messages(MODEL_COMMAND_DESCRIPTION),
        },
        {
          id: "slash:wrapped",
          type: "slash-command",
          command: "wrapped",
          label: "/wrapped",
          description: messages(WRAPPED_COMMAND_DESCRIPTION),
        },
        ...(secretAvailable
          ? ([
              {
                id: "slash:secret",
                type: "slash-command",
                command: "secret",
                label: "/secret",
                description: messages(SECRET_COMMAND_DESCRIPTION),
              },
            ] as const)
          : []),
        ...(sideChatAvailable
          ? ([
              {
                id: "slash:side",
                type: "slash-command",
                command: "side",
                label: "/side",
                description: sideChatDisabledReason ?? messages(SIDE_COMMAND_DESCRIPTION),
              },
              {
                id: "slash:btw",
                type: "slash-command",
                command: "btw",
                label: "/btw",
                description: sideChatDisabledReason ?? messages(BTW_COMMAND_DESCRIPTION),
              },
            ] as const)
          : []),
        ...(forkAvailable
          ? ([
              {
                id: "slash:fork",
                type: "slash-command",
                command: "fork",
                label: "/fork",
                description: messages(FORK_COMMAND_DESCRIPTION),
              },
            ] as const)
          : []),
        ...(freshSessionAvailable
          ? ([
              {
                id: "slash:clear",
                type: "slash-command",
                command: "clear",
                label: "/clear",
                description: messages(CLEAR_COMMAND_DESCRIPTION),
              },
            ] as const)
          : []),
      ] satisfies ReadonlyArray<Extract<ComposerCommandItem, { type: "slash-command" }>>;
      const slashMenuSkills = getProviderSkillsForSlashMenu(
        selectedProviderSkills,
        showSkillsInSlashMenu,
      );
      const providerSlashCommandItems = getProviderSlashCommandsForSlashMenu(
        selectedProviderSlashCommands,
        selectedProviderSkills,
        selectedProvider,
        showSkillsInSlashMenu,
      ).map((command) => ({
        id: `provider-slash-command:${selectedProvider}:${command.name}`,
        type: "provider-slash-command" as const,
        provider: selectedProvider,
        command,
        label: `/${command.name}`,
        description: command.description ?? command.input?.hint ?? gt`Run provider command`,
      }));
      const query = composerTrigger.query.trim().toLowerCase();
      const skillItems = slashMenuSkills.map((skill) => ({
        id: `skill:${selectedProvider}:${skill.name}`,
        type: "skill" as const,
        provider: selectedProvider,
        skill,
        label: `/skill:${skill.name}`,
        description:
          skill.shortDescription ??
          skill.description ??
          (skill.scope ? gt`${{ scope: skill.scope }} skill` : ""),
      }));
      // T3's `/clear` replaces the provider's, which would clear a session T3 still treats as live.
      const visibleProviderSlashCommandItems = providerSlashCommandItems.filter(
        (item) =>
          (item.command.name !== "compact" || compactSlashCommandAvailable) &&
          item.command.name !== "fork" &&
          (item.command.name !== "clear" || !freshSessionAvailable),
      );
      const slashCommandItems = slashCommandItemsForPromptPosition(
        [...builtInSlashCommandItems, ...visibleProviderSlashCommandItems, ...skillItems],
        slashCommandAtPromptStart,
      );
      return dedupeSlashMenuItems(searchSlashCommandItems(slashCommandItems, query));
    }
    if (composerTrigger.kind === "skill") {
      return searchProviderSkills(selectedProviderSkills, composerTrigger.query).map((skill) => ({
        id: `skill:${selectedProvider}:${skill.name}`,
        type: "skill" as const,
        provider: selectedProvider,
        skill,
        label: formatProviderSkillDisplayName(skill),
        description:
          skill.shortDescription ??
          skill.description ??
          (skill.scope ? gt`${{ scope: skill.scope }} skill` : gt`Run provider skill`),
      }));
    }
    if (
      composerTrigger.kind === "pull-request" &&
      pullRequestProjectId !== null &&
      pullRequestRepository !== null
    ) {
      const exactPullRequest =
        exactPullRequestLookup.data?.number === pullRequestTriggerNumber
          ? [
              {
                ...exactPullRequestLookup.data,
                // Only the host: the URL's full repository path would not match the project's selector.
                host: legacyThreadPullRequestKey(exactPullRequestLookup.data).host,
              },
            ]
          : [];
      const matches = /^\d*$/u.test(composerTrigger.query)
        ? filterComposerPullRequestMatches({
            keyOf: threadPullRequestKeyOf,
            entries: [...exactPullRequest, ...(pullRequestLookup.data?.entries ?? [])],
            linked: linkedPullRequests,
            projectId: pullRequestProjectId,
            repository: pullRequestRepository,
            query: composerTrigger.query,
            limit: COMPOSER_PULL_REQUEST_RESULT_LIMIT,
          })
        : withLinkedComposerPullRequestsFirst({
            keyOf: threadPullRequestKeyOf,
            matches: rankPullRequestMatches(
              (pullRequestLookup.data?.entries ?? []).filter((entry) => {
                if (
                  entry.projectId !== pullRequestProjectId ||
                  entry.repository.trim().toLowerCase() !==
                    pullRequestRepository.trim().toLowerCase()
                ) {
                  return false;
                }
                const provider = pullRequestLookup.data?.providers.find(
                  (candidate) => candidate.host === entry.host,
                );
                return (
                  provider?.searchesOnHost === true ||
                  matchesPullRequestQuery(entry, composerTrigger.query)
                );
              }),
              composerTrigger.query,
            ),
            linked: linkedPullRequests,
            query: composerTrigger.query,
            limit: COMPOSER_PULL_REQUEST_RESULT_LIMIT,
          });
      return matches.map((pullRequest) => ({
        id: `pull-request:${pullRequest.projectId}:${threadPullRequestKeyOf(pullRequest)}`,
        type: "pull-request",
        pullRequest: {
          number: pullRequest.number,
          title: pullRequest.title,
          url: pullRequest.url,
          headBranch: pullRequest.headBranch,
          baseBranch: pullRequest.baseBranch,
          state: pullRequest.state,
          isDraft: pullRequest.isDraft,
        },
        label: `#${pullRequest.number}`,
        description:
          pullRequest.repository.trim().toLowerCase() === pullRequestRepository.trim().toLowerCase()
            ? pullRequest.title
            : `${pullRequest.repository} · ${pullRequest.title}`,
      }));
    }
    if (composerTrigger.kind === "emoji") {
      if (emojiEntries === null) return [];
      return rankEmojiShortcodes(emojiEntries, composerTrigger.query).map((entry) => ({
        id: `emoji:${entry.name}`,
        type: "emoji" as const,
        emoji: entry.emoji,
        shortcode: entry.name,
        label: `:${entry.name}:`,
        description: "",
      }));
    }
    return [];
  })();
  const { items, trigger: settledTrigger } = settleComposerSearch({
    // Emoji triggers carry no search query, so settling hands them back unchanged.
    trigger: composerTrigger as SharedComposerTrigger | null,
    results,
    isPending: workspaceEntries.isPending || isThreadSearchPending,
  });
  const isLoading =
    (composerTriggerKind === "emoji" && emojiEntries === null) ||
    (composerTriggerKind === "path" && !diskPathQuery && workspaceEntries.isPending) ||
    (diskPathQuery &&
      (debouncedDiskPath !== pathTriggerQuery.trim() ||
        diskPathAccess.isPending ||
        diskPathListing.isPending)) ||
    ((composerTriggerKind === "skill" || composerTriggerKind === "slash-command") &&
      workspaceSkillsScanning) ||
    (composerTriggerKind === "pull-request" &&
      pullRequestProjectId !== null &&
      pullRequestRepository !== null &&
      (pullRequestLookup.isPending ||
        pullRequestTextQuery !== debouncedPullRequestTextQuery ||
        pullRequestTriggerNumber !== debouncedPullRequestNumber ||
        exactPullRequestLookup.isPending));
  const emptyState = (() => {
    if (composerTriggerKind === "emoji") {
      return gt`No matching emoji.`;
    }
    if (composerTriggerKind === "skill") {
      return gt`No skills found. Try / to browse provider commands.`;
    }
    if (composerTriggerKind === "pull-request") {
      if (pullRequestProjectId === null || pullRequestRepository === null) {
        return gt`Pull requests are not available for this project.`;
      }
      if (
        pullRequestLookup.error !== null ||
        pullRequestLookup.data?.errors.some((error) => error.projectId === pullRequestProjectId)
      ) {
        return gt`Pull requests could not be read for this project.`;
      }
      return composerTrigger?.query
        ? gt`No pull request matches ${{ query: composerTrigger.query }}.`
        : gt`No pull requests found in this repository.`;
    }
    return composerTriggerKind === "path"
      ? gt`No matching files or folders.`
      : gt`No matching command.`;
  })();

  return { items, settledTrigger, isLoading, emptyState, toggleAgentToolSection };
}
