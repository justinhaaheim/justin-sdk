/**
 * The change a question asks Justin about (home-base-5igc3.127.1; D-CHANGES C1
 * to C6 and S1 to S5 in the design of home-base-5igc3.127): `thread ask
 * --change`, `--pr` and `--document`, `thread changes`, and the lines a report
 * prints under such a question.
 *
 * Filing runs the REAL br and git in throwaway folders under $TMPDIR, with a
 * temporary threads state dir and a temporary XDG_DATA_HOME, so no real
 * question, document folder or repo is touched. GitHub is never asked: tests
 * pass a lookup, or put a stand-in `gh` first on PATH.
 *
 * Negative controls: `bun run test:ask-changes:controls` breaks each rule and
 * requires the tests carrying its [NC-…] tag to fail.
 */

import type {FocusRoot} from '../src/thread/focus-command';
import type {Sandbox} from './sandbox';

import {afterEach, describe, expect, test} from 'bun:test';
import {spawnSync} from 'child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs';
import {homedir} from 'os';
import {basename, dirname, join} from 'path';

import {brList, brShow, runBr} from '../src/beads/br';
import {PLAIN_STYLE} from '../src/cli-style';
import {
  type AskInput,
  describeAskOutcome,
  fileAsk,
  type ThreadAskOutcome,
} from '../src/thread/ask';
import {
  askChangesOf,
  changeContextLine,
  documentContextLine,
  pullRequestContextLine,
  readContextLine,
} from '../src/thread/ask-changes';
import {
  changeCommitsOf,
  type PullRequestReader,
  READ_ONLY_GIT_SUBCOMMANDS,
} from '../src/thread/ask-changes-git';
import {parseAsk} from '../src/thread/ask-format';
import {askAnywayCommand} from '../src/thread/ask-permission-refusal';
import {renderAsks} from '../src/thread/ask-render';
import {ensureSessionBead} from '../src/thread/session-bead';
import {handoffBlock} from '../src/thread/session-handoff';
import {addLinkedWorktree, git, initRepo, write} from './git-fixtures';
import {needBr} from './pinned-br';
import {createSandbox} from './sandbox';

const SESSION = '5e551012-aaaa-4bbb-8ccc-0123456789ab';
const CLI = join(import.meta.dirname, '..', 'src', 'cli.ts');
const PR = 'https://github.com/someone/lantern/pull/11';
const ROOT: FocusRoot = {kind: 'found', root: '/Users/x/Dev/home base'};

const noPullRequest: PullRequestReader = () => ({kind: 'none'});

const sandboxes: Sandbox[] = [];
afterEach(() => {
  for (const sb of sandboxes.splice(0)) sb.cleanup();
});

interface World {
  data: string;
  env: Record<string, string | undefined>;
  /** The beads repo the question is filed in. */
  home: string;
  /** Another repo: `topic` splits from `main`, which has moved on since. */
  lantern: string;
  sb: Sandbox;
  sessionBead: string;
}

function id(repo: string, words: string): string {
  return git(repo, ['rev-parse', words]).trim();
}

function commit(repo: string, message: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) write(repo, path, text);
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-qm', message]);
}

function world(): World {
  needBr();
  const sb = createSandbox();
  sandboxes.push(sb);
  const xdg = join(sb.path, 'xdg');
  mkdirSync(join(xdg, 'justin-sdk'), {recursive: true});
  writeFileSync(
    join(xdg, 'justin-sdk', 'config.json'),
    JSON.stringify({
      componentConfig: {thread: {enabled: true, sessionBeads: true}},
    }),
  );
  const data = join(sb.path, 'data');
  const env = {
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CLAUDE_CODE_SESSION_ID: SESSION,
    CMUX_SURFACE_ID: undefined,
    CMUX_WORKSPACE_ID: undefined,
    HOME: homedir(),
    JUSTIN_SDK_CHAIN_NAME_RESERVATION: '',
    JUSTIN_SDK_CONTINUES: '',
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_SDK_SPAWNED_BY_SESSION: '',
    JUSTIN_SDK_TRIAGE_LINKS: 'off',
    JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state'),
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'no-transcripts'),
    PATH: process.env.PATH,
    TMPDIR: process.env.TMPDIR,
    TZ: 'UTC',
    XDG_CONFIG_HOME: xdg,
    XDG_DATA_HOME: data,
  };
  const home = initRepo(sb, 'question-repo', {'README.md': '# questions\n'});
  const init = runBr(home, ['init', '--prefix', 't', '-q']);
  if (!init.ok) throw new Error(`br init failed: ${init.reason ?? '?'}`);
  const session = ensureSessionBead({
    cwd: home,
    env,
    firstPrompt: {at: '2026-12-22T09:00:00.000Z', text: 'Hang the lantern'},
    now: new Date('2026-12-22T09:00:01.000Z'),
    sessionId: SESSION,
  });
  if (session.kind !== 'created') throw new Error(session.detail);

  const lantern = initRepo(sb, 'lantern', {
    'porch.md': 'one\ntwo\nthree\n',
  });
  git(lantern, ['checkout', '-q', '-b', 'topic']);
  commit(lantern, 'Hang the brass lantern', {'porch.md': 'one\n2\nthree\n'});
  commit(lantern, 'Add the paper lantern', {'paper.md': 'a\nb\n'});
  git(lantern, ['checkout', '-q', 'main']);
  commit(lantern, 'Sweep the porch', {'broom.md': 'swept\n'});
  return {data, env, home, lantern, sb, sessionBead: session.beadId};
}

