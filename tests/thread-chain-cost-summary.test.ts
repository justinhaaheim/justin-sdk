/**
 * home-base-z2ynt.5 E6: the statusline's chain cost summary file. Written
 * atomically by refreshChainCostSummary under a lock; read by
 * readChainCostSummary as ok, missing or unreadable. Every refresh here reads
 * its chain cost, bead and transcript through seams, and the threads state
 * dir is a scratch directory.
 */

import type {ChainCostRead} from '../src/thread/chain-cost';
import type {RefreshSeams} from '../src/thread/chain-cost-summary';

import {afterEach, describe, expect, test} from 'bun:test';
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'fs';
import {tmpdir} from 'os';
import {join} from 'path';

import {unknownChainCostRead} from '../src/thread/chain-cost';
import {
  CHAIN_COST_SUMMARY_SCHEMA,
  chainCostSummaryDir,
  chainCostSummaryPath,
  readChainCostSummary,
  refreshChainCostSummary,
  SUMMARY_LOCK_STALE_MS,
} from '../src/thread/chain-cost-summary';

const SESSION = '5e551011-aaaa-4bbb-8ccc-0123456789ab';
const NOW_MS = Date.parse('2026-12-04T09:03:00Z');
const LA = 'America/Los_Angeles';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, {force: true, recursive: true});
});

function scratch(): {env: Record<string, string>; path: string} {
  const root = mkdtempSync(join(tmpdir(), 'chain-cost-summary-'));
  dirs.push(root);
  const env = {JUSTIN_THREADS_STATE_DIR: join(root, 'state')};
  const path = chainCostSummaryPath(env, SESSION);
  if (path == null) throw new Error('the test session id is not safe');
  return {env, path};
}

const WEEK_START_MS = Date.parse('2026-11-28T23:00:00Z');

/** A chain read with a known week, a found reset and the other two known. */
function chainRead(usd: number): ChainCostRead {
  const parts = {
    byModel: [],
    chainName: 'Scorpio',
    members: [],
    sessionsCounted: 2,
    sessionsInChain: 30,
    usd,
  };
  const week = {
    readingAt: '2026-12-04T09:00:00Z',
    readingPct: 35,
    resetMs: WEEK_START_MS + 7 * 24 * 3600 * 1000,
    source: 'live.json' as const,
    startMs: WEEK_START_MS,
  };
  const reading = {
    at: '2026-12-02T09:57:08.923Z',
    atMs: Date.parse('2026-12-02T09:57:08.923Z'),
    pct: 100,
    resetMs: week.resetMs,
    source: 'samples.jsonl' as const,
  };
  const reset = {after: reading, before: reading, startMs: reading.atMs};
  return {
    chain: {
      index: {first: false, index: 30, kind: 'known'},
      name: 'Scorpio',
      start: {at: '2026-11-06T13:49:22.909Z', kind: 'known'},
    },
    sinceReset: {
      cost: {kind: 'known', ...parts, window: reset},
      kind: 'found',
      missing: [],
      reset,
      used: ['samples.jsonl'],
    },
    sinceStart: {kind: 'known', ...parts, window: {kind: 'allTime'}},
    today: {kind: 'unknown', reason: 'its transcripts could not be read'},
    week: {kind: 'known', ...parts, window: week},
  };
}

/** Seams for a session with bead t-1 and no transcript on disk. */
function seams(
  read: () => Promise<ChainCostRead>,
  calls: {n: number} = {n: 0},
): RefreshSeams {
  return {
    findBead: () => ({beadId: 't-1', kind: 'found'}),
    findTranscript: () => ({searched: '/nowhere', status: 'not-found'}),
    readChainCost: () => {
      calls.n += 1;
      return read();
    },
    timeZone: LA,
  };
}

async function refresh(
  env: Record<string, string>,
  s: RefreshSeams,
  nowMs = NOW_MS,
) {
  return await refreshChainCostSummary({
    env,
    nowMs,
    seams: s,
    sessionId: SESSION,
  });
}

function lockPath(path: string): string {
  return `${path.slice(0, -'.json'.length)}.lock`;
}

