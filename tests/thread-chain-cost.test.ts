/**
 * home-base-6xvia.1: a handoff chain's list-price dollars since the current
 * weekly window began (chain-cost.ts). Fixture transcripts are real files
 * under a scratch transcripts root, priced by the real estimateTranscriptCost;
 * the chain is a fixture walk.
 */

import type {MidWeekResetRead, WeekRead} from '../src/claude-usage-week';
import type {
  ChainBead,
  ChainBeadLookup,
  ChainWalk,
  ChainWalkReaders,
} from '../src/thread/chain-walk';
import type {MessageLine, MessageLogRead} from '../src/thread/message-log';

import {afterEach, describe, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync} from 'fs';
import {tmpdir} from 'os';
import {join} from 'path';

import {resolveWeek} from '../src/claude-usage-week';
import {
  chainListing,
  renderChainListing,
  runThreadChain,
} from '../src/thread/chain-command';
import {
  type ChainCost,
  type ChainCostReaders,
  chainFactsOf,
  localDayOf,
  measureChainCost,
  measureChainCostAllTime,
  measureChainCosts,
  readChainCost,
  realChainCostReaders,
  unknownChainCostRead,
  type WindowChainCost,
} from '../src/thread/chain-cost';
import {
  CHAIN_COST_CACHE_VERSION,
  memberCacheFileName,
} from '../src/thread/chain-cost-cache';
import {walkChain} from '../src/thread/chain-walk';
import {captureWriteStdout} from './capture-stdout';

const DAY_MS = 24 * 60 * 60 * 1000;
const START = '2026-11-28T23:00:00.000Z';
const START_MS = Date.parse(START);
const IN_WEEK = '2026-11-30T12:00:00.000Z';
const WEEK: WeekRead = {
  kind: 'ok',
  readingAt: '2026-12-03T00:00:00.000Z',
  readingPct: 35,
  resetMs: START_MS + 7 * DAY_MS,
  source: 'live.json',
  startMs: START_MS,
};
/** Today (home-base-z2ynt.5 E1), from the week's start, so it holds every request here. */
const DAY = {dayKey: '2026-11-28', startMs: START_MS};
/** claude-opus-5-5 input is $4 per million tokens. */
const OPUS = 'claude-opus-5-5';
const NO_RESET: MidWeekResetRead = {
  kind: 'none',
  missing: [],
  used: ['samples.jsonl', 'statusline.jsonl'],
};
/** A mid-week reset bracketed by two samples on Dec 2 (home-base-6xvia.3). */
const RESET_BEFORE = '2026-12-02T09:57:08.000Z';
const RESET_BEFORE_MS = Date.parse(RESET_BEFORE);
const RESET: MidWeekResetRead = {
  kind: 'found',
  missing: [],
  reset: {
    after: {
      at: '2026-12-02T10:57:05.000Z',
      atMs: Date.parse('2026-12-02T10:57:05.000Z'),
      pct: 1,
      resetMs: START_MS + 7 * DAY_MS,
      source: 'samples.jsonl',
    },
    before: {
      at: RESET_BEFORE,
      atMs: RESET_BEFORE_MS,
      pct: 100,
      resetMs: START_MS + 7 * DAY_MS,
      source: 'samples.jsonl',
    },
    startMs: RESET_BEFORE_MS,
  },
  used: ['samples.jsonl'],
};

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, {force: true, recursive: true});
});

function request(
  requestId: string,
  at: null | string,
  inputTokens: number,
  model = OPUS,
): string {
  return JSON.stringify({
    message: {
      id: `msg-${requestId}`,
      model,
      usage: {input_tokens: inputTokens},
    },
    requestId,
    ...(at == null ? {} : {timestamp: at}),
    type: 'assistant',
  });
}

interface World {
  readers: ChainCostReaders;
  root: string;
  /** Write a session's main transcript (and subagents), every file modified at `mtimeMs`. */
  session: (
    sessionId: string,
    main: readonly string[],
    options?: {
      mainMtimeMs?: number;
      mtimeMs?: number;
      subagents?: Record<string, readonly string[]>;
    },
  ) => void;
}

function world(): World {
  const root = mkdtempSync(join(tmpdir(), 'chain-cost-'));
  dirs.push(root);
  const project = join(root, '-Users-x-Dev-repo');
  mkdirSync(project, {recursive: true});
  return {
    // The D7 cache goes to a scratch threads state dir, never the real one.
    readers: realChainCostReaders({
      JUSTIN_THREADS_STATE_DIR: join(root, 'state'),
      JUSTIN_THREADS_TRANSCRIPTS_ROOT: root,
    }),
    root,
    session: (sessionId, main, options = {}) => {
      const seconds = (options.mtimeMs ?? START_MS + DAY_MS) / 1000;
      const mainPath = join(project, `${sessionId}.jsonl`);
      writeFileSync(mainPath, `${main.join('\n')}\n`);
      const mainSeconds =
        options.mainMtimeMs == null ? seconds : options.mainMtimeMs / 1000;
      utimesSync(mainPath, mainSeconds, mainSeconds);
      const subDir = join(project, sessionId, 'subagents');
      for (const [name, lines] of Object.entries(options.subagents ?? {})) {
        mkdirSync(subDir, {recursive: true});
        const path = join(subDir, `agent-${name}.jsonl`);
        writeFileSync(path, `${lines.join('\n')}\n`);
        utimesSync(path, seconds, seconds);
      }
    },
  };
}

function bead(
  id: string,
  links: {continuedBy?: string; continues?: string; sid?: null | string} = {},
): ChainBead {
  const sid = links.sid === undefined ? `${id}-session` : links.sid;
  return {
    beadsDir: '/fake/.beads',
    id,
    labels: [
      ...(sid == null ? [] : [`sid:${sid}`]),
      ...(links.continues == null ? [] : [`continues:${links.continues}`]),
      ...(links.continuedBy == null
        ? []
        : [`continued-by:${links.continuedBy}`]),
    ],
    notes: null,
    status: 'open',
    title: `title of ${id}`,
  };
}

