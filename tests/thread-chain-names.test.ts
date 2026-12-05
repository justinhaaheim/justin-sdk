/**
 * Chain names (home-base-l2ejg.11, D5 in home-base-l2ejg.3): the pool, the
 * spellings, the machine-wide registry and the name in a session's title. The
 * fixtures are synthetic; every registry lives in the test's own $TMPDIR
 * sandbox. The capture's self-heal over a real br is tested in
 * thread-workspace-name.test.ts, and a real handed-off chain in
 * thread-handoff-number.test.ts.
 *
 * Controls: the race test fails without the lock (every child gets the first
 * pool name), and the registry failure tests fail when a line that does not
 * parse is skipped instead of failing the read.
 */

import {afterEach, describe, expect, test} from 'bun:test';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'fs';
import {join} from 'path';

import {PLAIN_STYLE} from '../src/cli-style';
import {
  chainNameLabel,
  chainNameOfLabels,
  chainNameText,
  parseChainName,
  romanNumeral,
} from '../src/thread/chain-name';
import {
  CHAIN_NAME_POOL,
  KNOWN_CHAIN_NAMES,
  SIMPSONS_CHAIN_NAMES,
} from '../src/thread/chain-name-pool';
import {FINAL_FANTASY_CHAIN_NAMES} from '../src/thread/chain-name-pool-final-fantasy';
import {
  chainEntryNamed,
  chainNameForRoot,
  chainNameInRegistry,
  chainNamesPath,
  claimChainNameReservation,
  firstPoolChainNamesPath,
  holdChainNameReservation,
  readChainNames,
  registryChainNamer,
  reserveChainName,
} from '../src/thread/chain-names';
import {continuationLabels, successorMarks} from '../src/thread/handoff-number';
import {handoffSummary} from '../src/thread/handoff-summary';
import {
  carriesSessionMarks,
  parseSessionName,
  sessionDisplayName,
  sessionMarksOf,
  sessionNameParts,
} from '../src/thread/session-name';
import {createSandbox, type Sandbox} from './sandbox';

const sandboxes: Sandbox[] = [];
afterEach(() => {
  while (sandboxes.length > 0) sandboxes.pop()?.cleanup();
});

