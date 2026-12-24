/**
 * The justin-loop e2e's assertions, replayed over a hand-built recording
 * (home-base-4k2kc.3, K7 of home-base-4k2kc).
 *
 * No successful scenario-A recording existed when `--keep-final-session` was
 * added to scenario A, so the first real-token run would otherwise have been
 * the first time the new checks ever ran. tests/fixtures/e2e-justin-loop/
 * scenario-a-kept is a recording in exactly the shape the script writes, for a
 * run in which session 1 was stopped and session 2 was kept. Every check passes
 * on it, and each doctored copy below turns exactly ONE check red: the
 * negative control of that check, repeatable on every `bun run test`.
 *
 * Nothing here runs `claude`. The assertions are the script's own functions,
 * imported; the two `--replay` runs spawn only the script, which spawns
 * nothing on that path.
 */

import {afterAll, describe, expect, test} from 'bun:test';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stripVTControlCharacters} from 'node:util';

import {
  type Artifacts,
  type ArtifactsMeta,
  type Check,
  checksFor,
  loadArtifacts,
  PRE_CLEANUP_LISTING_FILE,
  recordArtifacts,
  runnerArgs,
} from '../scripts/e2e-justin-loop';
import {
  captureAgents,
  type ClaudeCall,
} from '../scripts/e2e-justin-loop-agents';

const FIXTURE = join(
  import.meta.dirname,
  'fixtures',
  'e2e-justin-loop',
  'scenario-a-kept',
);
const SCRIPT = join(import.meta.dirname, '..', 'scripts', 'e2e-justin-loop.ts');

const KEPT_FULL = 'b7e2d402-3f9a-4b6d-8c21-6e0d4a9f7b02';
const KEPT_SHORT = 'b7e2d402';

/** The four checks K7 is about, by their exact names. */
const SESSION_1_GONE = 'session 1 was CONFIRMED gone before the run moved on';
const SESSION_2_KEPT =
  'session 2 was KEPT: its ledger row says stopOutcome kept (--keep-final-session)';
const SESSION_2_LISTED =
  'session 2 is still in `claude agents` after the runner exited, before the cleanup (K7)';
const KEPT_LINE =
  'the run summary names the kept session and the command that stops it';
const SWEEP_CLEAN =
  'no fixture session rows remain in `claude agents --all` after cleanup';

const scratch = mkdtempSync(join(tmpdir(), 'e2e-replay-'));
afterAll(() => {
  rmSync(scratch, {force: true, recursive: true});
});

let copies = 0;

/** A copy of the passing recording, doctored by `edit`, read back. */
function doctored(edit: (dir: string) => void): {
  artifacts: Artifacts;
  dir: string;
} {
  copies += 1;
  const dir = join(scratch, `copy-${copies}`);
  cpSync(FIXTURE, dir, {recursive: true});
  edit(dir);
  return {artifacts: loadArtifacts(dir), dir};
}

/** Rewrite one row of a .jsonl artifact. */
function editJsonl(
  path: string,
  index: number,
  edit: (row: Record<string, unknown>) => void,
): void {
  const lines = readFileSync(path, 'utf-8')
    .split('\n')
    .filter((l) => l.trim() !== '');
  const row = JSON.parse(lines[index] ?? 'null') as Record<string, unknown>;
  edit(row);
  lines[index] = JSON.stringify(row);
  writeFileSync(path, `${lines.join('\n')}\n`);
}

function editJson(path: string, edit: (value: unknown) => unknown): void {
  const value = JSON.parse(readFileSync(path, 'utf-8')) as unknown;
  writeFileSync(path, `${JSON.stringify(edit(value), null, 2)}\n`);
}

function red(checks: Check[]): string[] {
  return checks.filter((c) => !c.ok).map((c) => c.name);
}

function detailOf(checks: Check[], name: string): string {
  return checks.find((c) => c.name === name)?.detail ?? '(no such check)';
}

describe('the hand-built passing recording', () => {
  test('passes every scenario-A check, the K7 ones included', () => {
    const checks = checksFor(loadArtifacts(FIXTURE));
    expect(red(checks)).toEqual([]);
    const names = checks.map((c) => c.name);
    for (const name of [
      SESSION_1_GONE,
      SESSION_2_KEPT,
      SESSION_2_LISTED,
      KEPT_LINE,
      SWEEP_CLEAN,
    ]) {
      expect(names).toContain(name);
    }
    expect(checks).toHaveLength(17);
    expect(detailOf(checks, SESSION_2_LISTED)).toContain(
      `${KEPT_SHORT} (session ${KEPT_FULL}) is listed by \`claude agents --json\``,
    );
  });
});

