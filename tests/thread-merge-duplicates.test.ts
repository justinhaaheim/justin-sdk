/**
 * `thread merge-duplicates <sessionId>` (home-base-zati3.2; D3 and D4 on
 * home-base-zati3).
 *
 * Everything runs against the STATEFUL FAKE bd (tests/fake-bd.ts), with
 * JUSTIN_THREADS_REPO_DIR and JUSTIN_THREADS_STATE_DIR under mkdtemp dirs.
 * Nothing reads or writes ~/Dev/threads or ~/.local/state/justin-threads.
 *
 * THE MAIN FIXTURE is the real pair from 2026-11-21, as the conductor read it:
 * th-sa8a (source start, in_progress, reportCount 0, created 10:57:25Z) and
 * th-7o8y (source backfill, open, reportCount 0, the backfill marker on its
 * description, created 10:57:44Z), neither with a child ask. The keeper rule
 * must pick th-sa8a.
 *
 * NEGATIVE CONTROL: recorded on home-base-zati3.2's notes.
 */

import {afterEach, describe, expect, spyOn, test} from 'bun:test';
import {execFileSync} from 'child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'fs';
import {tmpdir} from 'os';
import {join} from 'path';

import {backfillThreads, runThreadBackfill} from '../src/thread/backfill';
import {BACKFILL_DESCRIPTION_MARKER} from '../src/thread/backfill-ownership';
import {
  bdContext,
  describeBdFailure,
  findThreadBySession,
} from '../src/thread/bd';
import {
  decideKeeper,
  MERGE_EXIT,
  runMergeDuplicates,
  utcStamp,
} from '../src/thread/merge-duplicates';
import {markSessionPrivate} from '../src/thread/privacy';
import {projectDirSlug} from '../src/thread/transcript-messages';
import {createFakeBd, type FakeBd, type FakeIssue} from './fake-bd';

const SESSION = '2394c401-0304-48c9-8019-a6637da3473b';
const CWD = '/Users/jhaa/Dev/pretend-repo';
const NOW = new Date('2026-11-28T22:30:00.000Z');
const MERGE_COMMAND = `bun run justin-sdk thread merge-duplicates ${SESSION}`;

interface Harness {
  env: Record<string, string | undefined>;
  fake: FakeBd;
  projects: string;
  root: string;
  stateDir: string;
}

function harness(): Harness {
  const fake = createFakeBd();
  const root = mkdtempSync(join(tmpdir(), 'thread-merge-dupes-'));
  const stateDir = join(root, 'state');
  const projects = join(root, 'projects');
  const xdg = join(root, 'xdg');
  mkdirSync(projects, {recursive: true});
  mkdirSync(join(xdg, 'justin-sdk'), {recursive: true});
  writeFileSync(
    join(xdg, 'justin-sdk', 'config.json'),
    JSON.stringify({componentConfig: {thread: {autoCommit: false}}}),
  );
  return {
    env: {
      ...fake.env,
      JUSTIN_SDK_HEALTH_NOTICES: 'off',
      JUSTIN_THREADS_REPO_DIR: fake.dir,
      JUSTIN_THREADS_STATE_DIR: stateDir,
      JUSTIN_THREADS_TRANSCRIPTS_ROOT: projects,
      NO_COLOR: '1',
      XDG_CONFIG_HOME: xdg,
    },
    fake,
    projects,
    root,
    stateDir,
  };
}

/** th-sa8a as it is: the capture hook's bead. */
function startBead(): FakeIssue {
  return {
    createdAt: '2026-11-21T10:57:25Z',
    description: 'started by the capture hook',
    id: 'th-sa8a',
    metadata: {
      cwd: CWD,
      repoPath: CWD,
      reportCount: 0,
      reportedAt: null,
      sessionId: SESSION,
      source: 'start',
    },
    notes: '',
    parent: null,
    status: 'in_progress',
    title: '(untitled) home-base session 2394c401',
    type: 'thread',
  };
}

