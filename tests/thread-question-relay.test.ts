/**
 * `thread answer --ask <Q n | bead id> --relay` (home-base-l2ejg.6; D8 in
 * home-base-l2ejg.3): a question in ANOTHER repo is answered at its source.
 * The older `BD<n>` still relays; a `Q<n>` at or below 99 is refused with a
 * question back (home-base-88y8m D6).
 *
 * The fixtures are two (and once three) throwaway repos with real br
 * databases, sharing one threads state dir, so the sessions index knows them
 * all, as it knows Justin's repos. The caller always runs in `home`; the
 * questions live in `other`.
 *
 * Each refusal has a control: the relay must write nothing, so every negative
 * test checks the source after the refusal, not only the message.
 *
 * The last two blocks cover `--dry-run` and `--json` (home-base-qx61b.1): a
 * dry run is proven to make no br write by recording every br call the test
 * process makes, not only by the question staying open.
 */

import {afterEach, describe, expect, spyOn, test} from 'bun:test';
import {spawnSync} from 'child_process';
import {
  chmodSync,
  cpSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import {basename, join, resolve} from 'path';

import {runBr} from '../src/beads/br';
import {PLAIN_STYLE} from '../src/cli-style';
import {fileAsk} from '../src/thread/ask';
import {listPositionRefusal} from '../src/thread/question-ids';
import {
  answerSessionQuestions,
  describeSessionAnswerOutcome,
  relayFlagsMisuse,
  runSessionAnswer,
  type SessionAnswerOptions,
} from '../src/thread/session-answer';
import {ensureSessionBead} from '../src/thread/session-bead';
import {captureWriteStdout} from './capture-stdout';
import {initRepo} from './git-fixtures';
import {needBr, PINNED_BR} from './pinned-br';
import {createSandbox, type Sandbox} from './sandbox';

const HOME_SESSION = '9e000001-aaaa-4bbb-8ccc-0123456789ab';
const OTHER_SESSION = '9e000002-aaaa-4bbb-8ccc-0123456789ab';
const CLONE_SESSION = '9e000003-aaaa-4bbb-8ccc-0123456789ab';

/** Each test spawns br a few dozen times; the CPU is shared. */
const SLOW = 60_000;

const sandboxes: Sandbox[] = [];
afterEach(() => {
  while (sandboxes.length > 0) sandboxes.pop()?.cleanup();
});

function at(minute: number): Date {
  return new Date(Date.UTC(2030, 0, 1, 9, minute));
}

type Env = Record<string, string | undefined>;

function envFor(sb: Sandbox, sessionId: string): Env {
  return {
    CHORES_STATE_DIR: join(sb.path, 'chores-state'),
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CLAUDE_CODE_SESSION_ID: sessionId,
    CMUX_SURFACE_ID: undefined,
    CMUX_WORKSPACE_ID: undefined,
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state'),
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'projects'),
    VITALS_STATE_DIR: join(sb.path, 'vitals-state'),
    XDG_CONFIG_HOME: join(sb.path, 'xdg'),
  };
}

interface Session {
  bead: string;
  env: Env;
  repo: string;
}

interface World {
  home: Session;
  other: Session;
  sb: Sandbox;
}

/** A session in `repo`: its bead, and its sighting in the index. */
function sessionIn(
  sb: Sandbox,
  repo: string,
  sessionId: string,
  title: string,
  minute: number,
): Session {
  const env = envFor(sb, sessionId);
  const filed = ensureSessionBead({
    cwd: repo,
    env,
    firstPrompt: {at: at(minute).toISOString(), text: title},
    now: at(minute),
    sessionId,
  });
  if (filed.kind !== 'created') throw new Error(filed.detail);
  return {bead: filed.beadId, env, repo};
}

/** A repo with a br database of prefix `prefix`, and one session in it. */
function repoWithSession(
  sb: Sandbox,
  name: string,
  prefix: string,
  sessionId: string,
  title: string,
  minute: number,
): Session {
  const repo = initRepo(sb, name, {'README.md': `# ${name}\n`});
  const init = runBr(repo, ['init', '--prefix', prefix, '-q']);
  if (!init.ok) throw new Error(`br init failed: ${init.reason ?? '?'}`);
  return sessionIn(sb, repo, sessionId, title, minute);
}

function world(): World {
  needBr();
  const sb = createSandbox();
  sandboxes.push(sb);
  mkdirSync(join(sb.path, 'xdg', 'justin-sdk'), {recursive: true});
  writeFileSync(
    join(sb.path, 'xdg', 'justin-sdk', 'config.json'),
    JSON.stringify({
      componentConfig: {thread: {enabled: true, sessionBeads: true}},
    }),
  );
  const home = repoWithSession(
    sb,
    'home-repo',
    'hm',
    HOME_SESSION,
    'Run the mayor',
    0,
  );
  const other = repoWithSession(
    sb,
    'other-repo',
    'ob',
    OTHER_SESSION,
    'Speed up the sync job',
    5,
  );
  return {home, other, sb};
}

/** A question filed by `session`, as `thread ask` files it. */
async function ask(
  session: Session,
  priority: string,
  title: string,
): Promise<{id: string; shortId: null | string}> {
  const outcome = await fileAsk({
    approve: false,
    context: [`Context for ${title}`],
    cwd: session.repo,
    default: priority === '0' ? null : 'I go on.',
    do: false,
    env: session.env,
    header: null,
    options: [],
    priority,
    question: title,
    recommend: null,
    sessionId: null,
    to: null,
  });
  if (outcome.kind !== 'filed') throw new Error(`ask: ${outcome.kind}`);
  return {id: outcome.id, shortId: outcome.shortId};
}

/** `thread answer --ask <id> [--relay] <text>`, run from the home repo. */
function answer(w: World, id: string, text: string, relay = true) {
  return answerSessionQuestions({
    ask: id,
    cwd: w.home.repo,
    env: w.home.env,
    relay,
    selector: null,
    sessionId: null,
    style: PLAIN_STYLE,
    text,
  });
}

