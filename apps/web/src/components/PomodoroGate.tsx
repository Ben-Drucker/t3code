import { useEffect, useState } from "react";
import { resolvePrimaryEnvironmentHttpUrl } from "../environments/primary/target";

type PomodoroStatus =
  | { readonly active: false; readonly serverNow: number }
  | {
      readonly active: true;
      readonly phase: "locked" | "available";
      readonly phaseEndsAt: number;
      readonly endsAt: number;
      readonly serverNow: number;
    };

interface Snapshot {
  readonly status: PomodoroStatus;
  readonly skew: number;
}

let snapshot: Snapshot | null = null;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;

const POLL_MS = 15_000;

async function refresh() {
  clearTimeout(timer);
  let next = POLL_MS;
  try {
    const response = await fetch(resolvePrimaryEnvironmentHttpUrl("/api/pomodoro"), {
      credentials: "include",
    });
    const status = (await response.json()) as PomodoroStatus;
    snapshot = { status, skew: status.serverNow - Date.now() };
    if (status.active) next = Math.min(next, status.phaseEndsAt - status.serverNow + 250);
  } catch {
    // Keep the last known state; a lock must not drop because the server is unreachable.
  }
  for (const listener of listeners) listener();
  timer = setTimeout(() => void refresh(), Math.max(next, 250));
}

function usePomodoro():
  | (Extract<PomodoroStatus, { active: true }> & { readonly remainingMs: number })
  | null {
  const [now, setNow] = useState(() => Date.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the server's pomodoro timer and ticks the countdown once a second.
  useEffect(() => {
    const listener = () => setNow(Date.now());
    listeners.add(listener);
    if (listeners.size === 1) void refresh();
    const interval = setInterval(listener, 1000);
    return () => {
      listeners.delete(listener);
      clearInterval(interval);
      if (listeners.size === 0) clearTimeout(timer);
    };
  }, []);
  if (snapshot === null || !snapshot.status.active) return null;
  const remainingMs = snapshot.status.phaseEndsAt - (now + snapshot.skew);
  if (remainingMs <= 0) return null;
  return { ...snapshot.status, remainingMs };
}

const formatRemaining = (ms: number) => {
  const total = Math.ceil(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
    : `${minutes}:${seconds}`;
};

/** Countdown to the next lock, shown in the sidebar footer while T3 Code is available. */
export function PomodoroSidebarCountdown() {
  const pomodoro = usePomodoro();
  if (pomodoro === null || pomodoro.phase !== "available") return null;
  const seconds = Math.ceil(pomodoro.remainingMs / 1000);
  const warning = seconds <= 60;
  // From 60s to 50s it alternates black and red each second, then stays red.
  const black = warning && seconds > 50 && seconds % 2 === 0;
  return (
    <span
      className={`px-1.5 font-mono text-xs tabular-nums ${
        black ? "text-black" : warning ? "text-destructive" : "text-muted-foreground"
      }`}
    >
      {formatRemaining(pomodoro.remainingMs)}
    </span>
  );
}

/** Covers the whole window while the pomodoro is in its locked phase. */
export function PomodoroLockOverlay() {
  const pomodoro = usePomodoro();
  const locked = pomodoro !== null && pomodoro.phase === "locked";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- blocks window-level keyboard shortcuts while locked.
  useEffect(() => {
    if (!locked) return;
    const block = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    (document.activeElement as HTMLElement | null)?.blur();
    window.addEventListener("keydown", block, true);
    return () => window.removeEventListener("keydown", block, true);
  }, [locked]);
  if (!locked) return null;
  return (
    <div className="fixed inset-0 z-[2147483647] flex items-center justify-center bg-black text-white">
      <span className="font-mono text-7xl tabular-nums">
        {formatRemaining(pomodoro.remainingMs)}
      </span>
    </div>
  );
}
