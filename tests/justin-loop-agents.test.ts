/**
 * `claude agents --json` rows the runner cannot read (home-base-685h F7).
 *
 * A row without a usable `id` used to become `{id: ''}`: a rule-7 sentinel that
 * is also a legal string, so a malformed row entered the runner looking like a
 * session whose id happened to be empty. It matched nothing, so it was silent —
 * and an all-malformed listing became a listing with rows in it that behaved
 * exactly like no listing at all.
 *
 * PROCESS-LEVEL, like tests/justin-loop-hang.test.ts and for the same reason:
 * what is under test is how real CLI output lands in `AgentListing`. A stub of
 * the parse would assert the branch structure against JSON the test itself
 * shaped, which is not evidence about the boundary.
 *
 * THE CONSEQUENCE that makes the all-malformed case its own member: an EMPTY
 * listing is what proves a predecessor is gone (D6), and a verified-gone
 * predecessor is what licenses spawning a successor into its worktree. "Every
 * row was unreadable" must never reach that decision wearing an empty list's
 * clothes.
 */

import {afterAll, beforeAll, describe, expect, test} from 'bun:test';
import {chmodSync, mkdtempSync, rmSync, writeFileSync} from 'fs';
import {tmpdir} from 'os';
import {join} from 'path';

import {
  type AgentListing,
  CLAUDE_BIN_ENV,
  findAgent,
  listAgents,
  stopAndVerify,
  type StopDeps,
} from '../src/justin-loop/runner';
import {idlessRows} from './justin-loop-world';

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'justin-loop-agents-'));
});

afterAll(() => {
  rmSync(dir, {force: true, recursive: true});
});

/** A `claude` whose `agents --json` prints exactly `body`, then exits 0. */
function claudePrinting(body: string, name: string): string {
  const bin = join(dir, name);
  writeFileSync(bin, `#!/bin/sh\ncat <<'AGENTS_EOF'\n${body}\nAGENTS_EOF\n`);
  chmodSync(bin, 0o755);
  return bin;
}

async function list(body: string, name: string): Promise<AgentListing> {
  const original = process.env[CLAUDE_BIN_ENV];
  process.env[CLAUDE_BIN_ENV] = claudePrinting(body, name);
  try {
    return await listAgents(import.meta.dirname, 10_000);
  } finally {
    if (original == null) delete process.env[CLAUDE_BIN_ENV];
    else process.env[CLAUDE_BIN_ENV] = original;
  }
}

describe('listAgents and malformed rows (F7)', () => {
  test('a row with no id is neither returned nor reported as a session', async () => {
    const listing = await list(
      JSON.stringify([
        {id: 'sess-1', name: 'a', state: 'working'},
        {name: 'no id at all', state: 'working'},
        {id: '', name: 'empty id', state: 'working'},
      ]),
      'claude-some-malformed',
    );
    expect(listing.ok).toBe(true);
    if (!listing.ok) return;
    expect(listing.rows.map((r) => r.id)).toEqual(['sess-1']);
    expect(listing.rows.some((r) => r.id === '')).toBe(false);
    // Counted, not silently dropped: "one session" and "one session plus two
    // rows I could not read" are different facts.
    expect(listing.malformed).toBe(2);
  });

  test('a non-string id is malformed too, not stringified into one', async () => {
    const listing = await list(
      JSON.stringify([{id: 42, name: 'numeric id', state: 'working'}]),
      'claude-numeric-id',
    );
    // Every row unreadable, so this is a FAILURE — see the next test.
    expect(listing.ok).toBe(false);
  });

  test('an ALL-malformed listing is a failure, never an empty listing', async () => {
    const listing = await list(
      JSON.stringify([{name: 'one'}, {name: 'two'}]),
      'claude-all-malformed',
    );
    expect(listing.ok).toBe(false);
    expect(listing.ok ? '' : listing.reason).toContain('2 rows');
    expect(listing.ok ? '' : listing.reason).toContain('not an empty listing');
  });

  test('a genuinely empty listing stays ok, with zero malformed', async () => {
    // The boundary. `[]` must keep meaning "checked, and there are none", or the
    // fix above would turn every quiet moment into a failed poll.
    const listing = await list('[]', 'claude-empty');
    expect(listing.ok).toBe(true);
    expect(listing.ok ? listing.rows : null).toEqual([]);
    expect(listing.ok ? listing.malformed : null).toBe(0);
  });

  test('a listing where every row is fine reports zero malformed', async () => {
    const listing = await list(
      JSON.stringify([
        {id: 'sess-1', state: 'working'},
        {id: 'sess-2', state: 'done'},
      ]),
      'claude-clean',
    );
    expect(listing.ok ? listing.rows.length : null).toBe(2);
    expect(listing.ok ? listing.malformed : null).toBe(0);
    expect(listing.ok ? listing.skippedInteractive : null).toBe(0);
  });

  test('an element that is not an object is a failure, never a row', async () => {
    const listing = await list(
      JSON.stringify([{id: 'sess-1', kind: 'background'}, null]),
      'claude-null-row',
    );
    expect(listing.ok).toBe(false);
    expect(listing.ok ? '' : listing.reason).toContain('not an object');
  });
});

