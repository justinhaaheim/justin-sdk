/**
 * home-base-iprgd: a child-process call settles as failed at its deadline even
 * when the child's exit is never reported, with its program named, and never
 * as empty output (critical rule 7).
 *
 * Two layers. The helper is driven with a fake child whose exit never comes,
 * which is what Bun issue #45483 does to execFile's callback. The real cmux
 * runner is driven with a fake cmux that ignores the runner's SIGTERM, so no
 * exit arrives by the deadline through the real execFile path either.
 *
 * NEGATIVE CONTROLS (run 2026-11-18 on Bun 1.4.2, each restored after):
 * - The deadline timer without its `settle(input.late())`: the four
 *   deadline tests here failed on `Received: "still waiting"`, and the cmux
 *   test failed on its reason (the SIGKILL still ended the fake cmux, so
 *   execFile reported "timed out after 200 ms" instead of the deadline).
 * - The SIGKILL without its `reportedExited` guard: the two "never sent
 *   kill" tests failed on `expect(signals).toEqual([])`, receiving
 *   ["SIGKILL"].
 * Measured once in a scratch test, the same day: after a real `true` child's
 * exit event, spawn and execFile children both read exitCode 0 and
 * signalCode null, and kill('SIGKILL') returned false; a sleep killed by
 * SIGTERM read exitCode null, signalCode "SIGTERM", and kill() returned
 * false.
 *
 * THE RACE THE CMUX TEST HAD (home-base-giggn, fixed 2026-12-05). The fake cmux wrote its pid file, then set its trap, and the runner's kill came at 200 ms. On a loaded Mac sh can take longer than that to reach the trap line. The runner's SIGTERM then ended sh, execFile reported the kill, and the call settled as "cmux ping timed out after 200 ms" before the deadline could fire: an sdk:publish run on 2026-12-04 failed that way after 204 ms. The runner was not at fault: settleByDeadline sends its SIGKILL and settles in one timer callback, so once the trap holds, execFile's callback cannot slip between them. Now the fake sets its trap first and writes its pid file second, so the file proves the trap held before any SIGTERM could end sh; the kill comes at 2000 ms; and a call that the runner's own kill ended fails on a message naming that precondition, never on a retry or a skip.
 *
 * WHY 2000 MS (measured 2026-12-05 on Bun 1.4.5, while why-slow graded memory and CPU both severe: load average 95, 112.6 GB of process memory in 48 GB of RAM, 25.5 of 26.8 GB of swap used). 500 serial spawns of a `#!/bin/sh` that sets the trap and then echoes, each timed from the spawn call to the first byte of its stdout, which is an upper bound on start-to-trap. Four batches (100, 200, 100, and 100 more about 20 minutes later at load average 138): median 16.9, 12.9, 13.1 and 16.6 ms; p99 233.5, 145.7, 161 and 228.8 ms; slowest 233.5 ms, and three starts were past 200 ms. 2000 ms is 8.6 times the slowest start. In the same hour the unchanged test failed one of its two runs, after 239 ms, on the 2026-12-04 reason.
 *
 * NEGATIVE CONTROLS for that fix (run 2026-12-05 on Bun 1.4.5, each restored after):
 * - (a) The old fixture (pid file, then trap, kill at 200 ms) with `sleep 1` before the trap: the cmux test failed on its reason, receiving "cmux ping timed out after 200 ms: Command failed: …/cmux ping" after 217 ms. That is the 2026-12-04 failure, reproduced on purpose.
 * - (b) The new fixture with `sleep 1` before the trap: all 12 tests passed (7.7 s), so the 2000 ms kill absorbs a one-second start.
 * - (c) The new fixture with `sleep 3` before the trap, longer than the kill: the cmux test failed on the precondition, "precondition failed: the fake cmux did not reach its SIGTERM trap within killAtMs (2000 ms) … (pid file written: false; settled after 2017 ms; reason: cmux ping timed out after 2000 ms: …)".
 * - (d) The control above still holds with the new kill: without `settle(input.late())` in the deadline timer, the cmux test passed its precondition and failed on its reason after 7011 ms, receiving "cmux ping timed out after 2000 ms: …" (the deadline's SIGKILL ended the fake, and execFile reported it). The precondition only claims a call that settled BEFORE the deadline could fire, so a broken deadline is never blamed on a slow shell.
 */
import {afterEach, describe, expect, test} from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {
  EXIT_GRACE_MS,
  noExitReason,
  settleByDeadline,
} from '../src/exit-deadline';
import {realCmuxRunner} from '../src/thread/cmux';

const STILL_WAITING = 'still waiting';

