import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import * as ServerConfig from "./config.ts";

const POMODORO_PATH = "/api/pomodoro";

interface PomodoroState {
  readonly lockedMs: number;
  readonly availableMs: number;
  readonly startedAt: number;
  readonly endsAt: number;
  readonly bootAt: number;
}

export type PomodoroStatus =
  | { readonly active: false; readonly serverNow: number }
  | {
      readonly active: true;
      readonly phase: "locked" | "available";
      readonly phaseEndsAt: number;
      readonly endsAt: number;
      readonly serverNow: number;
    };

// Uptime survives sleep, so only a real reboot moves the boot time.
const bootAt = () => Date.now() - NodeOS.uptime() * 1000;
const BOOT_TOLERANCE_MS = 120_000;

const statePath = (stateDir: string) => NodePath.join(stateDir, "pomodoro.json");

const readState = (stateDir: string): PomodoroState | null => {
  const file = statePath(stateDir);
  let state: PomodoroState;
  try {
    state = JSON.parse(NodeFS.readFileSync(file, "utf8")) as PomodoroState;
  } catch {
    return null;
  }
  if (Math.abs(bootAt() - state.bootAt) > BOOT_TOLERANCE_MS || Date.now() >= state.endsAt) {
    NodeFS.rmSync(file, { force: true });
    return null;
  }
  return state;
};

const pomodoroStatus = (stateDir: string): PomodoroStatus => {
  const now = Date.now();
  const state = readState(stateDir);
  if (state === null) return { active: false, serverNow: now };
  const cycle = state.lockedMs + state.availableMs;
  const cycleStart = now - ((now - state.startedAt) % cycle);
  const locked = now < cycleStart + state.lockedMs;
  const phaseEnd = locked ? cycleStart + state.lockedMs : cycleStart + cycle;
  return {
    active: true,
    phase: locked ? "locked" : "available",
    phaseEndsAt: Math.min(phaseEnd, state.endsAt),
    endsAt: state.endsAt,
    serverNow: now,
  };
};

export const startPomodoro = (
  stateDir: string,
  input: { readonly lockedMs: number; readonly availableMs: number; readonly endsAt: number },
): PomodoroStatus | "active" => {
  if (readState(stateDir) !== null) return "active";
  const state: PomodoroState = { ...input, startedAt: Date.now(), bootAt: bootAt() };
  NodeFS.mkdirSync(stateDir, { recursive: true });
  NodeFS.writeFileSync(statePath(stateDir), JSON.stringify(state));
  return pomodoroStatus(stateDir);
};

export const layerPomodoroRoute = HttpRouter.add(
  "GET",
  POMODORO_PATH,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    return yield* HttpServerResponse.json(pomodoroStatus(config.stateDir));
  }),
);