/**
 * home-base-1r6d.33.16: from Claude Code 2.1.283 on, `claude agents --json`
 * lists Justin's open INTERACTIVE sessions as rows with no `id` (keys cwd, kind,
 * name, pid, sessionId, startedAt, status). Unsandboxed on 2026-12-08, 2.1.337:
 * 108 rows, 86 of them id-less and every one of those `kind: "interactive"`;
 * the 22 `kind: "background"` rows all had ids. The sandbox hides the
 * interactive rows, so only an unsandboxed run sees them.
 */
describe('listAgents and id-less interactive rows (33.16)', () => {
  test('an id-less INTERACTIVE row is skipped and counted apart, never as malformed', async () => {
    const listing = await list(
      JSON.stringify([
        {id: 'sess-1', kind: 'background', state: 'working'},
        ...idlessRows(3),
      ]),
      'claude-interactive-rows',
    );
    expect(listing.ok).toBe(true);
    if (!listing.ok) return;
    expect(listing.rows.map((r) => r.id)).toEqual(['sess-1']);
    expect(listing.malformed).toBe(0);
    expect(listing.skippedInteractive).toBe(3);
  });

  test('a listing of ONLY interactive rows is an empty background listing, not a failure', async () => {
    // Justin's machine whenever no `--bg` session runs. Before 33.16 this was
    // `ok: false` ("NONE carried a string id"), so a stop could never verify.
    const listing = await list(
      JSON.stringify(idlessRows(86)),
      'claude-only-interactive',
    );
    expect(listing.ok).toBe(true);
    if (!listing.ok) return;
    expect(listing.rows).toEqual([]);
    expect(listing.malformed).toBe(0);
    expect(listing.skippedInteractive).toBe(86);
  });

  test('an id-less row of kind background, with no kind, or an unknown kind stays MALFORMED', async () => {
    const listing = await list(
      JSON.stringify([
        {id: 'sess-1', kind: 'background', state: 'working'},
        ...idlessRows(1, 'background'),
        ...idlessRows(1, null),
        ...idlessRows(1, 'remote'),
        ...idlessRows(1, 'Interactive'),
        ...idlessRows(2),
      ]),
      'claude-mixed-idless',
    );
    expect(listing.ok).toBe(true);
    if (!listing.ok) return;
    expect(listing.rows.map((r) => r.id)).toEqual(['sess-1']);
    expect(listing.malformed).toBe(4);
    expect(listing.skippedInteractive).toBe(2);
  });

  test('interactive rows never hide an all-malformed listing', async () => {
    // The other rows are all id-less: the output shape changed, whatever the
    // interactive rows beside them say.
    const listing = await list(
      JSON.stringify([...idlessRows(2), ...idlessRows(1, 'background')]),
      'claude-interactive-plus-malformed',
    );
    expect(listing.ok).toBe(false);
    expect(listing.ok ? '' : listing.reason).toContain(
      '1 row besides 2 skipped interactive rows',
    );
    expect(listing.ok ? '' : listing.reason).toContain('not an empty listing');
  });
});