async function ask(
  w: World,
  more: Partial<AskInput> & {lookUpPullRequest?: PullRequestReader},
): Promise<ThreadAskOutcome> {
  return await fileAsk({
    approve: true,
    context: ['It is dark on the porch.'],
    cwd: w.home,
    default: 'I leave it on its branch.',
    do: false,
    env: w.env,
    header: null,
    lookUpPullRequest: noPullRequest,
    options: [],
    priority: '2',
    question: 'Hang the lanterns?',
    recommend: null,
    sessionId: null,
    to: null,
    ...more,
  });
}

function filed(outcome: ThreadAskOutcome) {
  if (outcome.kind !== 'filed') {
    throw new Error(`not filed: ${JSON.stringify(outcome)}`);
  }
  return outcome;
}

function questionCount(w: World): number {
  const listed = brList({cwd: w.home}, {all: true, types: ['question']});
  if (listed.kind !== 'ok') throw new Error('br list failed');
  return listed.issues.length;
}

/** The question's context as its bead holds it now. */
function storedContext(w: World, beadId: string): string[] {
  const shown = brShow({cwd: w.home}, beadId);
  if (shown.kind !== 'ok') throw new Error(`br show: ${shown.kind}`);
  const parsed = parseAsk(shown.issue.description);
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.ask.context;
}

