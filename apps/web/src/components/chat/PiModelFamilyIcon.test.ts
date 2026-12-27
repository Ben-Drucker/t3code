import { describe, expect, it } from "vite-plus/test";

import { piModelFamily } from "./PiModelFamilyIcon";

describe("piModelFamily", () => {
  it("maps each Pi sub-provider to a family mark", () => {
    expect(piModelFamily("subq")).not.toBeNull();
    expect(piModelFamily("kimi-coding")).not.toBeNull();
    expect(piModelFamily("zai")).not.toBeNull();
    expect(piModelFamily("openrouter")).not.toBeNull();
  });

  it("shares GLM's mark between the zai and glm names", () => {
    expect(piModelFamily("zai")).toBe(piModelFamily("glm-5"));
  });

  it("ignores case and surrounding whitespace", () => {
    expect(piModelFamily("  SubQ ")).toBe(piModelFamily("subq"));
  });

  it("returns null when the model has no known family", () => {
    expect(piModelFamily(undefined)).toBeNull();
    expect(piModelFamily("")).toBeNull();
    expect(piModelFamily("unknown-backend")).toBeNull();
  });

  it("marks a model by its maker, whichever provider serves it", () => {
    expect(piModelFamily("openrouter", "openrouter/moonshotai/kimi-k3")).toBe(
      piModelFamily("kimi-coding"),
    );
    expect(piModelFamily("openrouter", "openrouter/anthropic/claude-opus")).not.toBe(
      piModelFamily("openrouter"),
    );
    expect(piModelFamily("openrouter", "openrouter/openrouter/auto")).toBe(
      piModelFamily("openrouter"),
    );
  });
});