describe('the summary file is written atomically (E6)', () => {
  test('through a temporary file and a rename: a hard link to the old file keeps the old bytes', async () => {
    const {env, path} = scratch();
    const first = await refresh(
      env,
      seams(() => Promise.resolve(chainRead(1))),
    );
    expect(first.kind).toBe('written');
    const old = readFileSync(path, 'utf8');
    // A rename gives the path a new file; a write in place would change the
    // one file both names point at.
    const link = join(chainCostSummaryDir(env), 'old-link.json');
    linkSync(path, link);
    const second = await refresh(
      env,
      seams(() => Promise.resolve(chainRead(2))),
    );
    expect(second.kind).toBe('written');
    expect(readFileSync(link, 'utf8')).toBe(old);
    expect(readFileSync(path, 'utf8')).not.toBe(old);
    // No temporary file is left behind, and the lock is released.
    expect(readdirSync(chainCostSummaryDir(env)).sort()).toEqual([
      `${SESSION}.json`,
      'old-link.json',
    ]);
  });

  test('what was written reads back ok: the chain, the four figures, the day and the week', async () => {
    const {env, path} = scratch();
    await refresh(
      env,
      seams(() => Promise.resolve(chainRead(1063.2))),
    );
    const back = readChainCostSummary(path);
    if (back.kind !== 'ok') throw new Error(JSON.stringify(back));
    const {summary} = back;
    if (summary.kind !== 'chain') throw new Error(summary.kind);
    expect(summary.schema).toBe(CHAIN_COST_SUMMARY_SCHEMA);
    expect(summary.sessionId).toBe(SESSION);
    expect(summary.beadId).toBe('t-1');
    expect(summary.dayKey).toBe('2026-12-04');
    expect(summary.dayStartMs).toBe(Date.parse('2026-12-04T08:00:00Z'));
    expect(summary.chain.index).toEqual({
      first: false,
      index: 30,
      kind: 'known',
    });
    expect(summary.figures).toEqual({
      sinceReset: {
        figure: {kind: 'known', sessions: 2, usd: 1063.2},
        kind: 'found',
        startMs: Date.parse('2026-12-02T09:57:08.923Z'),
      },
      sinceStart: {kind: 'known', sessions: 2, usd: 1063.2},
      today: {kind: 'unknown', reason: 'its transcripts could not be read'},
      week: {kind: 'known', sessions: 2, usd: 1063.2},
    });
    expect(summary.week?.startMs).toBe(WEEK_START_MS);
    expect(summary.transcript.kind).toBe('unknown');
  });

  test('a session with no session bead gets an untracked summary, and an unknown read gives UNKNOWN figures, never $0', async () => {
    const {env, path} = scratch();
    const untracked = await refresh(env, {
      ...seams(() => Promise.resolve(chainRead(1))),
      findBead: () => ({kind: 'none', reason: 'no session bead yet'}),
    });
    expect(untracked.kind).toBe('written');
    const back = readChainCostSummary(path);
    if (back.kind !== 'ok') throw new Error(back.kind);
    expect(back.summary).toMatchObject({
      kind: 'untracked',
      reason: 'no session bead yet',
    });
    await refresh(
      env,
      seams(() => Promise.resolve(unknownChainCostRead('live.json is gone'))),
    );
    const unknown = readChainCostSummary(path);
    if (unknown.kind !== 'ok' || unknown.summary.kind !== 'chain') {
      throw new Error(JSON.stringify(unknown));
    }
    expect(unknown.summary.figures.week).toEqual({
      kind: 'unknown',
      reason: 'live.json is gone',
    });
    expect(unknown.summary.figures.sinceReset).toEqual({kind: 'weekUnknown'});
    expect(unknown.summary.week).toBeNull();
    expect(JSON.stringify(unknown.summary.figures)).not.toContain('usd');
  });
});

