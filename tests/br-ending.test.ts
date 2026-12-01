/**
 * How a spawned br ended (home-base-1cyif C1): `brOutcomeOfSpawn`, the one
 * function `spawnBr` builds every outcome with, fed what `spawnSync` returns
 * for REAL processes ended each way (a timeout, the output limit, a signal,
 * an exit of its own, never started). No br runs here: the endings are those
 * of `/bin/sh` and `/bin/sleep`, which is what `spawnSync` reports for br too.
 * The relay's reading of them is in thread-question-relay.test.ts.
 */
import {afterEach, describe, expect, test} from 'bun:test';
import {spawnSync} from 'child_process';
import {chmodSync, writeFileSync} from 'fs';
import {join} from 'path';

import {
  BR_SPAWN_TIMEOUT_MS,
  type BrFailed,
  brFailureMayHaveWritten,
  brOutcomeOfSpawn,
  saysBeadsLocked,
} from '../src/beads/br';
import {createSandbox, type Sandbox} from './sandbox';

const sandboxes: Sandbox[] = [];
afterEach(() => {
  while (sandboxes.length > 0) sandboxes.pop()?.cleanup();
});

function sh(script: string, options: {maxBuffer?: number} = {}) {
  return spawnSync('/bin/sh', ['-c', script], {encoding: 'utf-8', ...options});
}

function failed(ending: BrFailed['ending']): BrFailed {
  return {
    command: 'br close x',
    detail: [],
    ending,
    kind: 'failed',
    reason: 'r',
  };
}

// NEGATIVE CONTROLS, run 2026-12-01 (each restored after):
// NC1: the error branch of `brEndingOf` returning 'exited' for every code
//   not in NOT_STARTED_CODES failed the deadline, output-limit and unknown
//   error tests on `expect(out.ending).toBe('stopped')` (received "exited").
// NC2 and NC3, run together: NOT_STARTED_CODES emptied failed the ENOENT and
//   EACCES tests on `toBe('notStarted')` (received "stopped"), and `status
//   == null` read as `exited` failed the signal test (received "exited").
// NC4: `brFailureMayHaveWritten` returning `failed.ending === 'stopped'`
//   (absent read as "did not write") failed the last test on the absent case.
describe('brOutcomeOfSpawn tells the three endings apart (home-base-1cyif C1)', () => {
  test('exited on its own, non-zero: exited, and the reason is unchanged', () => {
    const out = brOutcomeOfSpawn(
      sh('echo "Error: Issue not found" >&2; exit 3'),
    ).outcome;
    expect(out.ok).toBe(false);
    expect(out.ending).toBe('exited');
    expect(out.reason).toBe('br exited 3: Error: Issue not found');
  });

  test('exit 0: ok, exited', () => {
    const out = brOutcomeOfSpawn(sh('echo done')).outcome;
    expect(out).toMatchObject({ending: 'exited', ok: true, stdout: 'done\n'});
  });

  test('killed at the deadline (ETIMEDOUT): stopped, and still says "br timed out" for saysBeadsLocked', () => {
    const proc = spawnSync('/bin/sleep', ['5'], {
      encoding: 'utf-8',
      timeout: 200,
    });
    // What Bun reports, measured: the premise of this test.
    expect((proc.error as {code?: string} | undefined)?.code).toBe('ETIMEDOUT');
    const out = brOutcomeOfSpawn(proc).outcome;
    expect(out.ending).toBe('stopped');
    expect(out.reason).toBe(
      `br timed out after ${BR_SPAWN_TIMEOUT_MS / 1000} s`,
    );
    expect(saysBeadsLocked(out.reason ?? '')).toBe(true);
  });

  test('stopped at the output limit (ENOBUFS): stopped, and never "could not run"', () => {
    const proc = sh('head -c 200000 /dev/zero; sleep 2', {maxBuffer: 1000});
    expect((proc.error as {code?: string} | undefined)?.code).toBe('ENOBUFS');
    const out = brOutcomeOfSpawn(proc).outcome;
    expect(out.ending).toBe('stopped');
    expect(out.reason).toStartWith(
      'br was stopped at the output limit of 16 MB',
    );
    expect(out.reason).not.toContain('could not run');
  });

  test('killed by a signal: stopped', () => {
    const out = brOutcomeOfSpawn(sh('kill -9 $$')).outcome;
    expect(out.ending).toBe('stopped');
    expect(out.reason).toBe('br was killed (SIGKILL)');
  });

  test('not on PATH (ENOENT): notStarted', () => {
    const sb = createSandbox();
    sandboxes.push(sb);
    const proc = spawnSync('br-not-here-1cyif', [], {
      encoding: 'utf-8',
      env: {PATH: sb.path},
    });
    expect((proc.error as {code?: string} | undefined)?.code).toBe('ENOENT');
    const out = brOutcomeOfSpawn(proc).outcome;
    expect(out.ending).toBe('notStarted');
    expect(out.reason).toStartWith('br could not run: ');
  });

  test('not executable (EACCES): notStarted', () => {
    const sb = createSandbox();
    sandboxes.push(sb);
    const file = join(sb.path, 'br');
    writeFileSync(file, '#!/bin/sh\nexit 0\n');
    chmodSync(file, 0o644);
    const proc = spawnSync(file, [], {encoding: 'utf-8'});
    expect((proc.error as {code?: string} | undefined)?.code).toBe('EACCES');
    expect(brOutcomeOfSpawn(proc).outcome.ending).toBe('notStarted');
  });

  test('an unknown spawn error is stopped, never notStarted or exited', () => {
    const error = Object.assign(new Error('spawnSync br EWHATEVER'), {
      code: 'EWHATEVER',
    });
    const out = brOutcomeOfSpawn({
      error,
      signal: null,
      status: null,
      stderr: '',
      stdout: '',
    }).outcome;
    expect(out.ending).toBe('stopped');
    expect(out.reason).toContain('whether it started is unknown');
  });

  test('brFailureMayHaveWritten: only exited and notStarted are "did not write"; stopped and unknown may have', () => {
    expect(brFailureMayHaveWritten(failed('exited'))).toBe(false);
    expect(brFailureMayHaveWritten(failed('notStarted'))).toBe(false);
    expect(brFailureMayHaveWritten(failed('stopped'))).toBe(true);
    expect(brFailureMayHaveWritten(failed(undefined))).toBe(true);
  });
});
