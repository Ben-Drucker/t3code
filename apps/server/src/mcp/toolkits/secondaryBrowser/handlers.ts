// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- Local op-access Unix socket IPC for zero-leak credential/OTP piping.
import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { SecondaryBrowserToolkit } from "./tools.ts";

const DEFAULT_BRIDGE_URL = "http://127.0.0.1:18765";

const OP_ACCESS_CANDIDATE_PATHS = [
  () => process.env.T3CODE_OP_ACCESS_SCRIPT,
  () => NodePath.join(NodeOS.homedir(), ".gemini/config/skills/op-access/scripts/op_worker.py"),
  () => NodePath.join(NodeOS.homedir(), ".claude/skills/op-access/scripts/op_worker.py"),
  () => NodePath.join(NodeOS.homedir(), ".codex/skills/op-access/scripts/op_worker.py"),
  () => NodePath.join(NodeOS.homedir(), ".copilot/skills/op-access/scripts/op_worker.py"),
  () => NodePath.join(NodeOS.homedir(), "Code/SkillManager/skills/op-access/scripts/op_worker.py"),
];

function resolveOpWorkerPath(): string {
  for (const candidateFn of OP_ACCESS_CANDIDATE_PATHS) {
    const candidate = candidateFn();
    if (candidate && NodeFS.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(
    "op-access worker (op_worker.py) was not found. Set T3CODE_OP_ACCESS_SCRIPT or install the op-access skill.",
  );
}

function resolveBridgeUrl(): string {
  const raw = process.env.T3CODE_SECONDARY_BROWSER_URL?.trim();
  return raw && raw.length > 0 ? raw.replace(/\/+$/, "") : DEFAULT_BRIDGE_URL;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

async function receiveSecretFromOpWorker(args: {
  readonly workerArgs: ReadonlyArray<string>;
  readonly threadId?: string | undefined;
  readonly timeoutMs?: number;
}): Promise<Buffer> {
  const workerPath = resolveOpWorkerPath();
  const tempDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-sec-op-"));
  await NodeFSP.chmod(tempDir, 0o700);
  const socketPath = NodePath.join(tempDir, "pipe.sock");
  const forwarderPath = NodePath.join(tempDir, "forwarder.py");
  const token = NodeCrypto.randomBytes(24).toString("hex");
  const expectedTokenBuf = Buffer.from(token, "utf8");

  const forwarderSrc = [
    "import socket, sys",
    `sock_path = ${JSON.stringify(socketPath)}`,
    `token = ${JSON.stringify(token)}.encode('utf-8')`,
    "data = sys.stdin.buffer.read()",
    "s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)",
    "s.connect(sock_path)",
    "s.sendall(token + b'\\n' + data)",
    "s.shutdown(socket.SHUT_WR)",
    "s.close()",
  ].join("\n");
  await NodeFSP.writeFile(forwarderPath, forwarderSrc, { mode: 0o600 });

  let payload: Buffer | null = null;
  const server = NodeNet.createServer((conn) => {
    const chunks: Array<Buffer> = [];
    conn.on("data", (chunk) => chunks.push(chunk));
    conn.on("end", () => {
      const full = Buffer.concat(chunks);
      const nl = full.indexOf(0x0a);
      if (nl > 0) {
        const gotToken = full.subarray(0, nl);
        if (
          gotToken.length === expectedTokenBuf.length &&
          NodeCrypto.timingSafeEqual(gotToken, expectedTokenBuf)
        ) {
          payload = Buffer.from(full.subarray(nl + 1));
        }
      }
      full.fill(0);
    });
  });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, () => resolve());
    });
    await NodeFSP.chmod(socketPath, 0o600);

    const execCmd = `python3 ${shellQuote(forwarderPath)}`;
    const childEnv: NodeJS.ProcessEnv = { ...process.env };
    if (args.threadId) {
      childEnv.T3CODE_THREAD_ID = args.threadId;
    }

    const res = await new Promise<{ readonly code: number; readonly stderr: string }>(
      (resolve, reject) => {
        const proc = NodeChildProcess.spawn(
          "python3",
          [workerPath, ...args.workerArgs, "--exec", execCmd],
          { env: childEnv, stdio: ["ignore", "pipe", "pipe"] },
        );
        const errChunks: Array<Buffer> = [];
        proc.stderr.on("data", (c: Buffer) => errChunks.push(c));
        const timer = setTimeout(() => {
          proc.kill("SIGKILL");
          reject(new Error("op-access worker timed out"));
        }, args.timeoutMs ?? 120_000);
        proc.once("error", (err) => {
          clearTimeout(timer);
          reject(err);
        });
        proc.once("close", (code) => {
          clearTimeout(timer);
          resolve({
            code: code ?? 1,
            stderr: Buffer.concat(errChunks).toString("utf8").trim(),
          });
        });
      },
    );

    if (res.code !== 0 || payload === null) {
      throw new Error(
        res.stderr || `op-access worker exited ${res.code} without delivering payload`,
      );
    }
    return payload;
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await NodeFSP.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

function buildCredentialFillScript(
  targets: ReadonlyArray<{
    readonly opField: "username" | "password" | "totp";
    readonly selector: string;
    readonly value: string;
  }>,
  submit: boolean,
  submitSelector?: string,
): string {
  return `(() => {
    const setVal = (el, val) => {
      const proto = Object.getPrototypeOf(el);
      const desc = Object.getOwnPropertyDescriptor(proto, 'value') || Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
      if (desc && desc.set) desc.set.call(el, val); else el.value = val;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const targets = ${JSON.stringify(targets)};
    const filledFields = [];
    let lastForm = null;
    for (const t of targets) {
      const el = document.querySelector(t.selector);
      if (!el) throw new Error('No element matched selector: ' + t.selector);
      if (t.opField === 'password') {
        const ty = (el instanceof HTMLInputElement ? el.type : '').toLowerCase();
        if (ty !== 'password') {
          throw new Error('Refusing to fill password into non-password input (' + (ty || 'unknown') + ') for selector: ' + t.selector);
        }
      }
      setVal(el, t.value);
      filledFields.push(t.opField);
      if (el.form) lastForm = el.form;
    }
    let submitted = false;
    if (${JSON.stringify(submit)}) {
      const subSel = ${JSON.stringify(submitSelector ?? "")};
      const btn = subSel ? document.querySelector(subSel) : null;
      if (btn && typeof btn.click === 'function') { btn.click(); submitted = true; }
      else if (lastForm && typeof lastForm.requestSubmit === 'function') { lastForm.requestSubmit(); submitted = true; }
    }
    return { filledFields, submitted, url: location.href };
  })()`;
}

function buildOtpFillScript(code: string, submit: boolean): string {
  return `(() => {
    const setVal = (el, val) => {
      const proto = Object.getPrototypeOf(el);
      const desc = Object.getOwnPropertyDescriptor(proto, 'value') || Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
      if (desc && desc.set) desc.set.call(el, val); else el.value = val;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const visible = (el) => {
      if (!el || el.disabled || el.readOnly) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const digits = ${JSON.stringify(code)};
    const inputs = [...document.querySelectorAll('input')].filter(visible);
    const singleChars = inputs.filter((i) => i.maxLength === 1 && ['text','tel','number','password'].includes(i.type));
    let filled = false, submitted = false, targetForm = null;
    if (singleChars.length >= digits.length && digits.length >= 4) {
      for (let idx = 0; idx < digits.length; idx++) setVal(singleChars[idx], digits[idx]);
      filled = true;
      targetForm = singleChars[0].form;
    } else {
      const otpEl = inputs.find((i) => /one-time-code|otp|code|verify|token|passcode/i.test((i.autocomplete||'')+(i.name||'')+(i.id||'')+(i.placeholder||''))) || inputs.find((i) => ['text','tel','number'].includes(i.type));
      if (otpEl) {
        setVal(otpEl, digits);
        filled = true;
        targetForm = otpEl.form;
      }
    }
    if (filled && ${JSON.stringify(submit)} && targetForm) {
      const btn = targetForm.querySelector('button[type="submit"], input[type="submit"], button:not([type])');
      if (btn) { btn.click(); submitted = true; }
      else if (typeof targetForm.requestSubmit === 'function') { targetForm.requestSubmit(); submitted = true; }
    }
    return { filled, digitCount: digits.length, submitted, url: location.href };
  })()`;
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
      const invocation = yield* McpInvocationContext.McpInvocationContext;
      const threadId = invocation.thread?.threadId;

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

      if (input.action === "credential_fill") {
        if (!input.approvedScope || !input.purpose) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "`approvedScope` and `purpose` are required for `credential_fill`.",
          });
        }
        if (!input.fields || input.fields.length === 0) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message:
              "`fields` (explicit [{ opField, selector }] list) is required for `credential_fill`. No heuristic field matching is allowed.",
          });
        }
        const workerArgs: Array<string> = [
          "credential-pipe",
          "--approved-scope",
          input.approvedScope,
          "--purpose",
          input.purpose,
          "--agent",
          "t3-secondary-browser",
          "--project",
          "t3code",
        ];
        if (input.grant) workerArgs.push("--grant", input.grant);
        if (input.item) workerArgs.push("--item", input.item);
        if (input.url) workerArgs.push("--url", input.url);
        if (input.username) workerArgs.push("--username", input.username);
        if (input.includeTotp === false) workerArgs.push("--no-totp");

        const rawBuf = yield* Effect.tryPromise({
          try: () => receiveSecretFromOpWorker({ workerArgs, threadId }),
          catch: (error) =>
            new OrchestratorMcpFailure({
              code: "unavailable",
              message: error instanceof Error ? error.message : String(error),
            }),
        });
        let script: string;
        try {
          const parsed = JSON.parse(rawBuf.toString("utf8")) as {
            readonly title?: string;
            readonly username?: string;
            readonly password?: string;
            readonly totp?: string;
          };
          const targets = input.fields.map((f) => {
            const value =
              f.opField === "username"
                ? (parsed.username ?? "")
                : f.opField === "password"
                  ? (parsed.password ?? "")
                  : (parsed.totp ?? "");
            if (!value) {
              throw new Error(
                `1Password item "${parsed.title ?? "unknown"}" has no value for opField "${f.opField}".`,
              );
            }
            return { opField: f.opField, selector: f.selector, value };
          });
          script = buildCredentialFillScript(targets, input.submit === true, input.submitSelector);
        } catch (error) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: error instanceof Error ? error.message : String(error),
          });
        } finally {
          rawBuf.fill(0);
        }

        const payload: Record<string, unknown> = { type: "js", code: script };
        if (input.tabId !== undefined) payload.tabId = input.tabId;
        const reply = yield* fetchBridgeJson(`${bridgeUrl}/cmd`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (reply.ok === false) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: typeof reply.error === "string" ? reply.error : "credential_fill failed",
          });
        }
        return {
          ok: true,
          action: input.action,
          bridgeUrl,
          data: reply.data,
        };
      }

      if (input.action === "imessage_otp") {
        if (!input.approvedScope || !input.purpose) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "`approvedScope` and `purpose` are required for `imessage_otp`.",
          });
        }
        const workerArgs: Array<string> = [
          "otp",
          "--approved-scope",
          input.approvedScope,
          "--purpose",
          input.purpose,
          "--agent",
          "t3-secondary-browser",
          "--project",
          "t3code",
        ];
        if (input.grant) workerArgs.push("--grant", input.grant);
        if (input.since !== undefined) workerArgs.push("--since", String(input.since));
        if (input.timeoutSeconds !== undefined) {
          workerArgs.push("--timeout", String(input.timeoutSeconds));
        }
        for (const kw of input.keywords ?? []) {
          workerArgs.push("--keyword", kw);
        }

        const rawBuf = yield* Effect.tryPromise({
          try: () =>
            receiveSecretFromOpWorker({
              workerArgs,
              threadId,
              timeoutMs: Math.max(120_000, ((input.timeoutSeconds ?? 90) + 30) * 1000),
            }),
          catch: (error) =>
            new OrchestratorMcpFailure({
              code: "unavailable",
              message: error instanceof Error ? error.message : String(error),
            }),
        });
        let script: string;
        try {
          const digits = rawBuf.toString("utf8").trim();
          script = buildOtpFillScript(digits, input.submit === true);
        } finally {
          rawBuf.fill(0);
        }

        const payload: Record<string, unknown> = { type: "js", code: script };
        if (input.tabId !== undefined) payload.tabId = input.tabId;
        const reply = yield* fetchBridgeJson(`${bridgeUrl}/cmd`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (reply.ok === false) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: typeof reply.error === "string" ? reply.error : "imessage_otp failed",
          });
        }
        return {
          ok: true,
          action: input.action,
          bridgeUrl,
          data: reply.data,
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
