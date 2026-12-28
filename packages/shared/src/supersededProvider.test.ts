import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import { redirectSupersededSelection } from "./supersededProvider.ts";

const provider = (instanceId: string, extra: Partial<ServerProvider> = {}) =>
  ({
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make(instanceId),
    enabled: true,
    installed: true,
    auth: { status: "authenticated" },
    models: [{ slug: `${instanceId}-model` }],
    ...extra,
  }) as ServerProvider;
const acp = provider("acp", { newThreadsUse: ProviderDriverKind.make("githubCopilot") });
const selection = { instanceId: acp.instanceId, model: "acp-model" };

describe("redirectSupersededSelection", () => {
  it("moves a new-thread selection to the replacement", () => {
    expect(redirectSupersededSelection([acp, provider("githubCopilot")], selection)).toEqual({
      instanceId: "githubCopilot",
      model: "githubCopilot-model",
    });
  });

  it("keeps the old provider until the replacement is usable", () => {
    const signedOut = provider("githubCopilot", { auth: { status: "unauthenticated" } });
    expect(redirectSupersededSelection([acp, signedOut], selection)).toBe(selection);
  });
});
