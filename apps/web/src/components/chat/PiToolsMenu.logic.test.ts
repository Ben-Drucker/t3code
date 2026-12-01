import type { PiTool } from "@t3tools/contracts";
import { piToolPath } from "@t3tools/shared/piToolExposure";
import { describe, expect, it } from "vite-plus/test";

import { buildPiToolTree, piToolState, piToolsState, withPiToolsState } from "./PiToolsMenu.logic";

const tool = (name: string, loaded = false, deferrable = true, removable = true): PiTool => ({
  name,
  description: null,
  loaded,
  deferrable,
  ...(removable ? {} : { removable: false }),
});

describe("piToolPath", () => {
  it("nests T3 tools by their name parts", () => {
    expect(piToolPath("mcp__t3-code__t3_thread_read")).toEqual(["T3", "thread", "read"]);
    expect(piToolPath("mcp__t3-code__t3_x_y_z_w")).toEqual(["T3", "x_y_z", "w"]);
    expect(piToolPath("mcp__t3-code__t3_queue")).toEqual(["T3", "t3_queue"]);
    expect(piToolPath("mcp__t3-code__delegate_task")).toEqual(["T3", "delegate_task"]);
  });

  it("puts other servers' tools under the server and Pi's own under Pi", () => {
    expect(piToolPath("mcp__crawl4ai__crawl_url")).toEqual(["crawl4ai", "crawl_url"]);
    expect(piToolPath("read")).toEqual(["Pi", "read"]);
  });
});

describe("Pi tool tree", () => {
  const tools = [
    tool("read", true, false),
    tool("mcp__t3-code__t3_thread_read"),
    tool("mcp__t3-code__t3_thread_list", true),
    tool("mcp__t3-code__delegate_task", true),
  ];

  it("lists T3 first, folders before tools", () => {
    const tree = buildPiToolTree(tools);
    expect(tree.map((node) => node.label)).toEqual(["T3", "Pi"]);
    expect(tree[0]!.children.map((node) => node.label)).toEqual(["t3_thread", "delegate_task"]);
    expect(tree[0]!.children[0]!.children.map((node) => node.label)).toEqual(["list", "read"]);
  });

  it("folds any tools that share a name prefix, as far as the prefix goes", () => {
    const tree = buildPiToolTree([
      tool("mcp__t3-code__device_list"),
      tool("mcp__t3-code__device_open"),
      tool("mcp__t3-code__pull_request_read"),
      tool("mcp__t3-code__pull_request_merge"),
      tool("mcp__t3-code__html_preview"),
    ]);
    const t3 = tree[0]!;
    expect(t3.children.map((node) => node.label)).toEqual([
      "device",
      "pull_request",
      "html_preview",
    ]);
    expect(t3.children[1]!.children.map((node) => node.label)).toEqual(["merge", "read"]);
  });

  it("keeps every t3_ tool in one folder, nested by the words they share", () => {
    const t3 = buildPiToolTree([
      tool("mcp__t3-code__t3_queue"),
      tool("mcp__t3-code__t3_thread_read"),
      tool("mcp__t3-code__t3_thread_list"),
      tool("mcp__t3-code__t3_background_wait"),
    ])[0]!;
    expect(t3.children.map((node) => node.label)).toEqual(["t3"]);
    expect(t3.children[0]!.children.map((node) => node.label)).toEqual([
      "thread",
      "background_wait",
      "queue",
    ]);
  });

  it("names the harness's own folder after it", () => {
    expect(
      buildPiToolTree([tool("Bash", true, false)], "Claude").map((node) => node.label),
    ).toEqual(["Claude"]);
  });

  it("defers a folder's deferrable tools and leaves Pi's own alone", () => {
    const next = withPiToolsState({}, tools, "deferred");
    expect(next).toEqual({
      "mcp__t3-code__t3_thread_read": "deferred",
      "mcp__t3-code__t3_thread_list": "deferred",
      "mcp__t3-code__delegate_task": "deferred",
    });
    expect(piToolsState(tools.slice(1), next)).toBe("deferred");
    expect(piToolsState(tools, {})).toBe("mixed");
  });

  it("turns off every tool that can be removed", () => {
    const fixed = tool("shell", true, false, false);
    const next = withPiToolsState({}, [...tools, fixed], "off");
    expect(next.read).toBe("off");
    expect(next.shell).toBeUndefined();
    expect(piToolState(fixed, next)).toBe("direct");
  });

  it("falls back to what the session loaded when the thread has no choice", () => {
    expect(piToolState(tools[1]!, {})).toBe("deferred");
    expect(piToolState(tools[2]!, {})).toBe("direct");
    expect(piToolState(tools[2]!, { "mcp__t3-code__t3_thread_list": "off" })).toBe("off");
  });
});
