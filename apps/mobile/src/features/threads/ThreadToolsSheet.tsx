import type { MenuAction } from "@react-native-menu/menu";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { PiTool, PiToolChoice, PiToolChoices } from "@t3tools/contracts/composerTools";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import {
  buildPiToolTree,
  builtinToolSource,
  piToolAllows,
  piToolsState,
  piToolsUnder,
  withPiToolsState,
  type PiToolNode,
} from "@t3tools/shared/piToolTree";
import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { ControlPill } from "../../components/ui/ControlPill";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { composerToolsEnvironment } from "../../state/composerTools";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAtomValue } from "@effect/atom-react";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";

const STATE_ICON = { direct: "checkmark", deferred: "clock", off: "xmark" } as const;

/** Chooses which of a thread's tools load up front, wait for tool_search, or are removed. */
export function ThreadToolsSheet({
  route,
}: StaticScreenProps<{
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly driver: ProviderDriverKind;
}>) {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { environmentId, threadId, driver } = route.params;
  const input = { threadId, driver };
  const query = useEnvironmentQuery(composerToolsEnvironment.piTools({ environmentId, input }));
  const save = useAtomCommand(composerToolsEnvironment.setPiToolChoices);
  const apply = useAtomCommand(composerToolsEnvironment.applyToolset);
  const saveSet = useAtomCommand(composerToolsEnvironment.saveToolset);
  const removeSet = useAtomCommand(composerToolsEnvironment.deleteToolset);
  const settings = useAtomValue(environmentServerConfigsAtom).get(environmentId)?.settings;
  const saveSettings = useAtomCommand(serverEnvironment.updateSettings, "default toolsets");
  const setDefault = (key: "defaultToolset" | "quickQuestionToolset", value: string | null) =>
    void saveSettings({ environmentId, input: { patch: { [key]: value } } });
  const [edited, setEdited] = useState<PiToolChoices | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set(["T3"]));
  const [acknowledged, setAcknowledged] = useState(false);
  const checking = query.data?.checking;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the server until probes finish
  useEffect(() => {
    if (!checking?.length) return;
    const timer = setInterval(query.refresh, 500);
    return () => clearInterval(timer);
  }, [checking, query.refresh]);
  const tools = query.data?.tools ?? [];
  const choices = edited ?? query.data?.choices ?? {};
  const tree = buildPiToolTree(tools, builtinToolSource(driver));
  const toolsets = query.data?.toolsets ?? [];

  const change = (next: PiToolChoices) => {
    setEdited(next);
    void save({ environmentId, input: { ...input, choices: next } }).then(() => query.refresh());
  };
  const reload = () => {
    setEdited(null);
    query.refresh();
  };
  const toggleFolder = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const toolsetActions: MenuAction[] = [
    ...toolsets.map((toolset) => ({
      id: `apply:${toolset.name}`,
      title: toolset.name,
      ...(toolset.builtIn
        ? {}
        : {
            subactions: [
              { id: `apply:${toolset.name}`, title: gt`Apply` },
              {
                id: `delete:${toolset.name}`,
                title: gt`Delete`,
                attributes: { destructive: true },
              },
            ],
          }),
    })),
    { id: "save", title: gt`Save current as toolset…`, image: "plus" },
    ...(
      [
        ["defaultToolset", gt`Default for new threads`],
        ["quickQuestionToolset", gt`Default for Quick Questions`],
      ] as const
    ).map(([key, title]) => ({
      id: key,
      title,
      displayInline: false,
      subactions: [
        {
          id: `${key}:`,
          title: gt({ context: "no default toolset" })`None`,
          state: settings?.[key] == null ? ("on" as const) : ("off" as const),
        },
        ...toolsets.map((toolset) => ({
          id: `${key}:${toolset.name}`,
          title: toolset.name,
          state: settings?.[key] === toolset.name ? ("on" as const) : ("off" as const),
        })),
      ],
    })),
  ];
  const onToolsetAction = (event: string) => {
    if (event === "save") {
      Dialog.prompt({
        title: gt`Save toolset`,
        placeholder: gt`Toolset name`,
        initialValue: "",
        confirmText: gt({ context: "verb, button" })`Save`,
        onConfirm: (name) => {
          const trimmed = name.trim();
          if (trimmed === "") return;
          void saveSet({ environmentId, input: { ...input, name: trimmed } }).then(() =>
            Dialog.alert(gt`Use as a default?`, gt`New threads can start with this toolset.`, [
              { text: gt`Not now`, style: "cancel" },
              { text: gt`New threads`, onPress: () => setDefault("defaultToolset", trimmed) },
              {
                text: gt`Quick Questions`,
                onPress: () => setDefault("quickQuestionToolset", trimmed),
              },
              {
                text: gt`Both`,
                onPress: () => {
                  setDefault("defaultToolset", trimmed);
                  setDefault("quickQuestionToolset", trimmed);
                },
              },
            ]),
          );
        },
      });
    } else if (event.startsWith("defaultToolset:")) {
      setDefault("defaultToolset", event.slice("defaultToolset:".length) || null);
    } else if (event.startsWith("quickQuestionToolset:")) {
      setDefault("quickQuestionToolset", event.slice("quickQuestionToolset:".length) || null);
    } else if (event.startsWith("apply:")) {
      void apply({ environmentId, input: { ...input, name: event.slice(6) } }).then(reload);
    } else if (event.startsWith("delete:")) {
      void removeSet({ environmentId, input: { name: event.slice(7) } }).then(reload);
    }
  };

  const locked = query.data?.started === true && !acknowledged;
  const rows: Array<{ node: PiToolNode; depth: number }> = [];
  const walk = (nodes: ReadonlyArray<PiToolNode>, depth: number) => {
    for (const node of nodes) {
      rows.push({ node, depth });
      if (node.tool === null && expanded.has(node.id)) walk(node.children, depth + 1);
    }
  };
  walk(tree, 0);

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader title={gt`Tools`} onClose={() => navigation.goBack()} />
      <ScreenContent>
        <ScrollView
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="gap-3 px-4 pt-3"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
        >
          {checking?.length ? (
            <View accessibilityRole="progressbar" className="flex-row items-center gap-2">
              <ActivityIndicator />
              <Text className="flex-1 text-sm text-foreground-muted">
                {gt`Starting tool servers: ${{ servers: checking.join(", ") }}. The first load can take a few seconds. Later loads are instant.`}
              </Text>
            </View>
          ) : null}
          {query.data !== null && tools.length === 0 ? (
            <Text className="text-sm text-foreground-muted">{gt`No tools to choose from.`}</Text>
          ) : locked ? (
            <View className="gap-3">
              <Text className="text-sm text-foreground">
                {gt`This thread has already started. Changing its tools can make the next message reprocess the whole conversation, at full price, for models that cannot take the change mid-conversation.`}
              </Text>
              <Button
                label={gt`Change tools anyway`}
                tone="secondary"
                onPress={() => setAcknowledged(true)}
              />
            </View>
          ) : (
            <>
              <View className="flex-row items-center gap-3">
                <Menu
                  accessible
                  accessibilityRole="button"
                  accessibilityLabel={gt`Toolsets`}
                  title={gt`Toolsets`}
                  actions={toolsetActions}
                  onPressAction={({ nativeEvent }) => onToolsetAction(nativeEvent.event)}
                >
                  <ControlPill variant="pill" label={gt`Toolsets`} />
                </Menu>
                <Text className="flex-1 text-xs text-foreground-muted">
                  {gt`Applies from the next message`}
                </Text>
                <ToolStateMenu
                  label={gt`All tools`}
                  state={piToolsState(tools, choices)}
                  tools={tools}
                  onChange={(state) => change(withPiToolsState(choices, tools, state))}
                />
              </View>
              <View>
                {rows.map(({ node, depth }) => {
                  const under = piToolsUnder(node);
                  const folder = node.tool === null;
                  return (
                    <View
                      key={node.id}
                      className="min-h-11 flex-row items-center gap-2 border-b border-border-subtle"
                      style={{ paddingLeft: depth * 16 }}
                    >
                      <Pressable
                        className="min-w-0 flex-1 flex-row items-center gap-1.5 py-2"
                        disabled={!folder}
                        accessibilityRole={folder ? "button" : undefined}
                        onPress={() => toggleFolder(node.id)}
                      >
                        {folder ? (
                          <SymbolView
                            name={expanded.has(node.id) ? "chevron.down" : "chevron.right"}
                            size={12}
                          />
                        ) : null}
                        <Text
                          numberOfLines={1}
                          className={
                            folder ? "text-sm text-foreground" : "font-mono text-xs text-foreground"
                          }
                        >
                          {node.label}
                        </Text>
                        {folder ? (
                          <Text className="text-xs text-foreground-muted">{under.length}</Text>
                        ) : null}
                      </Pressable>
                      <ToolStateMenu
                        label={node.label}
                        state={piToolsState(under, choices)}
                        tools={under}
                        onChange={(state) => change(withPiToolsState(choices, under, state))}
                      />
                    </View>
                  );
                })}
              </View>
            </>
          )}
        </ScrollView>
      </ScreenContent>
    </View>
  );
}

