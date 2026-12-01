import { describe, expect, it } from "vite-plus/test";

import {
  choiceKey,
  chosenExposureHeader,
  driverFromExposureHeader,
  t3ToolState,
} from "./AntigravityToolChoices.ts";

describe("T3 tool choices", () => {
  it("keeps Antigravity's shell and delegation tools listed and defers the rarely needed ones", () => {
    const state = (tool: string) => t3ToolState({}, tool, "antigravity");
    expect(state("t3_terminal_run")).toBe("direct");
    expect(state("delegate_task")).toBe("direct");
    expect(state("preview_open")).toBe("direct");
    expect(state("preview_act")).toBe("deferred");
    expect(state("pull_request_review")).toBe("deferred");
  });

  it("lists every T3 tool up front for Claude and Codex until the thread chooses", () => {
    expect(t3ToolState({}, "preview_act", "claudeAgent")).toBe("direct");
    expect(t3ToolState({}, "pull_request_review", "codex")).toBe("direct");
  });

  it("follows a saved choice over the default", () => {
    expect(
      t3ToolState({ [choiceKey("preview_act")]: "direct" }, "preview_act", "antigravity"),
    ).toBe("direct");
    expect(
      t3ToolState({ [choiceKey("t3_thread_read")]: "deferred" }, "t3_thread_read", "codex"),
    ).toBe("deferred");
    expect(t3ToolState({ [choiceKey("preview_act")]: "off" }, "preview_act", "claudeAgent")).toBe(
      "off",
    );
  });

  it("can turn off, but never defer, the tools a session needs to find the rest", () => {
    const deferred = { [choiceKey("t3_terminal_run")]: "deferred" as const };
    expect(t3ToolState(deferred, "t3_terminal_run", "antigravity")).toBe("direct");
    const off = { [choiceKey("t3_terminal_run")]: "off" as const };
    expect(t3ToolState(off, "t3_terminal_run", "claudeAgent")).toBe("off");
  });

  it("round-trips the exposure header to the harness whose choices apply", () => {
    for (const driver of ["antigravity", "claudeAgent", "codex"]) {
      expect(driverFromExposureHeader(chosenExposureHeader(driver))).toBe(driver);
    }
    expect(driverFromExposureHeader("deferred")).toBeUndefined();
    expect(driverFromExposureHeader(undefined)).toBeUndefined();
  });
});