function readersOf(beads: readonly ChainBead[]): ChainWalkReaders {
  const byId = new Map(beads.map((entry) => [entry.id, entry]));
  return {
    findContinuing: (beadId) => ({
      ids: beads
        .filter((entry) => entry.labels.includes(`continues:${beadId}`))
        .map((entry) => entry.id),
      kind: 'read',
    }),
    readBead: (beadId): ChainBeadLookup => {
      const found = byId.get(beadId);
      return found == null
        ? {kind: 'notFound', reason: `${beadId} is not in the fixture`}
        : {bead: found, kind: 'found'};
    },
  };
}

function walkOf(beads: readonly ChainBead[], start: string): ChainWalk {
  return walkChain(start, readersOf(beads), {chainNameOfRoot: () => 'Scorpio'});
}

/** a → b → c, each with its own sid. */
const THREE = [
  bead('a', {continuedBy: 'b'}),
  bead('b', {continuedBy: 'c', continues: 'a'}),
  bead('c', {continues: 'b'}),
];

function counted<C extends ChainCost | WindowChainCost<unknown>>(
  cost: C,
): Exclude<C, {kind: 'unknown'}> {
  if (cost.kind === 'unknown') throw new Error(cost.reason);
  return cost as Exclude<C, {kind: 'unknown'}>;
}

