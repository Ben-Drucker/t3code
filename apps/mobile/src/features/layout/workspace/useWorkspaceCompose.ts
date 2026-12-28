import { useGT } from "gt-react-native";

import { useAdaptiveWorkspaceLayout } from "../adaptive-workspace-context";
import { useWorkspaceTabControls } from "./WorkspaceTabsContext";

export function useWorkspaceCompose() {
  const gt = useGT();
  const workspace = useWorkspaceTabControls();
  const { pressNewChat } = useAdaptiveWorkspaceLayout();
  if (!workspace) return null;
  return { label: gt`New chat`, onPress: pressNewChat } as const;
}