/** th-7o8y as it is: backfill's bead, 19 seconds later. */
function backfillBead(overrides: Partial<FakeIssue> = {}): FakeIssue {
  return {
    createdAt: '2026-11-21T10:57:44Z',
    description: `${BACKFILL_DESCRIPTION_MARKER} — session ${SESSION}`,
    id: 'th-7o8y',
    metadata: {
      cwd: CWD,
      reportCount: 0,
      reportedAt: null,
      sessionId: SESSION,
      source: 'backfill',
    },
    notes: '',
    parent: null,
    status: 'open',
    title: 'Mac and iPhone builds stop signing me out of Xcode',
    type: 'thread',
    ...overrides,
  };
}

/** A bead a real report wrote. */
function reportedBead(id: string, createdAt: string): FakeIssue {
  return {
    createdAt,
    description: 'a real report',
    id,
    metadata: {
      cwd: CWD,
      reportCount: 1,
      reportedAt: createdAt,
      sessionId: SESSION,
      source: 'report',
    },
    notes: 'the report',
    parent: null,
    status: 'in_progress',
    title: id,
    type: 'thread',
  };
}

function seed(h: Harness, issues: FakeIssue[]): void {
  h.fake.write({...h.fake.read(), issues});
}

function issue(h: Harness, id: string): FakeIssue {
  const found = h.fake.read().issues.find((candidate) => candidate.id === id);
  if (found == null) throw new Error(`no ${id} in the fake`);
  return found;
}

function savedDir(h: Harness): string {
  return join(h.stateDir, 'merged-duplicates');
}

/** Every bd call that is not a read. */
function bdWrites(h: Harness): string[] {
  return h.fake
    .read()
    .log.filter((line) => !/^(list|show|types)\b/u.test(line));
}

const spies: {mockRestore: () => void}[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

interface Captured {
  err: string[];
  out: string[];
}

function capture(): Captured {
  const captured: Captured = {err: [], out: []};
  spies.push(
    spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      captured.out.push(args.join(' '));
    }),
  );
  spies.push(
    spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      captured.err.push(args.join(' '));
    }),
  );
  return captured;
}

function flat(lines: readonly string[]): string {
  return lines.join('\n').replaceAll(/\s+/gu, ' ');
}

async function merge(
  h: Harness,
  options: {sessionId?: string | null; yes?: boolean} = {},
): Promise<number> {
  return await runMergeDuplicates({
    autoCommit: false,
    env: h.env,
    now: NOW,
    sessionId: options.sessionId === undefined ? SESSION : options.sessionId,
    yes: options.yes === true,
  });
}

/** A two-message transcript for SESSION, so `thread backfill` sees it. */
function writeTranscript(h: Harness): void {
  const dir = join(h.projects, projectDirSlug(CWD));
  mkdirSync(dir, {recursive: true});
  const at = new Date(Date.now() - 86_400_000).toISOString();
  const base = {cwd: CWD, gitBranch: 'main', sessionId: SESSION, timestamp: at};
  const records = [
    {
      ...base,
      message: {content: 'fix the signing', role: 'user'},
      type: 'user',
    },
    {
      ...base,
      message: {
        content: [{text: 'Fixed.', type: 'text'}],
        model: 'claude-opus-5',
        role: 'assistant',
      },
      type: 'assistant',
    },
  ];
  writeFileSync(
    join(dir, `${SESSION}.jsonl`),
    `${records.map((record) => JSON.stringify(record)).join('\n')}\n`,
  );
}

// ---------------------------------------------------------------------------

describe('thread merge-duplicates --help', () => {
  test('exits 0, writes nothing, and lists the exit codes', () => {
    const h = harness();
    seed(h, [startBead(), backfillBead()]);
    const logBefore = h.fake.read().log.length;
    const cli = join(import.meta.dirname, '..', 'src', 'cli.ts');
    const run = Bun.spawnSync(
      [process.execPath, cli, 'thread', 'merge-duplicates', '--help'],
      {env: h.env, stdin: 'ignore'},
    );
    expect(run.exitCode).toBe(0);
    const help = run.stdout.toString().replaceAll(/\s+/gu, ' ');
    expect(help).toContain(
      'Exit codes: 0 merged, nothing to merge, or the dry run was shown · 1 a bd read or write, the save, or the final check failed',
    );
    expect(help).toContain('2 no session id, or not a session id');
    expect(help).toContain('3 refused (no keeper can be proven');
    expect(help).toContain('--yes');
    // Wrote nothing: no bd call at all, and no state dir.
    expect(h.fake.read().log.length).toBe(logBefore);
    expect(existsSync(h.stateDir)).toBe(false);
  });

  test('with no session id the CLI exits 2 (bad arguments), not yargs’ 1', () => {
    const h = harness();
    const cli = join(import.meta.dirname, '..', 'src', 'cli.ts');
    const run = Bun.spawnSync(
      [process.execPath, cli, 'thread', 'merge-duplicates'],
      {env: h.env, stdin: 'ignore'},
    );
    expect(run.exitCode).toBe(MERGE_EXIT.badArguments);
    expect(h.fake.read().log).toEqual([]);
  });
});