describe('chain cost this week (home-base-6xvia.1)', () => {
  test('a request before the start is excluded and one exactly at it is included', async () => {
    const w = world();
    w.session('a-session', [
      request('before', '2026-11-28T22:59:59.999Z', 1_000_000),
      request('at-start', START, 2_000_000),
    ]);
    w.session('b-session', [request('b1', IN_WEEK, 1_000_000)]);
    w.session('c-session', [], {mtimeMs: START_MS - 1000});
    const cost = counted(
      await measureChainCost({
        readers: w.readers,
        walk: walkOf(THREE, 'c'),
        week: WEEK,
      }),
    );
    expect(cost.kind).toBe('known');
    // at-start ($8) and b1 ($4); before ($4) is not in the week.
    expect(cost.usd).toBeCloseTo(12, 10);
    expect(cost.members[0]?.cost).toMatchObject({kind: 'counted', requests: 1});
    expect(
      cost.members[0]?.cost.kind === 'counted' && cost.members[0].cost.usd,
    ).toBeCloseTo(8, 10);
    expect(cost.members[2]?.cost).toEqual({kind: 'nothing', read: false});
    expect(cost.sessionsCounted).toBe(2);
    expect(cost.sessionsInChain).toBe(3);
    expect(cost.byModel).toEqual([
      {model: OPUS, pricedUsd: 12, requests: 2, unknownReason: null, usd: 12},
    ]);
    expect(cost.window.startMs).toBe(START_MS);
  });

  test('a subagent transcript is included, and a request in both files is counted once', async () => {
    const w = world();
    w.session('a-session', [request('r1', IN_WEEK, 1_000_000)], {
      subagents: {
        x: [
          request('r2', IN_WEEK, 2_000_000),
          request('r1', IN_WEEK, 1_000_000),
        ],
      },
    });
    const cost = counted(
      await measureChainCost({
        readers: w.readers,
        walk: walkOf([bead('a')], 'a'),
        week: WEEK,
      }),
    );
    expect(cost.kind).toBe('known');
    // r1 ($4) once and r2 ($8): never r1 twice ($16).
    expect(cost.usd).toBeCloseTo(12, 10);
    expect(cost.members[0]?.cost).toMatchObject({
      files: 2,
      kind: 'counted',
      requests: 2,
    });
  });

  test('a model with no list price gives atLeast, with the priced part', async () => {
    const w = world();
    w.session('a-session', [
      request('r1', IN_WEEK, 1_000_000),
      request('r2', IN_WEEK, 1_000_000, 'claude-new-9'),
    ]);
    const cost = counted(
      await measureChainCost({
        readers: w.readers,
        walk: walkOf([bead('a')], 'a'),
        week: WEEK,
      }),
    );
    expect(cost.kind).toBe('atLeast');
    expect(cost.usd).toBeCloseTo(4, 10);
    if (cost.kind !== 'atLeast') throw new Error('expected atLeast');
    expect(cost.reasons).toEqual([
      '[Scorpio]: 1 part has no list price (no list price for claude-new-9), so only the priced part, $4.00, is counted',
    ]);
    const row = cost.byModel.find((entry) => entry.model === 'claude-new-9');
    expect(row).toMatchObject({requests: 1, usd: null});
  });

  test('a missing transcript gives atLeast, with the reason', async () => {
    const w = world();
    w.session('a-session', [request('r1', IN_WEEK, 1_000_000)]);
    const cost = counted(
      await measureChainCost({
        readers: w.readers,
        walk: walkOf(
          [bead('a', {continuedBy: 'b'}), bead('b', {continues: 'a'})],
          'a',
        ),
        week: WEEK,
      }),
    );
    expect(cost.kind).toBe('atLeast');
    expect(cost.usd).toBeCloseTo(4, 10);
    if (cost.kind !== 'atLeast') throw new Error('expected atLeast');
    expect(cost.reasons).toEqual([
      `[Scorpio-1] is not counted: no transcript of session b-session under ${w.root}`,
    ]);
    expect(cost.sessionsCounted).toBe(1);
  });

  test('a member with no sid: label gives atLeast, with the reason', async () => {
    const w = world();
    w.session('a-session', [request('r1', IN_WEEK, 1_000_000)]);
    const cost = counted(
      await measureChainCost({
        readers: w.readers,
        walk: walkOf(
          [
            bead('a', {continuedBy: 'b'}),
            bead('b', {continues: 'a', sid: null}),
          ],
          'a',
        ),
        week: WEEK,
      }),
    );
    expect(cost.kind).toBe('atLeast');
    if (cost.kind !== 'atLeast') throw new Error('expected atLeast');
    expect(cost.reasons).toEqual([
      '[Scorpio-1] is not counted: b has no sid: label, so its message log cannot be found',
    ]);
  });

  test('an undated request gives atLeast, with the count', async () => {
    const w = world();
    w.session('a-session', [
      request('r1', IN_WEEK, 1_000_000),
      request('r2', null, 1_000_000),
      request('r3', null, 1_000_000),
    ]);
    const cost = counted(
      await measureChainCost({
        readers: w.readers,
        walk: walkOf([bead('a')], 'a'),
        week: WEEK,
      }),
    );
    expect(cost.kind).toBe('atLeast');
    expect(cost.usd).toBeCloseTo(4, 10);
    if (cost.kind !== 'atLeast') throw new Error('expected atLeast');
    expect(cost.reasons).toEqual([
      '[Scorpio]: 2 requests carry no timestamp and could not be placed in or out of this week, so none is counted',
    ]);
    expect(cost.members[0]?.cost).toMatchObject({undatedRequests: 2});
  });

  test('an incomplete walk gives atLeast, with its problems', async () => {
    const w = world();
    w.session('d-session', [request('r1', IN_WEEK, 1_000_000)]);
    const cost = counted(
      await measureChainCost({
        readers: w.readers,
        walk: walkOf([bead('d', {continues: 'gone'})], 'd'),
        week: WEEK,
      }),
    );
    expect(cost.kind).toBe('atLeast');
    expect(cost.usd).toBeCloseTo(4, 10);
    if (cost.kind !== 'atLeast') throw new Error('expected atLeast');
    expect(cost.reasons).toHaveLength(1);
    expect(cost.reasons[0]).toStartWith(
      'the chain is incomplete: d names continues:gone, but gone could not be read',
    );
  });

  test('a member with no file modified since the start is not read at all', async () => {
    const w = world();
    // a: every file older than the start. b: an old main transcript and a
    // subagent written this week, so b is read.
    w.session('a-session', [request('old', IN_WEEK, 1_000_000)], {
      mtimeMs: START_MS - 1,
      subagents: {x: [request('old-sub', IN_WEEK, 1_000_000)]},
    });
    w.session('b-session', [], {
      mainMtimeMs: START_MS - DAY_MS,
      subagents: {y: [request('b-sub', IN_WEEK, 2_000_000)]},
    });
    const priced: string[] = [];
    const readers: ChainCostReaders = {
      ...w.readers,
      price: (mainPath, sinceMs) => {
        if (mainPath.includes('a-session')) {
          throw new Error('a-session must not be read');
        }
        priced.push(mainPath);
        return w.readers.price(mainPath, sinceMs);
      },
    };
    const cost = counted(
      await measureChainCost({
        readers,
        walk: walkOf(
          [bead('a', {continuedBy: 'b'}), bead('b', {continues: 'a'})],
          'a',
        ),
        week: WEEK,
      }),
    );
    expect(cost.kind).toBe('known');
    expect(cost.members[0]?.cost).toEqual({kind: 'nothing', read: false});
    expect(priced).toHaveLength(1);
    expect(cost.usd).toBeCloseTo(8, 10);
  });

  test('an unreadable week gives unknown, never $0', async () => {
    const failedWeek = resolveWeek(
      {kind: 'missing'},
      {kind: 'missing', path: '/nowhere/samples.jsonl'},
      START_MS + DAY_MS,
    );
    expect(failedWeek.kind).toBe('failed');
    const read = await readChainCost({
      beadId: 'a',
      chainNameOfRoot: () => 'Scorpio',
      chainReaders: readersOf([bead('a')]),
      costReaders: world().readers,
      cwd: '/',
      env: {},
      readReset: () => NO_RESET,
      readWeek: () => failedWeek,
    });
    const cost = read.week;
    expect(cost).toEqual({
      kind: 'unknown',
      reason: failedWeek.kind === 'failed' ? failedWeek.reason : '',
    });
    expect(cost.kind === 'unknown' && cost.reason).toContain(
      "the current week's reset is unknown",
    );
    expect('usd' in cost).toBe(false);
    // home-base-z2ynt.5 E6b: without a week no reset is looked for, and the
    // reset line is left out (the week line says UNKNOWN): never "no reset".
    expect(read.sinceReset.kind).toBe('weekUnknown');
  });

  test('anything thrown inside the entry point gives unknown with its message', async () => {
    const read = await readChainCost({
      beadId: 'a',
      chainNameOfRoot: () => 'Scorpio',
      chainReaders: readersOf([bead('a')]),
      costReaders: world().readers,
      cwd: '/',
      env: {},
      readReset: () => NO_RESET,
      readWeek: () => {
        throw new Error('live.json exploded');
      },
    });
    const reason = "measuring the chain's cost threw: live.json exploded";
    expect(read).toEqual(unknownChainCostRead(reason));
    expect(read.week).toEqual({kind: 'unknown', reason});
    expect(read.today).toEqual({kind: 'unknown', reason});
    expect(read.sinceStart).toEqual({kind: 'unknown', reason});
  });

  test('the entry point walks the chain from any member and measures it', async () => {
    const w = world();
    w.session('b-session', [request('b1', IN_WEEK, 1_000_000)]);
    w.session('a-session', [], {mtimeMs: START_MS - 1});
    w.session('c-session', [request('c1', IN_WEEK, 1_000_000)]);
    const read = await readChainCost({
      beadId: 'b',
      chainNameOfRoot: () => 'Scorpio',
      chainReaders: readersOf(THREE),
      costReaders: w.readers,
      cwd: '/',
      env: {},
      readReset: () => NO_RESET,
      readWeek: () => WEEK,
    });
    expect(read.sinceReset).toEqual(NO_RESET);
    const cost = counted(read.week);
    expect(cost.kind).toBe('known');
    expect(cost.chainName).toBe('Scorpio');
    expect(cost.members.map((member) => member.name)).toEqual([
      '[Scorpio]',
      '[Scorpio-1]',
      '[Scorpio-2]',
    ]);
    expect(cost.usd).toBeCloseTo(8, 10);
    expect(cost.sessionsCounted).toBe(2);
  });
});

