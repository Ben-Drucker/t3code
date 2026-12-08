// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off -- Tests Node crypto/HTTP/subprocess IPC and Playwright WebAuthn directly.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { chromium, type Browser } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vite-plus/test";

import {
  base64UrlToStandardBase64,
  jwkP256ToPkcs8Base64,
  opAccessCredentialFillInPlaywright,
  opAccessImessageOtpInPlaywright,
  opAccessPasskeyFillInPlaywright,
} from "./OpAccessBridge.ts";

const TEST_PASSWORD = "Correct-Horse-Battery-99!";
const TEST_TOTP = "654321";
const TEST_OTP = "314159";

describe("OpAccessBridge", () => {
  let tmpDir = "";
  let fakeWorkerPath = "";
  let server: NodeHttp.Server;
  let baseUrl = "";
  let browser: Browser;
  let origEnvWorker: string | undefined;

  let passkeyPair: NodeCrypto.KeyPairKeyObjectResult;
  let passkeyCredentialIdB64Url = "";
  let passkeyUserHandleB64Url = "";
  let currentChallenge: Buffer | null = null;
  let submittedCreds: {
    username?: string | undefined;
    password?: string | undefined;
    totp?: string | undefined;
  } | null = null;
  let submittedOtp: string | null = null;
  let passkeyVerified = false;
  let recordedWorkerArgs: Array<Array<string>> = [];

  beforeAll(async () => {
    origEnvWorker = process.env.T3CODE_OP_ACCESS_SCRIPT;
    tmpDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-op-bridge-test-"));
    fakeWorkerPath = NodePath.join(tmpDir, "op_worker.py");
    const argsLogPath = NodePath.join(tmpDir, "args.jsonl");

    passkeyPair = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    const privateJwk = passkeyPair.privateKey.export({ format: "jwk" });
    passkeyCredentialIdB64Url = NodeCrypto.randomBytes(32).toString("base64url");
    passkeyUserHandleB64Url = Buffer.from("ben-user-handle-42").toString("base64url");

    const workerScript = `#!/usr/bin/env python3
import argparse, json, subprocess, sys

ARGS_LOG = ${JSON.stringify(argsLogPath)}
CRED_PAYLOAD = ${JSON.stringify({
      title: "Groome Transportation",
      url: "https://groometransportation.com",
      username: "ben@example.com",
      password: TEST_PASSWORD,
      totp: TEST_TOTP,
    })}
PASSKEY_PAYLOAD = ${JSON.stringify({
      title: "GitHub",
      rpId: "localhost",
      userName: "Ben-Drucker",
      userDisplayName: "Ben Drucker",
      credentialId: passkeyCredentialIdB64Url,
      userHandle: passkeyUserHandleB64Url,
      privateKeyJwk: privateJwk,
    })}
OTP_DIGITS = ${JSON.stringify(TEST_OTP)}

with open(ARGS_LOG, "a") as fh:
    fh.write(json.dumps(sys.argv[1:]) + "\\n")

sub = sys.argv[1]
parser = argparse.ArgumentParser()
parser.add_argument("--thread")
parser.add_argument("--exec", required=True)
parser.add_argument("--grant-scope")
parser.add_argument("--justification")
parser.add_argument("--item")
parser.add_argument("--url")
parser.add_argument("--username")
parser.add_argument("--no-totp", action="store_true")
parser.add_argument("--rp-id")
parser.add_argument("--title")
parser.add_argument("--since")
parser.add_argument("--timeout")
parser.add_argument("--interval")
parser.add_argument("--keyword", action="append")
args, _ = parser.parse_known_args(sys.argv[2:])

if sub == "credential-pipe":
    secret = json.dumps(CRED_PAYLOAD).encode("utf-8")
    meta = json.dumps({"ok": True, "title": "Groome Transportation"}).encode("utf-8")
elif sub == "passkey-pipe":
    secret = json.dumps(PASSKEY_PAYLOAD).encode("utf-8")
    meta = json.dumps({"ok": True, "rpId": "localhost"}).encode("utf-8")
elif sub == "otp":
    secret = OTP_DIGITS.encode("utf-8")
    meta = json.dumps({"ok": True, "matched": True}).encode("utf-8")
else:
    sys.exit(2)

proc = subprocess.run(args.exec, shell=True, input=secret)
sys.stdout.buffer.write(meta + b"\\n")
sys.exit(proc.returncode)
`;
    await NodeFSP.writeFile(fakeWorkerPath, workerScript, { mode: 0o700 });
    process.env.T3CODE_OP_ACCESS_SCRIPT = fakeWorkerPath;

    server = NodeHttp.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        const reqUrl = new URL(req.url ?? "/", "http://localhost");

        if (reqUrl.pathname === "/login") {
          res.writeHead(200, { "content-type": "text/html" });
          res.end(`<!doctype html><html><body>
            <form method="POST" action="/login-submit">
              <input name="email" autocomplete="username" type="text" />
              <input name="password" autocomplete="current-password" type="password" />
              <input name="totp" autocomplete="one-time-code" type="text" />
              <button type="submit">Sign in</button>
            </form>
          </body></html>`);
          return;
        }
        if (reqUrl.pathname === "/login-nested") {
          res.writeHead(200, { "content-type": "text/html" });
          res.end(`<!doctype html><html><body>
            <form method="POST" action="/newsletter-trap">
              <input name="sign-up-email" type="email" placeholder="Email address" />
              <button type="submit">SUBSCRIBE</button>
            </form>
            <iframe src="/login-iframe"></iframe>
          </body></html>`);
          return;
        }
        if (reqUrl.pathname === "/login-iframe") {
          res.writeHead(200, { "content-type": "text/html" });
          res.end(`<!doctype html><html><body>
            <form method="POST" action="/login-submit">
              <input autocomplete="username" type="text" name="email" />
              <input autocomplete="current-password" type="password" name="password" />
              <button type="submit">Login</button>
            </form>
          </body></html>`);
          return;
        }
        if (reqUrl.pathname === "/newsletter-trap") {
          submittedCreds = { username: "TRAP" };
          res.writeHead(200, { "content-type": "text/html" });
          res.end("<h1>Newsletter trap hit</h1>");
          return;
        }
        if (reqUrl.pathname === "/login-submit") {
          const form = new URLSearchParams(body);
          submittedCreds = {
            username: form.get("email") ?? undefined,
            password: form.get("password") ?? undefined,
            totp: form.get("totp") ?? undefined,
          };
          res.writeHead(302, { location: "/logged-in" });
          res.end();
          return;
        }
        if (reqUrl.pathname === "/logged-in") {
          res.writeHead(200, { "content-type": "text/html" });
          res.end("<h1>Welcome</h1>");
          return;
        }
        if (reqUrl.pathname === "/otp-split") {
          res.writeHead(200, { "content-type": "text/html" });
          res.end(`<!doctype html><html><body>
            <form id="otpForm" method="POST" action="/otp-submit">
              ${Array.from({ length: 6 }, (_, i) => `<input maxlength="1" aria-label="Digit ${i + 1}" />`).join("")}
              <input type="hidden" name="code" id="hiddenCode" />
              <button type="submit">Verify</button>
            </form>
            <script>
              document.getElementById("otpForm").addEventListener("submit", () => {
                const digits = [...document.querySelectorAll('input[maxlength="1"]')].map((el) => el.value).join("");
                document.getElementById("hiddenCode").value = digits;
              });
            </script>
          </body></html>`);
          return;
        }
        if (reqUrl.pathname === "/otp-single") {
          res.writeHead(200, { "content-type": "text/html" });
          res.end(`<!doctype html><html><body>
            <form method="POST" action="/otp-submit">
              <input name="code" autocomplete="one-time-code" type="text" />
              <button type="submit">Verify</button>
            </form>
          </body></html>`);
          return;
        }
        if (reqUrl.pathname === "/otp-submit") {
          const form = new URLSearchParams(body);
          submittedOtp = form.get("code");
          res.writeHead(302, { location: "/otp-done" });
          res.end();
          return;
        }
        if (reqUrl.pathname === "/otp-done") {
          res.writeHead(200, { "content-type": "text/html" });
          res.end("<h1>Verified</h1>");
          return;
        }
        if (reqUrl.pathname === "/passkey") {
          currentChallenge = NodeCrypto.randomBytes(32);
          const challengeB64 = currentChallenge.toString("base64url");
          res.writeHead(200, { "content-type": "text/html" });
          res.end(`<!doctype html><html><body>
            <button id="pkBtn">Sign in with a passkey</button>
            <script>
              function fromB64Url(str) {
                const pad = "=".repeat((4 - (str.length % 4)) % 4);
                const bin = atob((str + pad).replace(/-/g, "+").replace(/_/g, "/"));
                return Uint8Array.from(bin, (c) => c.charCodeAt(0));
              }
              function toB64Url(buf) {
                const bytes = new Uint8Array(buf);
                let bin = "";
                for (const b of bytes) bin += String.fromCharCode(b);
                return btoa(bin).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
              }
              document.getElementById("pkBtn").addEventListener("click", async () => {
                const assertion = await navigator.credentials.get({
                  publicKey: {
                    challenge: fromB64Url(${JSON.stringify(challengeB64)}),
                    rpId: window.location.hostname,
                    userVerification: "required",
                  },
                });
                const r = await fetch("/passkey-verify", {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({
                    id: assertion.id,
                    authenticatorData: toB64Url(assertion.response.authenticatorData),
                    clientDataJSON: toB64Url(assertion.response.clientDataJSON),
                    signature: toB64Url(assertion.response.signature),
                    userHandle: assertion.response.userHandle ? toB64Url(assertion.response.userHandle) : null,
                  }),
                });
                if (r.ok) window.location.href = "/passkey-done";
              });
            </script>
          </body></html>`);
          return;
        }
        if (reqUrl.pathname === "/passkey-verify") {
          const payload = JSON.parse(body) as {
            id: string;
            authenticatorData: string;
            clientDataJSON: string;
            signature: string;
            userHandle: string | null;
          };
          const clientDataBuf = Buffer.from(payload.clientDataJSON, "base64url");
          const clientData = JSON.parse(clientDataBuf.toString("utf8")) as {
            challenge: string;
            type: string;
          };
          const authData = Buffer.from(payload.authenticatorData, "base64url");
          const sig = Buffer.from(payload.signature, "base64url");
          const clientHash = NodeCrypto.createHash("sha256").update(clientDataBuf).digest();
          const signedData = Buffer.concat([authData, clientHash]);
          const validSig = NodeCrypto.verify("sha256", signedData, passkeyPair.publicKey, sig);
          if (
            validSig &&
            currentChallenge &&
            clientData.type === "webauthn.get" &&
            clientData.challenge === currentChallenge.toString("base64url") &&
            payload.id === passkeyCredentialIdB64Url &&
            payload.userHandle === passkeyUserHandleB64Url
          ) {
            passkeyVerified = true;
            res.writeHead(200, { "content-type": "application/json" });
            res.end('{"ok":true}');
            return;
          }
          res.writeHead(400);
          res.end('{"ok":false}');
          return;
        }
        if (reqUrl.pathname === "/passkey-done") {
          res.writeHead(200, { "content-type": "text/html" });
          res.end("<h1>Passkey Authenticated</h1>");
          return;
        }
        res.writeHead(404);
        res.end();
      });
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Failed to bind test HTTP server");
    baseUrl = `http://localhost:${addr.port}`;

    browser = await chromium.launch({ headless: true });
  });

  afterEach(() => {
    submittedCreds = null;
    submittedOtp = null;
    passkeyVerified = false;
  });

  afterAll(async () => {
    await browser?.close().catch(() => undefined);
    server?.close();
    if (origEnvWorker === undefined) {
      delete process.env.T3CODE_OP_ACCESS_SCRIPT;
    } else {
      process.env.T3CODE_OP_ACCESS_SCRIPT = origEnvWorker;
    }
    await NodeFSP.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  });

  it("converts P-256 JWK to valid PKCS#8 and base64url helpers cleanly", () => {
    const pkcs8B64 = jwkP256ToPkcs8Base64(passkeyPair.privateKey.export({ format: "jwk" }));
    const parsed = NodeCrypto.createPrivateKey({
      key: Buffer.from(pkcs8B64, "base64"),
      format: "der",
      type: "pkcs8",
    });
    expect(parsed.asymmetricKeyType).toBe("ec");
    expect(base64UrlToStandardBase64("AQID")).toBe("AQID");
    expect(base64UrlToStandardBase64("_-8")).toBe("/+8=");
  });

  it("fills credentials + TOTP over 0600 socket without returning secret values", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    try {
      await page.goto(`${baseUrl}/login`);
      const result = await opAccessCredentialFillInPlaywright({
        page,
        threadId: "thread-cred-1",
        params: {
          item: "Groome Transportation",
          submit: true,
          fields: [
            { opField: "username", selector: 'input[name="email"]' },
            { opField: "password", selector: 'input[name="password"]' },
            { opField: "totp", selector: 'input[name="totp"]' },
          ],
        },
        timeoutMs: 15_000,
      });

      expect(result).toEqual({
        selected: { title: "Groome Transportation", username: "ben@example.com" },
        filledFields: ["username", "password", "totp"],
        submitted: true,
        url: `${baseUrl}/logged-in`,
        outcome: "redirected",
      });
      expect(submittedCreds).toEqual({
        username: "ben@example.com",
        password: TEST_PASSWORD,
        totp: TEST_TOTP,
      });
      expect(JSON.stringify(result)).not.toContain(TEST_PASSWORD);
      expect(JSON.stringify(result)).not.toContain(TEST_TOTP);
    } finally {
      await context.close();
    }
  });

  it("fills credentials inside a login iframe without hitting parent newsletter forms", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    try {
      await page.goto(`${baseUrl}/login-nested`);
      await page.waitForSelector('iframe[src="/login-iframe"]');
      const result = await opAccessCredentialFillInPlaywright({
        page,
        threadId: "thread-cred-nested",
        params: {
          item: "Groome Transportation",
          includeTotp: false,
          submit: true,
          fields: [
            { opField: "username", selector: 'input[autocomplete="username"]' },
            { opField: "password", selector: 'input[autocomplete="current-password"]' },
          ],
        },
      });

      expect(result.filledFields).toEqual(["username", "password"]);
      expect(result.submitted).toBe(true);
      expect(result.outcome).toBe("redirected");
      expect(submittedCreds).toEqual({
        username: "ben@example.com",
        password: TEST_PASSWORD,
        totp: undefined,
      });
      expect(JSON.stringify(result)).not.toContain(TEST_PASSWORD);
    } finally {
      await context.close();
    }
  });

  it("executes a real ECDSA P-256 passkey ceremony via CDP WebAuthn and cleans up", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    const bypassCalls: Array<boolean> = [];
    try {
      await page.goto(`${baseUrl}/passkey`);
      const result = await opAccessPasskeyFillInPlaywright({
        page,
        cdp,
        threadId: "thread-pk-1",
        setPasskeyBypass: async (active) => {
          bypassCalls.push(active);
        },
        params: { username: "Ben-Drucker" },
        timeoutMs: 20_000,
      });

      expect(result).toEqual({
        selected: { title: "GitHub", rpId: "localhost", userName: "Ben-Drucker" },
        ceremonyTriggered: true,
        asserted: true,
        url: `${baseUrl}/passkey-done`,
        outcome: "redirected",
      });
      expect(passkeyVerified).toBe(true);
      expect(bypassCalls).toEqual([true, false]);
      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain(String(passkeyPair.privateKey.export({ format: "jwk" }).d));
    } finally {
      await context.close();
    }
  });

  it("fills both split 6-box and single-input iMessage OTP forms without exposing digits", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    try {
      await page.goto(`${baseUrl}/otp-split`);
      const splitResult = await opAccessImessageOtpInPlaywright({
        page,
        threadId: "thread-otp-1",
        params: { keywords: ["Groome"], timeoutMs: 10_000 },
      });
      expect(splitResult).toEqual({
        filled: true,
        boxCount: 6,
        digitsLength: 6,
        submitted: true,
        url: `${baseUrl}/otp-done`,
        outcome: "redirected",
      });
      expect(submittedOtp).toBe(TEST_OTP);
      expect(JSON.stringify(splitResult)).not.toContain(TEST_OTP);

      submittedOtp = null;
      await page.goto(`${baseUrl}/otp-single`);
      const singleResult = await opAccessImessageOtpInPlaywright({
        page,
        threadId: "thread-otp-2",
        params: { timeoutMs: 10_000 },
      });
      expect(singleResult).toEqual({
        filled: true,
        boxCount: 1,
        digitsLength: 6,
        submitted: true,
        url: `${baseUrl}/otp-done`,
        outcome: "redirected",
      });
      expect(submittedOtp).toBe(TEST_OTP);
      expect(JSON.stringify(singleResult)).not.toContain(TEST_OTP);
    } finally {
      await context.close();
    }
  });

  it("passes expected CLI flags including approved scope and RP hostnames to worker", async () => {
    const raw = await NodeFSP.readFile(NodePath.join(tmpDir, "args.jsonl"), "utf8");
    recordedWorkerArgs = raw
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Array<string>);
    expect(recordedWorkerArgs.length).toBeGreaterThanOrEqual(5);
    const credCall = recordedWorkerArgs.find((entry) => entry[0] === "credential-pipe");
    const pkCall = recordedWorkerArgs.find((entry) => entry[0] === "passkey-pipe");
    const otpCall = recordedWorkerArgs.find((entry) => entry[0] === "otp");
    expect(credCall).toContain("Groome Transportation");
    expect(pkCall).toContain("localhost");
    expect(otpCall).toContain("Groome");
  });
});