describe('the dry run is the default', () => {
  test('it names the keeper and the --yes command, and writes NOTHING', async () => {
    const h = harness();
    seed(h, [startBead(), backfillBead()]);
    const before = h.fake.read().issues;
    const io = capture();

    const code = await merge(h);

    expect(code).toBe(MERGE_EXIT.ok);
    expect(h.fake.read().issues).toEqual(before);
    expect(bdWrites(h)).toEqual([]);
    expect(existsSync(savedDir(h))).toBe(false);
    const out = flat(io.out);
    expect(out).toContain('DRY RUN, nothing was written');
    expect(out).toContain('keeps th-sa8a');
    expect(out).toContain('would write to th-7o8y');
    expect(out).toContain(`${MERGE_COMMAND} --yes`);
    expect(out).toContain(
      `reason "duplicate of th-sa8a for session ${SESSION}, merged by thread merge-duplicates"`,
    );
  });
});

describe('--yes on the 2026-11-21 pair', () => {
  test('keeps th-sa8a, saves th-7o8y first, closes it and detaches its sessionId', async () => {
    const h = harness();
    seed(h, [startBead(), backfillBead()]);
    const keeperBefore = issue(h, 'th-sa8a');
    capture();

    const code = await merge(h, {yes: true});

    expect(code).toBe(MERGE_EXIT.ok);
    // The keeper is untouched.
    expect(issue(h, 'th-sa8a')).toEqual(keeperBefore);
    // The loser: closed, with the reason, and detached.
    const loser = issue(h, 'th-7o8y');
    expect(loser.status).toBe('closed');
    expect(loser.closeReason).toBe(
      `duplicate of th-sa8a for session ${SESSION}, merged by thread merge-duplicates`,
    );
    expect(loser.metadata?.sessionId).toBeNull();
    expect(loser.metadata?.mergedInto).toBe('th-sa8a');
    expect(loser.metadata?.mergedSessionId).toBe(SESSION);
    expect(loser.metadata?.mergedAt).toBe(NOW.toISOString());
    // Its other metadata is kept: the merge adds, it does not replace.
    expect(loser.metadata?.source).toBe('backfill');

    // Saved FIRST: the file holds the record as it was before any write.
    const files = readdirSync(savedDir(h));
    expect(files).toEqual([`th-7o8y-${utcStamp(NOW)}.json`]);
    const saved = JSON.parse(
      readFileSync(join(savedDir(h), files[0] ?? ''), 'utf8'),
    ) as {id: string; metadata: Record<string, unknown>; status: string};
    expect(saved.id).toBe('th-7o8y');
    expect(saved.status).toBe('open');
    expect(saved.metadata.sessionId).toBe(SESSION);

    // And in bd's log, the read for the save comes before the first write.
    const log = h.fake.read().log;
    const showAt = log.findIndex((line) => line.startsWith('show th-7o8y'));
    const closeAt = log.findIndex((line) => line.startsWith('close th-7o8y'));
    const detachAt = log.findIndex((line) =>
      line.startsWith('update th-7o8y --metadata'),
    );
    expect(showAt).toBeGreaterThan(-1);
    expect(closeAt).toBeGreaterThan(showAt);
    expect(detachAt).toBeGreaterThan(closeAt);
    // Exactly two writes, both to the loser.
    expect(bdWrites(h)).toHaveLength(2);
  });

  test('afterwards backfill sees ONE bead for the session and findThreadBySession returns th-sa8a', async () => {
    const h = harness();
    writeTranscript(h);
    seed(h, [startBead(), backfillBead()]);
    capture();
    const ctx = bdContext(h.env);

    // BEFORE: both readers fail, and both name the command (D4).
    const before = await backfillThreads({days: 30, dryRun: true, env: h.env});
    expect(before.failures).toHaveLength(1);
    expect(before.failures[0]).toContain('already has 2 thread beads');
    expect(before.failures[0]).toContain(MERGE_COMMAND);
    const lookupBefore = await findThreadBySession(ctx, SESSION);
    expect(lookupBefore.ok).toBe(false);
    if (lookupBefore.ok) throw new Error('unreachable');
    expect(describeBdFailure(lookupBefore.failure)).toContain(MERGE_COMMAND);

    expect(await merge(h, {yes: true})).toBe(MERGE_EXIT.ok);

    // AFTER: backfill's plan has no duplicate, and the lookup finds the keeper.
    const after = await backfillThreads({days: 30, dryRun: true, env: h.env});
    expect(after.failures).toEqual([]);
    const lookupAfter = await findThreadBySession(ctx, SESSION);
    expect(lookupAfter.ok).toBe(true);
    if (!lookupAfter.ok) throw new Error('unreachable');
    expect(lookupAfter.value?.id).toBe('th-sa8a');
  });

  test('three beads: both backfill beads are merged into the start bead', async () => {
    const h = harness();
    seed(h, [
      startBead(),
      backfillBead(),
      backfillBead({createdAt: '2026-11-21T11:57:44Z', id: 'th-third'}),
    ]);
    capture();

    expect(await merge(h, {yes: true})).toBe(MERGE_EXIT.ok);

    for (const id of ['th-7o8y', 'th-third']) {
      expect(issue(h, id).status).toBe('closed');
      expect(issue(h, id).metadata?.sessionId).toBeNull();
      expect(issue(h, id).metadata?.mergedInto).toBe('th-sa8a');
    }
    expect(issue(h, 'th-sa8a').metadata?.sessionId).toBe(SESSION);
    expect(readdirSync(savedDir(h)).sort()).toEqual([
      `th-7o8y-${utcStamp(NOW)}.json`,
      `th-third-${utcStamp(NOW)}.json`,
    ]);
    // Both saves happen before the first bd write.
    const log = h.fake.read().log;
    const lastShow = log.findLastIndex((line) => line.startsWith('show '));
    const firstWrite = log.findIndex((line) => line.startsWith('close '));
    expect(lastShow).toBeLessThan(firstWrite);
  });

  test('a second run says there is nothing to merge, and writes nothing', async () => {
    const h = harness();
    seed(h, [startBead(), backfillBead()]);
    const io = capture();
    expect(await merge(h, {yes: true})).toBe(MERGE_EXIT.ok);
    const afterFirst = h.fake.read();

    const code = await merge(h, {yes: true});

    expect(code).toBe(MERGE_EXIT.ok);
    expect(h.fake.read().issues).toEqual(afterFirst.issues);
    expect(bdWrites(h)).toHaveLength(2); // the first run's two, nothing new
    expect(flat(io.out)).toContain('nothing to merge');
    expect(flat(io.out)).toContain('has one thread bead (th-sa8a)');
  });

  test('a run that fails after the close is safe to run again', async () => {
    const h = harness();
    seed(h, [startBead(), backfillBead()]);
    h.fake.write({...h.fake.read(), failMetadataUpdateFor: 'th-7o8y'});
    const io = capture();

    expect(await merge(h, {yes: true})).toBe(MERGE_EXIT.failed);
    expect(issue(h, 'th-7o8y').status).toBe('closed');
    expect(issue(h, 'th-7o8y').metadata?.sessionId).toBe(SESSION);
    const err = flat(io.err);
    expect(err).toContain('NOT FINISHED');
    expect(err).toContain('detaching th-7o8y from the session failed');
    expect(err).toContain('Written to bd: closed th-7o8y.');

    h.fake.write({...h.fake.read(), failMetadataUpdateFor: null});
    expect(await merge(h, {yes: true})).toBe(MERGE_EXIT.ok);
    expect(issue(h, 'th-7o8y').metadata?.sessionId).toBeNull();
    // The second run saved again, under the next free name in the same
    // second, and never overwrote the first save.
    expect(readdirSync(savedDir(h)).sort()).toEqual([
      `th-7o8y-${utcStamp(NOW)}-2.json`,
      `th-7o8y-${utcStamp(NOW)}.json`,
    ]);
    // The second run did not close it again.
    const closes = h.fake
      .read()
      .log.filter((line) => line.startsWith('close th-7o8y'));
    expect(closes).toHaveLength(1);
  });

  test('--yes commits the threads repo once and pushes it (the configured push)', async () => {
    const h = harness();
    const git = (dir: string, args: string[]): string =>
      execFileSync('git', args, {cwd: dir, encoding: 'utf8'});
    git(h.fake.dir, ['init', '-q', '-b', 'main']);
    git(h.fake.dir, ['config', 'user.email', 'test@example.com']);
    git(h.fake.dir, ['config', 'user.name', 'Test']);
    git(h.fake.dir, ['config', 'commit.gpgsign', 'false']);
    seed(h, [startBead(), backfillBead()]);
    writeFileSync(
      join(h.fake.dir, '.beads', 'issues.jsonl'),
      '{"id":"seed"}\n',
    );
    git(h.fake.dir, ['add', '--', '.beads/issues.jsonl']);
    git(h.fake.dir, ['commit', '-q', '-m', 'seed']);
    const bare = mkdtempSync(join(tmpdir(), 'thread-merge-bare-'));
    git(bare, ['init', '-q', '--bare', '-b', 'main', '.']);
    git(h.fake.dir, ['remote', 'add', 'origin', bare]);
    git(h.fake.dir, ['push', '-q', 'origin', 'main']);
    h.fake.write({...h.fake.read(), exportJsonl: true});
    capture();

    const code = await runMergeDuplicates({
      autoCommit: true,
      autoPush: true,
      env: h.env,
      now: NOW,
      sessionId: SESSION,
      yes: true,
    });

    expect(code).toBe(MERGE_EXIT.ok);
    const subject = `thread merge-duplicates: session ${SESSION}, kept th-sa8a, merged th-7o8y`;
    expect(git(h.fake.dir, ['log', '-1', '--format=%s']).trim()).toBe(subject);
    expect(git(bare, ['log', '-1', '--format=%s', 'main']).trim()).toBe(
      subject,
    );
  });
});

