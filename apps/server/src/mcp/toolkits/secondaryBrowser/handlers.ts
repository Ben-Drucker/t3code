import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { SecondaryBrowserToolkit } from "./tools.ts";

const DEFAULT_BRIDGE_URL = "http://127.0.0.1:18765";

function resolveBridgeUrl(): string {
  const raw = process.env.T3CODE_SECONDARY_BROWSER_URL?.trim();
  return raw && raw.length > 0 ? raw.replace(/\/+$/, "") : DEFAULT_BRIDGE_URL;
}

const fetchBridgeJson = (url: string, init?: RequestInit) =>
  Effect.tryPromise({
    try: async () => {
      const response = await fetch(url, init);
      const text = await response.text();
      let parsed: Record<string, unknown> = {};
      if (text.trim().length > 0) {
        parsed = JSON.parse(text) as Record<string, unknown>;
      }
      if (!response.ok) {
        const message =
          typeof parsed.error === "string"
            ? parsed.error
            : `Secondary browser bridge returned HTTP ${response.status}`;
        throw new Error(message);
      }
      return parsed;
    },
    catch: (error) =>
      new OrchestratorMcpFailure({
        code: "unavailable",
        message:
          error instanceof Error
            ? `Secondary browser bridge error (${url}): ${error.message}`
            : `Secondary browser bridge error (${url}): ${String(error)}`,
      }),
  });

export const layer = McpToolAccess.toLayer(SecondaryBrowserToolkit, {
  t3_secondary_browser: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const bridgeUrl = resolveBridgeUrl();

      if (input.action === "health") {
        const body = yield* fetchBridgeJson(`${bridgeUrl}/health`);
        return {
          ok: Boolean(body.ok),
          action: input.action,
          bridgeUrl,
          connected: Boolean(body.connected),
          lastFrameTs: typeof body.lastFrameTs === "number" ? body.lastFrameTs : 0,
        };
      }

      if (input.action === "js" && (!input.code || input.code.trim().length === 0)) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "`code` is required when action is `js`.",
        });
      }

      const cmdType =
        input.action === "start_stream"
          ? "start"
          : input.action === "stop_stream"
            ? "stop"
            : input.action;

      const payload: Record<string, unknown> = { type: cmdType };
      if (input.tabId !== undefined) payload.tabId = input.tabId;
      if (input.windowId !== undefined) payload.windowId = input.windowId;
      if (input.code !== undefined) payload.code = input.code;
      if (input.allFrames !== undefined) payload.allFrames = input.allFrames;
      if (input.fps !== undefined) payload.fps = input.fps;
      if (input.quality !== undefined) payload.quality = input.quality;

      const reply = yield* fetchBridgeJson(`${bridgeUrl}/cmd`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (reply.ok === false) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message:
            typeof reply.error === "string"
              ? reply.error
              : "Secondary browser extension returned an error.",
        });
      }

      if (input.action === "tabs" && Array.isArray(reply.data)) {
        return {
          ok: true,
          action: input.action,
          bridgeUrl,
          tabs: reply.data as ReadonlyArray<{
            readonly id: number;
            readonly windowId: number;
            readonly active: boolean;
            readonly title?: string;
            readonly url?: string;
          }>,
        };
      }

      return {
        ok: true,
        action: input.action,
        bridgeUrl,
        data: reply.data,
      };
    }),
  ),
});