describe('the per-member cache (home-base-6xvia D7)', () => {
  // home-base-z2ynt.8: the cache version is in the file name.
  const CACHE_FILE = `state/chain-cost/${memberCacheFileName('a-session', CHAIN_COST_CACHE_VERSION)}`;

  /** Measure chain [a] with a price reader that counts its calls. */
  async function measure(w: World): Promise<{calls: number; cost: ChainCost}> {
    let calls = 0;
    const readers: ChainCostReaders = {
      ...w.readers,
      price: (mainPath, sinceMs) => {
        calls += 1;
        return w.readers.price(mainPath, sinceMs);
      },
    };
    const cost = await measureChainCost({
      readers,
      walk: walkOf([bead('a')], 'a'),
      week: WEEK,
    });
    return {calls, cost};
  }

  test('an unchanged member is a hit: its transcripts are not read again', async () => {
    const w = world();
    w.session('a-session', [request('r1', IN_WEEK, 1_000_000)], {
      subagents: {x: [request('r2', IN_WEEK, 1_000_000)]},
    });
    const first = await measure(w);
    expect(first.calls).toBe(1);
    const second = await measure(w);
    expect(second.calls).toBe(0);
    expect(second.cost).toEqual(first.cost);
    expect(counted(second.cost).usd).toBeCloseTo(8, 10);
  });

  test('a file whose size changed is a miss, even with its old mtime', async () => {
    const w = world();
    w.session('a-session', [request('r1', IN_WEEK, 1_000_000)]);
    expect((await measure(w)).calls).toBe(1);
    // The same mtime, one more request: only the size tells.
    w.session('a-session', [
      request('r1', IN_WEEK, 1_000_000),
      request('r2', IN_WEEK, 1_000_000),
    ]);
    const second = await measure(w);
    expect(second.calls).toBe(1);
    expect(counted(second.cost).usd).toBeCloseTo(8, 10);
  });

  test('an unreadable cache entry is read again, and replaced', async () => {
    const w = world();
    w.session('a-session', [request('r1', IN_WEEK, 1_000_000)]);
    expect((await measure(w)).calls).toBe(1);
    writeFileSync(join(w.root, CACHE_FILE), '{"cost": {"kind": "coun');
    const second = await measure(w);
    expect(second.calls).toBe(1);
    expect(counted(second.cost).usd).toBeCloseTo(4, 10);
    expect((await measure(w)).calls).toBe(0);
  });
});