function show(repo: string, id: string): Record<string, unknown> {
  const shown = runBr(repo, ['show', id, '--json']);
  if (!shown.ok) throw new Error(`br show ${id} failed: ${shown.stderr}`);
  const parsed: unknown = JSON.parse(shown.stdout);
  const issue: unknown = Array.isArray(parsed) ? parsed[0] : parsed;
  if (issue == null || typeof issue !== 'object') throw new Error('no issue');
  return issue as Record<string, unknown>;
}

function statusOf(repo: string, id: string): string {
  return String(show(repo, id).status);
}

function closeReasonOf(repo: string, id: string): null | string {
  const reason = show(repo, id).close_reason;
  return typeof reason === 'string' ? reason : null;
}

function relabel(repo: string, id: string, remove: string[], add: string[]) {
  const moved = runBr(repo, [
    'update',
    id,
    ...remove.map((label) => `--remove-label=${label}`),
    ...add.map((label) => `--add-label=${label}`),
  ]);
  if (!moved.ok) throw new Error(`br update ${id} failed`);
}

/** A question bead filed straight with br: not under any session bead. */
function standaloneQuestion(repo: string, title: string): string {
  const created = runBr(repo, ['create', title, '-t', 'question', '--silent']);
  if (!created.ok) throw new Error(`br create failed: ${created.stderr}`);
  const id = created.stdout.trim().split('\n').pop()?.trim() ?? '';
  if (id === '') throw new Error('br create printed no id');
  return id;
}

function reasonOf(outcome: Awaited<ReturnType<typeof answer>>): string {
  return outcome.kind === 'failed' ? outcome.reason : `(${outcome.kind})`;
}

// ---------------------------------------------------------------------------

describe('thread answer --relay answers a question at its source', () => {
  test(
    'a Q id held in another repo: refused without --relay as before, answered there with it, and the reply names its question, repo and session',
    async () => {
      const w = world();
      const mine = await ask(w.home, '2', 'Keep the mayor list?');
      const theirs = await ask(w.other, '1', 'Drop the nightly sync?');
      expect(theirs.shortId).toBe('Q101');

      // Without --relay: D2's refusal, unchanged, and nothing written.
      const refused = await answer(w, 'Q101', 'yes, drop it', false);
      expect(reasonOf(refused)).toContain(
        `Q101 is not an open question of this session (${w.home.bead}`,
      );
      expect(reasonOf(refused)).toContain('Did you mean that question?');
      expect(statusOf(w.other.repo, theirs.id)).toBe('open');

      const relayed = await answer(w, 'q101', 'yes, drop it');
      expect(relayed).toMatchObject({
        id: theirs.id,
        kind: 'relayed',
        reason: 'answer: yes, drop it',
        repo: 'other-repo',
        session: {id: w.other.bead, title: 'Speed up the sync job'},
        shortId: 'Q101',
        sids: [OTHER_SESSION],
        step: 'session',
        title: 'Drop the nightly sync?',
      });
      // Written at the source, and only there.
      expect(statusOf(w.other.repo, theirs.id)).toBe('closed');
      expect(closeReasonOf(w.other.repo, theirs.id)).toBe(
        'answer: yes, drop it',
      );
      expect(statusOf(w.home.repo, mine.id)).toBe('open');

      const printed = describeSessionAnswerOutcome(relayed);
      expect(printed.exitCode).toBe(0);
      expect(printed.lines).toEqual([
        `✓ ${theirs.id} [Q101] recorded at its source: answer: yes, drop it`,
        '  Question: Drop the nightly sync?',
        `  Repo:     other-repo (${join(w.other.repo, '.beads', 'beads.db')})`,
        `  Session:  ${w.other.bead} "Speed up the sync job"`,
      ]);
    },
    SLOW,
  );

  test(
    'Q101, q101 and BD101 relay to the same question (D6)',
    async () => {
      const w = world();
      await ask(w.home, '2', 'Keep the mayor list?');
      const theirs = await ask(w.other, '1', 'Drop the nightly sync?');
      expect(theirs.shortId).toBe('Q101');
      for (const typed of ['Q101', 'q101', 'BD101']) {
        const relayed = await answer(w, typed, `yes (${typed})`);
        expect(relayed).toMatchObject({
          id: theirs.id,
          kind: 'relayed',
          shortId: 'Q101',
        });
        expect(closeReasonOf(w.other.repo, theirs.id)).toBe(
          `answer: yes (${typed})`,
        );
        // Open again, so the next form has the same question to answer.
        expect(runBr(w.other.repo, ['reopen', theirs.id]).ok).toBe(true);
      }
    },
    SLOW,
  );

  test(
    'a bead id: a question under its session is found in that session’s database, and a bead under no session by its repo’s prefix',
    async () => {
      const w = world();
      const underSession = await ask(w.other, '2', 'Rename the sync job?');
      const loose = standaloneQuestion(w.other.repo, 'Move the cron to 3am?');

      const one = await answer(w, underSession.id, 'call it sync-nightly');
      expect(one).toMatchObject({
        id: underSession.id,
        kind: 'relayed',
        session: {id: w.other.bead},
        step: 'session',
      });
      expect(closeReasonOf(w.other.repo, underSession.id)).toBe(
        'answer: call it sync-nightly',
      );

      const two = await answer(w, loose, 'yes, 3am');
      expect(two).toMatchObject({
        id: loose,
        kind: 'relayed',
        repo: 'other-repo',
        session: null,
        shortId: null,
        step: 'repo',
        title: 'Move the cron to 3am?',
      });
      expect(closeReasonOf(w.other.repo, loose)).toBe('answer: yes, 3am');
      const printed = describeSessionAnswerOutcome(two);
      expect(printed.lines.at(-1)).toBe(
        '  Session:  not filed under a session bead, and no session recorded on it',
      );
    },
    SLOW,
  );
});