describe('it refuses (exit 3) rather than guess, and writes nothing', () => {
  test('two reported beads', async () => {
    const h = harness();
    seed(h, [
      reportedBead('th-r1', '2026-11-21T10:00:00Z'),
      reportedBead('th-r2', '2026-11-21T11:00:00Z'),
    ]);
    const before = h.fake.read().issues;
    const io = capture();

    const code = await merge(h, {yes: true});

    expect(code).toBe(MERGE_EXIT.refused);
    expect(h.fake.read().issues).toEqual(before);
    expect(bdWrites(h)).toEqual([]);
    expect(existsSync(savedDir(h))).toBe(false);
    const err = flat(io.err);
    expect(err).toContain('refused: no keeper can be proven');
    expect(err).toContain('th-r1, th-r2 are each not backfill-owned');
  });

  test('a bead to merge away with a child ask, even a CLOSED one', async () => {
    const h = harness();
    seed(h, [
      startBead(),
      backfillBead(),
      {
        id: 'th-7o8y.1',
        metadata: {threadId: 'th-7o8y'},
        parent: 'th-7o8y',
        status: 'closed',
        title: 'an old question',
        type: 'ask',
      },
    ]);
    const before = h.fake.read().issues;
    const io = capture();

    const code = await merge(h, {yes: true});

    expect(code).toBe(MERGE_EXIT.refused);
    expect(h.fake.read().issues).toEqual(before);
    expect(bdWrites(h)).toEqual([]);
    expect(existsSync(savedDir(h))).toBe(false);
    expect(flat(io.err)).toContain(
      'th-7o8y has 1 child bead: th-7o8y.1 (ask, closed)',
    );
  });

  test('a bead whose ownership cannot be proven', async () => {
    const h = harness();
    // Labelled backfill, but no marker on its description: something else
    // wrote it, so it might hold real data.
    seed(h, [startBead(), backfillBead({description: 'rewritten by hand'})]);
    const io = capture();

    expect(await merge(h, {yes: true})).toBe(MERGE_EXIT.refused);
    expect(bdWrites(h)).toEqual([]);
    expect(flat(io.err)).toContain('the ownership of th-7o8y cannot be proven');
  });

  test('a private session, before any bd call', async () => {
    const h = harness();
    seed(h, [startBead(), backfillBead()]);
    markSessionPrivate(SESSION, h.env);
    const io = capture();

    expect(await merge(h, {yes: true})).toBe(MERGE_EXIT.refused);
    expect(h.fake.read().log).toEqual([]);
    expect(flat(io.err)).toContain('refused: the session is private');
  });
});

