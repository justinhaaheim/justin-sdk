/**
 * The justin-loop e2e's `claude agents` handling (home-base-1r6d.33.17), in
 * scripts/e2e-justin-loop-agents.ts.
 *
 * Every `claude` call is injected and recorded: no test here runs `claude`.
 *
 * THE HARD INVARIANT under test: a row with no id never reaches `claude stop`
 * or `claude rm`. Since Claude Code 2.1.283, Justin's open interactive sessions
 * are listed with no id and with a `cwd`; the old cleanup mapped the missing id
 * to `''` and counted a row in the fixture folder as its own, so an interactive
 * session left open there would have reached `claude stop ''`.
 */

import {describe, expect, test} from 'bun:test';

import {
  type AgentRowLite,
  type ClaudeCall,
  isOurs,
  listAgents,
  parseAgents,
  sweepAgents,
} from '../scripts/e2e-justin-loop-agents';

const REPO = '/Users/someone/.cache/justin-sdk/e2e-justin-loop/a/repo';
const SLUG = 'e2eaxyz123';

interface Fake {
  call: ClaudeCall;
  calls: string[][];
}

/**
 * A `claude` whose `agents` calls answer the scripted listings in turn (the
 * last repeats) and whose `stop` and `rm` calls succeed. Every call recorded.
 */
function fakeClaude(listings: unknown[][]): Fake {
  const calls: string[][] = [];
  let reads = 0;
  const call: ClaudeCall = (args) => {
    calls.push([...args]);
    if (args[0] === 'agents') {
      const listing = listings[Math.min(reads, listings.length - 1)] ?? [];
      reads++;
      return {error: null, status: 0, stdout: JSON.stringify(listing)};
    }
    return {error: null, status: 0, stdout: ''};
  };
  return {call, calls};
}

/** Every `claude stop` / `claude rm` call whose id is missing or blank. */
function idlessActions(calls: string[][]): string[][] {
  return calls.filter(
    (c) =>
      (c[0] === 'stop' || c[0] === 'rm') &&
      (c.length < 2 || c[1] == null || c[1].trim() === ''),
  );
}

function actions(calls: string[][]): string[][] {
  return calls.filter((c) => c[0] === 'stop' || c[0] === 'rm');
}

/** A `--bg` session this run started, found by its cwd. */
const OURS_BY_CWD = {
  cwd: REPO,
  id: 'abc12345',
  kind: 'background',
  name: `2026-12-08 05:00 ${SLUG}-1`,
  pid: 4242,
  sessionId: 'abc12345-34c4-435b-b21f-4289486061a0',
};

/** Justin's interactive session, left open in the fixture repo. No id. */
const INTERACTIVE_IN_REPO = {
  cwd: REPO,
  kind: 'interactive',
  name: '',
  pid: 9999,
  sessionId: 'int00000-34c4-435b-b21f-4289486061a0',
  startedAt: 1_765_000_000_000,
  status: 'idle',
};

describe('parseAgents (33.17)', () => {
  test('a missing or blank id is null, never an empty string', () => {
    const read = parseAgents(
      JSON.stringify([
        INTERACTIVE_IN_REPO,
        {cwd: REPO, id: '', kind: 'background', name: 'blank'},
        {cwd: REPO, id: '   ', kind: 'background', name: 'spaces'},
        {id: 42, name: 'numeric'},
        OURS_BY_CWD,
      ]),
      'claude agents --all --json',
    );
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.rows.map((r) => r.id)).toEqual([
      null,
      null,
      null,
      null,
      'abc12345',
    ]);
    expect(read.rows.map((r) => r.kind)).toEqual([
      'interactive',
      'background',
      'background',
      null,
      'background',
    ]);
    // No '' sentinel anywhere: a missing cwd is null too.
    expect(read.rows[3]?.cwd).toBeNull();
  });

  test('an unreadable listing is a failure that names the call, never an empty list', () => {
    const fake: ClaudeCall = () => ({error: null, status: 1, stdout: ''});
    const read = listAgents(fake, true);
    expect(read.ok).toBe(false);
    expect(read.ok ? '' : read.reason).toContain(
      'claude agents --all --json exited 1',
    );
  });
});