describe('thread answer --relay refuses, writing nothing', () => {
  test(
    'Q7 and Q99 could be list positions: refused with a question back, and nothing is written (D6)',
    async () => {
      const w = world();
      // A guess would answer this one: it holds a hand-made label 99.
      const low = await ask(w.other, '2', 'Hand-labelled low?');
      relabel(w.other.repo, low.id, ['qid:100'], ['qid:99']);
      for (const [typed, shown] of [
        ['Q7', 'Q7'],
        ['q99', 'Q99'],
        ['Q99', 'Q99'],
      ] as const) {
        const refused = await answer(w, typed, 'yes');
        expect(refused).toEqual({
          kind: 'failed',
          reason: listPositionRefusal(shown),
        });
        expect(describeSessionAnswerOutcome(refused).exitCode).toBe(1);
        expect(statusOf(w.other.repo, low.id)).toBe('open');
      }
      // Control: BD99 is not a list position, and relays to that question.
      expect(await answer(w, 'BD99', 'yes')).toMatchObject({
        id: low.id,
        kind: 'relayed',
      });
      expect(statusOf(w.other.repo, low.id)).toBe('closed');
    },
    SLOW,
  );

  test(
    'no match: an unknown Q or BD id, an id only an old per-chain label holds, an unknown bead id, and an unknown prefix',
    async () => {
      const w = world();
      const q = await ask(w.other, '2', 'Keep the old export?');
      const old = await ask(w.other, '3', 'Stop the push?');
      // As if filed before D2: only an old per-chain id, BD4.
      relabel(w.other.repo, old.id, ['qid:101'], ['qid:ob-root:4']);

      for (const typed of ['Q999', 'BD999']) {
        const missing = await answer(w, typed, 'yes');
        expect(reasonOf(missing)).toContain(
          `no question in any known repo's export holds ${typed}.`,
        );
        expect(reasonOf(missing)).toContain('Nothing was recorded.');
      }
      const unknown = await answer(w, 'Q999', 'yes');

      const perChain = await answer(w, 'BD4', 'yes');
      expect(reasonOf(perChain)).toContain(
        'One question holds it as an old per-chain id, which names different questions in different chains and is never relayed',
      );
      expect(reasonOf(perChain)).toContain(old.id);

      const noBead = await answer(w, 'ob-zzzz9', 'yes');
      expect(reasonOf(noBead)).toContain(
        'ob-zzzz9 is not in any database that could hold it',
      );

      const noPrefix = await answer(w, 'zz-abc12', 'yes');
      expect(reasonOf(noPrefix)).toContain(
        'no known repo holds zz-abc12: no session the index records was filed under it, and no repo with a recorded session uses the prefix zz-',
      );

      for (const id of [q.id, old.id]) {
        expect(statusOf(w.other.repo, id)).toBe('open');
      }
      expect(describeSessionAnswerOutcome(unknown).exitCode).toBe(1);
    },
    SLOW,
  );

  test(
    'two matches: a Q id two questions hold, and a bead id in the primary databases of two repos that share a prefix',
    async () => {
      const w = world();
      const first = await ask(w.other, '2', 'Keep the old export?');
      const second = await ask(w.other, '3', 'Hand-labelled?');
      // A hand-edited label: the counter never hands one number out twice.
      relabel(w.other.repo, second.id, ['qid:101'], ['qid:100']);

      const shared = await answer(w, 'Q100', 'yes');
      expect(reasonOf(shared)).toContain('Q100 is held by 2 questions:');
      expect(reasonOf(shared)).toContain(`${first.id} in other-repo`);
      expect(reasonOf(shared)).toContain(`${second.id} in other-repo`);
      expect(reasonOf(shared)).toContain('Which one did you mean?');

      // A second checkout of `other` as its own primary: the same beads, and
      // a session recorded there, so the prefix `ob` names two repos.
      const loose = standaloneQuestion(w.other.repo, 'Move the cron?');
      const clone = initRepo(w.sb, 'other-clone', {'README.md': '# clone\n'});
      cpSync(join(w.other.repo, '.beads'), join(clone, '.beads'), {
        recursive: true,
      });
      sessionIn(w.sb, clone, CLONE_SESSION, 'Try the clone', 9);

      const twice = await answer(w, loose, 'yes');
      expect(reasonOf(twice)).toContain(
        `${loose} is in 2 databases of the primary checkouts of the repos that use its prefix, so which one is its source cannot be told:`,
      );
      expect(reasonOf(twice)).toContain('Nothing was recorded.');

      for (const id of [first.id, second.id, loose]) {
        expect(statusOf(w.other.repo, id)).toBe('open');
      }
      expect(statusOf(clone, loose)).toBe('open');
    },
    SLOW,
  );

  test(
    'an unreadable source database: refused with why, and its export is unchanged',
    async () => {
      const w = world();
      const q = await ask(w.other, '2', 'Keep the old export?');
      const beads = join(w.other.repo, '.beads');
      const exportPath = join(beads, 'issues.jsonl');
      const before = readFileSync(exportPath);
      // The database is no longer SQLite; the export still names the question.
      for (const suffix of ['-wal', '-shm']) {
        rmSync(join(beads, `beads.db${suffix}`), {force: true});
      }
      writeFileSync(join(beads, 'beads.db'), 'not a database\n'.repeat(200));

      for (const id of ['Q100', q.id]) {
        const refused = await answer(w, id, 'yes');
        expect(reasonOf(refused)).toContain(
          `${q.id} was looked for in the database of the session it was filed under, and one database could not be read, so it may be there:`,
        );
        expect(reasonOf(refused)).toContain('Nothing was recorded.');
      }
      expect(readFileSync(exportPath).equals(before)).toBe(true);
    },
    SLOW,
  );

  test(
    'an export that trails its database: the export still says Q100, the database no longer does, so the fresh read refuses',
    async () => {
      const w = world();
      const q = await ask(w.other, '2', 'Keep the old export?');
      // Relabelled in the database only: the export keeps qid:100.
      const moved = runBr(w.other.repo, [
        '--no-auto-flush',
        'update',
        q.id,
        '--remove-label=qid:100',
        '--add-label=qid:150',
      ]);
      expect(moved.ok).toBe(true);
      const exported = readFileSync(
        join(w.other.repo, '.beads', 'issues.jsonl'),
        'utf8',
      );
      expect(exported).toContain('"qid:100"');

      const refused = await answer(w, 'Q100', 'yes');
      expect(reasonOf(refused)).toBe(
        `${q.id} no longer holds Q100 in ${join(w.other.repo, '.beads', 'beads.db')} (it holds Q150), though its export did. Nothing was recorded.`,
      );
      expect(statusOf(w.other.repo, q.id)).toBe('open');
    },
    SLOW,
  );

  test(
    'a question already closed at its source: refused, and its first answer stays',
    async () => {
      const w = world();
      const q = await ask(w.other, '2', 'Keep the old export?');
      const closed = runBr(w.other.repo, [
        'close',
        q.id,
        '--reason=answer: no, drop it',
      ]);
      expect(closed.ok).toBe(true);

      for (const id of ['Q100', q.id]) {
        const refused = await answer(w, id, 'yes, keep it');
        expect(reasonOf(refused)).toBe(
          `${q.id} is already closed at its source (answer: no, drop it). Nothing was recorded.`,
        );
      }
      expect(closeReasonOf(w.other.repo, q.id)).toBe('answer: no, drop it');
    },
    SLOW,
  );
});