describe('failures and edges', () => {
  test('a failed JSON save writes NOTHING to bd and exits 1', async () => {
    const h = harness();
    seed(h, [startBead(), backfillBead()]);
    // The save directory's name is taken by a FILE, so mkdir fails.
    mkdirSync(h.stateDir, {recursive: true});
    writeFileSync(savedDir(h), 'not a directory');
    const before = h.fake.read().issues;
    const io = capture();

    const code = await merge(h, {yes: true});

    expect(code).toBe(MERGE_EXIT.failed);
    expect(h.fake.read().issues).toEqual(before);
    expect(bdWrites(h)).toEqual([]);
    const err = flat(io.err);
    expect(err).toContain('NOT MERGED: a record could not be saved');
    expect(err).toContain('Nothing was written to bd.');
  });

  test('fewer than two beads: nothing to merge, exit 0', async () => {
    const one = harness();
    seed(one, [startBead()]);
    const io = capture();
    expect(await merge(one, {yes: true})).toBe(MERGE_EXIT.ok);
    expect(bdWrites(one)).toEqual([]);

    const none = harness();
    expect(await merge(none, {yes: true})).toBe(MERGE_EXIT.ok);
    expect(bdWrites(none)).toEqual([]);
    expect(flat(io.out)).toContain(`No thread bead carries session ${SESSION}`);
  });

  test('a missing or malformed session id exits 2 and reads nothing', async () => {
    const h = harness();
    capture();
    expect(await merge(h, {sessionId: null})).toBe(MERGE_EXIT.badArguments);
    expect(await merge(h, {sessionId: '../etc'})).toBe(MERGE_EXIT.badArguments);
    expect(h.fake.read().log).toEqual([]);
  });
});