describe('thread chain --cost (home-base-6xvia.1)', () => {
  const noLog = (sessionId: string): MessageLogRead => ({
    kind: 'missing',
    path: `/logs/${sessionId}.jsonl`,
  });
  /** a → b → c, where c has no sid: label. */
  const CHAIN = [...THREE.slice(0, 2), bead('c', {continues: 'b', sid: null})];

  async function printed(options: {
    allTime?: boolean;
    cost: boolean;
    readReset?: () => MidWeekResetRead;
    readWeek?: () => WeekRead;
    timeZone?: string;
    w: World;
  }): Promise<{code: number; text: string}> {
    const out: string[] = [];
    const spy = captureWriteStdout((text) => out.push(text));
    let code: number;
    try {
      code = await runThreadChain({
        allTime: options.allTime,
        color: false,
        cost: options.cost,
        costReaders: options.w.readers,
        // A scratch threads state dir: no chain-name registry, so no name.
        env: {JUSTIN_THREADS_STATE_DIR: options.w.root},
        member: 'b',
        nowMs: START_MS + 2 * DAY_MS,
        readLog: noLog,
        readReset: options.readReset ?? (() => NO_RESET),
        readWeek: options.readWeek ?? (() => WEEK),
        readers: readersOf(CHAIN),
        ...(options.timeZone == null ? {} : {timeZone: options.timeZone}),
        width: null,
      });
    } finally {
      spy.mockRestore();
    }
    return {code, text: out.join('')};
  }

  test('--cost adds Today, under each session and in the summary, from local midnight (home-base-z2ynt.5 E5)', async () => {
    const w = world();
    w.session('a-session', [], {mtimeMs: START_MS - 1});
    // b0 a second before UTC midnight of Nov 30 (now is Nov 30, 23:00Z).
    w.session(
      'b-session',
      [
        request('b0', '2026-11-29T23:59:59.000Z', 1_000_000),
        request('b1', IN_WEEK, 1_000_000),
      ],
      {mtimeMs: Date.parse('2026-11-30T13:00:00.000Z')},
    );
    const {text} = await printed({cost: true, timeZone: 'UTC', w});
    const flat = text.replace(/\s+/gu, ' ');
    expect(flat).toContain('This week: nothing this week Today: nothing today');
    expect(flat).toContain('This week: $8.00 Today: $4.00');
    // c has no sid: label, so the summary's Today is a lower bound.
    expect(flat).toContain(
      'Today: at least $4.00, 1 of 3 sessions counted, since ',
    );
    const {text: allTime} = await printed({allTime: true, cost: true, w});
    expect(allTime).not.toContain('Today');
  });

  function chainWorld(): World {
    const w = world();
    w.session('a-session', [], {mtimeMs: START_MS - 1});
    w.session('b-session', [
      request('b1', IN_WEEK, 1_000_000),
      request('b2', IN_WEEK, 1_000_000, 'claude-sonnet-5'),
    ]);
    return w;
  }

  test('each session gets a line, then the window, total, models, sessions and reasons', async () => {
    const {code, text} = await printed({cost: true, w: chainWorld()});
    expect(code).toBe(0);
    expect(text).toContain(
      '      Ended:        handed off\n      This week:    nothing this week\n',
    );
    // b1 is $4 of opus 5.5; b2 is $2 of sonnet 5.
    expect(text).toContain('      This week:    $6.00\n');
    expect(text).toContain(
      '      This week:    UNKNOWN: c has no sid: label, so its message log cannot be found\n',
    );
    expect(text).toContain(
      '  💵 Cost this week, at API list price, subagents included\n',
    );
    expect(text).toContain('Window:        2026-11-28 ');
    expect(text).toContain('(the reset named by live.json, read ');
    expect(text).toContain('Total:         at least $6.00\n');
    expect(text).toContain(
      'Sessions:      1 of 3 counted (a request since the window began)\n',
    );
    expect(text).toContain(
      'By model:      claude-opus-5-5  $4.00  1 request\n                     claude-sonnet-5  $2.00  1 request\n',
    );
    expect(text).toContain(
      // The capture drops the final newline of each write.
      'Why at least:  [#2] is not counted: c has no sid: label, so its message log cannot be found',
    );
  });

  test('an unreadable week says UNKNOWN with the reason, never $0, and the exit code is unchanged', async () => {
    const failed = resolveWeek(
      {kind: 'missing'},
      {kind: 'missing', path: '/nowhere/samples.jsonl'},
      START_MS,
    );
    const {code, text} = await printed({
      cost: true,
      readWeek: () => failed,
      w: chainWorld(),
    });
    expect(code).toBe(0);
    expect(text).toContain(
      'This week:    UNKNOWN: the cost could not be measured (the reason is at the end)',
    );
    expect(text.replace(/ +/gu, ' ')).toContain(
      "Total: UNKNOWN: the current week's reset is unknown",
    );
    // home-base-z2ynt.5 E6b: no reset is looked for without a week.
    expect(text.replace(/ +/gu, ' ')).toContain(
      'Since reset: not looked for: the week is unknown',
    );
    // The week is never $0. Today (E5) needs no week, so it is still measured.
    const weekLines = text
      .split('\n')
      .filter((line) => /This week:|Total:/u.test(line));
    expect(weekLines.length).toBeGreaterThan(0);
    expect(weekLines.join('\n')).not.toContain('$0.00');
  });

  test('without --cost the listing is exactly what renderChainListing gives', async () => {
    const {text} = await printed({cost: false, w: chainWorld()});
    const walk = walkChain('b', readersOf(CHAIN), {
      chainNameOfRoot: () => null,
    });
    if (walk.kind === 'failed') throw new Error(walk.reason);
    // The capture drops the final newline of each write.
    expect(`${text}\n`).toBe(
      renderChainListing(walk, chainListing(walk, noLog), {
        color: false,
        width: null,
      }),
    );
    expect(text).not.toContain('This week');
  });

  test('--help documents --cost: list price, subagents included, from the weekly window start', () => {
    const cli = join(import.meta.dirname, '..', 'src', 'cli.ts');
    const run = Bun.spawnSync(
      [process.execPath, cli, 'thread', 'chain', '--help'],
      {env: {...process.env, NO_COLOR: '1'}},
    );
    expect(run.exitCode).toBe(0);
    const help = run.stdout.toString().replace(/\s+/gu, ' ');
    expect(help).toContain('--cost');
    expect(help).toContain('API list price per model');
    expect(help).toContain('subagents included');
    expect(help).toContain('from the start of the current weekly window');
    expect(help).toContain('--all-time');
    expect(help).toContain('SINCE A RESET');
  });
});