describe('each doctored copy turns exactly one check red', () => {
  test('session 1 not verified gone: only the session-1 check', () => {
    const {artifacts} = doctored((dir) => {
      editJsonl(join(dir, 'runs.jsonl'), 0, (row) => {
        row.stopOutcome = 'unverified';
      });
    });
    expect(red(checksFor(artifacts))).toEqual([SESSION_1_GONE]);
  });

  test('session 2 stopped instead of kept: only the kept check', () => {
    const {artifacts} = doctored((dir) => {
      editJsonl(join(dir, 'runs.jsonl'), 1, (row) => {
        row.stopOutcome = 'stopped';
      });
    });
    const checks = checksFor(artifacts);
    expect(red(checks)).toEqual([SESSION_2_KEPT]);
    expect(detailOf(checks, SESSION_2_KEPT)).toBe('stopOutcome = stopped');
  });

  test('session 2 absent from the pre-cleanup listing: only the listing check', () => {
    const {artifacts} = doctored((dir) => {
      editJson(join(dir, PRE_CLEANUP_LISTING_FILE), (value) => {
        const capture = value as {rows: {id?: string}[]};
        capture.rows = capture.rows.filter((r) => r.id !== KEPT_SHORT);
        return capture;
      });
    });
    const checks = checksFor(artifacts);
    expect(red(checks)).toEqual([SESSION_2_LISTED]);
    expect(detailOf(checks, SESSION_2_LISTED)).toContain(
      `${KEPT_SHORT} (session ${KEPT_FULL}) is NOT in \`claude agents --json\``,
    );
  });

  test('the listed row is another session (its full id differs): only the listing check', () => {
    const {artifacts} = doctored((dir) => {
      editJson(join(dir, PRE_CLEANUP_LISTING_FILE), (value) => {
        const capture = value as {rows: {id?: string; sessionId?: string}[]};
        for (const row of capture.rows) {
          if (row.id === KEPT_SHORT) {
            row.sessionId = 'b7e2d402-0000-4000-8000-000000000000';
          }
        }
        return capture;
      });
    });
    const checks = checksFor(artifacts);
    expect(red(checks)).toEqual([SESSION_2_LISTED]);
    expect(detailOf(checks, SESSION_2_LISTED)).toContain(
      `not the ledger's ${KEPT_FULL}`,
    );
  });

  test('no kept line in the run summary: only the summary check', () => {
    const {artifacts} = doctored((dir) => {
      const path = join(dir, 'stdout.txt');
      const text = readFileSync(path, 'utf-8')
        .split('\n')
        .filter((l) => !l.startsWith('  kept '))
        .join('\n');
      writeFileSync(path, text);
    });
    const checks = checksFor(artifacts);
    expect(red(checks)).toEqual([KEPT_LINE]);
    expect(detailOf(checks, KEPT_LINE)).toBe(
      'no `kept` line in the run summary',
    );
  });

  test('a kept line that tells you to stop the SHORT id: only the summary check', () => {
    const {artifacts} = doctored((dir) => {
      const path = join(dir, 'stdout.txt');
      writeFileSync(
        path,
        readFileSync(path, 'utf-8').replace(
          `Stop it with: claude stop ${KEPT_FULL}`,
          `Stop it with: claude stop ${KEPT_SHORT}`,
        ),
      );
    });
    expect(red(checksFor(artifacts))).toEqual([KEPT_LINE]);
  });

  test('the sweep left the kept session behind: only the leftover check', () => {
    const {artifacts} = doctored((dir) => {
      editJson(join(dir, 'meta.json'), (value) => {
        const meta = value as {sweep: {leftover: string[]}};
        meta.sweep.leftover = [`${KEPT_SHORT} 2026-12-18 14:00 e2eak7q2xm-2`];
        return meta;
      });
    });
    expect(red(checksFor(artifacts))).toEqual([SWEEP_CLEAN]);
  });
});

