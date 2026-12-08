import { describe, expect, it } from "vite-plus/test";
import { copilotQuotaLimits } from "./copilotQuota.ts";

const checkedAt = "2026-12-03T12:00:00.000Z";
const resetDate = "2027-01-01T00:00:00Z";
const response = (premium: Record<string, unknown> | undefined) =>
  JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    result: {
      quotaSnapshots: {
        chat: { isUnlimitedEntitlement: true },
        premium_interactions: premium,
      },
    },
  });

describe("Copilot account quota", () => {
  it("uses the monthly plan percentage and reset from the CLI account", () => {
    expect(
      copilotQuotaLimits(response({ remainingPercentage: 73.5, resetDate }), checkedAt).windows,
    ).toEqual([
      {
        id: "copilot-plan",
        kind: "monthly",
        label: "Plan",
        usedPercent: 26.5,
        resetsAt: "2027-01-01T00:00:00.000Z",
      },
    ]);
  });

  it("keeps exhausted quota visible even if no requests remain", () => {
    expect(
      copilotQuotaLimits(
        response({ hasQuota: false, entitlementRequests: 100, remainingPercentage: 0 }),
        checkedAt,
      ).windows[0]?.usedPercent,
    ).toBe(100);
  });

  it.each([undefined, { isUnlimitedEntitlement: true }, { entitlementRequests: -1 }])(
    "does not invent a window for unlimited or missing quota: %j",
    (quota) => {
      expect(copilotQuotaLimits(response(quota), checkedAt)).toMatchObject({
        windows: [],
        unavailable: { reason: "unsupported" },
      });
    },
  );

  it.each([
    undefined,
    "{",
    '{"id":1,"error":{"message":"Not signed in"}}',
    response({ remainingPercentage: "50" }),
    response({}),
  ])("does not publish malformed or signed-out responses: %j", (body) => {
    expect(copilotQuotaLimits(body, checkedAt)).toMatchObject({
      windows: [],
      unavailable: { reason: "probeFailed" },
    });
  });
});