function stateEnv(): Record<string, string | undefined> {
  const sb = createSandbox();
  sandboxes.push(sb);
  return {JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state')};
}

const SMALL_POOL = ['Ann', 'Bob', 'Cat'];
const first = () => 0;

describe('the Simpsons pool (no longer drawn from)', () => {
  const source = readFileSync(
    join(import.meta.dirname, '..', 'src', 'thread', 'chain-name-pool.ts'),
    'utf8',
  );

  test('at least 80 names, each one word of letters, a capital first, at most 8 characters', () => {
    expect(SIMPSONS_CHAIN_NAMES.length).toBeGreaterThanOrEqual(80);
    for (const name of SIMPSONS_CHAIN_NAMES) {
      expect(name).toMatch(/^[A-Z][a-z]{1,7}$/u);
    }
  });

  test('every entry names a season from 1 to 9 and an episode, in a comment', () => {
    const entries = source
      .split('\n')
      .filter((line) => /^\s*'[A-Za-z]+',/u.test(line));
    expect(entries).toHaveLength(SIMPSONS_CHAIN_NAMES.length);
    for (const line of entries) {
      expect(line).toMatch(/\/\/ .*season [1-9], ".+"$/u);
    }
  });

  test('every name still reads back as itself, and as the tool`s', () => {
    for (const name of SIMPSONS_CHAIN_NAMES) {
      expect(parseChainName(name)).toEqual({base: name, generation: 1});
    }
  });
});

// home-base-13h2s.9: new chains draw from Final Fantasy IV, VI and VII.
describe('the Final Fantasy pool (new chains draw from it)', () => {
  const source = readFileSync(
    join(
      import.meta.dirname,
      '..',
      'src',
      'thread',
      'chain-name-pool-final-fantasy.ts',
    ),
    'utf8',
  );

  test('it is the pool new names come from; both pools are recognised', () => {
    expect(CHAIN_NAME_POOL).toBe(FINAL_FANTASY_CHAIN_NAMES);
    expect(KNOWN_CHAIN_NAMES).toEqual([
      ...SIMPSONS_CHAIN_NAMES,
      ...FINAL_FANTASY_CHAIN_NAMES,
    ]);
  });

  test('at least 250 names: one word or two joined, each capitalised, 3 to 10 letters', () => {
    expect(FINAL_FANTASY_CHAIN_NAMES.length).toBeGreaterThanOrEqual(250);
    for (const name of FINAL_FANTASY_CHAIN_NAMES) {
      expect(name).toMatch(/^[A-Z][a-z]+(?:[A-Z][a-z]+)?$/u);
      expect(`${name}: ${name.length}`).toMatch(/: ([3-9]|10)$/u);
    }
  });

  test('every entry names its game and what it is, in a comment', () => {
    const entries = source
      .split('\n')
      .filter((line) => /^\s*'[A-Za-z]+',/u.test(line));
    expect(entries).toHaveLength(FINAL_FANTASY_CHAIN_NAMES.length);
    for (const line of entries) {
      expect(line).toMatch(
        /\/\/ FF (IV|VI|VII), (character|place|vehicle|weapon|item|magic|materia|summon|boss|monster|ability|job|group|thing|word)\b.*: .+$/u,
      );
    }
  });

  test('every name reads back as itself, and as the tool`s', () => {
    for (const name of FINAL_FANTASY_CHAIN_NAMES) {
      expect(parseChainName(name)).toEqual({base: name, generation: 1});
    }
  });
});

describe('both pools together', () => {
  test('no two names share their first three letters, across both pools', () => {
    const starts = new Map<string, string>();
    for (const name of KNOWN_CHAIN_NAMES) {
      const start = name.slice(0, 3).toLowerCase();
      expect(
        `${name} shares "${start}" with ${starts.get(start) ?? 'none'}`,
      ).toBe(`${name} shares "${start}" with none`);
      starts.set(start, name);
    }
  });
});

describe('the spellings', () => {
  test('text, label and generation', () => {
    expect(chainNameText({base: 'Moe', generation: 1})).toBe('Moe');
    expect(chainNameText({base: 'Moe', generation: 2})).toBe('Moe II');
    expect(chainNameLabel({base: 'Moe', generation: 1})).toBe('chain:Moe');
    expect(chainNameLabel({base: 'Moe', generation: 14})).toBe('chain:Moe_XIV');
    expect(romanNumeral(1999)).toBe('MCMXCIX');
  });

  test('both spellings parse; anything else does not', () => {
    expect(parseChainName('Moe II')).toEqual({base: 'Moe', generation: 2});
    expect(parseChainName('Moe_XIV')).toEqual({base: 'Moe', generation: 14});
    for (const text of [
      'Moe I',
      'Moe IIII',
      'Notes',
      'moe',
      'Moe 2',
      'Moe-2',
    ]) {
      expect(parseChainName(text)).toBeNull();
    }
  });

  // home-base-13h2s.9: two words joined, each with its capital.
  test('a two-word name parses in both spellings, and only as written', () => {
    expect(parseChainName('LunarWhale')).toEqual({
      base: 'LunarWhale',
      generation: 1,
    });
    expect(parseChainName('CaitSith IV')).toEqual({
      base: 'CaitSith',
      generation: 4,
    });
    expect(parseChainName('LunarWhale_XIV')).toEqual({
      base: 'LunarWhale',
      generation: 14,
    });
    expect(chainNameLabel({base: 'LunarWhale', generation: 2})).toBe(
      'chain:LunarWhale_II',
    );
    for (const text of [
      'Lunarwhale',
      'lunarWhale',
      'LunarWhaleIi',
      'LunarWhale I',
      'Lunar Whale',
      'NotesTwo',
      'CaitSithIV',
    ]) {
      expect(parseChainName(text)).toBeNull();
    }
  });

  test('a label stays inside br`s limit: 50 characters of [A-Za-z0-9_:-]', () => {
    for (const base of KNOWN_CHAIN_NAMES) {
      const label = chainNameLabel({base, generation: 388});
      expect(label).toMatch(/^[A-Za-z0-9_:-]{1,50}$/u);
    }
  });

  test('the labels: none, one (the same label twice is one), two different, or not a name', () => {
    expect(chainNameOfLabels(['session'])).toEqual({kind: 'none'});
    expect(chainNameOfLabels(['chain:Moe_II', 'chain:Moe_II'])).toEqual({
      kind: 'one',
      name: {base: 'Moe', generation: 2},
    });
    expect(chainNameOfLabels(['chain:Moe', 'chain:Apu'])).toMatchObject({
      kind: 'unreadable',
    });
    expect(chainNameOfLabels(['chain:Notes'])).toMatchObject({
      kind: 'unreadable',
    });
  });
});

describe('the registry', () => {
  test('every chain gets a name no other chain has had, then generation II, then III', () => {
    const env = stateEnv();
    const names = Array.from({length: 7}, (_, index) => {
      const outcome = chainNameForRoot({
        env,
        pool: SMALL_POOL,
        random: first,
        root: `t-root${index}`,
      });
      if (outcome.kind !== 'assigned') throw new Error(JSON.stringify(outcome));
      return chainNameText(outcome.name);
    });
    expect(names).toEqual([
      'Ann',
      'Bob',
      'Cat',
      'Ann II',
      'Bob II',
      'Cat II',
      'Ann III',
    ]);
    expect(new Set(names).size).toBe(names.length);
  });

  test('a chain asked again gets the name it has, and nothing is appended', () => {
    const env = stateEnv();
    const given = chainNameForRoot({env, pool: SMALL_POOL, root: 't-a'});
    const before = readFileSync(chainNamesPath(env), 'utf8');
    const again = chainNameForRoot({env, pool: SMALL_POOL, root: 't-a'});
    expect(again.kind).toBe('found');
    expect(again.kind !== 'failed' && given.kind !== 'failed').toBe(true);
    if (again.kind === 'failed' || given.kind === 'failed') return;
    expect(again.name).toEqual(given.name);
    expect(readFileSync(chainNamesPath(env), 'utf8')).toBe(before);
  });

  test('the pick is random among the free names', () => {
    const env = stateEnv();
    const outcome = chainNameForRoot({
      env,
      pool: SMALL_POOL,
      random: () => 0.99,
      root: 't-x',
    });
    expect(outcome).toMatchObject({name: {base: 'Cat', generation: 1}});
  });

  test('a registry namer remembers for the run, and the look-up-only one hands out nothing', () => {
    const env = stateEnv();
    const lookOnly = registryChainNamer(env, {assign: false});
    expect(lookOnly.nameFor('t-a')).toMatchObject({kind: 'failed'});
    expect(existsSync(chainNamesPath(env))).toBe(false);
    const namer = registryChainNamer(env);
    const given = namer.nameFor('t-a');
    expect(given.kind).toBe('assigned');
    expect(namer.nameFor('t-a')).toMatchObject({kind: 'found'});
    if (given.kind === 'failed') throw new Error(given.reason);
    expect(registryChainNamer(env, {assign: false}).nameFor('t-a')).toEqual({
      kind: 'found',
      name: given.name,
    });
  });
});

// home-base-13h2s.9: one registry file per pool. Every SDK on the Mac shares
// the registry, and an older SDK fails its whole read on a name it does not
// know, so the Final Fantasy names never go in chain-names.jsonl.
describe('two registry files: new names in their own, the Simpsons file left to older SDKs', () => {
  const linesOf = (path: string) =>
    readFileSync(path, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  const writeFirstPool = (
    env: Record<string, string | undefined>,
    lines: Record<string, string>[],
  ) => {
    mkdirSync(env.JUSTIN_THREADS_STATE_DIR ?? '', {recursive: true});
    writeFileSync(
      firstPoolChainNamesPath(env),
      lines.map((line) => `${JSON.stringify(line)}\n`).join(''),
    );
  };
  /**
   * What an SDK from before home-base-13h2s.9 does with each line of
   * chain-names.jsonl: it reads the name with only the Simpsons names known,
   * and a line it cannot read fails its whole read.
   */
  const olderSdkReads = (path: string): boolean =>
    linesOf(path).every(
      (line) =>
        typeof line.name === 'string' &&
        parseChainName(line.name, new Set(SIMPSONS_CHAIN_NAMES)) != null,
    );

  test('a new chain gets a Final Fantasy name, in the new file; the Simpsons file is untouched', () => {
    const env = stateEnv();
    writeFirstPool(env, [{assignedAt: '', name: 'Moe', root: 't-old'}]);
    const before = readFileSync(firstPoolChainNamesPath(env), 'utf8');
    for (const root of ['t-a', 't-b', 't-c']) {
      const outcome = chainNameForRoot({env, root});
      if (outcome.kind !== 'assigned') throw new Error(JSON.stringify(outcome));
      expect(FINAL_FANTASY_CHAIN_NAMES).toContain(outcome.name.base);
    }
    expect(chainNamesPath(env)).toEndWith('chain-names-final-fantasy.jsonl');
    expect(linesOf(chainNamesPath(env))).toHaveLength(3);
    // Negative control: an older SDK still reads its file, so it still names
    // chains. A Final Fantasy name in that file would fail its whole read.
    expect(readFileSync(firstPoolChainNamesPath(env), 'utf8')).toBe(before);
    expect(olderSdkReads(firstPoolChainNamesPath(env))).toBe(true);
    expect(olderSdkReads(chainNamesPath(env))).toBe(false);
  });

  test('a chain an older SDK named keeps its Simpsons name, and nothing is appended', () => {
    const env = stateEnv();
    writeFirstPool(env, [{assignedAt: '', name: 'Moe II', root: 't-a'}]);
    expect(chainNameForRoot({env, root: 't-a'})).toEqual({
      kind: 'found',
      name: {base: 'Moe', generation: 2},
    });
    expect(existsSync(chainNamesPath(env))).toBe(false);
    expect(registryChainNamer(env, {assign: false}).nameFor('t-a')).toEqual({
      kind: 'found',
      name: {base: 'Moe', generation: 2},
    });
    const read = readChainNames(env);
    if (read.kind !== 'read') throw new Error(read.reason);
    expect(chainEntryNamed(read.entries, 'moe ii')).toMatchObject({
      root: 't-a',
    });
  });

  test('a root in both files: the new file`s line wins, as it was written first', () => {
    const env = stateEnv();
    const kefka = chainNameForRoot({env, random: first, root: 't-a'});
    if (kefka.kind !== 'assigned') throw new Error(JSON.stringify(kefka));
    // An older SDK, which cannot see the new file, names the same root later.
    writeFirstPool(env, [{assignedAt: '', name: 'Moe', root: 't-a'}]);
    const read = readChainNames(env);
    if (read.kind !== 'read') throw new Error(read.reason);
    expect(chainNameInRegistry(read.entries, 't-a')).toEqual(kefka.name);
    expect(chainNameForRoot({env, root: 't-a'})).toEqual({
      kind: 'found',
      name: kefka.name,
    });
    expect(registryChainNamer(env).nameFor('t-a')).toEqual({
      kind: 'found',
      name: kefka.name,
    });
  });

  test('a reservation an older SDK made is held and claimed in its own file, where older SDKs read', () => {
    const env = stateEnv();
    const ID = '20261128T210405Z-1a2b3c4d';
    const S1 = '5e551011-aaaa-4bbb-8ccc-000000000001';
    writeFirstPool(env, [
      {assignedAt: '', name: 'Apu', root: `reservation:${ID}`},
    ]);
    expect(
      holdChainNameReservation({env, reservation: ID, sessionId: S1}),
    ).toEqual({
      before: false,
      kind: 'held',
      name: {base: 'Apu', generation: 1},
    });
    expect(
      claimChainNameReservation({
        env,
        reservation: ID,
        root: 't-a',
        sessionId: S1,
      }),
    ).toEqual({kind: 'claimed', name: {base: 'Apu', generation: 1}});
    expect(existsSync(chainNamesPath(env))).toBe(false);
    expect(linesOf(firstPoolChainNamesPath(env))).toMatchObject([
      {name: 'Apu', root: `reservation:${ID}`},
      {claims: ID, name: 'Apu', root: `reservation:${ID}:session:${S1}`},
      {claims: ID, name: 'Apu', root: 't-a'},
    ]);
    expect(olderSdkReads(firstPoolChainNamesPath(env))).toBe(true);
  });

  test('a reservation this SDK makes is a Final Fantasy name in the new file', () => {
    const env = stateEnv();
    const reserved = reserveChainName({env, id: '20261130T210405Z-00000001'});
    if (reserved.kind !== 'reserved') throw new Error(reserved.reason);
    expect(FINAL_FANTASY_CHAIN_NAMES).toContain(reserved.name.base);
    expect(linesOf(chainNamesPath(env))).toHaveLength(1);
    expect(existsSync(firstPoolChainNamesPath(env))).toBe(false);
  });

  test('a line that does not parse in the Simpsons file fails the read too: it could hold a name', () => {
    const env = stateEnv();
    mkdirSync(env.JUSTIN_THREADS_STATE_DIR ?? '', {recursive: true});
    writeFileSync(firstPoolChainNamesPath(env), '{"root": "t-b", "na\n');
    const outcome = chainNameForRoot({env, root: 't-c'});
    expect(outcome).toMatchObject({kind: 'failed'});
    expect(outcome.kind === 'failed' ? outcome.reason : '').toContain(
      'chain-names.jsonl line 1 is not JSON',
    );
    expect(existsSync(chainNamesPath(env))).toBe(false);
  });
});

describe('failure is not empty: no name is handed out, and the file is left as it was', () => {
  test('a line that does not parse could hold a name, so it fails the read', () => {
    const env = stateEnv();
    chainNameForRoot({env, pool: SMALL_POOL, root: 't-a'});
    appendFileSync(chainNamesPath(env), '{"root": "t-b", "na\n');
    const before = readFileSync(chainNamesPath(env), 'utf8');
    const outcome = chainNameForRoot({env, pool: SMALL_POOL, root: 't-c'});
    expect(outcome).toMatchObject({kind: 'failed'});
    expect(outcome.kind === 'failed' ? outcome.reason : '').toContain(
      'line 2 is not JSON',
    );
    expect(readFileSync(chainNamesPath(env), 'utf8')).toBe(before);
    expect(readChainNames(env, SMALL_POOL)).toMatchObject({kind: 'failed'});
  });

  test('a line holding a name outside the pool fails the read', () => {
    const env = stateEnv();
    mkdirSync(join(env.JUSTIN_THREADS_STATE_DIR ?? '', ''), {recursive: true});
    writeFileSync(
      chainNamesPath(env),
      `${JSON.stringify({assignedAt: '', name: 'Zed', root: 't-a'})}\n`,
    );
    expect(
      chainNameForRoot({env, pool: SMALL_POOL, root: 't-b'}),
    ).toMatchObject({kind: 'failed'});
  });

  test('a registry that cannot be read', () => {
    const env = stateEnv();
    mkdirSync(chainNamesPath(env), {recursive: true});
    expect(chainNameForRoot({env, root: 't-a'})).toMatchObject({
      kind: 'failed',
    });
  });

  test('a lock that stays held', () => {
    const env = stateEnv();
    const dir = env.JUSTIN_THREADS_STATE_DIR ?? '';
    mkdirSync(dir, {recursive: true});
    // Held by this very process, which is alive, so it is never stolen.
    writeFileSync(join(dir, 'chain-names.lock'), String(process.pid));
    const outcome = chainNameForRoot({env, pool: SMALL_POOL, root: 't-a'});
    expect(outcome).toMatchObject({kind: 'failed'});
    expect(outcome.kind === 'failed' ? outcome.reason : '').toContain(
      'stayed held',
    );
    expect(existsSync(chainNamesPath(env))).toBe(false);
  });
});

// home-base-9fp8c.2: `thread spawn` reserves a first session's name before
// launch, and that session's capture claims it.
describe('reserved at spawn: a reservation line, then one claim', () => {
  const ID = '20261128T210405Z-1a2b3c4d';
  const lines = (env: Record<string, string | undefined>) =>
    readFileSync(chainNamesPath(env), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);

  test('a reservation is a plain line an older reader parses, and its name is taken', () => {
    const env = stateEnv();
    const reserved = reserveChainName({
      env,
      id: ID,
      pool: SMALL_POOL,
      random: first,
    });
    expect(reserved).toEqual({
      kind: 'reserved',
      name: {base: 'Ann', generation: 1},
    });
    const [line] = lines(env);
    // The shape an SDK pinned before reservations reads: a non-empty root and
    // a pool name, and no bead id starts with the root.
    expect(line).toMatchObject({name: 'Ann', root: `reservation:${ID}`});
    expect(Object.keys(line ?? {}).sort()).toEqual([
      'assignedAt',
      'name',
      'root',
    ]);
    expect(
      chainNameForRoot({env, pool: SMALL_POOL, random: first, root: 't-a'}),
    ).toEqual({
      kind: 'assigned',
      name: {base: 'Bob', generation: 1},
    });
  });

  test('a claim takes the reserved name, once; the second asker gets an ordinary pick and why', () => {
    const env = stateEnv();
    reserveChainName({env, id: ID, pool: SMALL_POOL, random: first});
    expect(
      chainNameForRoot({
        env,
        pool: SMALL_POOL,
        random: first,
        reservation: ID,
        root: 't-a',
      }),
    ).toEqual({kind: 'claimed', name: {base: 'Ann', generation: 1}});
    expect(lines(env)[1]).toMatchObject({claims: ID, name: 'Ann', root: 't-a'});
    const second = chainNameForRoot({
      env,
      pool: SMALL_POOL,
      random: first,
      reservation: ID,
      root: 't-b',
    });
    expect(second).toMatchObject({
      kind: 'assigned',
      name: {base: 'Bob', generation: 1},
    });
    expect(second.kind === 'assigned' ? second.unclaimed : '').toBe(
      `reservation ${ID} (Ann) was already claimed by t-a`,
    );
    // The first root asked again: its own, and nothing appended.
    const before = readFileSync(chainNamesPath(env), 'utf8');
    expect(
      chainNameForRoot({env, pool: SMALL_POOL, reservation: ID, root: 't-a'}),
    ).toEqual({kind: 'found', name: {base: 'Ann', generation: 1}});
    expect(readFileSync(chainNamesPath(env), 'utf8')).toBe(before);
    // A reader of a root gives t-a the name (the readers over the real pool
    // are checked against a real capture in thread-workspace-name.test.ts).
    const read = readChainNames(env, SMALL_POOL);
    if (read.kind !== 'read') throw new Error(read.reason);
    expect(chainNameInRegistry(read.entries, 't-a')).toEqual({
      base: 'Ann',
      generation: 1,
    });
  });

  test('a reservation the registry does not hold, or not an id at all: an ordinary pick, and why', () => {
    const env = stateEnv();
    const missing = chainNameForRoot({
      env,
      pool: SMALL_POOL,
      random: first,
      reservation: ID,
      root: 't-a',
    });
    expect(missing).toMatchObject({
      kind: 'assigned',
      unclaimed: `the registry holds no reservation ${ID}`,
    });
    const garbled = chainNameForRoot({
      env,
      pool: SMALL_POOL,
      random: first,
      reservation: 'x y',
      root: 't-b',
    });
    expect(garbled).toMatchObject({
      kind: 'assigned',
      unclaimed: '"x y" is not a reservation id',
    });
    expect(reserveChainName({env, id: 'x y'})).toMatchObject({kind: 'failed'});
  });

  test('a root named before its claim keeps that name, and says the reservation was not used', () => {
    const env = stateEnv();
    reserveChainName({env, id: ID, pool: SMALL_POOL, random: first});
    chainNameForRoot({env, pool: SMALL_POOL, random: first, root: 't-a'});
    const late = chainNameForRoot({
      env,
      pool: SMALL_POOL,
      reservation: ID,
      root: 't-a',
    });
    expect(late).toEqual({
      kind: 'found',
      name: {base: 'Bob', generation: 1},
      unclaimed: `the registry already named t-a Bob, so reservation ${ID} was not used`,
    });
  });

  test('a name leads to the session that claimed it; a reservation nobody claimed leads nowhere', () => {
    const env = stateEnv();
    reserveChainName({env, id: ID, pool: SMALL_POOL, random: first});
    const read = () => {
      const got = readChainNames(env, SMALL_POOL);
      if (got.kind !== 'read') throw new Error(got.reason);
      return got.entries;
    };
    expect(chainEntryNamed(read(), 'ann')).toBeNull();
    chainNameForRoot({env, pool: SMALL_POOL, reservation: ID, root: 't-a'});
    expect(chainEntryNamed(read(), 'Ann')).toMatchObject({
      claims: ID,
      root: 't-a',
    });
  });

  test('reserving fails like naming: nothing is reserved, and why comes back', () => {
    const unreadable = stateEnv();
    mkdirSync(chainNamesPath(unreadable), {recursive: true});
    const read = reserveChainName({env: unreadable, id: ID});
    expect(read).toMatchObject({kind: 'failed'});
    expect(read.kind === 'failed' ? read.reason : '').toContain(
      'could not be read',
    );

    const held = stateEnv();
    const dir = held.JUSTIN_THREADS_STATE_DIR ?? '';
    mkdirSync(dir, {recursive: true});
    writeFileSync(join(dir, 'chain-names.lock'), String(process.pid));
    const locked = reserveChainName({env: held, id: ID, pool: SMALL_POOL});
    expect(locked.kind === 'failed' ? locked.reason : '').toContain(
      'stayed held',
    );
    expect(existsSync(chainNamesPath(held))).toBe(false);
  });

  test('a claims field that is not an id fails the read: it could be the claim that took a name', () => {
    const env = stateEnv();
    mkdirSync(env.JUSTIN_THREADS_STATE_DIR ?? '', {recursive: true});
    writeFileSync(
      chainNamesPath(env),
      `${JSON.stringify({assignedAt: '', claims: 7, name: 'Ann', root: 't-a'})}\n`,
    );
    expect(readChainNames(env, SMALL_POOL)).toMatchObject({kind: 'failed'});
  });
});

// home-base-9fp8c.6: the capture holds the reservation before br files the
// bead, labels the bead at birth, then writes the claim line.
describe('held at birth: a hold line, then the claim line', () => {
  const ID = '20261128T210405Z-1a2b3c4d';
  const S1 = '5e551011-aaaa-4bbb-8ccc-000000000001';
  const S2 = '5e551011-aaaa-4bbb-8ccc-000000000002';
  const ANN = {base: 'Ann', generation: 1};
  const lines = (env: Record<string, string | undefined>) =>
    readFileSync(chainNamesPath(env), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  const entries = (env: Record<string, string | undefined>) => {
    const read = readChainNames(env, SMALL_POOL);
    if (read.kind !== 'read') throw new Error(read.reason);
    return read.entries;
  };
  const reserved = () => {
    const env = stateEnv();
    reserveChainName({env, id: ID, pool: SMALL_POOL, random: first});
    return env;
  };

  test('a hold is exclusive: another session finds the reservation claimed, the holder finds its own', () => {
    const env = reserved();
    expect(
      holdChainNameReservation({
        env,
        pool: SMALL_POOL,
        reservation: ID,
        sessionId: S1,
      }),
    ).toEqual({before: false, kind: 'held', name: ANN});
    // The shape every earlier reader handles: a `reservation:` root, so no
    // root reads its name from it, and a claims field naming the id.
    expect(lines(env)[1]).toMatchObject({
      claims: ID,
      name: 'Ann',
      root: `reservation:${ID}:session:${S1}`,
    });
    expect(entries(env)[1]).toMatchObject({
      claims: ID,
      heldBy: S1,
      reservation: null,
    });
    // The /clear case: a new session id, the same environment.
    expect(
      holdChainNameReservation({
        env,
        pool: SMALL_POOL,
        reservation: ID,
        sessionId: S2,
      }),
    ).toEqual({
      kind: 'not',
      reason: `reservation ${ID} (Ann) was already claimed by session ${S1}`,
    });
    const other = chainNameForRoot({
      env,
      pool: SMALL_POOL,
      random: first,
      reservation: ID,
      root: 't-b',
      sessionId: S2,
    });
    expect(other).toMatchObject({kind: 'assigned', name: {base: 'Bob'}});
    // The holder again (a retry after a failed create): its own, no new line.
    const before = readFileSync(chainNamesPath(env), 'utf8');
    expect(
      holdChainNameReservation({
        env,
        pool: SMALL_POOL,
        reservation: ID,
        sessionId: S1,
      }),
    ).toEqual({before: true, kind: 'held', name: ANN});
    expect(readFileSync(chainNamesPath(env), 'utf8')).toBe(before);
  });

  test('the claim line finishes the hold: the bead is the root, and the name leads to it', () => {
    const env = reserved();
    holdChainNameReservation({
      env,
      pool: SMALL_POOL,
      reservation: ID,
      sessionId: S1,
    });
    // Before the claim line, the name leads nowhere: the hold is no chain.
    expect(chainEntryNamed(entries(env), 'Ann')).toBeNull();
    expect(
      claimChainNameReservation({
        env,
        pool: SMALL_POOL,
        reservation: ID,
        root: 't-a',
        sessionId: S1,
      }),
    ).toEqual({kind: 'claimed', name: ANN});
    expect(lines(env)[2]).toMatchObject({claims: ID, name: 'Ann', root: 't-a'});
    expect(chainEntryNamed(entries(env), 'Ann')).toMatchObject({root: 't-a'});
    expect(chainNameInRegistry(entries(env), 't-a')).toEqual(ANN);
    // Asked again: claimed, nothing appended.
    const before = readFileSync(chainNamesPath(env), 'utf8');
    expect(
      claimChainNameReservation({
        env,
        pool: SMALL_POOL,
        reservation: ID,
        root: 't-a',
        sessionId: S1,
      }),
    ).toEqual({kind: 'claimed', name: ANN});
    expect(readFileSync(chainNamesPath(env), 'utf8')).toBe(before);
    // Now the reservation is a bead's: even its holder cannot hold it again.
    expect(
      holdChainNameReservation({
        env,
        pool: SMALL_POOL,
        reservation: ID,
        sessionId: S1,
      }),
    ).toEqual({
      kind: 'not',
      reason: `reservation ${ID} (Ann) was already claimed by t-a`,
    });
  });

  test('the claim line never falls back to an ordinary pick: the bead already carries the held name', () => {
    const env = reserved();
    holdChainNameReservation({
      env,
      pool: SMALL_POOL,
      reservation: ID,
      sessionId: S1,
    });
    const before = readFileSync(chainNamesPath(env), 'utf8');
    // Another session cannot finish this session's hold.
    expect(
      claimChainNameReservation({
        env,
        pool: SMALL_POOL,
        reservation: ID,
        root: 't-b',
        sessionId: S2,
      }),
    ).toEqual({
      kind: 'failed',
      reason: `reservation ${ID} (Ann) was already claimed by session ${S1}`,
    });
    expect(readFileSync(chainNamesPath(env), 'utf8')).toBe(before);
    // A root the registry named otherwise keeps that name, and says so.
    chainNameForRoot({env, pool: SMALL_POOL, random: first, root: 't-c'});
    expect(
      claimChainNameReservation({
        env,
        pool: SMALL_POOL,
        reservation: ID,
        root: 't-c',
        sessionId: S1,
      }),
    ).toEqual({
      kind: 'failed',
      reason: `the registry already named t-c Bob, so reservation ${ID} was not used`,
    });
  });

  test('holding fails like naming: nothing is held, and why comes back', () => {
    const env = reserved();
    const dir = env.JUSTIN_THREADS_STATE_DIR ?? '';
    writeFileSync(join(dir, 'chain-names.lock'), String(process.pid));
    const locked = holdChainNameReservation({
      env,
      pool: SMALL_POOL,
      reservation: ID,
      sessionId: S1,
    });
    expect(locked.kind === 'failed' ? locked.reason : '').toContain(
      'stayed held',
    );
    expect(lines(env)).toHaveLength(1);
    expect(
      holdChainNameReservation({
        env: stateEnv(),
        pool: SMALL_POOL,
        reservation: ID,
        sessionId: S1,
      }),
    ).toEqual({
      kind: 'not',
      reason: `the registry holds no reservation ${ID}`,
    });
    expect(
      holdChainNameReservation({
        env,
        pool: SMALL_POOL,
        reservation: ID,
        sessionId: 'a:b',
      }),
    ).toMatchObject({kind: 'not'});
  });
});

describe('the lock: racing chains never share a name', () => {
  test('four processes naming four chains at the same moment get four different names', async () => {
    const env = stateEnv();
    const child = join(import.meta.dirname, 'fixtures', 'chain-name-child.ts');
    // Each child holds the lock 150 ms between its read and its append, and
    // always picks the first free name, so without the lock all four read an
    // empty registry and pick "Ann".
    const startAt = Date.now() + 1500;
    const childEnv = Object.fromEntries(
      Object.entries({...process.env, ...env}).filter(
        (entry): entry is [string, string] => entry[1] != null,
      ),
    );
    const runs = ['t-a', 't-b', 't-c', 't-d'].map((root) =>
      Bun.spawn(
        [
          process.execPath,
          child,
          String(startAt),
          '150',
          root,
          SMALL_POOL.slice(0, 2).join(','),
        ],
        {env: childEnv, stderr: 'pipe', stdout: 'pipe'},
      ),
    );
    const outcomes = await Promise.all(
      runs.map(async (run) => {
        const text = await new Response(run.stdout).text();
        expect(await run.exited).toBe(0);
        return JSON.parse(text) as {
          kind: string;
          name?: {base: string; generation: number};
        };
      }),
    );
    expect(outcomes.map((outcome) => outcome.kind)).toEqual([
      'assigned',
      'assigned',
      'assigned',
      'assigned',
    ]);
    const names = outcomes.map((outcome) =>
      outcome.name == null ? '' : chainNameText(outcome.name),
    );
    expect([...names].sort()).toEqual(['Ann', 'Ann II', 'Bob', 'Bob II']);
    // No timeout of its own: the suite timeout of `bun run test` covers four bun children on a loaded Mac (home-base-2lwge D3).
  });
});

describe('the name in a title: [TAG][Name-N]', () => {
  test('the builder: name and number share one bracket', () => {
    const shown = (marks: Parameters<typeof sessionDisplayName>[2]) =>
      sessionDisplayName('HOME', 'fix it', marks);
    expect(shown({chain: 'Moe', handoff: 10, mayor: true})).toBe(
      '[MAYOR][HOME][Moe-10] fix it',
    );
    expect(shown({chain: 'Moe II', handoff: 3, mayor: false})).toBe(
      '[HOME][Moe II-3] fix it',
    );
    expect(shown({chain: 'Moe', handoff: 'unknown', mayor: false})).toBe(
      '[HOME][Moe-?] fix it',
    );
    expect(shown({chain: 'Moe', handoff: null, mayor: false})).toBe(
      '[HOME][Moe] fix it',
    );
    // No name: exactly as before chain names.
    expect(shown({chain: null, handoff: 7, mayor: true})).toBe(
      '[MAYOR][HOME][#7] fix it',
    );
    expect(shown({handoff: null, mayor: false})).toBe('[HOME] fix it');
    // The dashboard colours the tag alone: the name is in `after`.
    expect(
      sessionNameParts('HOME', 'fix it', {
        chain: 'Moe',
        handoff: 2,
        mayor: false,
      }),
    ).toEqual({after: '[Moe-2] fix it', before: '', tag: '[HOME]'});
  });

  test('the parser reads back every name the builder writes', () => {
    for (const marks of [
      {chain: 'Moe', handoff: 10, mayor: true},
      {chain: 'Moe II', handoff: 3, mayor: false},
      {chain: 'Moe', handoff: 'unknown' as const, mayor: false},
      {chain: 'Moe', handoff: null, mayor: false},
    ]) {
      const name = sessionDisplayName('HOME', 'fix it', marks);
      expect(parseSessionName(name)).toEqual({
        marks,
        repoTag: 'HOME',
        spelling: 'current',
        text: 'fix it',
      });
      expect(carriesSessionMarks(name)).toBe(true);
    }
  });

  test('every older spelling still parses, with no name', () => {
    expect(parseSessionName('[MAYOR][HOME][#7] fix it')).toEqual({
      marks: {handoff: 7, mayor: true},
      repoTag: 'HOME',
      spelling: 'current',
      text: 'fix it',
    });
    expect(parseSessionName('[MAYOR] [HOME] H7 fix it')).toEqual({
      marks: {handoff: 7, mayor: true},
      repoTag: 'HOME',
      spelling: 'old',
      text: 'fix it',
    });
    expect(parseSessionName('[HOME] fix it')).toMatchObject({
      marks: {handoff: null, mayor: false},
    });
  });

  test('a bracket that only looks like a name is not the tool`s', () => {
    expect(parseSessionName('[HOME][Notes] fix it')).toBeNull();
    expect(parseSessionName('[HOME][Moe I-2] fix it')).toBeNull();
    expect(parseSessionName('[HOME][NotesTwo-2] fix it')).toBeNull();
    expect(carriesSessionMarks('[HOME][Notes] fix it')).toBe(false);
  });

  // home-base-13h2s.9: Final Fantasy names, one word or two joined, and the
  // Simpsons names of chains named before them.
  test('a Final Fantasy name, a two-word one, and a Simpsons one all read back', () => {
    for (const marks of [
      {chain: 'Kefka', handoff: 2, mayor: false},
      {chain: 'LunarWhale II', handoff: 12, mayor: true},
      {chain: 'CaitSith', handoff: null, mayor: false},
      {chain: 'Scorpio III', handoff: 'unknown' as const, mayor: false},
    ]) {
      const name = sessionDisplayName('HOME', 'fix it', marks);
      expect(parseSessionName(name)).toEqual({
        marks,
        repoTag: 'HOME',
        spelling: 'current',
        text: 'fix it',
      });
      expect(carriesSessionMarks(name)).toBe(true);
    }
    expect(
      sessionDisplayName('HOME', 'x', {
        chain: 'LunarWhale II',
        handoff: 3,
        mayor: false,
      }),
    ).toBe('[HOME][LunarWhale II-3] x');
  });
});

describe('the knob: componentConfig.thread.chainNames', () => {
  const labels = [
    'session',
    'chain:Moe_II',
    'continues:t-1',
    'handoff-number:4',
  ];

  test('on, the label shows; off or not said, the marks are as before', () => {
    expect(sessionMarksOf(labels, {chainNames: true})).toEqual({
      chain: 'Moe II',
      handoff: 4,
      mayor: false,
    });
    expect(sessionMarksOf(labels, {chainNames: false})).toEqual({
      handoff: 4,
      mayor: false,
    });
    expect(sessionMarksOf(labels)).toEqual({handoff: 4, mayor: false});
    expect(sessionDisplayName('HOME', 't', sessionMarksOf(labels))).toBe(
      '[HOME][#4] t',
    );
  });

  test('a successor keeps the name: the link copies the label, and its marks carry it', () => {
    expect(
      continuationLabels({
        oldBeadId: 't-1',
        oldLabels: labels,
        oldNumber: {kind: 'known', number: 4},
      }),
    ).toEqual(['continues:t-1', 'handoff-number:5', 'chain:Moe_II']);
    expect(
      successorMarks(labels, {kind: 'known', number: 4}, {chainNames: true}),
    ).toEqual({chain: 'Moe II', handoff: 5, mayor: false});
    expect(successorMarks(labels, {kind: 'known', number: 4})).toEqual({
      handoff: 5,
      mayor: false,
    });
  });
});

describe('the handoff summary', () => {
  const base = {
    blockFile: {kind: 'saved', path: '/state/handoffs/s.md'} as const,
    focusRoot: {kind: 'notFound' as const, reason: 'no checkout'},
    own: {kind: 'known', number: 4} as const,
    requests: {kind: 'counted', open: 1, total: 2} as const,
    sessionBeadId: 't-1',
    tab: {kind: 'opened'} as const,
  };
  const plain = PLAIN_STYLE;

  test('one added line names the chain', () => {
    const text = handoffSummary({...base, chain: 'Moe II'}, plain);
    expect(text).toContain(
      '- **Chain:** Moe II (the next session keeps the name)',
    );
  });

  test('no name, no line: the summary is as before', () => {
    expect(handoffSummary({...base, chain: null}, plain)).not.toContain(
      'Chain',
    );
    expect(handoffSummary(base, plain)).toBe(
      handoffSummary({...base, chain: null}, plain),
    );
  });
});