/** The call's outcome, or STILL_WAITING when it has not settled within `ms`. */
async function within<T>(
  call: Promise<T>,
  ms: number,
): Promise<T | typeof STILL_WAITING> {
  return await Promise.race([
    call,
    Bun.sleep(ms).then(() => STILL_WAITING as typeof STILL_WAITING),
  ]);
}

function fakeChild(
  reported: {exitCode?: number | null; signalCode?: string | null} = {},
): {
  child: {
    exitCode?: number | null;
    kill: (signal?: NodeJS.Signals | number) => boolean;
    signalCode?: string | null;
  };
  signals: (NodeJS.Signals | number | undefined)[];
} {
  const signals: (NodeJS.Signals | number | undefined)[] = [];
  return {
    child: {
      ...reported,
      kill: (signal) => {
        signals.push(signal);
        return true;
      },
    },
    signals,
  };
}

describe('settleByDeadline', () => {
  test('a call whose exit never comes settles failed at the deadline, and its child gets SIGKILL', async () => {
    const {child, signals} = fakeChild();
    const started = performance.now();
    const outcome = await within(
      settleByDeadline<string>({
        deadlineMs: 50,
        late: () => 'failed: no exit',
        start: () => child,
      }),
      3000,
    );
    expect(outcome).toBe('failed: no exit');
    expect(performance.now() - started).toBeGreaterThanOrEqual(45);
    expect(signals).toEqual(['SIGKILL']);
  });

  test('a child with exitCode and signalCode both null is sent SIGKILL at the deadline', async () => {
    const {child, signals} = fakeChild({exitCode: null, signalCode: null});
    const outcome = await within(
      settleByDeadline<string>({
        deadlineMs: 30,
        late: () => 'failed: no exit',
        start: () => child,
      }),
      3000,
    );
    expect(outcome).toBe('failed: no exit');
    expect(signals).toEqual(['SIGKILL']);
  });

  test('a child already reported exited (exitCode set) is never sent kill, and the call still settles failed', async () => {
    // Bun #45483: the child was reaped and its exit emitted before anyone
    // listened. Its pid may belong to another process by now.
    const {child, signals} = fakeChild({exitCode: 0, signalCode: null});
    const outcome = await within(
      settleByDeadline<string>({
        deadlineMs: 30,
        late: () => 'failed: no exit',
        start: () => child,
      }),
      3000,
    );
    expect(outcome).toBe('failed: no exit');
    expect(signals).toEqual([]);
  });

  test('a child already reported killed (signalCode set) is never sent kill, and the call still settles failed', async () => {
    const {child, signals} = fakeChild({exitCode: null, signalCode: 'SIGTERM'});
    const outcome = await within(
      settleByDeadline<string>({
        deadlineMs: 30,
        late: () => 'failed: no exit',
        start: () => child,
      }),
      3000,
    );
    expect(outcome).toBe('failed: no exit');
    expect(signals).toEqual([]);
  });

  test('a call that settles first keeps its outcome; nothing is killed and the deadline never fires', async () => {
    const {child, signals} = fakeChild();
    let lateCalls = 0;
    const outcome = await settleByDeadline<string>({
      deadlineMs: 150,
      late: () => {
        lateCalls += 1;
        return 'failed: no exit';
      },
      start: (settle) => {
        setTimeout(() => settle('ok'), 10);
        return child;
      },
    });
    expect(outcome).toBe('ok');
    await Bun.sleep(250);
    expect(lateCalls).toBe(0);
    expect(signals).toEqual([]);
  });

  test('an exit reported after the deadline is ignored', async () => {
    let settleLater: ((outcome: string) => void) | null = null;
    const outcome = await settleByDeadline<string>({
      deadlineMs: 30,
      late: () => 'failed: no exit',
      start: (settle) => {
        settleLater = settle;
        return null;
      },
    });
    expect(outcome).toBe('failed: no exit');
    expect(() => settleLater?.('ok')).not.toThrow();
  });

  test('a call that settles while starting (the spawn threw) keeps that outcome', async () => {
    const outcome = await settleByDeadline<string>({
      deadlineMs: 30,
      late: () => 'failed: no exit',
      start: (settle) => {
        settle('failed: could not start');
        return null;
      },
    });
    expect(outcome).toBe('failed: could not start');
  });

  test('no deadline: the call waits for its own outcome', async () => {
    let lateCalls = 0;
    const outcome = await settleByDeadline<string>({
      deadlineMs: null,
      late: () => {
        lateCalls += 1;
        return 'failed: no exit';
      },
      start: (settle) => {
        setTimeout(() => settle('ok'), 60);
        return null;
      },
    });
    expect(outcome).toBe('ok');
    expect(lateCalls).toBe(0);
  });

  test('a start that throws rejects, rather than waiting for a deadline', async () => {
    let rejected: unknown = null;
    try {
      await settleByDeadline<string>({
        deadlineMs: 5000,
        late: () => 'failed: no exit',
        start: () => {
          throw new Error('spawn EPERM');
        },
      });
    } catch (error) {
      rejected = error;
    }
    expect(rejected instanceof Error && rejected.message).toBe('spawn EPERM');
  });
});

