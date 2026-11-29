/**
 * Whether a state that still says on, past its deadline, is overdue (second
 * fix round, home-base-9uobg.8, G4 and decision E10). Shared by the session
 * hook and the chores gate.
 *
 * The clock alone is not enough: on wake from sleep past the deadline, the
 * hooks and the missed chores tick run before the watchdog's next poll (it
 * polls every 30 s), and every session was told "its automatic resume did not
 * run" while the watchdog was about to resume (the 1:34pm incident's shape).
 * So past the grace, a live watchdog of this episode means the resume is due,
 * until OVERDUE_HARD_MS past the deadline, after which even a live watchdog
 * "has not finished".
 *
 * Not a heartbeat file: it needs disk writes (G1) and goes stale across sleep
 * the same way the clock does.
 *
 * Node builtins and `./state` only. The hook imports this file dynamically,
 * and only once the deadline and the grace have passed, so its no-state and
 * on-before-deadline paths still load only hook.ts and state.ts.
 */
import type {QuietEnv, QuietState} from './state';

import {spawnSync} from 'node:child_process';

import {OVERDUE_GRACE_MS, quietPsEnv} from './state';

/** Past the deadline by this much, a state still on is overdue even with a live watchdog (E10). */
export const OVERDUE_HARD_MS = 15 * 60 * 1000;

/** How long the liveness `ps` may take; a timed-out one is a failed one. */
const ALIVE_PS_TIMEOUT_MS = 10_000;

/**
 * What a state says about the automatic resume:
 * - `not-due`: off, or on before its deadline;
 * - `ending`: past the deadline, but within the grace, or within
 *   OVERDUE_HARD_MS with a live watchdog of this episode: the resume is due;
 * - `not-run`: past the grace and the watchdog is not alive (or could not be
 *   checked: the cautious verdict is the alarm);
 * - `not-finished`: past OVERDUE_HARD_MS with a live watchdog.
 */
export type QuietOverdue = 'ending' | 'not-due' | 'not-finished' | 'not-run';

/**
 * `alive` is called only past the deadline plus the grace. null (could not
 * check) counts as not alive.
 *
 * H3 (third fix round, home-base-9uobg.9, R3): with a live watchdog, the
 * OVERDUE_HARD_MS start at the later of the deadline and the Mac's last wake
 * (`wake`, called only then), because a Mac that slept through the deadline
 * runs its hooks before the watchdog's next poll. A wake time that cannot be
 * read (null), or one later than now, falls back to the deadline: the alarm
 * side.
 */
export function quietOverdue(
  state: QuietState,
  nowMs: number,
  alive: () => boolean | null,
  wake: () => number | null,
): QuietOverdue {
  const deadlineMs = Date.parse(state.deadline);
  // A deadline that is not a time: `<` is false, so it reads as past, the alarm side.
  if (!state.on || nowMs < deadlineMs) return 'not-due';
  if (nowMs < deadlineMs + OVERDUE_GRACE_MS) return 'ending';
  if (alive() !== true) return 'not-run';
  const wakeMs = wake();
  const from =
    wakeMs != null && wakeMs > deadlineMs && wakeMs <= nowMs
      ? wakeMs
      : deadlineMs;
  return nowMs < from + OVERDUE_HARD_MS ? 'ending' : 'not-finished';
}

/** How long the wake-time `sysctl` may take; a timed-out one is unreadable. */
const WAKE_TIMEOUT_MS = 10_000;

/**
 * `sysctl -n kern.waketime` as milliseconds since the epoch, or null. Measured
 * 2026-11-28 on Darwin 27.2.0, outside the Claude Code sandbox: `{ sec =
 * 1795856310, usec = 149655 } Sat Nov 28 00:58:30 2026` (the date is local
 * time; only `sec` and `usec` are read). Inside the sandbox it exits 1 with
 * "Operation not permitted". `sec = 0` (no wake since boot) is null.
 */
export function parseWakeTime(stdout: string): number | null {
  const match = /\{\s*sec\s*=\s*(\d+),\s*usec\s*=\s*(\d+)\s*\}/u.exec(stdout);
  if (match?.[1] == null || match[2] == null) return null;
  const sec = Number(match[1]);
  const usec = Number(match[2]);
  if (!Number.isSafeInteger(sec) || sec <= 0 || !(usec < 1_000_000)) {
    return null;
  }
  return sec * 1000 + Math.floor(usec / 1000);
}

export type WakeRunner = () => AlivePsOutput;

function realWakeRun(): AlivePsOutput {
  const run = spawnSync('/usr/sbin/sysctl', ['-n', 'kern.waketime'], {
    encoding: 'utf8',
    timeout: WAKE_TIMEOUT_MS,
  });
  return {
    error: run.error,
    signal: run.signal,
    status: run.status,
    stdout: run.stdout ?? '',
  };
}

/** The Mac's last wake (H3), or null when it cannot be read. Never throws. */
export function readWakeTime(run: WakeRunner = realWakeRun): number | null {
  let out: AlivePsOutput;
  try {
    out = run();
  } catch {
    return null;
  }
  if (out.error != null || out.signal != null || out.status !== 0) return null;
  return parseWakeTime(out.stdout);
}

/** Whether a process's args are this episode's watchdog (`quiet watchdog --episode <id>`). */
export function isWatchdogArgs(args: string | null, episode: string): boolean {
  return args?.includes(`watchdog --episode ${episode}`) === true;
}

export interface AlivePsOutput {
  error: Error | null | undefined;
  signal: NodeJS.Signals | null;
  status: number | null;
  stdout: string;
}

export type AlivePsRunner = (args: string[], env: QuietEnv) => AlivePsOutput;

function realRun(args: string[], env: QuietEnv): AlivePsOutput {
  const run = spawnSync('ps', args, {
    encoding: 'utf8',
    env: quietPsEnv(env),
    timeout: ALIVE_PS_TIMEOUT_MS,
  });
  return {
    error: run.error,
    signal: run.signal,
    status: run.status,
    stdout: run.stdout ?? '',
  };
}

/**
 * Whether the state's watchdog is alive: `ps -o pid=,args= -p <self>,<pid>`
 * lists its pid with args naming this episode. null when `ps` failed, timed
 * out, or did not list this process itself (the sandbox refuses `ps`).
 */
export function readWatchdogAlive(
  env: QuietEnv,
  state: QuietState,
  selfPid: number = process.pid,
  run: AlivePsRunner = realRun,
): boolean | null {
  const pid = state.watchdogPid;
  if (pid == null) return false;
  let out: AlivePsOutput;
  try {
    out = run(['-o', 'pid=,args=', '-p', `${selfPid},${pid}`], env);
  } catch {
    return null;
  }
  if (out.error != null || out.signal != null) return null;
  const args = new Map<number, string>();
  for (const line of out.stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(.*)$/u.exec(line);
    if (match?.[1] == null) continue;
    args.set(Number(match[1]), match[2] ?? '');
  }
  if (!args.has(selfPid)) return null;
  return isWatchdogArgs(args.get(pid) ?? null, state.episode);
}