/**
 * AC1 of 33.16 through the REAL parse: `stopAndVerify` against the runner's own
 * `findAgent`, which runs a fake `claude` printing the measured shape. Only
 * `claude stop` is injected, so nothing here can stop a real session.
 */
describe('stopAndVerify through the real listAgents (33.16)', () => {
  /** A `claude` that lists `sess-1` until `marker` exists, then not. */
  function claudeListingUntil(
    marker: string,
    present: unknown[],
    absent: unknown[],
    name: string,
  ): string {
    const presentFile = join(dir, `${name}-present.json`);
    const absentFile = join(dir, `${name}-absent.json`);
    writeFileSync(presentFile, JSON.stringify(present));
    writeFileSync(absentFile, JSON.stringify(absent));
    const bin = join(dir, name);
    writeFileSync(
      bin,
      `#!/bin/sh\nif [ -f '${marker}' ]; then cat '${absentFile}'; else cat '${presentFile}'; fi\n`,
    );
    chmodSync(bin, 0o755);
    return bin;
  }

  async function stopWith(
    bin: string,
    marker: string,
  ): Promise<{notes: string; outcome: string; stops: number}> {
    const original = process.env[CLAUDE_BIN_ENV];
    process.env[CLAUDE_BIN_ENV] = bin;
    let stops = 0;
    const deps: StopDeps = {
      findAgent: (cwd, id) => findAgent(cwd, id, 10_000),
      signalPid: () => true,
      sleep: () => Promise.resolve(),
      stopSession: () => {
        stops++;
        writeFileSync(marker, 'stopped');
        return Promise.resolve({detail: 'stopped sess-1', ok: true});
      },
      write: () => {
        /* the report is asserted, not the stream */
      },
    };
    try {
      const report = await stopAndVerify(
        import.meta.dirname,
        'sess-1',
        0,
        deps,
      );
      return {notes: report.notes.join('\n'), outcome: report.outcome, stops};
    } finally {
      if (original == null) delete process.env[CLAUDE_BIN_ENV];
      else process.env[CLAUDE_BIN_ENV] = original;
    }
  }

  const sess1 = {
    id: 'sess-1',
    kind: 'background',
    name: 'the-arc-1',
    pid: 4242,
    sessionId: 'sess-1-full-uuid',
    state: 'done',
    status: 'idle',
  };

  test('AC1: absent among interactive rows only is `already-gone`', async () => {
    const marker = join(dir, 'never-written-marker');
    const bin = claudeListingUntil(
      marker,
      idlessRows(86),
      idlessRows(86),
      'claude-stop-only-interactive',
    );
    const r = await stopWith(bin, marker);
    expect(r.outcome).toBe('already-gone');
    expect(r.stops).toBe(0);
  });

  test('AC1: listed, stopped, then absent among interactive rows is `stopped`', async () => {
    const marker = join(dir, 'stopped-marker');
    const bin = claudeListingUntil(
      marker,
      [sess1, ...idlessRows(86)],
      idlessRows(86),
      'claude-stop-then-interactive',
    );
    const r = await stopWith(bin, marker);
    expect(r.outcome).toBe('stopped');
    expect(r.stops).toBe(1);
    expect(r.notes).toContain('verified gone');
  });

  test('AC2: an id-less background row beside them still blocks the stop', async () => {
    const marker = join(dir, 'stopped-marker-blocked');
    const other = {id: 'other-1', kind: 'background', state: 'working'};
    const bin = claudeListingUntil(
      marker,
      [sess1, other, ...idlessRows(86), ...idlessRows(1, 'background')],
      [other, ...idlessRows(86), ...idlessRows(1, 'background')],
      'claude-stop-blocked',
    );
    const r = await stopWith(bin, marker);
    expect(r.outcome).toBe('unverified');
    expect(r.notes).toContain(
      'skipped 1 row with no id — one of them could BE sess-1',
    );
  });
});