// ---------------------------------------------------------------------------
// --dry-run and --json (home-base-qx61b.1)

const CLI = resolve(import.meta.dirname, '../src/cli.ts');

/** The br subcommands a dry run may make: reads only. */
const READ_ONLY_BR = new Set(['show']);

type Flags = Pick<SessionAnswerOptions, 'dryRun' | 'json' | 'relay'>;

/** `thread answer --ask <id> <flags> <text>`, run from the home repo. */
function answerWith(w: World, id: string, text: string, flags: Flags) {
  return answerSessionQuestions({
    ask: id,
    cwd: w.home.repo,
    env: w.home.env,
    ...flags,
    selector: null,
    sessionId: null,
    style: PLAIN_STYLE,
    text,
  });
}

/** What `runSessionAnswer` printed: stdout (both channels), stderr, exit. */
async function runAnswer(
  w: World,
  id: null | string,
  text: null | string,
  flags: Flags,
): Promise<{exitCode: number; stderr: string[]; stdout: string[]}> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const written = captureWriteStdout((piece) => stdout.push(piece));
  const logged = spyOn(console, 'log').mockImplementation((...args) => {
    stdout.push(args.map(String).join(' '));
  });
  const errored = spyOn(console, 'error').mockImplementation((...args) => {
    stderr.push(args.map(String).join(' '));
  });
  try {
    const exitCode = await runSessionAnswer({
      ask: id,
      cwd: w.home.repo,
      env: w.home.env,
      ...flags,
      selector: null,
      sessionId: null,
      style: PLAIN_STYLE,
      text,
    });
    return {exitCode, stderr, stdout};
  } finally {
    written.mockRestore();
    logged.mockRestore();
    errored.mockRestore();
  }
}

/** The br subcommand of one Bun.spawnSync call, or null when it is not br. */
function brSubcommand(args: readonly unknown[]): null | string {
  const first = args[0];
  const cmd: unknown =
    first != null && typeof first === 'object' && !Array.isArray(first)
      ? (first as {cmd?: unknown}).cmd
      : first;
  if (!Array.isArray(cmd)) return null;
  const argv = cmd.map(String);
  if (basename(argv[0] ?? '') !== 'br') return null;
  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index] ?? '';
    if (arg === '--db') index += 1;
    else if (!arg.startsWith('-')) return arg;
  }
  return '(no subcommand)';
}

/**
 * Every br subcommand this process runs during `run`. br is spawned through
 * child_process, which in Bun runs on the global `Bun.spawnSync` read at call
 * time (tests/spawn-recorder.ts measured it), so a spy there sees each call.
 */
async function brCallsDuring<T>(
  run: () => Promise<T>,
): Promise<{result: T; subcommands: string[]}> {
  const spy = spyOn(Bun, 'spawnSync');
  try {
    const result = await run();
    const subcommands = spy.mock.calls
      .map((call) => brSubcommand(call as readonly unknown[]))
      .filter((name): name is string => name != null);
    return {result, subcommands};
  } finally {
    spy.mockRestore();
  }
}

/** The bead as br shows it, and the export's bytes: compared before/after. */
function snapshot(repo: string, id: string): {export: string; show: string} {
  const shown = runBr(repo, ['show', id, '--json']);
  if (!shown.ok) throw new Error(`br show ${id} failed: ${shown.stderr}`);
  return {
    export: readFileSync(join(repo, '.beads', 'issues.jsonl'), 'utf8'),
    show: shown.stdout,
  };
}

/** The SDK CLI, run as Justin's shell would, from `cwd`. */
function cli(cwd: string, env: Env, args: string[]) {
  const childEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries({...process.env, ...env})) {
    if (value != null) childEnv[key] = value;
  }
  return spawnSync('bun', [CLI, 'thread', 'answer', ...args], {
    cwd,
    encoding: 'utf8',
    env: childEnv,
  });
}

function sourceDb(session: Session): string {
  return join(session.repo, '.beads', 'beads.db');
}