describe('readChainCostSummary: ok, missing or unreadable (E6)', () => {
  test('no file is missing', () => {
    const {path} = scratch();
    expect(readChainCostSummary(path)).toEqual({kind: 'missing', path});
  });

  test('a file of another schema is missing, so it is refreshed, never misread', () => {
    const {env, path} = scratch();
    mkdirSync(chainCostSummaryDir(env), {recursive: true});
    writeFileSync(
      path,
      JSON.stringify({schema: 'justin-sdk/chain-cost-summary@2', usd: 1}),
    );
    expect(readChainCostSummary(path)).toEqual({kind: 'missing', path});
  });

  test('a file that is not JSON, or of this schema with a broken figure, is unreadable with the reason', async () => {
    const {env, path} = scratch();
    mkdirSync(chainCostSummaryDir(env), {recursive: true});
    writeFileSync(path, '{"schema": "justin-sdk/chain-cost-summary@1", "da');
    const torn = readChainCostSummary(path);
    expect(torn.kind).toBe('unreadable');
    expect(torn.kind === 'unreadable' && torn.reason).toContain('not JSON');
    await refresh(
      env,
      seams(() => Promise.resolve(chainRead(1))),
    );
    const good = JSON.parse(readFileSync(path, 'utf8')) as Record<
      string,
      unknown
    >;
    writeFileSync(
      path,
      JSON.stringify({
        ...good,
        figures: {...(good.figures as object), week: {kind: 'known', usd: 1}},
      }),
    );
    expect(readChainCostSummary(path)).toEqual({
      kind: 'unreadable',
      path,
      reason: 'its figures are not readable',
    });
  });
});

describe('the lock (E6)', () => {
  test('a held lock: the refresh returns at once, reads nothing and writes nothing', async () => {
    const {env, path} = scratch();
    mkdirSync(chainCostSummaryDir(env), {recursive: true});
    writeFileSync(lockPath(path), '');
    // 1 minute 55 seconds old: still held.
    const nowMs = Date.now();
    const young = (nowMs - 115_000) / 1000;
    utimesSync(lockPath(path), young, young);
    const calls = {n: 0};
    const result = await refresh(
      env,
      seams(() => Promise.resolve(chainRead(1)), calls),
      nowMs,
    );
    expect(result).toEqual({kind: 'locked', path});
    expect(calls.n).toBe(0);
    expect(existsSync(path)).toBe(false);
    // Another refresh's lock is left where it is.
    expect(existsSync(lockPath(path))).toBe(true);
  });

  test('a lock older than 2 minutes is abandoned: it is taken, the summary written and the lock released', async () => {
    const {env, path} = scratch();
    mkdirSync(chainCostSummaryDir(env), {recursive: true});
    writeFileSync(lockPath(path), '');
    const nowMs = Date.now();
    // 2 minutes 5 seconds old: abandoned (E6 says 2 minutes).
    expect(SUMMARY_LOCK_STALE_MS).toBe(120_000);
    const old = (nowMs - 125_000) / 1000;
    utimesSync(lockPath(path), old, old);
    const result = await refresh(
      env,
      seams(() => Promise.resolve(chainRead(1))),
      nowMs,
    );
    expect(result.kind).toBe('written');
    expect(readChainCostSummary(path).kind).toBe('ok');
    expect(existsSync(lockPath(path))).toBe(false);
  });
});

describe('a throw inside a refresh (E6)', () => {
  test('writes nothing, does not escape, and releases the lock', async () => {
    const {env, path} = scratch();
    await refresh(
      env,
      seams(() => Promise.resolve(chainRead(1))),
    );
    const before = readFileSync(path, 'utf8');
    const result = await refresh(env, {
      ...seams(() => Promise.resolve(chainRead(2))),
      readChainCost: () => {
        throw new Error('pricing exploded');
      },
    });
    expect(result).toEqual({kind: 'failed', reason: 'pricing exploded'});
    expect(readFileSync(path, 'utf8')).toBe(before);
    expect(existsSync(lockPath(path))).toBe(false);
    // With no earlier summary, there is still none.
    const fresh = scratch();
    const none = await refresh(fresh.env, {
      ...seams(() => Promise.reject(new Error('rejected'))),
    });
    expect(none).toEqual({kind: 'failed', reason: 'rejected'});
    expect(existsSync(fresh.path)).toBe(false);
  });
});
