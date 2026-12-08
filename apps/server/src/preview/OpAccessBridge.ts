// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off -- Executes local op-access IPC and Playwright field fills outside the Effect runtime.
import {
  type PreviewAutomationOpAccessCredentialFillInput,
  type PreviewAutomationOpAccessCredentialFillResult,
  type PreviewAutomationOpAccessImessageOtpInput,
  type PreviewAutomationOpAccessImessageOtpResult,
  type PreviewAutomationOpAccessPasskeyFillInput,
  type PreviewAutomationOpAccessPasskeyFillResult,
} from "@t3tools/contracts";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { CDPSession, Frame, Locator, Page } from "playwright-core";

export interface OpAccessCredentialPayload {
  readonly title: string;
  readonly url: string;
  readonly username: string;
  readonly password: string;
  readonly totp: string;
}

export interface OpAccessPasskeyPayload {
  readonly title: string;
  readonly rpId: string;
  readonly userName: string;
  readonly userDisplayName?: string;
  readonly credentialId: string;
  readonly userHandle: string;
  readonly privateKeyJwk: NodeCrypto.JsonWebKey;
}

const OP_ACCESS_CANDIDATE_PATHS = [
  () => process.env.T3CODE_OP_ACCESS_SCRIPT,
  () => NodePath.join(NodeOS.homedir(), ".gemini/config/skills/op-access/scripts/op_worker.py"),
  () => NodePath.join(NodeOS.homedir(), ".claude/skills/op-access/scripts/op_worker.py"),
  () => NodePath.join(NodeOS.homedir(), ".codex/skills/op-access/scripts/op_worker.py"),
  () => NodePath.join(NodeOS.homedir(), ".copilot/skills/op-access/scripts/op_worker.py"),
  () => NodePath.join(NodeOS.homedir(), ".agents/skills/op-access/scripts/op_worker.py"),
  () => NodePath.join(NodeOS.homedir(), "Code/SkillManager/skills/op-access/scripts/op_worker.py"),
];