describe('isOurs (33.17)', () => {
  const row = (over: Partial<AgentRowLite>): AgentRowLite => ({
    cwd: null,
    id: null,
    kind: null,
    name: '',
    pid: null,
    ...over,
  });

  test('an interactive row is never ours, even in the fixture repo and named after the slug', () => {
    expect(
      isOurs(
        row({cwd: REPO, id: 'int1', kind: 'interactive', name: SLUG}),
        SLUG,
        REPO,
      ),
    ).toBe(false);
  });

  test('a background row is ours by its cwd or by its name', () => {
    expect(isOurs(row({cwd: REPO, kind: 'background'}), SLUG, REPO)).toBe(true);
    expect(
      isOurs(
        row({cwd: '/elsewhere', kind: 'background', name: `x ${SLUG}-2`}),
        SLUG,
        REPO,
      ),
    ).toBe(true);
    expect(
      isOurs(
        row({cwd: '/elsewhere', kind: 'background', name: 'other'}),
        SLUG,
        REPO,
      ),
    ).toBe(false);
  });
});

describe('sweepAgents: a row without an id is never stopped or removed (33.17)', () => {
  test('AC1: no `claude stop` or `claude rm` call ever carries a missing or blank id', () => {
    const idlessOurs = {
      cwd: REPO,
      kind: 'background',
      name: `${SLUG}-2`,
    };
    const fake = fakeClaude([
      [
        OURS_BY_CWD,
        INTERACTIVE_IN_REPO,
        idlessOurs,
        {cwd: REPO, name: `${SLUG}-3 no kind`},
        {cwd: REPO, id: '', kind: 'background', name: `${SLUG}-4 blank id`},
        {cwd: REPO, id: '  ', kind: 'background', name: `${SLUG}-5 spaces`},
      ],
      [INTERACTIVE_IN_REPO, idlessOurs],
    ]);

    const sweep = sweepAgents(fake.call, SLUG, REPO);

    expect(idlessActions(fake.calls)).toEqual([]);
    expect(actions(fake.calls)).toEqual([
      ['stop', 'abc12345'],
      ['rm', 'abc12345'],
    ]);
    expect(sweep.stopped).toEqual(['abc12345']);
    expect(sweep.removed).toEqual(['abc12345']);
    // Reported, never acted on: the id-less row of ours is still listed, so
    // it is a named leftover and the sweep check fails on it.
    expect(sweep.leftover).toEqual([`(no id) ${SLUG}-2`]);
  });

  test('AC2: an interactive row in the fixture repo is neither stopped nor a leftover', () => {
    const interactiveWithId = {...INTERACTIVE_IN_REPO, id: 'int00001'};
    const fake = fakeClaude([[INTERACTIVE_IN_REPO, interactiveWithId]]);

    const sweep = sweepAgents(fake.call, SLUG, REPO);

    expect(actions(fake.calls)).toEqual([]);
    expect(sweep.ok).toBe(true);
    expect(sweep.leftover).toEqual([]);
  });

  test('POSITIVE CONTROL: the run`s own background rows are still stopped, removed and looked for again', () => {
    // Without this, the tests above would also pass if the sweep never
    // stopped anything at all.
    const byName = {
      cwd: '/elsewhere',
      id: 'def67890',
      kind: 'background',
      name: `2026-12-08 05:01 ${SLUG}-2`,
    };
    const fake = fakeClaude([[OURS_BY_CWD, byName, INTERACTIVE_IN_REPO], []]);

    const sweep = sweepAgents(fake.call, SLUG, REPO);

    expect(sweep.stopped).toEqual(['abc12345', 'def67890']);
    expect(sweep.removed).toEqual(['abc12345', 'def67890']);
    expect(sweep.leftover).toEqual([]);
    expect(fake.calls.filter((c) => c[0] === 'agents')).toEqual([
      ['agents', '--all', '--json'],
      ['agents', '--all', '--json'],
    ]);
  });

  test('an unreadable listing is leftover: null, never "nothing left over"', () => {
    const fake: ClaudeCall = () => ({
      error: 'spawn claude ENOENT',
      status: null,
      stdout: '',
    });
    const sweep = sweepAgents(fake, SLUG, REPO);
    expect(sweep.leftover).toBeNull();
    expect(sweep.ok).toBe(false);
    expect(sweep.reason).toContain('could not run');
  });
});