/** The real command, in a process of its own, its output as bytes. */
function show(w: World, ...args: string[]) {
  const run = spawnSync(process.execPath, [CLI, 'thread', 'changes', ...args], {
    cwd: w.home,
    env: w.env as NodeJS.ProcessEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return {
    err: run.stderr.toString('utf-8'),
    exit: run.status,
    out: run.stdout,
    text: run.stdout.toString('utf-8'),
  };
}

function rawDiff(repo: string, base: string, head: string): Buffer {
  return spawnSync('git', ['diff', base, head], {cwd: repo}).stdout;
}

/** The repo as git names it: $TMPDIR is behind a symlink on macOS. */
function realRepo(w: World): string {
  return git(w.lantern, ['rev-parse', '--show-toplevel']).trim();
}

function questionsOf(w: World): string[] {
  const listed = brList({cwd: w.home}, {all: true, types: ['question']});
  if (listed.kind !== 'ok') throw new Error('br list failed');
  return listed.issues.map((issue) => issue.id);
}

/** What `thread changes` must never change: refs, HEAD, index, work tree. */
function snapshot(repo: string): string {
  const files = readdirSync(repo, {recursive: true, withFileTypes: true})
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
    .map((path) => {
      const at = statSync(path);
      return `${path} ${at.size} ${at.mtimeMs} ${Bun.hash(readFileSync(path))}`;
    });
  return files.join('\n');
}

/** A `name` first on PATH that logs each call and runs `then`. */
function standIn(w: World, name: string, then: string): string {
  const bin = join(w.sb.path, 'bin');
  const log = join(w.sb.path, `${name}.log`);
  mkdirSync(bin, {recursive: true});
  writeFileSync(
    join(bin, name),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\n${then}\n`,
  );
  chmodSync(join(bin, name), 0o755);
  w.env.PATH = `${bin}:${w.env.PATH ?? ''}`;
  return log;
}

// ---------------------------------------------------------------------------

describe('the three context lines', () => {
  const change = {
    added: 49,
    base: '1fd32db00000',
    commits: 3,
    deleted: 14,
    files: 2,
    head: '826618410ee0',
    repo: '/Users/x/Dev/two words',
    what: 'when-to-stop',
  };

  test('[NC-form] each is written in its one form and reads back', () => {
    const line = changeContextLine(change);
    expect(line).toBe(
      'Change: /Users/x/Dev/two words when-to-stop 1fd32db00000..826618410ee0 (3 commits, 2 files, +49 -14)',
    );
    expect(readContextLine(line)).toEqual({change, kind: 'change', line});
    const one = {...change, commits: 1, files: 1};
    expect(changeContextLine(one)).toEndWith('(1 commit, 1 file, +49 -14)');
    expect(readContextLine(changeContextLine(one)).kind).toBe('change');
    expect(readContextLine(pullRequestContextLine(PR))).toEqual({
      kind: 'pullRequest',
      line: `Pull request: ${PR}`,
      url: PR,
    });
    expect(readContextLine(documentContextLine('/d/a b.md'))).toEqual({
      kind: 'document',
      line: 'Document: /d/a b.md',
      path: '/d/a b.md',
    });
  });

  test('[NC-strict] a line that only looks like one is malformed, and stays in the context', () => {
    const wrong = [
      'Change: the wording of rule 3',
      changeContextLine(change).replace('2 files', '2 file'),
      changeContextLine(change).replace('1fd32db00000', '1fd32db'),
      `Pull request: ${PR}/files`,
      'Pull request: http://github.com/someone/lantern/pull/11',
      'Pull request: https://github.com.evil.example/a/b/pull/1',
      'Document: notes.md',
    ];
    const read = askChangesOf([...wrong, 'plain']);
    expect(read.entries).toEqual([]);
    expect(read.malformed).toEqual(wrong);
    expect(read.rest).toEqual([...wrong, 'plain']);
  });
});

describe('thread ask --change (real br and git)', () => {
  test('[NC-first] the first context line names the repo, the branch, both commits and the counts', async () => {
    const w = world();
    const outcome = filed(await ask(w, {changes: [`${w.lantern}:topic`]}));
    const base = id(w.lantern, 'main~1');
    const head = id(w.lantern, 'topic');
    const context = storedContext(w, outcome.id);
    expect(context).toEqual([
      `Change: ${realRepo(w)} topic ${base.slice(0, 12)}..${head.slice(0, 12)} (2 commits, 2 files, +3 -1)`,
      'It is dark on the porch.',
    ]);
    expect(outcome.changeNotes).toEqual([]);
  });

  test('[NC-spec] a commit, A..B, A...B and the current directory each give their two commits', async () => {
    const w = world();
    const at = (words: string) => id(w.lantern, words).slice(0, 12);
    const cases: [string, string][] = [
      ['topic~1', `topic~1 ${at('topic~2')}..${at('topic~1')} (1 commit,`],
      ['topic~2..topic', `topic~2..topic ${at('main~1')}..${at('topic')} (2`],
      ['main...topic', `main...topic ${at('main~1')}..${at('topic')} (2 c`],
      ['main..topic', `main..topic ${at('main')}..${at('topic')} (2 commi`],
    ];
    for (const [spec, expected] of cases) {
      const outcome = filed(
        await ask(w, {changes: [spec], cwd: w.lantern} as Partial<AskInput>),
      );
      expect(outcome.fields.context[0]).toContain(expected);
    }
  });

  test('[NC-worktree] a change given from a worktree names the main checkout, which outlives it', async () => {
    const w = world();
    const tree = addLinkedWorktree(
      w.lantern,
      join(w.sb.path, 'trees', 'side'),
      'side',
    );
    commit(tree, 'Light it', {'light.md': 'on\n'});
    const outcome = filed(await ask(w, {changes: [`${tree}:side`]}));
    expect(outcome.fields.context[0]).toStartWith(
      `Change: ${realRepo(w)} side `,
    );
  });

  test('[NC-refuse] each refusal exits 2, files nothing and says what to do', async () => {
    const w = world();
    git(w.lantern, ['branch', 'done', 'main~1']);
    git(w.lantern, ['commit', '-q', '--allow-empty', '-m', 'Nothing']);
    git(w.lantern, ['checkout', '-q', '--orphan', 'alone']);
    commit(w.lantern, 'Start again', {'new.md': 'new\n'});
    const bare = initRepo(w.sb, 'odd', {'a.md': 'a\n'});
    git(bare, ['branch', '-m', 'main', 'trunk']);
    const repo = w.lantern;
    const cases: [Partial<AskInput>, string][] = [
      [{changes: [`${w.sb.path}/none:topic`]}, 'could not be read'],
      [{changes: [`${w.sb.path}:topic`]}, 'not a git repository'],
      [{changes: [`${repo}:nope`]}, 'has no branch, tag or commit "nope"'],
      [{changes: [`${repo}:main..nope`]}, 'has no branch, tag or commit'],
      [{changes: [`${repo}:..topic`]}, 'name both ends'],
      [{changes: [`${repo}:`]}, 'give <repo path>:<branch'],
      [{changes: [`${repo}:alone`]}, 'Write <base>..alone'],
      [{changes: [`${repo}:main...alone`]}, 'Write main..alone'],
      [{changes: [`${repo}:done`]}, 'already merged into main'],
      [{changes: [`${repo}:main`]}, 'is the default branch'],
      [{changes: [`${repo}:main~1..main~1`]}, 'have no differences'],
      [{changes: [`${repo}:main~0`]}, 'have no differences'],
      [{changes: [`${repo}:main~2`]}, 'first commit'],
      [{changes: [`${repo}:main..main~2`]}, 'the wrong way round'],
      [{changes: [`${bare}:trunk`]}, 'Write <base>...trunk'],
      [{changes: [`${repo}:HEAD@{2 days ago}`]}, 'give the commit id'],
      [{documents: [`${w.sb.path}/none.md`]}, 'could not be read'],
      [{documents: [w.sb.path]}, 'not a regular file'],
      [{changes: [`${repo}:topic`], pr: `${PR}/files`}, 'give https://github'],
      [{pr: PR}, '--pr goes with --change'],
      [{context: ['Change: the wording']}, 'Give it with --change'],
      [{context: ['Document: notes.md']}, 'Give it with --document'],
      [{context: [' Pull request: 11']}, 'Give it with --pr'],
    ];
    const before = questionCount(w);
    for (const [input, says] of cases) {
      const outcome = await ask(w, input);
      expect({input, kind: outcome.kind}).toEqual({input, kind: 'invalid'});
      const {exitCode, lines} = describeAskOutcome(outcome, PLAIN_STYLE);
      expect(exitCode).toBe(2);
      expect(lines.join('\n')).toContain(says);
    }
    expect(questionCount(w)).toBe(before);
    expect(existsSync(w.data)).toBe(false);
  });

  test('[NC-option] a ref that looks like an option is a missing ref, never an option', async () => {
    const w = world();
    const out = join(w.sb.path, 'written');
    for (const spec of [`--output=${out}`, '--all', '^main', '-p']) {
      const outcome = await ask(w, {changes: [`${w.lantern}:${spec}`]});
      expect(outcome.kind).toBe('invalid');
      if (outcome.kind !== 'invalid') return;
      expect(outcome.reason).toContain('has no branch, tag or commit');
    }
    expect(existsSync(out)).toBe(false);
  });

  test('[NC-anyway] the command a refused question prints keeps the change', () => {
    const command = askAnywayCommand({
      approve: true,
      changes: ["~/Dev/it's  here:topic"],
      context: [],
      documents: ['/tmp/a  b.md'],
      header: null,
      options: [],
      pr: PR,
      question: 'Merge it?',
      recommend: null,
      sessionId: null,
      to: null,
    });
    expect(command).toContain(`--change '~/Dev/it'\\''s  here:topic'`);
    expect(command).toContain(`--pr '${PR}'`);
    expect(command).toContain(`--document '/tmp/a  b.md'`);
  });
});

describe('the pull request of a change', () => {
  test('[NC-pr] --pr, or the open pull request of the branch, follows its change', async () => {
    const w = world();
    const head = id(w.lantern, 'topic');
    const given = filed(
      await ask(w, {
        changes: [`${w.lantern}:topic`],
        lookUpPullRequest: () => {
          throw new Error('--pr was given, so nothing is looked up');
        },
        pr: PR,
      }),
    );
    expect(given.fields.context[1]).toBe(`Pull request: ${PR}`);
    const asked: string[] = [];
    const found = filed(
      await ask(w, {
        changes: [`${w.lantern}:topic`, `${w.lantern}:topic~1`],
        lookUpPullRequest: ({branch}) => {
          asked.push(branch);
          return {head, kind: 'open', url: PR};
        },
      }),
    );
    // A commit is no branch, so only the first is looked up.
    expect(asked).toEqual(['topic']);
    expect(found.fields.context[1]).toBe(`Pull request: ${PR}`);
    expect(found.changeNotes).toEqual([]);
  });

  test('[NC-lookup] a lookup that failed is said, and never as "there is none"', async () => {
    const w = world();
    const outcome = filed(
      await ask(w, {
        changes: [`${w.lantern}:topic`],
        lookUpPullRequest: () => ({kind: 'notLookedUp', reason: 'no network'}),
      }),
    );
    expect(storedContext(w, outcome.id).join('\n')).not.toContain('Pull');
    const {exitCode, lines} = describeAskOutcome(outcome, PLAIN_STYLE);
    expect(exitCode).toBe(0);
    expect(lines.join('\n')).toContain(
      'Pull request of topic: not looked up, so there may be one (no network)',
    );
  });

  test('[NC-gh] gh: open, none, another branch, an error and no answer are five results', async () => {
    const {lookUpPullRequest} = await import('../src/thread/ask-changes-git');
    const w = world();
    const reply = join(w.sb.path, 'reply');
    const log = standIn(w, 'gh', `. '${reply}'`);
    const look = (script: string) => {
      writeFileSync(reply, script);
      return lookUpPullRequest({branch: 'topic', env: w.env, repo: w.lantern});
    };
    const json = (more: object) =>
      `echo '${JSON.stringify({headRefName: 'topic', headRefOid: 'abc', state: 'OPEN', url: PR, ...more})}'`;
    expect(look(json({}))).toEqual({head: 'abc', kind: 'open', url: PR});
    expect(look(json({state: 'MERGED'}))).toEqual({kind: 'none'});
    expect(look(json({headRefName: '11'})).kind).toBe('notLookedUp');
    expect(look(json({url: 'https://evil.example/pull/1'})).kind).toBe(
      'notLookedUp',
    );
    expect(
      look(`echo 'no pull requests found for branch "topic"' >&2; exit 1`),
    ).toEqual({kind: 'none'});
    expect(look('echo "not logged in" >&2; exit 4')).toEqual({
      kind: 'notLookedUp',
      reason: 'not logged in',
    });
    const start = Date.now();
    expect(look('exec sleep 60')).toEqual({
      kind: 'notLookedUp',
      reason: 'gh did not answer within 5 seconds',
    });
    expect(Date.now() - start).toBeLessThan(15_000);
    // The only gh command there is: it reads.
    for (const call of readFileSync(log, 'utf-8').trim().split('\n')) {
      expect(call).toStartWith('pr view --json ');
    }
  });
});

describe('thread ask --document', () => {
  test('[NC-document] it is copied to the question’s own folder, 0700 and 0600, and opens after the original is gone', async () => {
    const w = world();
    const first = join(w.sb.path, 'a', 'plan.md');
    const second = join(w.sb.path, 'b', 'plan.md');
    write(w.sb.path, 'a/plan.md', '# First\n\n- brass\n');
    write(w.sb.path, 'b/plan.md', '# Second\n');
    const outcome = filed(await ask(w, {documents: [first, second]}));
    const folder = join(w.data, 'justin-threads', 'documents', outcome.id);
    expect(storedContext(w, outcome.id).slice(0, 2)).toEqual([
      `Document: ${folder}/plan.md`,
      `Document: ${folder}/plan-2.md`,
    ]);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(statSync(dirname(folder)).mode & 0o777).toBe(0o700);
    expect(statSync(join(folder, 'plan.md')).mode & 0o777).toBe(0o600);
    // The copy made before the question had an id is gone.
    expect(readdirSync(dirname(folder))).toEqual([basename(folder)]);
    rmSync(first);
    const shown = show(w, outcome.id);
    expect(shown.exit).toBe(0);
    expect(shown.text).toContain(`${folder}/plan.md`);
    expect(shown.text).toContain('# First\n\n- brass');
    expect(shown.text).toContain('# Second');
    rmSync(join(folder, 'plan.md'));
    const gone = show(w, outcome.id);
    expect(gone.exit).toBe(1);
    expect(gone.text).toContain('This document cannot be shown:');
  });

  test('[NC-overwrite] a file that is already there is never replaced', async () => {
    const w = world();
    write(w.sb.path, 'plan.md', 'new\n');
    const one = filed(await ask(w, {}));
    // br numbers the session's children in order.
    const next = one.id.replace(/\d+$/u, (n) => String(Number(n) + 1));
    const taken = join(w.data, 'justin-threads', 'documents', next);
    write(taken, 'plan.md', 'old\n');
    const outcome = filed(
      await ask(w, {documents: [join(w.sb.path, 'plan.md')]}),
    );
    expect(outcome.id).toBe(next);
    expect(readFileSync(join(taken, 'plan.md'), 'utf-8')).toBe('old\n');
    // The question names a file that exists and holds the document.
    const [line = ''] = storedContext(w, outcome.id);
    expect(readFileSync(line.slice('Document: '.length), 'utf-8')).toBe(
      'new\n',
    );
    expect(outcome.changeNotes?.join('\n')).toContain('The document stays in');
  });
});

describe('thread changes (the real command)', () => {
  test('[NC-bytes] piped, the diff is byte for byte git diff <base> <head>, after how much work it is', async () => {
    const w = world();
    git(w.lantern, ['checkout', '-q', 'topic']);
    // Not UTF-8, and no newline at its end.
    writeFileSync(
      join(w.lantern, 'latin.txt'),
      Buffer.from([0xe9, 0x0a, 0xff]),
    );
    writeFileSync(join(w.lantern, 'paint.bin'), Buffer.from([0, 1, 2]));
    git(w.lantern, ['add', '-A']);
    git(w.lantern, ['commit', '-qm', 'Paint \u001b[31mit']);
    const outcome = filed(await ask(w, {changes: [`${w.lantern}:topic`]}));
    const base = id(w.lantern, 'main~1');
    const head = id(w.lantern, 'topic');
    const shown = show(w, outcome.shortId ?? '');
    expect(shown.err).toBe('');
    expect(shown.exit).toBe(0);
    const diff = rawDiff(w.lantern, base, head);
    expect(diff.length).toBeGreaterThan(100);
    expect(shown.out.subarray(-diff.length).equals(diff)).toBe(true);
    const header = shown.out.subarray(0, -diff.length).toString('utf-8');
    expect(header).not.toContain('diff --git');
    expect(header).not.toContain('\u001b');
    for (const words of [
      'Hang the lanterns?',
      'Commits:       3',
      'Files:         4 (1 not text, so without a line count)',
      'Lines:         5 added, 1 removed',
      `Start commit:  ${base.slice(0, 12)}`,
      `End commit:    ${head.slice(0, 12)}`,
      'Paint [31mit',
      'Hang the brass lantern',
      'Add the paper lantern',
    ]) {
      expect(header).toContain(words);
    }
    // By its bead id it is the same.
    expect(show(w, outcome.id).out.equals(shown.out)).toBe(true);
  });

  test('[NC-moved] a branch that moved is said first, with how many commits, and the old diff stays', async () => {
    const w = world();
    const outcome = filed(await ask(w, {changes: [`${w.lantern}:topic`]}));
    const before = show(w, outcome.id);
    const diff = rawDiff(w.lantern, id(w.lantern, 'main~1'), 'topic');
    git(w.lantern, ['checkout', '-q', 'topic']);
    commit(w.lantern, 'Add a third', {'third.md': 'c\n'});
    const shown = show(w, outcome.id);
    expect(shown.exit).toBe(0);
    expect(before.text).not.toContain('has moved');
    const said = `topic has moved since you were asked: 1 commit on it now that this does not show. Below is the change you were asked about. For the newest: git -C ${realRepo(w)} diff main...topic`;
    expect(shown.text).toContain(said);
    expect(shown.text.indexOf(said)).toBeLessThan(
      shown.text.indexOf('Commits:'),
    );
    expect(shown.out.subarray(-diff.length).equals(diff)).toBe(true);
    // Rewritten: the commits he was asked about are no longer on the branch.
    git(w.lantern, ['reset', '-q', '--hard', 'main']);
    commit(w.lantern, 'All in one', {'all.md': 'x\n'});
    expect(show(w, outcome.id).text).toContain(
      '2 commits on it now that this does not show, and 2 commits shown here no longer on it',
    );
  });

  test('[NC-deleted] a deleted branch still shows its diff while the commits exist; then it says the commit is gone', async () => {
    const w = world();
    const outcome = filed(await ask(w, {changes: [`${w.lantern}:topic`]}));
    const diff = rawDiff(w.lantern, id(w.lantern, 'main~1'), 'topic');
    const head = id(w.lantern, 'topic').slice(0, 12);
    git(w.lantern, ['branch', '-D', 'topic']);
    const shown = show(w, outcome.id);
    expect(shown.exit).toBe(0);
    expect(shown.text).toContain('The branch topic is no longer there.');
    expect(shown.out.subarray(-diff.length).equals(diff)).toBe(true);

    git(w.lantern, ['reflog', 'expire', '--expire=now', '--all']);
    git(w.lantern, ['gc', '-q', '--prune=now']);
    const gone = show(w, outcome.id);
    expect(gone.exit).toBe(1);
    expect(gone.text).toContain(
      `This change cannot be shown: the commit ${head} is no longer in ${realRepo(w)}`,
    );
    expect(gone.text).not.toContain('diff --git');
    expect(gone.text).not.toContain('The diff');

    const repo = realRepo(w);
    rmSync(w.lantern, {force: true, recursive: true});
    const noRepo = show(w, outcome.id);
    expect(noRepo.exit).toBe(1);
    expect(noRepo.text).toContain(`the repo ${repo} is no longer there`);
    expect(noRepo.text).not.toContain('The diff');
  });

  test('[NC-readonly] filing and showing write nothing in the other repo and run only the listed git subcommands', () => {
    const w = world();
    // A stale index entry: a git that may take locks would refresh it.
    writeFileSync(join(w.lantern, 'porch.md'), 'one\ntwo\nthree\n');
    const before = snapshot(w.lantern);
    const real = Bun.which('git') ?? '';
    const log = standIn(
      w,
      'git',
      `case "$PWD" in */lantern) printf 'LANTERN %s locks=%s fetch=%s\\n' "$*" "$GIT_OPTIONAL_LOCKS" "$GIT_NO_LAZY_FETCH" >> '${join(w.sb.path, 'git.log')}';; esac\nexec '${real}' "$@"`,
    );
    const run = spawnSync(
      process.execPath,
      [
        CLI,
        'thread',
        'ask',
        'Hang them?',
        '--approve',
        '--priority=2',
        '--default=I wait.',
        `--change=${w.lantern}:topic`,
        `--change=${w.lantern}:main..topic`,
      ],
      {cwd: w.home, env: w.env as NodeJS.ProcessEnv},
    );
    expect(run.status).toBe(0);
    const [question] = questionsOf(w);
    expect(snapshot(w.lantern)).toBe(before);
    expect(show(w, question ?? '').exit).toBe(0);
    expect(show(w, question ?? '', '--json').exit).toBe(0);
    expect(snapshot(w.lantern)).toBe(before);
    const calls = readFileSync(log, 'utf-8')
      .split('\n')
      .filter((line) => line.startsWith('LANTERN '));
    expect(calls.length).toBeGreaterThan(10);
    const ran = new Set(
      calls.map((line) =>
        line
          .replace(/^LANTERN /u, '')
          .replace(/^(-c \S+ )*/u, '')
          .replace(/ .*$/u, ''),
      ),
    );
    expect([...ran].sort()).toEqual([...READ_ONLY_GIT_SUBCOMMANDS]);
    for (const call of calls) expect(call).toEndWith('locks=0 fetch=1');
  });

  test('[NC-drivers] a program the repo’s config names never runs', async () => {
    const w = world();
    const ran = join(w.sb.path, 'ran');
    const program = join(w.sb.path, 'program');
    writeFileSync(
      program,
      `#!/bin/sh\necho "$0 $*" >> '${ran}'\ncat "$1" 2>/dev/null\nexit 0\n`,
    );
    chmodSync(program, 0o755);
    write(w.lantern, '.git/info/attributes', '*.md diff=mine\n');
    for (const [key, value] of [
      ['diff.external', program],
      ['diff.mine.textconv', program],
      ['core.fsmonitor', program],
      ['core.pager', program],
      ['log.showSignature', 'true'],
      ['gpg.program', program],
    ] as const) {
      git(w.lantern, ['config', key, value]);
    }
    const outcome = filed(await ask(w, {changes: [`${w.lantern}:topic`]}));
    const shown = show(w, outcome.id);
    expect(shown.exit).toBe(0);
    expect(shown.text).toContain('+2\n');
    expect(existsSync(ran)).toBe(false);
    // Control: plain git diff there does run it.
    git(w.lantern, ['diff', 'main~1', 'topic']);
    expect(existsSync(ran)).toBe(true);
  });

  test('[NC-none] no change is exit 3 with one line; a line it cannot read, an unknown id and a list place are not that', async () => {
    const w = world();
    const plain = filed(await ask(w, {}));
    const none = show(w, plain.id);
    expect(none.exit).toBe(3);
    expect(none.text).toBe('');
    expect(none.err).toBe(
      `thread changes: ${plain.shortId} names no change and no document.\n`,
    );
    const edited = plain.description.replace(
      'It is dark on the porch.',
      'Change: the wording of rule 3',
    );
    const update = runBr(w.home, [
      'update',
      plain.id,
      `--description=${edited}`,
    ]);
    expect(update.ok).toBe(true);
    const malformed = show(w, plain.id);
    expect(malformed.exit).toBe(1);
    expect(malformed.err).toContain('cannot be read as one');
    expect(show(w, 'Q999999').exit).toBe(2);
    expect(show(w, 'Q7').err).toContain('could be a position in a list');
    expect(show(w, w.sessionBead).err).toContain('not a question');
  });

  test('[NC-fresh] a question the export does not hold yet is found in the database', async () => {
    const w = world();
    const outcome = filed(await ask(w, {changes: [`${w.lantern}:topic`]}));
    const path = join(w.home, '.beads', 'issues.jsonl');
    const lines = readFileSync(path, 'utf-8').split('\n');
    const kept = lines.filter((line) => !line.includes(`"${outcome.id}"`));
    expect(kept.length).toBeLessThan(lines.length);
    writeFileSync(path, kept.join('\n'));
    expect(show(w, outcome.shortId ?? '').exit).toBe(0);
    expect(show(w, outcome.id).exit).toBe(0);
  });

  test('[NC-json] --json holds the change, its commits and its diff', async () => {
    const w = world();
    const outcome = filed(
      await ask(w, {changes: [`${w.lantern}:topic`], pr: PR}),
    );
    const read = JSON.parse(show(w, outcome.id, '--json').text) as {
      changes: {now: {commits: object[]; diff: string}; what: string}[];
      pullRequests: string[];
      question: {id: string};
    };
    expect(read.question.id).toBe(outcome.shortId ?? '');
    expect(read.pullRequests).toEqual([PR]);
    expect(read.changes[0]?.what).toBe('topic');
    expect(read.changes[0]?.now.commits).toHaveLength(2);
    expect(read.changes[0]?.now.diff).toBe(
      rawDiff(w.lantern, id(w.lantern, 'main~1'), 'topic').toString('utf-8'),
    );
  });

  test('--help does nothing but print its flags', () => {
    const w = world();
    const help = show(w, '--help');
    expect(help.exit).toBe(0);
    expect(help.text.replaceAll(/\s+/gu, ' ')).toContain(
      'Show the change a question asks Justin about',
    );
  });
});

describe('the lines a report prints under the question', () => {
  function count(text: string, part: string): number {
    return text.split(part).length - 1;
  }

  test('[NC-report] the change, both commits, the pull request and the command, once, and no raw line', async () => {
    const w = world();
    const outcome = filed(
      await ask(w, {changes: [`${w.lantern}:topic`], pr: PR}),
    );
    const base = id(w.lantern, 'main~1').slice(0, 12);
    const head = id(w.lantern, 'topic').slice(0, 12);
    const question = {
      description: outcome.description,
      id: outcome.id,
      priority: 2,
      title: outcome.question,
    };
    const commits = changeCommitsOf([question], {env: w.env, timeZone: 'UTC'});
    const text = renderAsks([question], {
      about: {changeCommits: commits, focusRoot: ROOT},
      ids: new Map([[outcome.id, 'Q801']]),
      itemGap: 2,
      style: PLAIN_STYLE,
    });
    for (const [part, times] of [
      [
        `**Change:** **topic** in ${realRepo(w)}: 2 commits, 2 files, 3 lines added, 1 removed`,
        1,
      ],
      [`**Start commit:** ${base}, `, 1],
      ['"init" (the change begins after it)', 1],
      [`**End commit:** ${head}, `, 1],
      ['"Add the paper lantern"', 1],
      [`**Pull request:** ${PR}`, 1],
      [
        "**To see it:** `bun run --cwd '/Users/x/Dev/home base' justin-sdk thread changes Q801`",
        1,
      ],
      ['- It is dark on the porch.', 1],
      [`${base}..${head}`, 0],
    ] as const) {
      expect({part, times: count(text, part)}).toEqual({part, times});
    }
    // On a terminal the same lines, wrapped under the question.
    const wide = renderAsks([question], {
      about: {changeCommits: commits, focusRoot: ROOT},
      style: {color: true, width: 98},
    });
    expect(count(wide, 'Start commit:')).toBe(1);
    expect(count(wide, `${base}..${head}`)).toBe(0);
    // A caller that read no commits says so, and never invents a date.
    expect(renderAsks([question], {style: PLAIN_STYLE})).toContain(
      `${head} (its date and subject were not read here)`,
    );
  });

  test('[NC-callers] a handoff block and thread status --changes print them too', async () => {
    const w = world();
    filed(await ask(w, {changes: [`${w.lantern}:topic`]}));
    const built = await handoffBlock({
      cwd: w.home,
      env: w.env,
      note: null,
      now: new Date('2026-12-22T10:00:00.000Z'),
      pickupMessages: false,
      readMessages: false,
      sessionBeadId: w.sessionBead,
      sessionId: SESSION,
      timeZone: 'UTC',
    });
    if (!built.ok) throw new Error(built.reason);
    expect(count(built.text, '"Add the paper lantern"')).toBe(1);
    expect(count(built.text, 'justin-sdk thread changes ')).toBe(1);

    const part = join(w.sb.path, 'part-two.md');
    writeFileSync(part, '**Deviations**\n\n- none\n');
    const file = join(w.sb.path, 'report.md');
    const status = spawnSync(
      process.execPath,
      [
        CLI,
        'thread',
        'status',
        '--changes',
        '--message',
        part,
        '--report-file',
        file,
      ],
      {cwd: w.home, encoding: 'utf-8', env: w.env as NodeJS.ProcessEnv},
    );
    for (const report of [status.stdout, readFileSync(file, 'utf-8')]) {
      expect(count(report, '"Add the paper lantern"')).toBe(1);
      expect(count(report, 'thread changes Q')).toBe(1);
      expect(count(report, '- Change: ')).toBe(0);
    }
  });
});