describe('a pre-cleanup listing that was not measured is never "nothing listed"', () => {
  test('a recording made before K7 (no artifact) fails the listing check by name, saying it is missing', () => {
    const {artifacts} = doctored((dir) => {
      unlinkSync(join(dir, PRE_CLEANUP_LISTING_FILE));
    });
    const checks = checksFor(artifacts);
    expect(artifacts.preCleanup).toEqual({
      file: PRE_CLEANUP_LISTING_FILE,
      kind: 'missing',
    });
    expect(red(checks)).toEqual([SESSION_2_LISTED]);
    expect(detailOf(checks, SESSION_2_LISTED)).toContain(
      `the recording has no ${PRE_CLEANUP_LISTING_FILE}`,
    );
  });

  test('a capture that failed when the run took it fails the listing check, with its reason', () => {
    const {artifacts} = doctored((dir) => {
      writeFileSync(
        join(dir, PRE_CLEANUP_LISTING_FILE),
        `${JSON.stringify({command: 'claude agents --json', ok: false, reason: 'claude agents --json exited 1'}, null, 2)}\n`,
      );
    });
    const checks = checksFor(artifacts);
    expect(artifacts.preCleanup.kind).toBe('failed');
    expect(red(checks)).toEqual([SESSION_2_LISTED]);
    expect(detailOf(checks, SESSION_2_LISTED)).toBe(
      'the pre-cleanup listing could NOT be read: claude agents --json failed when the run took it: claude agents --json exited 1',
    );
  });

  test('an artifact that is not JSON fails the listing check, saying so', () => {
    const {artifacts} = doctored((dir) => {
      writeFileSync(
        join(dir, PRE_CLEANUP_LISTING_FILE),
        '{"ok": true, "rows": [',
      );
    });
    const checks = checksFor(artifacts);
    expect(red(checks)).toEqual([SESSION_2_LISTED]);
    expect(detailOf(checks, SESSION_2_LISTED)).toContain(
      `${PRE_CLEANUP_LISTING_FILE} is not JSON`,
    );
  });

  test('a listing that was read and holds nothing fails too: the kept session is not in it', () => {
    const {artifacts} = doctored((dir) => {
      writeFileSync(
        join(dir, PRE_CLEANUP_LISTING_FILE),
        `${JSON.stringify({command: 'claude agents --json', ok: true, rows: []}, null, 2)}\n`,
      );
    });
    const checks = checksFor(artifacts);
    expect(artifacts.preCleanup.kind).toBe('listed');
    expect(red(checks)).toEqual([SESSION_2_LISTED]);
    expect(detailOf(checks, SESSION_2_LISTED)).toContain(
      'which listed no session with an id',
    );
  });
});

describe('captureAgents: what the e2e records as the pre-cleanup listing (K7)', () => {
  const answering =
    (result: ReturnType<ClaudeCall>): ClaudeCall =>
    () =>
      result;

  test('reads the LIVE listing and keeps every row raw, id-less ones included', () => {
    const rows = [
      {cwd: '/x', kind: 'interactive', name: '', pid: 1, sessionId: 'int-1'},
      {id: KEPT_SHORT, kind: 'background', sessionId: KEPT_FULL, state: 'done'},
    ];
    const calls: string[][] = [];
    const call: ClaudeCall = (args) => {
      calls.push([...args]);
      return {error: null, status: 0, stdout: JSON.stringify(rows)};
    };
    expect(captureAgents(call, false)).toEqual({
      command: 'claude agents --json',
      ok: true,
      rows,
    });
    expect(calls).toEqual([['agents', '--json']]);
  });

  test('a call that exits non-zero is a failure with its reason, never an empty listing', () => {
    expect(
      captureAgents(answering({error: null, status: 1, stdout: '[]'}), false),
    ).toEqual({
      command: 'claude agents --json',
      ok: false,
      reason: 'claude agents --json exited 1',
    });
  });

  test('a call that could not run, or printed no JSON array, is a failure too', () => {
    const notRun = captureAgents(
      answering({error: 'spawn claude ENOENT', status: null, stdout: ''}),
      false,
    );
    expect(notRun.ok ? '' : notRun.reason).toBe(
      'claude agents --json could not run: spawn claude ENOENT',
    );
    const notArray = captureAgents(
      answering({error: null, status: 0, stdout: '{"rows": []}'}),
      false,
    );
    expect(notArray.ok ? '' : notArray.reason).toBe(
      'claude agents --json did not return an array',
    );
    const garbage = captureAgents(
      answering({error: null, status: 0, stdout: 'not json'}),
      false,
    );
    expect(garbage.ok ? '' : garbage.reason).toContain(
      'claude agents --json was unparseable',
    );
  });
});