describe('noExitReason', () => {
  test('names what ran, the deadline and the kill', () => {
    expect(noExitReason('git status --porcelain', 35_000, 30_000)).toBe(
      'git status --porcelain gave no exit within 35 s (it was to be stopped at 30 s), so it counts as failed',
    );
    expect(noExitReason('bun cli.ts thread inbox', 300_000, null)).toBe(
      'bun cli.ts thread inbox gave no exit within 300 s, so it counts as failed',
    );
  });
});

describe('the real cmux runner, against a cmux that never exits', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, {force: true, recursive: true});
    }
  });

  function alive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  test('settles failed and timed out at its kill plus the grace, naming cmux, and the child is killed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'exit-deadline-'));
    dirs.push(dir);
    const pidFile = join(dir, 'cmux.pid');
    const fake = join(dir, 'cmux');
    // Ignores the runner's SIGTERM, and `exec` keeps that for sleep, so no exit is reported until the deadline's SIGKILL. The trap comes BEFORE the pid file: a SIGTERM that lands before the trap ends sh before it can write the file, so the file proves the trap held (home-base-giggn, header).
    writeFileSync(
      fake,
      `#!/bin/sh\ntrap '' TERM\necho $$ > ${JSON.stringify(pidFile)}\nexec sleep 60\n`,
    );
    chmodSync(fake, 0o755);
    const {CMUX_SOCKET_PATH: _socket, ...env} = process.env;
    // 8.6 times the slowest of 500 shell starts measured under severe strain (header).
    const killAtMs = 2000;
    const deadlineMs = killAtMs + EXIT_GRACE_MS;
    const started = performance.now();
    const call = await within(
      realCmuxRunner(killAtMs, {...env, CMUX_CLAUDE_HOOK_CMUX_BIN: fake})([
        'ping',
      ]),
      deadlineMs + 8000,
    );
    const elapsedMs = performance.now() - started;
    expect(call).not.toBe(STILL_WAITING);
    if (call === STILL_WAITING) return;
    // The precondition: the fake was holding its trap when the runner's own kill came at killAtMs, so only the deadline can end the call. A call the runner's kill ended before the deadline could fire never reached the path under test, and says so here rather than as a reason mismatch. A deadline that fires and still settles on the runner's reason (negative control (d)) is a real failure, and falls through to the reason assertion below.
    const reason = call.kind === 'failed' ? call.reason : null;
    const pidWritten = existsSync(pidFile);
    const endedByRunnerKill =
      reason != null &&
      reason.startsWith(`cmux ping timed out after ${killAtMs} ms`) &&
      elapsedMs < deadlineMs - 50;
    expect(
      pidWritten && !endedByRunnerKill,
      `precondition failed: the fake cmux did not reach its SIGTERM trap within killAtMs (${killAtMs} ms), so the runner's own kill ended it and the deadline path was not exercised (pid file written: ${String(pidWritten)}; settled after ${Math.round(elapsedMs)} ms; reason: ${String(reason)})`,
    ).toBe(true);
    expect(call.kind).toBe('failed');
    expect(call.kind === 'failed' && call.timedOut).toBe(true);
    expect(call.kind === 'failed' && call.reason).toBe(
      noExitReason('cmux ping', deadlineMs, killAtMs),
    );
    expect(elapsedMs).toBeGreaterThanOrEqual(deadlineMs - 50);
    const pid = Number(readFileSync(pidFile, 'utf8').trim());
    const deadline = Date.now() + 3000;
    while (alive(pid) && Date.now() < deadline) await Bun.sleep(25);
    expect(alive(pid)).toBe(false);
  }, 60_000);

  test('control: a cmux that answers is unaffected by the deadline', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'exit-deadline-'));
    dirs.push(dir);
    const fake = join(dir, 'cmux');
    writeFileSync(fake, '#!/bin/sh\necho PONG\n');
    chmodSync(fake, 0o755);
    const {CMUX_SOCKET_PATH: _socket, ...env} = process.env;
    const call = await realCmuxRunner(10_000, {
      ...env,
      CMUX_CLAUDE_HOOK_CMUX_BIN: fake,
    })(['ping']);
    expect(call).toEqual({kind: 'ok', stdout: 'PONG\n'});
  });
});
