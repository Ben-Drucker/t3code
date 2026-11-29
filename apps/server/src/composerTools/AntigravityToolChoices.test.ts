import { describe, expect, it } from "vite-plus/test";

import { choiceKey, isDeferred } from "./AntigravityToolChoices.ts";

describe("Antigravity tool choices", () => {
  it("keeps the shell and delegation tools listed and defers the rarely needed ones", () => {
    expect(isDeferred({}, "t3_terminal_run")).toBe(false);
    expect(isDeferred({}, "delegate_task")).toBe(false);
    expect(isDeferred({}, "preview_open")).toBe(false);
    expect(isDeferred({}, "preview_act")).toBe(true);
    expect(isDeferred({}, "pull_request_review")).toBe(true);
  });

  it("follows a saved choice over the default", () => {
    expect(isDeferred({ [choiceKey("preview_act")]: "direct" }, "preview_act")).toBe(false);
    expect(isDeferred({ [choiceKey("t3_thread_read")]: "deferred" }, "t3_thread_read")).toBe(true);
  });

  it("never defers the tools a session needs to find the rest", () => {
    expect(isDeferred({ [choiceKey("t3_terminal_run")]: "deferred" }, "t3_terminal_run")).toBe(
      false,
    );
  });
});