describe('the keeper rule (D3), on its own', () => {
  const asBd = (bead: FakeIssue) => ({
    created_at: bead.createdAt,
    description: bead.description,
    id: bead.id,
    metadata: bead.metadata,
    status: bead.status,
  });

  test('the one bead backfill did not write is kept', () => {
    const decision = decideKeeper([asBd(backfillBead()), asBd(startBead())]);
    expect(decision.kind).toBe('keeper');
    if (decision.kind !== 'keeper') throw new Error('unreachable');
    expect(decision.keeper.id).toBe('th-sa8a');
    expect(decision.losers.map((loser) => loser.id)).toEqual(['th-7o8y']);
  });

  test('when every bead is backfill-owned, the earliest created is kept', () => {
    const decision = decideKeeper([
      asBd(backfillBead({createdAt: '2026-11-21T11:00:00Z', id: 'th-late'})),
      asBd(backfillBead({createdAt: '2026-11-21T10:00:00Z', id: 'th-early'})),
    ]);
    expect(decision.kind).toBe('keeper');
    if (decision.kind !== 'keeper') throw new Error('unreachable');
    expect(decision.keeper.id).toBe('th-early');
  });

  test('every bead backfill-owned and one undated: refused, not guessed', () => {
    const decision = decideKeeper([
      asBd(backfillBead({id: 'th-a'})),
      asBd(backfillBead({createdAt: undefined, id: 'th-b'})),
    ]);
    expect(decision.kind).toBe('refused');
  });
});

describe('D4: a later duplicate stays loud', () => {
  test('backfill still exits 1, and its line names the merge command', async () => {
    const h = harness();
    writeTranscript(h);
    seed(h, [startBead(), backfillBead()]);
    const io = capture();

    const code = await runThreadBackfill({
      autoCommit: false,
      days: 30,
      env: h.env,
    });

    expect(code).toBe(1);
    const err = flat(io.err);
    expect(err).toContain('already has 2 thread beads (th-sa8a, th-7o8y)');
    expect(err).toContain(`To merge them, run \`${MERGE_COMMAND}\``);
    expect(bdWrites(h)).toEqual([]);
  });
});