describe('thread answer --relay --dry-run checks everything and writes nothing (home-base-qx61b.1)', () => {
  test(
    'a bead id in another repo: exit 0, says nothing was written, names the database, the question and the close reason; no br write, the bead unchanged',
    async () => {
      const w = world();
      const theirs = await ask(w.other, '1', 'Drop the nightly sync?');
      expect(theirs.shortId).not.toBeNull();
      const before = snapshot(w.other.repo, theirs.id);

      const {result: dry, subcommands} = await brCallsDuring(() =>
        answerWith(w, theirs.id, 'yes, drop it', {dryRun: true, relay: true}),
      );
      expect(dry).toMatchObject({
        db: sourceDb(w.other),
        id: theirs.id,
        kind: 'wouldRelay',
        reason: 'answer: yes, drop it',
        repo: 'other-repo',
        session: {id: w.other.bead, title: 'Speed up the sync job'},
        shortId: theirs.shortId,
        step: 'session',
        title: 'Drop the nightly sync?',
      });
      const printed = describeSessionAnswerOutcome(dry);
      expect(printed.exitCode).toBe(0);
      expect(printed.lines).toEqual([
        'Dry run: NOTHING WAS WRITTEN. Without --dry-run, this would be written:',
        `  Database:     ${sourceDb(w.other)}`,
        '  Repo:         other-repo',
        `  Question:     ${theirs.id} [${theirs.shortId}] Drop the nightly sync?`,
        `  Session:      ${w.other.bead} "Speed up the sync job"`,
        '  Close reason: answer: yes, drop it',
      ]);

      // No br write: every br call was a read, and there were some.
      expect(subcommands.length).toBeGreaterThan(0);
      expect(subcommands.filter((name) => !READ_ONLY_BR.has(name))).toEqual([]);
      // The bead and the export, byte for byte.
      expect(statusOf(w.other.repo, theirs.id)).toBe('open');
      expect(snapshot(w.other.repo, theirs.id)).toEqual(before);

      // Control: the recorder does see a write when one happens.
      const {result: real, subcommands: realCalls} = await brCallsDuring(() =>
        answerWith(w, theirs.id, 'yes, drop it', {relay: true}),
      );
      expect(real.kind).toBe('relayed');
      expect(realCalls).toContain('close');
    },
    SLOW,
  );

  test(
    'a Q id above 99, found through its qid: label: the same dry run, and nothing written',
    async () => {
      const w = world();
      await ask(w.home, '2', 'Keep the mayor list?');
      const theirs = await ask(w.other, '1', 'Drop the nightly sync?');
      expect(theirs.shortId).toBe('Q101');
      const before = snapshot(w.other.repo, theirs.id);

      const {result: dry, subcommands} = await brCallsDuring(() =>
        answerWith(w, 'Q101', 'yes, drop it', {dryRun: true, relay: true}),
      );
      expect(dry).toMatchObject({
        db: sourceDb(w.other),
        id: theirs.id,
        kind: 'wouldRelay',
        reason: 'answer: yes, drop it',
        shortId: 'Q101',
        title: 'Drop the nightly sync?',
      });
      expect(describeSessionAnswerOutcome(dry).lines[3]).toBe(
        `  Question:     ${theirs.id} [Q101] Drop the nightly sync?`,
      );
      expect(subcommands.length).toBeGreaterThan(0);
      expect(subcommands.filter((name) => !READ_ONLY_BR.has(name))).toEqual([]);
      expect(snapshot(w.other.repo, theirs.id)).toEqual(before);
    },
    SLOW,
  );

  test(
    'the close reason a dry run prints is exactly the one the real relay then writes',
    async () => {
      const w = world();
      const theirs = await ask(w.other, '2', 'Rename the sync job?');
      // Whitespace and quotes the one-shot normalises: both paths alike.
      const text = 'call it  "sync-nightly" —\n  at 3am, not $HOME';

      const dry = await answerWith(w, theirs.id, text, {
        dryRun: true,
        relay: true,
      });
      const label = '  Close reason: ';
      const line = describeSessionAnswerOutcome(dry).lines.find((entry) =>
        entry.startsWith(label),
      );
      expect(line).toBeDefined();
      const printedReason = (line ?? '').slice(label.length);
      const json = await runAnswer(w, theirs.id, text, {
        dryRun: true,
        json: true,
        relay: true,
      });
      const jsonReason = (
        JSON.parse(json.stdout.join('\n')) as {closeReason: unknown}
      ).closeReason;
      expect(statusOf(w.other.repo, theirs.id)).toBe('open');

      const real = await answerWith(w, theirs.id, text, {relay: true});
      expect(real.kind).toBe('relayed');
      const written = closeReasonOf(w.other.repo, theirs.id);
      expect(written).toBe(
        'answer: call it "sync-nightly" — at 3am, not $HOME',
      );
      expect(printedReason).toBe(written ?? '(none written)');
      expect(jsonReason).toBe(written);
    },
    SLOW,
  );

  test(
    'every refusal refuses the same on a dry run: a closed question, an export that could not be read, a bead that is not a question, an id two questions hold, Q99',
    async () => {
      const w = world();
      const closed = await ask(w.other, '2', 'Keep the old export?');
      expect(
        runBr(w.other.repo, [
          'close',
          closed.id,
          '--reason=answer: no, drop it',
        ]).ok,
      ).toBe(true);
      const task = runBr(w.other.repo, [
        'create',
        'Rotate the logs',
        '-t',
        'task',
        '--silent',
      ]);
      expect(task.ok).toBe(true);
      const taskId = task.stdout.trim().split('\n').pop()?.trim() ?? '';
      const first = await ask(w.other, '2', 'Keep the cron?');
      const second = await ask(w.other, '3', 'Hand-labelled?');
      relabel(
        w.other.repo,
        second.id,
        [`qid:${(second.shortId ?? '').slice(1)}`],
        [`qid:${(first.shortId ?? '').slice(1)}`],
      );

      const sameBothWays = async (id: string, words: string) => {
        const before = snapshot(w.other.repo, closed.id);
        const real = await answerWith(w, id, 'yes', {relay: true});
        const dry = await answerWith(w, id, 'yes', {
          dryRun: true,
          relay: true,
        });
        expect(reasonOf(real)).toContain(words);
        expect(dry).toEqual(real);
        expect(describeSessionAnswerOutcome(dry)).toEqual(
          describeSessionAnswerOutcome(real),
        );
        expect(describeSessionAnswerOutcome(dry).exitCode).toBe(1);
        expect(snapshot(w.other.repo, closed.id)).toEqual(before);
      };

      await sameBothWays(
        closed.id,
        `${closed.id} is already closed at its source (answer: no, drop it). Nothing was recorded.`,
      );
      await sameBothWays(taskId, `${taskId} is a task, not a question`);
      await sameBothWays(
        first.shortId ?? '',
        `${first.shortId} is held by 2 questions:`,
      );
      await sameBothWays('Q99', listPositionRefusal('Q99'));

      // The home repo's export cannot be read: it may hold the id too.
      const homeExport = join(w.home.repo, '.beads', 'issues.jsonl');
      chmodSync(homeExport, 0o000);
      try {
        await sameBothWays(
          closed.shortId ?? '',
          `${closed.shortId} could not be looked up in every repo, so a second question may hold it:`,
        );
      } finally {
        chmodSync(homeExport, 0o644);
      }
      for (const id of [first.id, second.id]) {
        expect(statusOf(w.other.repo, id)).toBe('open');
      }
      expect(statusOf(w.other.repo, taskId)).toBe('open');
    },
    SLOW,
  );

  test(
    '--dry-run or --json without --relay: refused with exit 2 and one line, and nothing is written',
    async () => {
      const w = world();
      // This session's own question: without the check, --ask answers it.
      const mine = await ask(w.home, '2', 'Keep the mayor list?');
      const before = snapshot(w.home.repo, mine.id);
      for (const flags of [{dryRun: true}, {json: true}] as const) {
        const misuse = relayFlagsMisuse({
          dryRun: false,
          json: false,
          relay: false,
          ...flags,
        });
        expect(misuse).not.toBeNull();
        const refused = await answerWith(w, mine.id, 'yes', flags);
        expect(refused).toEqual({kind: 'usage', message: misuse ?? '(none)'});
        const printed = describeSessionAnswerOutcome(refused);
        expect(printed.exitCode).toBe(2);
        expect(printed.lines).toHaveLength(1);
        expect(printed.lines[0]).toStartWith(
          `thread answer: ${flags.dryRun === true ? '--dry-run' : '--json'} needs --relay`,
        );
        // The walk (no --ask) is refused the same way, before it starts
        // (runSessionAnswer prints exit 2 on stdout, as it always has).
        const walk = await runAnswer(w, null, null, flags);
        expect(walk.exitCode).toBe(2);
        expect(walk.stdout).toEqual(printed.lines);
        expect(walk.stderr).toEqual([]);
      }
      expect(snapshot(w.home.repo, mine.id)).toEqual(before);

      // The CLI refuses before it routes anywhere.
      for (const flag of ['--dry-run', '--json']) {
        const run = cli(w.home.repo, w.home.env, [
          '--ask',
          mine.id,
          flag,
          'yes',
        ]);
        expect(run.status).toBe(2);
        expect(run.stdout).toBe('');
        expect(run.stderr.trim().split('\n')).toEqual([
          `thread answer: ${relayFlagsMisuse({dryRun: flag === '--dry-run', json: flag === '--json', relay: false})}`,
        ]);
      }
      expect(snapshot(w.home.repo, mine.id)).toEqual(before);
    },
    SLOW,
  );

  test(
    'the CLI passes --dry-run through: lines, or one JSON object, and the bead unchanged',
    async () => {
      const w = world();
      const theirs = await ask(w.other, '1', 'Drop the nightly sync?');
      const before = snapshot(w.other.repo, theirs.id);

      const lines = cli(w.home.repo, w.home.env, [
        '--ask',
        theirs.id,
        '--relay',
        '--dry-run',
        'yes, drop it',
      ]);
      expect(lines.status).toBe(0);
      expect(lines.stdout.split('\n')[0]).toBe(
        'Dry run: NOTHING WAS WRITTEN. Without --dry-run, this would be written:',
      );
      expect(lines.stdout).toContain('  Close reason: answer: yes, drop it');

      const json = cli(w.home.repo, w.home.env, [
        '--ask',
        theirs.id,
        '--relay',
        '--dry-run',
        '--json',
        'yes, drop it',
      ]);
      expect(json.status).toBe(0);
      expect(JSON.parse(json.stdout)).toEqual({
        closeReason: 'answer: yes, drop it',
        database: sourceDb(w.other),
        questionBead: theirs.id,
        reason: null,
        refused: false,
        repo: 'other-repo',
        sessionBead: w.other.bead,
        shownId: theirs.shortId,
        title: 'Drop the nightly sync?',
        written: false,
      });
      expect(snapshot(w.other.repo, theirs.id)).toEqual(before);

      // --relay --json without --ask: the refusal is the JSON object too.
      const noAsk = cli(w.home.repo, w.home.env, ['--relay', '--json']);
      expect(noAsk.status).toBe(2);
      expect(JSON.parse(noAsk.stdout)).toMatchObject({
        reason: 'needs --ask <Q n | question bead id> "<answer>"',
        refused: true,
        written: false,
      });
    },
    SLOW,
  );

  test('thread answer --help names --dry-run, says it needs --relay and writes nothing', () => {
    const help = cli(process.cwd(), {JUSTIN_SDK_HEALTH_NOTICES: 'off'}, [
      '--help',
    ]);
    expect(help.status).toBe(0);
    const text = help.stdout.replace(/\s+/g, ' ');
    expect(text).toContain('--dry-run');
    expect(text).toContain(
      'With --relay only: run every step of the relay, the fresh read at the source included, and write nothing',
    );
    expect(text).toContain(
      'Add --dry-run to run every step of it, the fresh read included, and write nothing',
    );
    expect(text).toContain('it needs --relay.');
    expect(text).toContain('Add --json to print one JSON object instead');
  });
});