describe('since a mid-week reset, in one read (home-base-6xvia.3 D11)', () => {
  /** a → b; a's requests straddle the reset, b's all follow it. */
  function resetWorld(): World {
    const w = world();
    const mtimeMs = Date.parse('2026-12-03T01:00:00.000Z');
    w.session(
      'a-session',
      [
        request('a-before', IN_WEEK, 1_000_000),
        request('a-at', RESET_BEFORE, 2_000_000),
        request('a-after', '2026-12-02T12:00:00.000Z', 1_000_000),
      ],
      {mtimeMs},
    );
    w.session(
      'b-session',
      [request('b1', '2026-12-03T00:00:00.000Z', 1_000_000)],
      {mtimeMs},
    );
    return w;
  }
  const PAIR = [bead('a', {continuedBy: 'b'}), bead('b', {continues: 'a'})];

  test("each member's files are read once for the week and the time since the reset", async () => {
    const w = resetWorld();
    const calls: (null | number)[][] = [];
    const readers: ChainCostReaders = {
      ...w.readers,
      price: (mainPath, starts) => {
        calls.push([...starts]);
        return w.readers.price(mainPath, starts);
      },
    };
    const read = await readChainCost({
      beadId: 'b',
      chainNameOfRoot: () => 'Scorpio',
      chainReaders: readersOf(PAIR),
      costReaders: readers,
      cwd: '/',
      env: {},
      nowMs: Date.parse('2026-12-03T12:00:00.000Z'),
      readReset: () => RESET,
      readWeek: () => WEEK,
      timeZone: 'UTC',
    });
    // One call per member, each with every start (home-base-z2ynt.5 E1):
    // since the chain's start (null), today, the week and since the reset.
    const today = Date.parse('2026-12-03T00:00:00.000Z');
    expect(calls).toEqual([
      [null, today, START_MS, RESET_BEFORE_MS],
      [null, today, START_MS, RESET_BEFORE_MS],
    ]);
    // The week: $4 + $8 + $4 (a) and $4 (b). Since the reset, from its
    // earlier reading on (>=): $8 + $4 (a) and $4 (b).
    expect(counted(read.week).usd).toBeCloseTo(20, 10);
    if (read.sinceReset.kind !== 'found') {
      throw new Error(`expected found: ${read.sinceReset.kind}`);
    }
    const since = counted(read.sinceReset.cost);
    expect(since.kind).toBe('known');
    expect(since.usd).toBeCloseTo(16, 10);
    expect(since.sessionsCounted).toBe(2);
    expect(since.window.startMs).toBe(RESET_BEFORE_MS);
    expect(read.sinceReset.reset.before.at).toBe(RESET_BEFORE);
  });

  test('no reset gives none, and a reset that could not be looked for gives couldNotCheck, never none', async () => {
    const input = {
      beadId: 'b',
      chainNameOfRoot: () => 'Scorpio',
      chainReaders: readersOf(PAIR),
      costReaders: resetWorld().readers,
      cwd: '/',
      env: {},
      readWeek: () => WEEK,
    };
    const none = await readChainCost({...input, readReset: () => NO_RESET});
    expect(none.sinceReset).toEqual(NO_RESET);
    const unreadable = await readChainCost({
      ...input,
      readReset: () => ({
        kind: 'unknown',
        reason: 'could not read statusline.jsonl: EACCES',
      }),
    });
    expect(unreadable.sinceReset).toEqual({
      kind: 'couldNotCheck',
      reason: 'could not read statusline.jsonl: EACCES',
    });
    expect(counted(unreadable.week).usd).toBeCloseTo(20, 10);
    const threw = await readChainCost({
      ...input,
      readReset: () => {
        throw new Error('history exploded');
      },
    });
    expect(threw.sinceReset).toEqual({
      kind: 'couldNotCheck',
      reason: 'looking for a mid-week reset threw: history exploded',
    });
  });

  test('the cache key covers both starts: another reset start is a miss', async () => {
    const w = resetWorld();
    let calls = 0;
    const readers: ChainCostReaders = {
      ...w.readers,
      price: (mainPath, starts) => {
        calls += 1;
        return w.readers.price(mainPath, starts);
      },
    };
    const walk = walkOf([bead('a')], 'a');
    await measureChainCosts({
      day: DAY,
      readers,
      reset: RESET,
      walk,
      week: WEEK,
    });
    expect(calls).toBe(1);
    await measureChainCosts({
      day: DAY,
      readers,
      reset: RESET,
      walk,
      week: WEEK,
    });
    expect(calls).toBe(1);
    const later: MidWeekResetRead =
      RESET.kind === 'found'
        ? {
            ...RESET,
            reset: {...RESET.reset, startMs: RESET_BEFORE_MS + 3_600_000},
          }
        : RESET;
    const read = await measureChainCosts({
      day: DAY,
      readers,
      reset: later,
      walk,
      week: WEEK,
    });
    expect(calls).toBe(2);
    if (read.sinceReset.kind !== 'found') throw new Error('expected found');
    // Only a-after ($4) follows the later start.
    expect(counted(read.sinceReset.cost).usd).toBeCloseTo(4, 10);
  });

  test('thread chain --cost shows the since-reset total and its bracket after the week', async () => {
    const out: string[] = [];
    const spy = captureWriteStdout((text) => out.push(text));
    try {
      await runThreadChain({
        color: false,
        cost: true,
        costReaders: resetWorld().readers,
        env: {JUSTIN_THREADS_STATE_DIR: '/nowhere'},
        member: 'b',
        nowMs: START_MS + 5 * DAY_MS,
        readLog: (sessionId) => ({kind: 'missing', path: `/logs/${sessionId}`}),
        readReset: () => RESET,
        readWeek: () => WEEK,
        readers: readersOf(PAIR),
        width: null,
      });
    } finally {
      spy.mockRestore();
    }
    const text = out.join('').replace(/\s+/gu, ' ');
    expect(text).toContain('Total: $20.00');
    expect(text).toContain(
      'Since reset: $16.00, 2 of 2 sessions counted, since 2026-12-0',
    );
    expect(text).toContain('The weekly percent fell from 100 % at ');
    expect(text).toContain('(samples.jsonl) to 1 % at ');
    expect(text.indexOf('Total: $20.00')).toBeLessThan(
      text.indexOf('Since reset'),
    );
  });
});

describe('the chain across all time (home-base-6xvia.3 D10)', () => {
  test('every request counts, whatever its date, and an old member is read', async () => {
    const w = world();
    // a: every file older than the week, one undated request.
    w.session(
      'a-session',
      [
        request('old', '2026-11-01T00:00:00.000Z', 1_000_000),
        request('undated', null, 1_000_000),
      ],
      {mtimeMs: START_MS - 10 * DAY_MS},
    );
    w.session('b-session', [request('b1', IN_WEEK, 2_000_000)]);
    const cost = counted(
      await measureChainCostAllTime({
        readers: w.readers,
        walk: walkOf(
          [bead('a', {continuedBy: 'b'}), bead('b', {continues: 'a'})],
          'a',
        ),
      }),
    );
    expect(cost.kind).toBe('known');
    expect(cost.usd).toBeCloseTo(16, 10);
    expect(cost.sessionsCounted).toBe(2);
    expect(cost.window).toEqual({kind: 'allTime'});
    expect(cost.members[0]?.cost).toMatchObject({
      kind: 'counted',
      requests: 2,
      undatedRequests: 0,
    });
  });

  test('thread chain --all-time prints whole-life dollars and reads no week', async () => {
    const w = world();
    w.session(
      'a-session',
      [request('old', '2026-11-01T00:00:00.000Z', 1_000_000)],
      {mtimeMs: START_MS - 10 * DAY_MS},
    );
    w.session('b-session', [request('b1', IN_WEEK, 1_000_000)]);
    const out: string[] = [];
    const spy = captureWriteStdout((text) => out.push(text));
    let code: number;
    try {
      code = await runThreadChain({
        allTime: true,
        color: false,
        cost: true,
        costReaders: w.readers,
        env: {JUSTIN_THREADS_STATE_DIR: w.root},
        member: 'b',
        readLog: (sessionId) => ({kind: 'missing', path: `/logs/${sessionId}`}),
        readReset: () => {
          throw new Error('no reset may be read under --all-time');
        },
        readWeek: () => {
          throw new Error('no week may be read under --all-time');
        },
        readers: readersOf([
          bead('a', {continuedBy: 'b'}),
          bead('b', {continues: 'a'}),
        ]),
        width: null,
      });
    } finally {
      spy.mockRestore();
    }
    const text = out.join('');
    expect(code).toBe(0);
    expect(text).toContain('      All time:     $4.00\n');
    expect(text).toContain(
      '  💵 Cost across all time, at API list price, subagents included\n',
    );
    expect(text).toContain('Total:     $8.00\n');
    expect(text).toContain(
      'Sessions:  2 of 2 counted (a request at any time)\n',
    );
    expect(text).not.toContain('This week');
    expect(text).not.toContain('Since reset');
  });
});

