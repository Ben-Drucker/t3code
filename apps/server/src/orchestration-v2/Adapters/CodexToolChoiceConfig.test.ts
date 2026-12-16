import { describe, expect, it } from "vite-plus/test";

import { codexToolChoiceConfig } from "./CodexAdapterV2.ts";

describe("codexToolChoiceConfig", () => {
  it("removes off built-ins and other servers' off tools, and leaves T3's to its own server", () => {
    expect(
      codexToolChoiceConfig({
        web_search: "off",
        view_image: "direct",
        update_plan: "off",
        mcp__fetch__fetch: "off",
        mcp__fetch__fetch_raw: "off",
        mcp__crawl4ai__crawl: "deferred",
        "mcp__t3-code__preview_act": "off",
        "mcp__bad.name__tool": "off",
      }),
    ).toEqual({
      web_search: "disabled",
      "tools.update_plan.enabled": false,
      "mcp_servers.fetch.disabled_tools": ["fetch", "fetch_raw"],
    });
  });

  it("skips servers Codex does not have, as from a toolset saved in Claude", () => {
    expect(
      codexToolChoiceConfig(
        { "mcp__acp-bridge__acp_ask_agent": "off", mcp__fetch__fetch: "off" },
        new Set(["fetch"]),
      ),
    ).toEqual({ "mcp_servers.fetch.disabled_tools": ["fetch"] });
  });

  it("adds nothing when no tool is off", () => {
    expect(codexToolChoiceConfig({ web_search: "direct" })).toEqual({});
  });
});