describe('thread answer --relay --json prints one JSON object (home-base-qx61b.1)', () => {
  test(
    'a dry run: one object on stdout and nothing else, written false, refused false, every field set; nothing written',
    async () => {
      const w = world();
      const theirs = await ask(w.other, '1', 'Drop the nightly sync?');
      const before = snapshot(w.other.repo, theirs.id);
      const run = await runAnswer(w, theirs.id, 'yes, drop it', {
        dryRun: true,
        json: true,
        relay: true,
      });
      expect(run.exitCode).toBe(0);
      expect(run.stderr).toEqual([]);
      expect(run.stdout).toHaveLength(1);
      expect(JSON.parse(run.stdout.join('\n'))).toEqual({
        closeReason: 'answer: yes, drop it',
        database: sourceDb(w.other),
        questionBead: theirs.id,
        reason: null,
        refused: false,
        repo: 'other-repo',
        sessionBead: w.other.bead,
        shownId: theirs.shortId,
        title: 'Drop the nightly sync?',
        written: false,
      });
      expect(snapshot(w.other.repo, theirs.id)).toEqual(before);
    },
    SLOW,
  );

  test(
    'a real relay: the same object with written true, and the bead closed with that reason',
    async () => {
      const w = world();
      const theirs = await ask(w.other, '1', 'Drop the nightly sync?');
      const run = await runAnswer(w, theirs.id, 'yes, drop it', {
        json: true,
        relay: true,
      });
      expect(run.exitCode).toBe(0);
      expect(run.stderr).toEqual([]);
      expect(run.stdout).toHaveLength(1);
      const json = JSON.parse(run.stdout.join('\n')) as Record<string, unknown>;
      expect(json).toEqual({
        closeReason: 'answer: yes, drop it',
        database: sourceDb(w.other),
        questionBead: theirs.id,
        reason: null,
        refused: false,
        repo: 'other-repo',
        sessionBead: w.other.bead,
        shownId: theirs.shortId,
        title: 'Drop the nightly sync?',
        written: true,
      });
      expect(statusOf(w.other.repo, theirs.id)).toBe('closed');
      expect(closeReasonOf(w.other.repo, theirs.id)).toBe(
        String(json.closeReason),
      );
    },
    SLOW,
  );

  test(
    'a refusal, with and without --dry-run: refused true, the line form’s reason and exit code, what was established set and the rest null',
    async () => {
      const w = world();
      const theirs = await ask(w.other, '2', 'Keep the old export?');
      expect(
        runBr(w.other.repo, [
          'close',
          theirs.id,
          '--reason=answer: no, drop it',
        ]).ok,
      ).toBe(true);
      const before = snapshot(w.other.repo, theirs.id);

      for (const dryRun of [false, true]) {
        // Refused at the fresh read: the source and the question are known.
        const lineForm = await runAnswer(w, theirs.id, 'yes', {
          dryRun,
          relay: true,
        });
        const run = await runAnswer(w, theirs.id, 'yes', {
          dryRun,
          json: true,
          relay: true,
        });
        expect(run.exitCode).toBe(lineForm.exitCode);
        expect(run.exitCode).toBe(1);
        expect(run.stderr).toEqual([]);
        expect(run.stdout).toHaveLength(1);
        const json = JSON.parse(run.stdout.join('\n')) as Record<
          string,
          unknown
        >;
        expect(lineForm.stderr).toEqual([
          `thread answer: ${String(json.reason)}`,
        ]);
        expect(json).toEqual({
          closeReason: 'answer: yes',
          database: sourceDb(w.other),
          questionBead: theirs.id,
          reason: `${theirs.id} is already closed at its source (answer: no, drop it). Nothing was recorded.`,
          refused: true,
          repo: 'other-repo',
          sessionBead: w.other.bead,
          shownId: theirs.shortId,
          title: 'Keep the old export?',
          written: false,
        });

        // Refused before anything was found: everything else is null.
        const early = await runAnswer(w, 'Q999', 'yes', {
          dryRun,
          json: true,
          relay: true,
        });
        expect(early.exitCode).toBe(1);
        expect(JSON.parse(early.stdout.join('\n'))).toMatchObject({
          closeReason: 'answer: yes',
          database: null,
          questionBead: null,
          refused: true,
          repo: null,
          sessionBead: null,
          shownId: null,
          title: null,
          written: false,
        });

        // A usage refusal keeps its exit code 2.
        const usage = await runAnswer(w, theirs.id, '', {
          dryRun,
          json: true,
          relay: true,
        });
        expect(usage.exitCode).toBe(2);
        expect(JSON.parse(usage.stdout.join('\n'))).toEqual({
          closeReason: null,
          database: null,
          questionBead: null,
          reason:
            'give the question id and the answer: thread answer --ask <id> "<answer>"',
          refused: true,
          repo: null,
          sessionBead: null,
          shownId: null,
          title: null,
          written: false,
        });
      }
      expect(snapshot(w.other.repo, theirs.id)).toEqual(before);
    },
    SLOW,
  );
});