describe('the walk skips the reverse search from a running session (home-base-6xvia D7)', () => {
  /** a → b, linked by continues: only (a half-written link): b is found by the reverse search. */
  function halfLinked(startLabels: readonly string[] = []): {
    readers: ChainWalkReaders;
    reverseCalls: string[];
  } {
    const a = bead('a');
    const base = readersOf([
      {...a, labels: [...a.labels, ...startLabels]},
      bead('b', {continues: 'a'}),
    ]);
    const reverseCalls: string[] = [];
    return {
      readers: {
        ...base,
        findContinuing: (beadId, beadsDir) => {
          reverseCalls.push(beadId);
          return base.findContinuing(beadId, beadsDir);
        },
      },
      reverseCalls,
    };
  }

  test('with the option, a start bead with no continued-by: never calls the reverse reader', async () => {
    const throwing: ChainWalkReaders = {
      ...readersOf([
        bead('a', {continues: 'z'}),
        bead('z', {continuedBy: 'a'}),
      ]),
      findContinuing: () => {
        throw new Error('the reverse reader must not be called');
      },
    };
    const walk = walkChain('a', throwing, {
      chainNameOfRoot: () => 'Scorpio',
      skipReverseSearchFromStart: true,
    });
    expect(walk.kind).toBe('complete');
    const w = world();
    w.session('a-session', [request('a1', IN_WEEK, 1_000_000)]);
    w.session('z-session', [], {mtimeMs: START_MS - 1});
    const read = await readChainCost({
      beadId: 'a',
      chainNameOfRoot: () => 'Scorpio',
      chainReaders: throwing,
      costReaders: w.readers,
      cwd: '/',
      env: {},
      readReset: () => NO_RESET,
      readWeek: () => WEEK,
      startIsRunningSession: true,
    });
    expect(read.week.kind).toBe('known');
    expect(counted(read.week).usd).toBeCloseTo(4, 10);
  });

  test('a handed-off start bead still searches', async () => {
    const {readers, reverseCalls} = halfLinked([
      'handed-off',
      'successor-started',
    ]);
    const w = world();
    w.session('a-session', [request('a1', IN_WEEK, 1_000_000)]);
    w.session('b-session', [request('b1', IN_WEEK, 1_000_000)]);
    const read = await readChainCost({
      beadId: 'a',
      chainNameOfRoot: () => 'Scorpio',
      chainReaders: readers,
      costReaders: w.readers,
      cwd: '/',
      env: {},
      readReset: () => NO_RESET,
      readWeek: () => WEEK,
      startIsRunningSession: true,
    });
    expect(reverseCalls).toContain('a');
    const cost = counted(read.week);
    expect(cost.members.map((member) => member.beadId)).toEqual(['a', 'b']);
    expect(cost.usd).toBeCloseTo(8, 10);
  });

  test('without the option, nothing changes: the reverse search runs from the start', async () => {
    const {readers, reverseCalls} = halfLinked();
    const walk = walkChain('a', readers, {chainNameOfRoot: () => 'Scorpio'});
    expect(walk.kind).toBe('complete');
    expect(reverseCalls).toEqual(['a', 'b']);
    expect(
      walk.kind === 'failed' ? [] : walk.members.map((member) => member.beadId),
    ).toEqual(['a', 'b']);
    reverseCalls.length = 0;
    const w = world();
    w.session('a-session', [request('a1', IN_WEEK, 1_000_000)]);
    w.session('b-session', [request('b1', IN_WEEK, 1_000_000)]);
    const read = await readChainCost({
      beadId: 'a',
      chainNameOfRoot: () => 'Scorpio',
      chainReaders: readers,
      costReaders: w.readers,
      cwd: '/',
      env: {},
      readReset: () => NO_RESET,
      readWeek: () => WEEK,
    });
    expect(reverseCalls).toContain('a');
    expect(counted(read.week).members).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// home-base-z2ynt.5 E1, E2: today from local midnight, the per-window cache
// across a day change, and the chain's start
// ---------------------------------------------------------------------------

const LA = 'America/Los_Angeles';

describe('today starts at local midnight (home-base-z2ynt.5 E1)', () => {
  test('Los Angeles: 2026-12-04 starts at 08:00Z, and a minute before it is still Dec 3', () => {
    expect(localDayOf(Date.parse('2026-12-04T09:03:00Z'), LA)).toEqual({
      dayKey: '2026-12-04',
      startMs: Date.parse('2026-12-04T08:00:00Z'),
    });
    expect(localDayOf(Date.parse('2026-12-04T07:59:00Z'), LA)).toEqual({
      dayKey: '2026-12-03',
      startMs: Date.parse('2026-12-03T08:00:00Z'),
    });
    expect(localDayOf(Date.parse('2026-12-04T09:03:00Z'), 'UTC')).toEqual({
      dayKey: '2026-12-04',
      startMs: Date.parse('2026-12-04T00:00:00Z'),
    });
  });

  test('the daylight-time change: 2026-11-01 starts at 07:00Z (PDT), though the evening is PST', () => {
    // At 20:00Z it is 12:00 pm PST (-8); the day began at midnight PDT (-7).
    expect(localDayOf(Date.parse('2026-11-01T20:00:00Z'), LA)).toEqual({
      dayKey: '2026-11-01',
      startMs: Date.parse('2026-11-01T07:00:00Z'),
    });
    // The next day starts at midnight PST.
    expect(localDayOf(Date.parse('2026-11-02T20:00:00Z'), LA).startMs).toBe(
      Date.parse('2026-11-02T08:00:00Z'),
    );
  });
});

describe('the per-window cache across a day change (home-base-z2ynt.5 E1)', () => {
  /** Day 1 is 2026-12-03 in Los Angeles; day 2 begins at 2026-12-04T08:00Z. */
  const DAY2_MS = Date.parse('2026-12-04T08:00:00Z');
  const ABC = [
    bead('a', {continuedBy: 'b'}),
    bead('b', {continuedBy: 'c', continues: 'a'}),
    bead('c', {continues: 'b'}),
  ];

  test('a new day re-reads only the member with a file changed since midnight, and today counts from midnight', async () => {
    const w = world();
    // a: finished before the week. b: finished on day 1. c: live.
    w.session('a-session', [request('a1', '2026-11-20T12:00:00.000Z', 1)], {
      mtimeMs: START_MS - DAY_MS,
    });
    w.session('b-session', [request('b1', IN_WEEK, 1_000_000)], {
      mtimeMs: Date.parse('2026-12-03T20:00:00Z'),
    });
    const cDay1 = [request('c1', '2026-12-03T21:00:00.000Z', 1_000_000)];
    w.session('c-session', cDay1, {
      mtimeMs: Date.parse('2026-12-03T21:00:00Z'),
    });
    const read: string[][] = [];
    const readers: ChainCostReaders = {
      ...w.readers,
      price: (mainPath, starts) => {
        read.at(-1)?.push(mainPath.replace(/^.*\/(\w)-session\.jsonl$/u, '$1'));
        return w.readers.price(mainPath, starts);
      },
    };
    const run = async (nowMs: number) => {
      read.push([]);
      return await readChainCost({
        beadId: 'c',
        chainNameOfRoot: () => 'Scorpio',
        chainReaders: readersOf(ABC),
        costReaders: readers,
        cwd: '/',
        env: {},
        nowMs,
        readLog: (sessionId) => ({kind: 'missing', path: `/l/${sessionId}`}),
        readReset: () => NO_RESET,
        readWeek: () => WEEK,
        timeZone: LA,
      });
    };
    // Day 1, 2 pm: every member read once (a for its whole life only).
    await run(Date.parse('2026-12-03T22:00:00Z'));
    expect(read.at(-1)?.sort()).toEqual(['a', 'b', 'c']);
    // Again on day 1: nothing changed, nothing read.
    await run(Date.parse('2026-12-03T23:00:00Z'));
    expect(read.at(-1)).toEqual([]);
    // c writes on both sides of midnight; the next run is day 2, 1 am.
    w.session(
      'c-session',
      [
        ...cDay1,
        request('c-late', '2026-12-04T07:59:59.999Z', 1_000_000),
        request('c-midnight', '2026-12-04T08:00:00.000Z', 2_000_000),
        request('c-new', '2026-12-04T08:30:00.000Z', 1_000_000),
      ],
      {mtimeMs: DAY2_MS + 30 * 60 * 1000},
    );
    const day2 = await run(Date.parse('2026-12-04T09:00:00Z'));
    // Only c: b's week and whole life are cached, and none of its files
    // changed since midnight, so it has no today to read.
    expect(read.at(-1)).toEqual(['c']);
    const today = counted(day2.today);
    expect(today.window).toEqual({dayKey: '2026-12-04', startMs: DAY2_MS});
    // c-midnight ($8) and c-new ($4): c-late, a millisecond before, is day 1.
    expect(today.usd).toBeCloseTo(12, 10);
    expect(today.sessionsCounted).toBe(1);
    expect(today.members.map((member) => member.cost.kind)).toEqual([
      'nothing',
      'nothing',
      'counted',
    ]);
    // The week holds b and all of c: $4 + $4 + $4 + $8 + $4.
    expect(counted(day2.week).usd).toBeCloseTo(24, 10);
  });
});

describe("the chain's start and index, from the walk (home-base-z2ynt.5 E2)", () => {
  const log =
    (byId: Record<string, readonly (null | string)[]>) =>
    (sessionId: string): MessageLogRead => {
      const ats = byId[sessionId];
      if (ats == null) return {kind: 'missing', path: `/logs/${sessionId}`};
      return {
        failures: [],
        kind: 'read',
        lines: ats.map(
          (at): MessageLine => ({
            at,
            cwd: null,
            event: 'UserPromptSubmit',
            role: 'user',
            text: 'x',
          }),
        ),
        path: `/logs/${sessionId}`,
      };
    };

  test('known: the earliest dated line of the first session, not of the start bead', () => {
    const facts = chainFactsOf(
      walkOf(THREE, 'b'),
      log({
        'a-session': [null, '2026-11-26T01:02:00.000Z', '2026-11-25T09:00:00Z'],
        'b-session': ['2026-11-20T00:00:00.000Z'],
      }),
    );
    expect(facts).toEqual({
      index: {first: false, index: 2, kind: 'known'},
      name: 'Scorpio',
      start: {at: '2026-11-25T09:00:00Z', kind: 'known'},
    });
    expect(chainFactsOf(walkOf(THREE, 'a'), log({})).index).toEqual({
      first: true,
      index: 1,
      kind: 'known',
    });
  });

  test('unknown: said with the reason, never a date', () => {
    expect(chainFactsOf(walkOf(THREE, 'c'), log({})).start).toEqual({
      kind: 'unknown',
      reason: '[Scorpio]: no message log at /logs/a-session',
    });
    expect(
      chainFactsOf(walkOf(THREE, 'c'), log({'a-session': [null]})).start,
    ).toEqual({
      kind: 'unknown',
      reason: '[Scorpio]: no line of its message log is dated',
    });
  });
});