function ToolStateMenu(props: {
  readonly label: string;
  readonly state: PiToolChoice | "mixed";
  readonly tools: ReadonlyArray<PiTool>;
  readonly onChange: (state: PiToolChoice) => void;
}) {
  const gt = useGT();
  const text = { direct: gt`On`, deferred: gt`Deferred`, off: gt`Off` };
  const current = props.state === "mixed" ? gt`Mixed` : text[props.state];
  const actions: MenuAction[] = (["direct", "deferred", "off"] as const).map((state) => ({
    id: state,
    title: text[state],
    image: STATE_ICON[state],
    state: props.state === state ? "on" : "off",
    ...(props.tools.some((tool) => piToolAllows(tool, state))
      ? {}
      : { attributes: { disabled: true } }),
  }));
  return (
    <Menu
      accessible
      accessibilityRole="button"
      accessibilityLabel={gt`${{ label: props.label }}: ${{ state: current }}`}
      title={props.label}
      actions={actions}
      onPressAction={({ nativeEvent }) => {
        const value = nativeEvent.event;
        if (value === "direct" || value === "deferred" || value === "off") props.onChange(value);
      }}
    >
      <ControlPill
        variant="pill"
        label={current}
        {...(props.state === "mixed" ? {} : { icon: STATE_ICON[props.state] })}
      />
    </Menu>
  );
}
