import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import { afterEach, describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadsLayer } from "../../McpToolAccess.testkit.ts";
import * as SecondaryBrowserHandlers from "./handlers.ts";
import { SecondaryBrowserToolkit } from "./tools.ts";

let server: NodeHttp.Server | null = null;
const originalBridgeUrl = process.env.T3CODE_SECONDARY_BROWSER_URL;

afterEach(async () => {
  if (originalBridgeUrl === undefined) {
    delete process.env.T3CODE_SECONDARY_BROWSER_URL;
  } else {
    process.env.T3CODE_SECONDARY_BROWSER_URL = originalBridgeUrl;
  }
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = null;
  }
});

async function startMockBridge() {
  const received: Array<Record<string, unknown>> = [];
  server = NodeHttp.createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, connected: true, lastFrameTs: 12345 }));
      return;
    }
    if (req.method === "POST" && req.url === "/cmd") {
      const chunks: Array<Buffer> = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      received.push(body);
      if (body.type === "tabs") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            id: 1,
            ok: true,
            data: [
              { id: 42, windowId: 7, active: true, title: "Example", url: "https://example.com" },
            ],
          }),
        );
        return;
      }
      if (body.type === "js") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            id: 2,
            ok: true,
            data: { tabId: 42, results: [{ frameId: 0, result: "Example" }] },
          }),
        );
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: 3, ok: true, data: { streaming: body.type === "start" } }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as NodeNet.AddressInfo;
  process.env.T3CODE_SECONDARY_BROWSER_URL = `http://127.0.0.1:${port}`;
  return { received };
}

const testLayer = McpToolAccess.HandlersLayer.layer(SecondaryBrowserHandlers.layer).pipe(
  Layer.provideMerge(
    Layer.succeed(McpInvocationContext.McpInvocationContext, {
      environmentId: EnvironmentId.make("environment-1"),
      requestNamespace: "provider-session-1",
      thread: {
        threadId: ThreadId.make("thread-1"),
        providerSessionId: "provider-session-1",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
      client: undefined,
      capabilities: new Set(["preview"] as const),
      issuedAt: 1,
    }),
  ),
  Layer.provide(liveThreadsLayer),
);

describe("SecondaryBrowserToolkit", () => {
  it.effect("checks health, lists tabs, and evaluates js via the local bridge", () =>
    Effect.gen(function* () {
      const { received } = yield* Effect.promise(() => startMockBridge());
      const toolkit = yield* SecondaryBrowserToolkit;

      const health = yield* toolkit
        .handle("t3_secondary_browser", { action: "health" })
        .pipe(Stream.unwrap, Stream.runCollect);
      expect(health.at(-1)?.result).toMatchObject({
        ok: true,
        connected: true,
        lastFrameTs: 12345,
      });

      const tabs = yield* toolkit
        .handle("t3_secondary_browser", { action: "tabs" })
        .pipe(Stream.unwrap, Stream.runCollect);
      expect(tabs.at(-1)?.result).toMatchObject({
        ok: true,
        tabs: [{ id: 42, windowId: 7, active: true, title: "Example", url: "https://example.com" }],
      });

      const js = yield* toolkit
        .handle("t3_secondary_browser", {
          action: "js",
          tabId: 42,
          code: "document.title",
        })
        .pipe(Stream.unwrap, Stream.runCollect);
      expect(js.at(-1)?.result).toMatchObject({
        ok: true,
        data: { tabId: 42, results: [{ frameId: 0, result: "Example" }] },
      });
      expect(received).toContainEqual({ type: "js", tabId: 42, code: "document.title" });
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("rejects js action without code", () =>
    Effect.gen(function* () {
      yield* Effect.promise(() => startMockBridge());
      const toolkit = yield* SecondaryBrowserToolkit;
      const result = yield* toolkit
        .handle("t3_secondary_browser", { action: "js" })
        .pipe(Stream.unwrap, Stream.runCollect);
      expect(result.at(-1)?.result).toMatchObject({ code: "invalid_request" });
    }).pipe(Effect.provide(testLayer)),
  );
});