function resolveOpAccessWorkerPath(): string {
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

export function base64UrlToStandardBase64(value: string): string {
  const bytes = Buffer.from(value, "base64url");
  if (
    bytes.length > 0 &&
    value.includes("-") === false &&
    value.includes("_") === false &&
    value.endsWith("=")
  ) {
    return Buffer.from(value, "base64").toString("base64");
  }
  return bytes.toString("base64");
}

export function jwkP256ToPkcs8Base64(jwk: NodeCrypto.JsonWebKey): string {
  const keyObj = NodeCrypto.createPrivateKey({ key: jwk, format: "jwk" });
  const der = keyObj.export({ type: "pkcs8", format: "der" });
  const b64 = Buffer.from(der).toString("base64");
  if (Buffer.isBuffer(der)) der.fill(0);
  return b64;
}

const PIPE_FORWARD_PY =
  'import socket,sys; s=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM); s.connect(sys.argv[1]); s.sendall(sys.argv[2].encode()+b"\\n"+sys.stdin.buffer.read()); s.close()';

const shellSingleQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

export interface RunOpWorkerOptions {
  readonly subcommand: "credential-pipe" | "passkey-pipe" | "otp";
  readonly args: ReadonlyArray<string>;
  readonly threadId: string;
  readonly timeoutMs?: number | undefined;
}

/**
 * Invokes `op_worker.py` with a single-use `0600` Unix domain socket as the `--exec`
 * consumer so secret material travels strictly over local socket RAM and never touches
 * disk, logs, stdout, or MCP tool output.
 */
async function runOpWorkerSecurePipe(
  options: RunOpWorkerOptions,
): Promise<{ readonly secretBytes: Buffer; readonly metadataText: string }> {
  const scriptPath = resolveOpAccessWorkerPath();
  const tmpDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-op-pipe-"));
  await NodeFSP.chmod(tmpDir, 0o700);
  const sockPath = NodePath.join(tmpDir, "pipe.sock");
  const token = NodeCrypto.randomBytes(24).toString("base64url");
  const tokenBuf = Buffer.from(token, "utf8");

  let server: NodeNet.Server | null = null;
  let captured: Buffer | null = null;

  try {
    const received = new Promise<void>((resolve, reject) => {
      server = NodeNet.createServer((conn) => {
        const chunks: Buffer[] = [];
        conn.on("data", (chunk) => chunks.push(chunk));
        conn.on("end", () => {
          const all = Buffer.concat(chunks);
          const nl = all.indexOf(0x0a);
          if (nl === -1) {
            all.fill(0);
            reject(new Error("Malformed secret pipe frame."));
            return;
          }
          const header = all.subarray(0, nl);
          if (header.length !== tokenBuf.length || !NodeCrypto.timingSafeEqual(header, tokenBuf)) {
            all.fill(0);
            reject(new Error("Unauthorized connection on ephemeral secret pipe."));
            return;
          }
          captured = Buffer.from(all.subarray(nl + 1));
          all.fill(0);
          resolve();
        });
        conn.on("error", reject);
      });
      server.on("error", reject);
      server.listen(sockPath, () => {
        NodeFS.chmodSync(sockPath, 0o600);
      });
    });

    const execCmd = `python3 -c ${shellSingleQuote(PIPE_FORWARD_PY)} ${shellSingleQuote(sockPath)} ${shellSingleQuote(token)}`;
    const cliArgs = [scriptPath, options.subcommand, ...options.args, "--exec", execCmd];

    const childOut = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (resolve, reject) => {
        const proc = NodeChildProcess.spawn("python3", cliArgs, {
          env: {
            ...process.env,
            T3CODE_THREAD_ID: options.threadId,
          },
          stdio: ["ignore", "pipe", "pipe"],
        });
        const timeoutMs =
          typeof options.timeoutMs === "number" &&
          Number.isFinite(options.timeoutMs) &&
          options.timeoutMs > 0
            ? options.timeoutMs
            : 60_000;
        let stdout = "";
        let stderr = "";
        const timer = setTimeout(() => {
          proc.kill("SIGTERM");
          reject(new Error(`op-access ${options.subcommand} timed out after ${timeoutMs}ms.`));
        }, timeoutMs);
        proc.stdout.on("data", (d: Buffer) => {
          stdout += d.toString("utf8");
        });
        proc.stderr.on("data", (d: Buffer) => {
          stderr += d.toString("utf8");
        });
        proc.on("error", (err) => {
          clearTimeout(timer);
          reject(err);
        });
        proc.on("close", (code) => {
          clearTimeout(timer);
          resolve({ code, stdout, stderr });
        });
      },
    );

    if (childOut.code !== 0) {
      const detail = (childOut.stderr || childOut.stdout).trim();
      throw new Error(
        detail || `op-access ${options.subcommand} exited with code ${childOut.code}.`,
      );
    }

    await Promise.race([
      received,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Timed out waiting for secret pipe payload.")), 2_000),
      ),
    ]);

    if (!captured) {
      throw new Error("op-access finished without transmitting any secret payload.");
    }
    return {
      secretBytes: captured,
      metadataText: childOut.stdout.trim(),
    };
  } finally {
    tokenBuf.fill(0);
    if (server) {
      try {
        (server as NodeNet.Server).close();
      } catch {}
    }
    await NodeFSP.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

function buildScopeArgs(
  input: {
    readonly grant?: string | undefined;
    readonly approvedScope?: string | undefined;
    readonly purpose?: string | undefined;
    readonly agent?: string | undefined;
    readonly project?: string | undefined;
  },
  defaultScope: string,
  defaultPurpose: string,
): string[] {
  const args = [
    "--approved-scope",
    input.approvedScope ?? defaultScope,
    "--purpose",
    input.purpose ?? defaultPurpose,
    "--agent",
    input.agent ?? "T3 Code / Preview Agent",
    "--project",
    input.project ?? "t3code-preview",
  ];
  if (input.grant) {
    args.push("--grant", input.grant);
  }
  return args;
}

const framesOf = (page: Page): ReadonlyArray<Frame> => [
  page.mainFrame(),
  ...page.frames().filter((f) => f !== page.mainFrame()),
];

interface LocatedField {
  readonly frame: Frame;
  readonly locator: Locator;
}

async function findFirstVisibleEditableInFrame(
  frame: Frame,
  selectors: ReadonlyArray<string>,
): Promise<LocatedField | null> {
  for (const selector of selectors) {
    const locator = frame.locator(selector);
    const count = await locator.count().catch(() => 0);
    for (let i = 0; i < count; i++) {
      const nth = locator.nth(i);
      const visible = await nth.isVisible().catch(() => false);
      const enabled = visible ? await nth.isEnabled().catch(() => false) : false;
      const editable = enabled ? await nth.isEditable().catch(() => false) : false;
      if (visible && enabled && editable) return { frame, locator: nth };
    }
  }
  return null;
}

async function findFirstVisibleEditable(
  page: Page,
  selectors: ReadonlyArray<string>,
  preferredFrame?: Frame | null,
): Promise<LocatedField | null> {
  const ordered = preferredFrame
    ? [preferredFrame, ...framesOf(page).filter((f) => f !== preferredFrame)]
    : framesOf(page);
  for (const frame of ordered) {
    const found = await findFirstVisibleEditableInFrame(frame, selectors);
    if (found) return found;
  }
  return null;
}

async function waitForPostSubmitNavigation(
  page: Page,
  target: LocatedField | null,
  originalUrl: string,
  originalFrameUrl: string,
): Promise<{ readonly url: string; readonly redirected: boolean }> {
  const frame = target?.frame;
  await Promise.race([
    page.waitForURL((next) => next.toString() !== originalUrl, { timeout: 4_000 }),
    ...(frame && frame !== page.mainFrame()
      ? [frame.waitForURL((next) => next.toString() !== originalFrameUrl, { timeout: 4_000 })]
      : []),
  ]).catch(() => undefined);
  const url = page.url();
  const frameUrl = frame?.url() ?? url;
  return {
    url,
    redirected: url !== originalUrl || frameUrl !== originalFrameUrl,
  };
}

async function submitLoginForm(page: Page, fallbackField: LocatedField | null): Promise<boolean> {
  const submitSelectors = [
    'button[type="submit"]',
    'input[type="submit"]',
    'button:has-text("Sign in")',
    'button:has-text("Log in")',
    'button:has-text("Login")',
    'button:has-text("Continue")',
    'button:has-text("Next")',
    'button:has-text("Verify")',
    'button:has-text("Submit")',
  ];

  // Scope submission to the filled field's form first so unrelated page forms (e.g. newsletter footers) are skipped.
  if (fallbackField) {
    const enclosingForm = fallbackField.locator.locator("xpath=ancestor::form[1]");
    if ((await enclosingForm.count().catch(() => 0)) > 0) {
      for (const selector of submitSelectors) {
        const loc = enclosingForm.first().locator(selector);
        const count = await loc.count().catch(() => 0);
        for (let i = 0; i < count; i++) {
          const candidate = loc.nth(i);
          const visible = await candidate.isVisible().catch(() => false);
          const enabled = visible ? await candidate.isEnabled().catch(() => false) : false;
          if (visible && enabled) {
            await candidate.click({ timeout: 5_000 }).catch(() => undefined);
            return true;
          }
        }
      }
    }
  }

  const orderedFrames = fallbackField
    ? [fallbackField.frame, ...framesOf(page).filter((f) => f !== fallbackField.frame)]
    : framesOf(page);
  for (const frame of orderedFrames) {
    for (const selector of submitSelectors) {
      const loc = frame.locator(selector);
      const count = await loc.count().catch(() => 0);
      for (let i = 0; i < count; i++) {
        const candidate = loc.nth(i);
        const visible = await candidate.isVisible().catch(() => false);
        const enabled = visible ? await candidate.isEnabled().catch(() => false) : false;
        if (visible && enabled) {
          await candidate.click({ timeout: 5_000 }).catch(() => undefined);
          return true;
        }
      }
    }
  }
  if (fallbackField) {
    await fallbackField.locator.press("Enter").catch(() => undefined);
    return true;
  }
  return false;
}

export async function opAccessCredentialFillInPlaywright(input: {
  readonly page: Page;
  readonly threadId: string;
  readonly params: PreviewAutomationOpAccessCredentialFillInput;
  readonly timeoutMs?: number | undefined;
}): Promise<PreviewAutomationOpAccessCredentialFillResult> {
  const effectiveTimeoutMs = input.timeoutMs ?? 45_000;
  const originalUrl = input.page.url();
  const host = (() => {
    try {
      return new URL(originalUrl).hostname;
    } catch {
      return originalUrl;
    }
  })();
  const itemFilter = input.params.item ?? input.params.title;
  const scopeArgs = buildScopeArgs(
    input.params,
    `fill 1Password credentials for ${itemFilter ?? host}`,
    `fill login fields on ${host || "preview page"} via op-access`,
  );
  const cliArgs = [...scopeArgs];
  if (itemFilter) cliArgs.push("--item", itemFilter);
  if (originalUrl) cliArgs.push("--url", originalUrl);
  if (input.params.username) cliArgs.push("--username", input.params.username);
  if (input.params.includeTotp === false) cliArgs.push("--no-totp");

  const { secretBytes } = await runOpWorkerSecurePipe({
    subcommand: "credential-pipe",
    args: cliArgs,
    threadId: input.threadId,
    timeoutMs: Math.max(effectiveTimeoutMs, 45_000),
  });

  let cred: OpAccessCredentialPayload;
  try {
    cred = JSON.parse(secretBytes.toString("utf8")) as OpAccessCredentialPayload;
  } finally {
    secretBytes.fill(0);
  }

  const filledFields: Array<"username" | "password" | "totp"> = [];
  let lastFilled: LocatedField | null = null;
  try {
    const passwordField = await findFirstVisibleEditable(input.page, [
      'input[type="password"]',
      'input[autocomplete="current-password"]',
      'input[autocomplete="new-password"]',
    ]);
    const preferredFrame = passwordField?.frame ?? null;
    const usernameField = await findFirstVisibleEditable(
      input.page,
      [
        'input[autocomplete="username"]',
        'input[autocomplete="email"]',
        'input[type="email"]',
        'input[name*="email" i]',
        'input[name*="user" i]',
        'input[name*="login" i]',
        'input[id*="email" i]',
        'input[id*="user" i]',
        'input[id*="login" i]',
        'input[type="text"]:not([maxlength="1"]):not([autocomplete="one-time-code"])',
      ],
      preferredFrame,
    );
    const totpField =
      input.params.includeTotp !== false && cred.totp
        ? await findFirstVisibleEditable(
            input.page,
            [
              'input[autocomplete="one-time-code"]',
              'input[name*="otp" i]',
              'input[name*="totp" i]',
              'input[id*="otp" i]',
              'input[aria-label*="one-time" i]',
              'input[aria-label*="authenticator" i]',
            ],
            preferredFrame ?? usernameField?.frame ?? null,
          )
        : null;

    if (cred.username && usernameField) {
      await usernameField.locator.fill(cred.username, { timeout: 5_000 });
      filledFields.push("username");
      lastFilled = usernameField;
    }
    if (cred.password && passwordField) {
      await passwordField.locator.fill(cred.password, { timeout: 5_000 });
      filledFields.push("password");
      lastFilled = passwordField;
    }
    if (cred.totp && totpField) {
      await totpField.locator.fill(cred.totp, { timeout: 5_000 });
      filledFields.push("totp");
      lastFilled = totpField;
    }

    const originalFrameUrl = lastFilled?.frame.url() ?? originalUrl;
    let submitted = false;
    let navResult: { readonly url: string; readonly redirected: boolean } = {
      url: input.page.url(),
      redirected: input.page.url() !== originalUrl,
    };
    if (filledFields.length > 0 && input.params.submit !== false) {
      submitted = await submitLoginForm(input.page, lastFilled);
      if (submitted) {
        navResult = await waitForPostSubmitNavigation(
          input.page,
          lastFilled,
          originalUrl,
          originalFrameUrl,
        );
      }
    }

    return {
      selected: {
        title: cred.title,
        username: cred.username,
      },
      filledFields,
      submitted,
      url: navResult.url,
      outcome: navResult.redirected
        ? "redirected"
        : filledFields.length > 0
          ? "filled"
          : "no-fields",
    };
  } finally {
    cred = { title: cred.title, url: cred.url, username: cred.username, password: "", totp: "" };
  }
}

export async function opAccessPasskeyFillInPlaywright(input: {
  readonly page: Page;
  readonly cdp: CDPSession;
  readonly threadId: string;
  readonly setPasskeyBypass?: (active: boolean) => Promise<void>;
  readonly params: PreviewAutomationOpAccessPasskeyFillInput;
  readonly timeoutMs?: number | undefined;
}): Promise<PreviewAutomationOpAccessPasskeyFillResult> {
  const effectiveTimeoutMs = input.timeoutMs ?? 60_000;
  const originalUrl = input.page.url();
  const inferredRpId = (() => {
    if (input.params.rpId) return input.params.rpId;
    try {
      return new URL(originalUrl).hostname;
    } catch {
      return "";
    }
  })();
  if (!inferredRpId) {
    throw new Error("rpId is required when the current preview tab has no URL hostname.");
  }

  const scopeArgs = buildScopeArgs(
    input.params,
    `authenticate with 1Password passkey for ${inferredRpId}`,
    `inject ephemeral CDP passkey for ${inferredRpId}`,
  );
  const cliArgs = [...scopeArgs, "--rp-id", inferredRpId];
  if (input.params.title) cliArgs.push("--title", input.params.title);
  if (input.params.username) cliArgs.push("--username", input.params.username);

  const { secretBytes } = await runOpWorkerSecurePipe({
    subcommand: "passkey-pipe",
    args: cliArgs,
    threadId: input.threadId,
    timeoutMs: Math.max(effectiveTimeoutMs, 60_000),
  });

  let passkey: OpAccessPasskeyPayload;
  try {
    passkey = JSON.parse(secretBytes.toString("utf8")) as OpAccessPasskeyPayload;
  } finally {
    secretBytes.fill(0);
  }

  let pkcs8 = jwkP256ToPkcs8Base64(passkey.privateKeyJwk);
  let authenticatorId: string | null = null;
  let asserted = false;
  let ceremonyTriggered = false;
  let resolveAsserted: (() => void) | undefined;
  const assertedPromise = new Promise<void>((resolve) => {
    resolveAsserted = resolve;
  });

  const onAsserted = () => {
    asserted = true;
    resolveAsserted?.();
  };

  try {
    await input.setPasskeyBypass?.(true);
    await input.cdp.send("WebAuthn.enable", { enableUI: false });
    const created = (await input.cdp.send("WebAuthn.addVirtualAuthenticator", {
      options: {
        protocol: "ctap2",
        transport: "internal",
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    })) as { authenticatorId: string };
    authenticatorId = created.authenticatorId;
    input.cdp.on("WebAuthn.credentialAsserted", onAsserted);

    await input.cdp.send("WebAuthn.addCredential", {
      authenticatorId,
      credential: {
        credentialId: base64UrlToStandardBase64(passkey.credentialId),
        isResidentCredential: true,
        rpId: passkey.rpId,
        privateKey: pkcs8,
        ...(passkey.userHandle
          ? { userHandle: base64UrlToStandardBase64(passkey.userHandle) }
          : {}),
        signCount: 1,
      },
    });
    pkcs8 = "";

    const triggerSelectors = input.params.triggerSelector
      ? [input.params.triggerSelector]
      : input.params.triggerText
        ? [
            `button:has-text(${JSON.stringify(input.params.triggerText)})`,
            `[role="button"]:has-text(${JSON.stringify(input.params.triggerText)})`,
            `a:has-text(${JSON.stringify(input.params.triggerText)})`,
          ]
        : [
            'button:has-text("Sign in with a passkey")',
            'button:has-text("Sign in with passkey")',
            'button:has-text("Passkey")',
            '[role="button"]:has-text("passkey")',
            'a:has-text("passkey")',
          ];

    for (const frame of framesOf(input.page)) {
      for (const selector of triggerSelectors) {
        const loc = frame.locator(selector);
        const count = await loc.count().catch(() => 0);
        for (let i = 0; i < count; i++) {
          const el = loc.nth(i);
          const visible = await el.isVisible().catch(() => false);
          const enabled = visible ? await el.isEnabled().catch(() => false) : false;
          if (visible && enabled) {
            await el.click({ timeout: 5_000 });
            ceremonyTriggered = true;
            break;
          }
        }
        if (ceremonyTriggered) break;
      }
      if (ceremonyTriggered) break;
    }

    const waitMs = Math.min(effectiveTimeoutMs, 15_000);
    if (!asserted) {
      await Promise.race([
        assertedPromise,
        new Promise<void>((resolve) => setTimeout(resolve, waitMs)),
      ]);
    }
    if (asserted && input.page.url() === originalUrl) {
      await input.page
        .waitForURL((next) => next.toString() !== originalUrl, { timeout: 6_000 })
        .catch(() => undefined);
    }

    const finalUrl = input.page.url();
    const redirected = finalUrl !== originalUrl;
    return {
      selected: {
        title: passkey.title,
        rpId: passkey.rpId,
        userName: passkey.userName,
      },
      ceremonyTriggered,
      asserted,
      url: finalUrl,
      outcome: redirected ? "redirected" : asserted ? "asserted" : "armed",
    };
  } finally {
    pkcs8 = "";
    passkey = { ...passkey, privateKeyJwk: {} };
    input.cdp.off("WebAuthn.credentialAsserted", onAsserted);
    if (authenticatorId) {
      await input.cdp
        .send("WebAuthn.removeVirtualAuthenticator", { authenticatorId })
        .catch(() => undefined);
    }
    await input.cdp.send("WebAuthn.disable").catch(() => undefined);
    await input.setPasskeyBypass?.(false).catch(() => undefined);
  }
}

async function locateSplitOtpBoxes(page: Page): Promise<ReadonlyArray<LocatedField> | null> {
  for (const frame of framesOf(page)) {
    const loc = frame.locator(
      'input[aria-label*="Digit" i], input[maxlength="1"]:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])',
    );
    const count = await loc.count().catch(() => 0);
    if (count < 4 || count > 8) continue;
    const boxes: LocatedField[] = [];
    for (let i = 0; i < count; i++) {
      const el = loc.nth(i);
      if ((await el.isVisible().catch(() => false)) && (await el.isEditable().catch(() => false))) {
        boxes.push({ frame, locator: el });
      }
    }
    if (boxes.length >= 4 && boxes.length <= 8) return boxes;
  }
  return null;
}

export async function opAccessImessageOtpInPlaywright(input: {
  readonly page: Page;
  readonly threadId: string;
  readonly params: PreviewAutomationOpAccessImessageOtpInput;
}): Promise<PreviewAutomationOpAccessImessageOtpResult> {
  const originalUrl = input.page.url();
  const host = (() => {
    try {
      return new URL(originalUrl).hostname;
    } catch {
      return originalUrl;
    }
  })();
  const timeoutS = Math.max(1, Math.round((input.params.timeoutMs ?? 90_000) / 1_000));
  const intervalS = Math.max(0.25, (input.params.intervalMs ?? 2_000) / 1_000);
  const since = input.params.since ?? Math.floor(Date.now() / 1_000) - 5;

  const scopeArgs = buildScopeArgs(
    input.params,
    `read incoming iMessage OTP for ${host || "preview sign-in"}`,
    `fill incoming SMS verification code on ${host || "preview page"}`,
  );
  const cliArgs = [
    ...scopeArgs,
    "--since",
    String(since),
    "--timeout",
    String(timeoutS),
    "--interval",
    String(intervalS),
  ];
  for (const kw of input.params.keywords ?? []) {
    cliArgs.push("--keyword", kw);
  }

  const { secretBytes } = await runOpWorkerSecurePipe({
    subcommand: "otp",
    args: cliArgs,
    threadId: input.threadId,
    timeoutMs: Math.max(30_000, timeoutS * 1_000 + 30_000),
  });

  let digits = "";
  try {
    digits = secretBytes.toString("utf8").trim();
  } finally {
    secretBytes.fill(0);
  }
  const digitsLength = digits.length;

  try {
    let boxCount = 0;
    let filled = false;
    let lastField: LocatedField | null = null;

    const splitBoxes = await locateSplitOtpBoxes(input.page);
    if (splitBoxes && splitBoxes.length >= digitsLength) {
      for (let i = 0; i < digitsLength; i++) {
        await splitBoxes[i]!.locator.fill(digits[i]!, { timeout: 3_000 });
        lastField = splitBoxes[i]!;
      }
      boxCount = digitsLength;
      filled = true;
    } else {
      const single = await findFirstVisibleEditable(input.page, [
        'input[autocomplete="one-time-code"]',
        'input[name*="otp" i]',
        'input[name*="code" i]',
        'input[name*="verification" i]',
        'input[id*="otp" i]',
        'input[id*="code" i]',
        'input[aria-label*="code" i]',
        'input[aria-label*="otp" i]',
        'input[type="tel"]',
        'input[type="number"]',
        'input[type="text"]',
      ]);
      if (single) {
        await single.locator.fill(digits, { timeout: 5_000 });
        boxCount = 1;
        filled = true;
        lastField = single;
      }
    }

    const originalFrameUrl = lastField?.frame.url() ?? originalUrl;
    let submitted = false;
    let navResult: { readonly url: string; readonly redirected: boolean } = {
      url: input.page.url(),
      redirected: input.page.url() !== originalUrl,
    };
    if (filled && input.params.submit !== false) {
      await new Promise((r) => setTimeout(r, 400));
      const frameNow = lastField?.frame.url() ?? input.page.url();
      if (input.page.url() === originalUrl && frameNow === originalFrameUrl) {
        submitted = await submitLoginForm(input.page, lastField);
        if (submitted) {
          navResult = await waitForPostSubmitNavigation(
            input.page,
            lastField,
            originalUrl,
            originalFrameUrl,
          );
        }
      } else {
        submitted = true;
        navResult = { url: input.page.url(), redirected: true };
      }
    }

    return {
      filled,
      boxCount,
      digitsLength,
      submitted,
      url: navResult.url,
      outcome: navResult.redirected ? "redirected" : filled ? "filled" : "no-fields",
    };
  } finally {
    digits = "";
  }
}