// ---------------------------------------------------------------------------
// home-base-1cyif: a close br did not finish on its own
// ---------------------------------------------------------------------------

/**
 * `world` with a `br` first on the home session's PATH that runs the real br
 * for every call, except a `close`: `kill` runs the real close and then kills
 * itself with SIGKILL, `flood` runs it and then prints past br's 16 MB output
 * limit. Both write first, so the question IS closed at its source: exactly
 * the case the old words called "NOT recorded". `killSync` kills the `br sync
 * --status` that `brClose` runs before the close, so the close never starts.
 */
function worldWithStoppedClose(mode: 'flood' | 'kill' | 'killSync'): World {
  const w = world();
  const real =
    PINNED_BR.kind === 'pinned' ? PINNED_BR.path : (Bun.which('br') ?? 'br');
  const dir = join(w.sb.path, 'stopping-br');
  mkdirSync(dir, {recursive: true});
  const after =
    mode === 'kill' ? 'kill -9 $$' : 'head -c 17000000 /dev/zero; exit 0';
  const onArg =
    mode === 'killSync'
      ? ['  if [ "$arg" = sync ]; then', '    kill -9 $$', '  fi']
      : [
          '  if [ "$arg" = close ]; then',
          `    "${real}" "$@" >/dev/null 2>&1`,
          `    ${after}`,
          '  fi',
        ];
  writeFileSync(
    join(dir, 'br'),
    [
      '#!/bin/sh',
      'for arg in "$@"; do',
      ...onArg,
      'done',
      `exec "${real}" "$@"`,
      '',
    ].join('\n'),
  );
  chmodSync(join(dir, 'br'), 0o755);
  return {
    ...w,
    home: {
      ...w.home,
      env: {...w.home.env, PATH: `${dir}:${process.env.PATH ?? ''}`},
    },
  };
}