describe('recordArtifacts: what a real run writes, read back by --replay (K7)', () => {
  /**
   * Lay the hand-built recording out the way a finished run leaves it (the
   * fixture's beads in its repo, the ledger in its state dir), record it the
   * way a real run does, and return what the replay reads back.
   */
  function recordFrom(preCleanup: ReturnType<typeof captureAgents>): {
    artifacts: Artifacts;
    dir: string;
  } {
    copies += 1;
    const root = join(scratch, `run-${copies}`);
    const fixture = {repo: join(root, 'repo'), stateDir: join(root, 'state')};
    mkdirSync(join(fixture.repo, '.beads'), {recursive: true});
    mkdirSync(fixture.stateDir, {recursive: true});
    cpSync(
      join(FIXTURE, 'issues.jsonl'),
      join(fixture.repo, '.beads', 'issues.jsonl'),
    );
    cpSync(join(FIXTURE, 'runs.jsonl'), join(fixture.stateDir, 'runs.jsonl'));
    const meta = JSON.parse(
      readFileSync(join(FIXTURE, 'meta.json'), 'utf-8'),
    ) as ArtifactsMeta;
    const dir = join(root, 'recording');
    recordArtifacts(
      dir,
      meta,
      fixture,
      {
        exitCode: 0,
        stderr: '',
        stdout: readFileSync(join(FIXTURE, 'stdout.txt'), 'utf-8'),
        timedOut: false,
        wallMs: meta.wallMs,
      },
      preCleanup,
    );
    return {artifacts: loadArtifacts(dir), dir};
  }

  const recordedRows = (
    JSON.parse(
      readFileSync(join(FIXTURE, PRE_CLEANUP_LISTING_FILE), 'utf-8'),
    ) as {rows: unknown[]}
  ).rows;

  test('a listing that was read is written raw, and its replay passes every check', () => {
    const {artifacts, dir} = recordFrom(
      captureAgents(
        () => ({error: null, status: 0, stdout: JSON.stringify(recordedRows)}),
        false,
      ),
    );
    expect(red(checksFor(artifacts))).toEqual([]);
    expect(
      JSON.parse(readFileSync(join(dir, PRE_CLEANUP_LISTING_FILE), 'utf-8')),
    ).toEqual({command: 'claude agents --json', ok: true, rows: recordedRows});
  });

  test('a capture that failed is written as a failure, and its replay fails the listing check with the reason', () => {
    const {artifacts, dir} = recordFrom(
      captureAgents(() => ({error: null, status: 1, stdout: ''}), false),
    );
    const checks = checksFor(artifacts);
    expect(
      JSON.parse(readFileSync(join(dir, PRE_CLEANUP_LISTING_FILE), 'utf-8')),
    ).toEqual({
      command: 'claude agents --json',
      ok: false,
      reason: 'claude agents --json exited 1',
    });
    expect(red(checks)).toEqual([SESSION_2_LISTED]);
    expect(detailOf(checks, SESSION_2_LISTED)).toContain(
      'claude agents --json exited 1',
    );
  });
});

describe('the runner argv (K7)', () => {
  const fixture = {repo: '/r/repo', stateDir: '/r/state'};
  const opts = {model: 'haiku', permissionMode: 'auto', settleMin: 0};

  test('scenario A passes --keep-final-session, once; scenario B does not', () => {
    const a = runnerArgs('a', fixture, 'e2easlug01', opts);
    const b = runnerArgs('b', fixture, 'e2ebslug01', opts);
    expect(a.filter((arg) => arg === '--keep-final-session')).toHaveLength(1);
    expect(b).not.toContain('--keep-final-session');
    expect(a).toContain('--max-sessions=3');
    expect(b).toContain('--max-sessions=1');
  });
});

describe('`bun run e2e:justin-loop --replay` itself', () => {
  function replay(dir: string): {exitCode: number; out: string} {
    const run = Bun.spawnSync([process.execPath, SCRIPT, `--replay=${dir}`], {
      env: {...process.env, NO_COLOR: '1'},
    });
    return {
      exitCode: run.exitCode,
      // The script colours its output whatever NO_COLOR says.
      out: stripVTControlCharacters(
        `${run.stdout.toString()}${run.stderr.toString()}`,
      ),
    };
  }

  test('passes the hand-built recording: exit 0, 17/17', () => {
    const {exitCode, out} = replay(FIXTURE);
    expect(out).toContain('17/17 checks passed');
    expect(exitCode).toBe(0);
  });

  test('fails a recording without the pre-cleanup listing: exit 1, that check named', () => {
    const {dir} = doctored((d) => {
      unlinkSync(join(d, PRE_CLEANUP_LISTING_FILE));
    });
    const {exitCode, out} = replay(dir);
    expect(out).toContain(`FAIL  ${SESSION_2_LISTED}`);
    expect(out).toContain(`the recording has no ${PRE_CLEANUP_LISTING_FILE}`);
    expect(out).toContain('16/17 checks passed');
    expect(exitCode).toBe(1);
  });
});
