import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

/** Stops the current response so the thread's unread steer starts the next turn now. */
export function DeliverSteerNowButton(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn);
  const [sending, setSending] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt("Stop the current response so the agent reads this steer now")}
      disabled={sending}
      hitSlop={8}
      onPress={() => {
        setSending(true);
        void interruptTurn({
          environmentId: props.environmentId,
          input: { threadId: props.threadId, deliverSteers: true },
        }).finally(() => setSending(false));
      }}
    >
      <Text className="font-t3-medium text-xs text-primary-text">{gt("Deliver now")}</Text>
    </Pressable>
  );
}