// NEGATIVE CONTROLS, run 2026-12-01 (each restored after):
// NC5: the relay's `unknown` branch disabled failed both stopped tests on
//   `expect(outcome.kind).toBe('mayBeRecorded')` (received "failed").
// NC6: `brFailureMayHaveWritten` true for `exited` failed the own-exit test
//   on `toBe('failed')` (received "mayBeRecorded").
// NC7: `brClose` returning the check's own failure (no `notStarted`) failed
//   the killed-check test on `toBe('failed')` (received "mayBeRecorded").
describe('thread answer --relay when br did not finish the close on its own (home-base-1cyif)', () => {
  for (const [mode, how] of [
    ['kill', 'br was killed (SIGKILL)'],
    ['flood', 'br was stopped at the output limit of 16 MB'],
  ] as const) {
    test(
      `br ${mode === 'kill' ? 'killed by a signal' : 'stopped at the output limit'} after writing: may or may not be recorded, never NOT recorded; exit 3; --json written null`,
      async () => {
        const w = worldWithStoppedClose(mode);
        const theirs = await ask(w.other, '1', 'Drop the nightly sync?');

        const outcome = await answer(w, theirs.id, 'yes, drop it');
        expect(outcome.kind).toBe('mayBeRecorded');
        const reason = 'reason' in outcome ? String(outcome.reason) : '';
        expect(reason).toStartWith(
          `${theirs.id} may or may not be recorded in other-repo (${sourceDb(w.other)}): ${how}`,
        );
        expect(reason).toContain(
          'Read the question at its source before answering it again.',
        );
        expect(reason).not.toContain('NOT recorded');
        // br did write before it was stopped: the old words were wrong.
        expect(statusOf(w.other.repo, theirs.id)).toBe('closed');
        expect(closeReasonOf(w.other.repo, theirs.id)).toBe(
          'answer: yes, drop it',
        );

        const printed = describeSessionAnswerOutcome(outcome);
        expect(printed.exitCode).toBe(3);
        expect(printed.lines).toEqual([`thread answer: ${reason}`]);

        // Open again, so --json has the same close to attempt.
        expect(runBr(w.other.repo, ['reopen', theirs.id]).ok).toBe(true);
        const run = await runAnswer(w, theirs.id, 'yes, drop it', {
          json: true,
          relay: true,
        });
        expect(run.exitCode).toBe(3);
        expect(run.stdout).toHaveLength(1);
        const json = JSON.parse(run.stdout.join('\n')) as Record<
          string,
          unknown
        >;
        expect(Object.keys(json).sort()).toEqual([
          'closeReason',
          'database',
          'questionBead',
          'reason',
          'refused',
          'repo',
          'sessionBead',
          'shownId',
          'title',
          'written',
        ]);
        expect(json).toMatchObject({
          closeReason: 'answer: yes, drop it',
          database: sourceDb(w.other),
          questionBead: theirs.id,
          refused: false,
          repo: 'other-repo',
          written: null,
        });
        expect(String(json.reason)).toContain('may or may not be recorded');
      },
      SLOW,
    );
  }

  test(
    'br killed in the check before the close: the close never started, so NOT recorded, exit 1; nothing written',
    async () => {
      const w = worldWithStoppedClose('killSync');
      const theirs = await ask(w.other, '1', 'Drop the nightly sync?');
      const before = snapshot(w.other.repo, theirs.id);

      const outcome = await answer(w, theirs.id, 'yes, drop it');
      expect(outcome.kind).toBe('failed');
      expect(reasonOf(outcome)).toStartWith(
        `${theirs.id} was NOT recorded in other-repo (${sourceDb(w.other)}): `,
      );
      expect(reasonOf(outcome)).toContain('br was killed (SIGKILL)');
      expect(describeSessionAnswerOutcome(outcome).exitCode).toBe(1);
      expect(snapshot(w.other.repo, theirs.id)).toEqual(before);
    },
    SLOW,
  );

  test(
    'br exiting non-zero on its own (a question with an open child): still NOT recorded, exit 1, --json written false; nothing written',
    async () => {
      const w = world();
      const theirs = await ask(w.other, '1', 'Drop the nightly sync?');
      const child = runBr(w.other.repo, [
        'create',
        '--title=A child that keeps the question open',
        '--type=task',
        `--parent=${theirs.id}`,
        '--silent',
      ]);
      expect(child.ok).toBe(true);
      const before = snapshot(w.other.repo, theirs.id);

      const outcome = await answer(w, theirs.id, 'yes, drop it');
      expect(outcome.kind).toBe('failed');
      expect(reasonOf(outcome)).toStartWith(
        `${theirs.id} was NOT recorded in other-repo (${sourceDb(w.other)}): br exited 3`,
      );
      expect(reasonOf(outcome)).not.toContain('may or may not');
      expect(describeSessionAnswerOutcome(outcome).exitCode).toBe(1);

      const run = await runAnswer(w, theirs.id, 'yes, drop it', {
        json: true,
        relay: true,
      });
      expect(run.exitCode).toBe(1);
      expect(JSON.parse(run.stdout.join('\n'))).toMatchObject({
        refused: true,
        written: false,
      });
      expect(snapshot(w.other.repo, theirs.id)).toEqual(before);
    },
    SLOW,
  );
});
