/**
 * The git and gh reads behind a question's change (D-CHANGES C1, C2, C5, C6,
 * S2, S3 in the design of home-base-5igc3.127; home-base-5igc3.127.1).
 *
 * READ-ONLY, in a repo that may be another project's. Every git process starts
 * in `git()` below, which takes only a `ReadOnlyGitSubcommand`, so a write
 * cannot be spelled here. Looking at a diff must also never run a program that
 * repo's config names, nor reach its remote:
 * - `--no-ext-diff` and `--no-textconv` on every diff;
 * - `core.fsmonitor` and `log.showSignature` (which runs `gpg.program`) off;
 * - `GIT_NO_LAZY_FETCH`: a partial clone would otherwise fetch missing objects;
 * - the variables a git hook sets (GIT_DIR and the like) are dropped, so the
 *   repo asked about is the repo read.
 *
 * A ref comes from a command line: it goes after `--end-of-options`, and every
 * later command gets the full commit id it resolved to.
 *
 * A read that failed is its own answer with its reason, never "none", "same"
 * or an empty diff (critical rule 7).
 */

import type {
  AskChange,
  ChangeCommits,
  ChangeEntry,
  CommitRead,
} from './ask-changes';
import type {AboutSessionRender} from './ask-render';
import type {EnvLike} from './paths';

import {spawnSync} from 'node:child_process';
import {statSync} from 'node:fs';
import {basename, dirname, resolve} from 'node:path';

import {
  askChangesOf,
  CHANGE_ID_LENGTH,
  changeContextLine,
  changeKey,
  isPullRequestUrl,
  readContextLine,
} from './ask-changes';
import {expandTilde} from './ask-documents';
import {oneLine, parseAsk} from './ask-format';
import {resolveFocusRoot} from './focus-command';
import {absoluteWhen} from './part-one';
import {zshWord} from './respawn';

/** S2: every git subcommand run in another repo. */
export const READ_ONLY_GIT_SUBCOMMANDS = [
  'diff',
  'log',
  'merge-base',
  'rev-parse',
] as const;
export type ReadOnlyGitSubcommand = (typeof READ_ONLY_GIT_SUBCOMMANDS)[number];

const GIT_TIMEOUT_MS = 30_000;
/** Past this a diff is a failed read that says so, never a cut one. */
const MAX_OUTPUT_BYTES = 512 * 1024 * 1024;
/** C5: how long the one pull request lookup may take. */
export const PULL_REQUEST_TIMEOUT_MS = 5000;

const DROPPED_VARIABLES = [
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR',
  'GIT_DIR',
  'GIT_EXTERNAL_DIFF',
  'GIT_INDEX_FILE',
  'GIT_NAMESPACE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_PREFIX',
  'GIT_WORK_TREE',
];

function readEnv(env: EnvLike): NodeJS.ProcessEnv {
  const kept = Object.fromEntries(
    Object.entries(env).filter(([name]) => !DROPPED_VARIABLES.includes(name)),
  );
  return {
    ...kept,
    GIT_NO_LAZY_FETCH: '1',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
  } as NodeJS.ProcessEnv;
}

function short(id: string): string {
  return id.slice(0, CHANGE_ID_LENGTH);
}

/** A subject is another person's text: no control character reaches a screen. */
function printable(text: string): string {
  return oneLine(text.replaceAll(/\p{Cc}/gu, ' '));
}

type GitRun =
  | {ok: false; reason: string; status: number | null}
  | {ok: true; stdout: Buffer};

/** The one place a git process starts. */
function git(
  repo: string,
  env: EnvLike,
  subcommand: ReadOnlyGitSubcommand,
  args: readonly string[],
): GitRun {
  const run = spawnSync(
    'git',
    [
      '-c',
      'core.fsmonitor=false',
      '-c',
      'log.showSignature=false',
      subcommand,
      ...args,
    ],
    {
      cwd: repo,
      env: readEnv(env),
      maxBuffer: MAX_OUTPUT_BYTES,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: GIT_TIMEOUT_MS,
    },
  );
  if (run.error == null && run.status === 0) {
    return {ok: true, stdout: run.stdout};
  }
  const said = oneLine(run.stderr?.toString('utf-8') ?? '');
  const why =
    run.error?.message ??
    (said === ''
      ? run.status == null
        ? `stopped by ${run.signal ?? 'a signal'}`
        : `exit ${run.status}`
      : said);
  return {
    ok: false,
    reason: `git ${subcommand} failed in ${repo}: ${why}`,
    status: run.error == null ? run.status : null,
  };
}

type Found = {id: string; kind: 'found'};
type Failed = {kind: 'failed'; reason: string};

/** `words` as one commit id. `none`: git looked, and there is no such commit. */
function commitOf(
  repo: string,
  env: EnvLike,
  words: string,
): Failed | Found | {kind: 'none'} {
  const run = git(repo, env, 'rev-parse', [
    '--verify',
    '--quiet',
    '--end-of-options',
    `${words}^{commit}`,
  ]);
  if (!run.ok) {
    return run.status === 1
      ? {kind: 'none'}
      : {kind: 'failed', reason: run.reason};
  }
  const id = run.stdout.toString('utf-8').trim();
  // `^main` resolves to `^<id>`: a commit id and nothing else is a commit.
  return /^[0-9a-f]{40,64}$/u.test(id) ? {id, kind: 'found'} : {kind: 'none'};
}

type BranchRead =
  | Failed
  | {
      id: string;
      kind: 'found';
      /** `topic`, without its remote. */ name: string;
    }
  | {kind: 'none'};

/** `words` as a branch, local first, then `origin/topic`. HEAD is no branch. */
function branchOf(repo: string, env: EnvLike, words: string): BranchRead {
  // `topic~1` after refs/heads/ is a commit of that branch, not a branch.
  if (/[~^:?*[\\]|@\{/u.test(words)) return {kind: 'none'};
  const local = words.replace(/^refs\/heads\//u, '');
  const remote = words.replace(/^refs\/remotes\//u, '');
  const tries: [ref: string, name: string][] = [];
  if (!words.startsWith('refs/remotes/')) {
    tries.push([`refs/heads/${local}`, local]);
  }
  if (!words.startsWith('refs/heads/') && remote.includes('/')) {
    tries.push([
      `refs/remotes/${remote}`,
      remote.slice(remote.indexOf('/') + 1),
    ]);
  }
  for (const [ref, name] of tries) {
    const at = commitOf(repo, env, ref);
    if (at.kind === 'failed') return at;
    if (at.kind === 'found') return {id: at.id, kind: 'found', name};
  }
  return {kind: 'none'};
}

function mergeBaseOf(
  repo: string,
  env: EnvLike,
  a: string,
  b: string,
): Failed | Found | {kind: 'none'} {
  const run = git(repo, env, 'merge-base', [a, b]);
  if (run.ok) {
    return {id: run.stdout.toString('utf-8').trim(), kind: 'found'};
  }
  return run.status === 1
    ? {kind: 'none'}
    : {kind: 'failed', reason: run.reason};
}

/** C1: the branch a bare branch is compared with: origin/HEAD's name, else main, else master. */
function defaultBranchOf(repo: string, env: EnvLike): BranchRead {
  const run = git(repo, env, 'rev-parse', [
    '--verify',
    '--quiet',
    '--symbolic-full-name',
    'refs/remotes/origin/HEAD',
  ]);
  if (!run.ok && run.status !== 1) return {kind: 'failed', reason: run.reason};
  const named = run.ok
    ? run.stdout
        .toString('utf-8')
        .trim()
        .replace(/^refs\/remotes\/origin\//u, '')
    : '';
  for (const name of [named, 'main', 'master']) {
    if (name === '') continue;
    for (const ref of [`refs/heads/${name}`, `refs/remotes/origin/${name}`]) {
      const at = commitOf(repo, env, ref);
      if (at.kind === 'failed') return at;
      if (at.kind === 'found') return {id: at.id, kind: 'found', name};
    }
  }
  return {kind: 'none'};
}

/** Every commit in `from..to`, newest first. */
interface Commit {
  at: Date;
  id: string;
  subject: string;
}

function commitsIn(
  repo: string,
  env: EnvLike,
  args: readonly string[],
): Failed | {commits: Commit[]; kind: 'read'} {
  const run = git(repo, env, 'log', [
    '--no-color',
    '--no-decorate',
    '--no-show-signature',
    '--format=%H%x00%aI%x00%s',
    ...args,
    '--',
  ]);
  if (!run.ok) return {kind: 'failed', reason: run.reason};
  const commits: Commit[] = [];
  for (const line of run.stdout.toString('utf-8').split('\n')) {
    if (line === '') continue;
    const [id, date, ...rest] = line.split('\0');
    const at = new Date(date ?? '');
    if (id == null || Number.isNaN(at.getTime())) {
      return {
        kind: 'failed',
        reason: `git log printed a line that is not a commit in ${repo}`,
      };
    }
    commits.push({at, id, subject: printable(rest.join(' '))});
  }
  return {commits, kind: 'read'};
}

interface Size {
  added: number;
  /** Files git counts no lines for. */
  binary: number;
  deleted: number;
  files: number;
}

const DIFF_FLAGS = [
  '--no-ext-diff',
  '--no-textconv',
  '--submodule=short',
] as const;

function sizeOf(
  repo: string,
  env: EnvLike,
  base: string,
  head: string,
): Failed | {kind: 'read'; size: Size} {
  const run = git(repo, env, 'diff', [
    ...DIFF_FLAGS,
    '--no-color',
    '--numstat',
    base,
    head,
    '--',
  ]);
  if (!run.ok) return {kind: 'failed', reason: run.reason};
  const size: Size = {added: 0, binary: 0, deleted: 0, files: 0};
  for (const line of run.stdout.toString('utf-8').split('\n')) {
    if (line === '') continue;
    const match = /^(\d+|-)\t(\d+|-)\t/u.exec(line);
    if (match == null) {
      return {
        kind: 'failed',
        reason: `git diff --numstat printed a line that has no counts in ${repo}`,
      };
    }
    size.files += 1;
    if (match[1] === '-') size.binary += 1;
    else {
      size.added += Number(match[1]);
      size.deleted += Number(match[2]);
    }
  }
  return {kind: 'read', size};
}

// ---------------------------------------------------------------------------
// C1, C2: what `--change` names, when the question is filed
// ---------------------------------------------------------------------------

export type ChangeResolution =
  | {
      /** The branch it is, for the pull request lookup; null for a commit or `A..B`. */
      branch: null | string;
      change: AskChange;
      kind: 'resolved';
    }
  | {kind: 'refused'; reason: string};

/** The checkout to store: the primary one, since a worktree is removed later. */
function repoRootOf(
  path: string,
  env: EnvLike,
): {kind: 'refused'; reason: string} | {kind: 'root'; root: string} {
  try {
    if (!statSync(path).isDirectory()) {
      return {kind: 'refused', reason: `${path} is not a folder`};
    }
  } catch (error) {
    return {
      kind: 'refused',
      reason: `the repo ${path} could not be read: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const common = git(path, env, 'rev-parse', [
    '--path-format=absolute',
    '--git-common-dir',
  ]);
  if (!common.ok) return {kind: 'refused', reason: common.reason};
  const dir = common.stdout.toString('utf-8').replace(/\n$/u, '');
  if (basename(dir) === '.git') return {kind: 'root', root: dirname(dir)};
  // A submodule or a separate git dir; a bare repo has no work tree.
  const top = git(path, env, 'rev-parse', ['--show-toplevel']);
  const root = top.ok ? top.stdout.toString('utf-8').replace(/\n$/u, '') : '';
  return {kind: 'root', root: root === '' ? dir : root};
}

/** C1 and C2: one `--change` value, as two commits and how much is between. */
export function resolveChange(
  spec: string,
  options: {cwd: string; env: EnvLike},
): ChangeResolution {
  const {env} = options;
  const refused = (reason: string): ChangeResolution => ({
    kind: 'refused',
    reason: `--change ${JSON.stringify(spec)} is refused: ${reason}`,
  });
  const at = spec.lastIndexOf(':');
  const path = at === -1 ? '.' : spec.slice(0, at);
  const what = at === -1 ? spec : spec.slice(at + 1);
  if (path === '' || what === '') {
    return refused(
      'give <repo path>:<branch, commit, A..B or A...B>, or that last part alone for the repo of the current directory',
    );
  }
  if (/\s/u.test(what)) {
    return refused(`"${what}" holds a space; give the commit id instead`);
  }
  const rootRead = repoRootOf(resolve(options.cwd, expandTilde(path)), env);
  if (rootRead.kind === 'refused') return refused(rootRead.reason);
  const {root} = rootRead;
  if (oneLine(root) !== root) {
    return refused(
      `the path ${JSON.stringify(root)} holds a run of spaces or a line break, which a context line cannot keep`,
    );
  }
  const missing = (words: string): ChangeResolution =>
    refused(
      `${root} has no branch, tag or commit "${words}". Check the name, or fetch it first`,
    );

  const range = /^(.*?)(\.{2,3})(.*)$/u.exec(what);
  let base: string;
  let head: string;
  let branch: null | string = null;
  if (range != null) {
    const [, left = '', dots, right = ''] = range;
    if (left === '' || right === '') {
      return refused('name both ends of the range');
    }
    const ends: string[] = [];
    for (const words of [left, right]) {
      const named = branchOf(root, env, words);
      const end = named.kind === 'none' ? commitOf(root, env, words) : named;
      if (end.kind === 'failed') return refused(end.reason);
      if (end.kind === 'none') return missing(words);
      ends.push(end.id);
      if (words === right && dots === '...' && named.kind === 'found') {
        branch = named.name;
      }
    }
    const [leftId = '', rightId = ''] = ends;
    base = leftId;
    head = rightId;
    if (dots === '...') {
      const split = mergeBaseOf(root, env, leftId, rightId);
      if (split.kind === 'failed') return refused(split.reason);
      if (split.kind === 'none') {
        return refused(
          `${left} and ${right} share no commit, so there is no merge base. Write ${left}..${right} to compare the two as they are`,
        );
      }
      base = split.id;
    }
  } else {
    const named = branchOf(root, env, what);
    if (named.kind === 'failed') return refused(named.reason);
    if (named.kind === 'found') {
      const main = defaultBranchOf(root, env);
      if (main.kind === 'failed') return refused(main.reason);
      if (main.kind === 'none') {
        return refused(
          `${root} has no origin/HEAD, main or master to compare ${what} with. Write <base>...${what}`,
        );
      }
      if (main.name === named.name) {
        return refused(
          `${what} is the default branch of ${root}, so there is nothing to compare it with. Give the commit, or <base>..${what}`,
        );
      }
      const split = mergeBaseOf(root, env, main.id, named.id);
      if (split.kind === 'failed') return refused(split.reason);
      if (split.kind === 'none') {
        return refused(
          `${what} shares no commit with ${main.name}, so there is no merge base. Write <base>..${what}`,
        );
      }
      if (split.id === named.id) {
        return refused(
          `${what} is already merged into ${main.name}, so no difference is left. Give the commits themselves: <commit before the change>..${what}`,
        );
      }
      base = split.id;
      head = named.id;
      branch = named.name;
    } else {
      const commit = commitOf(root, env, what);
      if (commit.kind === 'failed') return refused(commit.reason);
      if (commit.kind === 'none') return missing(what);
      const parent = commitOf(root, env, `${commit.id}^`);
      if (parent.kind === 'failed') return refused(parent.reason);
      if (parent.kind === 'none') {
        return refused(
          `${what} is a first commit, with no parent to compare it with. Give a range that ends after it`,
        );
      }
      base = parent.id;
      head = commit.id;
    }
  }

  const sized = sizeOf(root, env, base, head);
  if (sized.kind === 'failed') return refused(sized.reason);
  if (sized.size.files === 0) {
    return refused(
      `${short(base)} and ${short(head)} have no differences, so there is nothing to show. Name the commits that hold the change`,
    );
  }
  const listed = commitsIn(root, env, [head, `^${base}`]);
  if (listed.kind === 'failed') return refused(listed.reason);
  if (listed.commits.length === 0) {
    return refused(
      `it holds no commits, because ${short(head)} is older than ${short(base)}: the two ends are the wrong way round`,
    );
  }
  const change: AskChange = {
    added: sized.size.added,
    base: short(base),
    commits: listed.commits.length,
    deleted: sized.size.deleted,
    files: sized.size.files,
    head: short(head),
    repo: root,
    what,
  };
  // The line must read back, or the question would carry a change nobody can open.
  if (readContextLine(changeContextLine(change)).kind !== 'change') {
    return refused(`${root} and ${what} cannot be stored as one line`);
  }
  return {branch, change, kind: 'resolved'};
}

// ---------------------------------------------------------------------------
// C5: the open pull request of a branch
// ---------------------------------------------------------------------------

export type PullRequestLookup =
  | {head: string; kind: 'open'; url: string}
  | {kind: 'none'}
  | {kind: 'notLookedUp'; reason: string};

export type PullRequestReader = (input: {
  branch: string;
  env: EnvLike;
  repo: string;
}) => PullRequestLookup;

/**
 * One `gh pr view`, 5 seconds, read-only. `none` only when gh itself said that
 * the branch has no pull request, or named one that is not open.
 */
export const lookUpPullRequest: PullRequestReader = ({branch, env, repo}) => {
  const failed = (reason: string): PullRequestLookup => ({
    kind: 'notLookedUp',
    reason: oneLine(reason),
  });
  const run = spawnSync(
    'gh',
    ['pr', 'view', '--json', 'url,state,headRefName,headRefOid', '--', branch],
    {
      cwd: repo,
      encoding: 'utf-8',
      env: {
        ...readEnv(env),
        GH_NO_UPDATE_NOTIFIER: '1',
        GH_PROMPT_DISABLED: '1',
      },
      killSignal: 'SIGKILL',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: PULL_REQUEST_TIMEOUT_MS,
    },
  );
  if (run.error != null) {
    return failed(
      'code' in run.error && run.error.code === 'ETIMEDOUT'
        ? `gh did not answer within ${PULL_REQUEST_TIMEOUT_MS / 1000} seconds`
        : `gh could not run: ${run.error.message}`,
    );
  }
  if (run.status !== 0) {
    const said = run.stderr.trim();
    if (said.startsWith('no pull requests found for branch'))
      return {kind: 'none'};
    return failed(
      said === ''
        ? `gh ended with ${run.status == null ? (run.signal ?? 'a signal') : `exit ${run.status}`}`
        : said,
    );
  }
  let read: unknown;
  try {
    read = JSON.parse(run.stdout);
  } catch {
    return failed('gh printed something that is not JSON');
  }
  const {headRefName, headRefOid, state, url} = (read ?? {}) as Record<
    string,
    unknown
  >;
  // A branch called 11 is read by gh as pull request 11.
  if (headRefName !== branch) {
    return failed(`gh named a pull request of another branch for ${branch}`);
  }
  if (typeof state !== 'string' || typeof headRefOid !== 'string') {
    return failed('gh printed a pull request without its state or its head');
  }
  if (state !== 'OPEN') return {kind: 'none'};
  if (typeof url !== 'string' || !isPullRequestUrl(url)) {
    return failed('gh printed an address that is not a GitHub pull request');
  }
  return {head: headRefOid, kind: 'open', url};
};

// ---------------------------------------------------------------------------
// C6, S3: reading a stored change back
// ---------------------------------------------------------------------------

/** A stored 12-character id as the commit it names, or why it cannot be read. */
function storedCommit(
  repo: string,
  env: EnvLike,
  id: string,
): {id: string; kind: 'found'} | {kind: 'failed'; reason: string} {
  const at = commitOf(repo, env, id);
  if (at.kind === 'failed') return at;
  // A branch may be named like a commit id, and git prefers the branch.
  if (at.kind === 'none' || !at.id.startsWith(id)) {
    return {
      kind: 'failed',
      reason: `the commit ${id} is no longer in ${repo} (git removes a commit some time after no branch holds it)`,
    };
  }
  return at;
}

function repoReadable(repo: string): null | string {
  try {
    return statSync(repo).isDirectory()
      ? null
      : `the repo ${repo} is not a folder any more`;
  } catch (error) {
    const gone =
      error instanceof Error && 'code' in error && error.code === 'ENOENT';
    return gone
      ? `the repo ${repo} is no longer there`
      : `the repo ${repo} could not be read: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** C6: the start and end commit of each change in `entries`, for a report. */
export function readChangeCommits(
  entries: readonly ChangeEntry[],
  options: {env: EnvLike; timeZone?: string},
): ChangeCommits {
  const read = new Map<string, {end: CommitRead; start: CommitRead}>();
  for (const entry of entries) {
    if (entry.kind !== 'change') continue;
    const {change} = entry;
    const key = changeKey(change);
    if (read.has(key)) continue;
    const gone = repoReadable(change.repo);
    const one = (id: string): CommitRead => {
      if (gone != null) return {kind: 'failed', reason: gone};
      const stored = storedCommit(change.repo, options.env, id);
      if (stored.kind === 'failed') return stored;
      const shown = commitsIn(change.repo, options.env, [
        '--no-walk',
        stored.id,
      ]);
      if (shown.kind === 'failed') return shown;
      const [commit] = shown.commits;
      return commit == null
        ? {kind: 'failed', reason: `git log printed nothing for ${id}`}
        : {
            kind: 'read',
            words: {
              at: absoluteWhen(commit.at, options.timeZone),
              subject: commit.subject,
            },
          };
    };
    read.set(key, {end: one(change.head), start: one(change.base)});
  }
  return read;
}

/**
 * S5: the start and end commits of every change these questions carry, for a
 * report. No git runs when none carries one.
 */
export function changeCommitsOf(
  questions: readonly {description: null | string}[],
  options: {env: EnvLike; timeZone?: string},
): ChangeCommits {
  const entries = questions.flatMap(({description}) => {
    const parsed = parseAsk(description);
    return parsed.ok ? askChangesOf(parsed.ask.context).entries : [];
  });
  return readChangeCommits(entries, options);
}

/**
 * S5: what the question renderer needs for the changes of `questions`: the
 * root of the printed command and the commits. Empty when none carries a
 * change or a document, so nothing runs for the others.
 */
export function changeRenderOf(
  questions: readonly {description: null | string}[],
  options: {cwd: string; env: EnvLike; timeZone?: string},
): Pick<AboutSessionRender, 'changeCommits' | 'focusRoot'> {
  const carries = questions.some(({description}) => {
    const parsed = parseAsk(description);
    return parsed.ok && askChangesOf(parsed.ask.context).entries.length > 0;
  });
  return carries
    ? {
        changeCommits: changeCommitsOf(questions, options),
        focusRoot: resolveFocusRoot(options.cwd),
      }
    : {};
}

/** S3: where the branch is now, against the commits the question names. */
export type BranchNow =
  | {
      /** Commits on the branch that the question does not hold. */
      added: number;
      /** The command that shows the branch as it is now. */
      command: string;
      /** Commits the question holds that are no longer on the branch. */
      gone: number;
      kind: 'moved';
      name: string;
    }
  | {kind: 'deleted'; name: string}
  | {kind: 'notABranch'}
  | {kind: 'notKnown'; name: string; reason: string}
  | {kind: 'same'};

export interface ChangeNow {
  binary: number;
  branch: BranchNow;
  commits: {at: string; id: string; subject: string}[];
  /** `git diff <base> <head>`, byte for byte. */
  diff: Buffer;
  end: {at: string; id: string; subject: string};
  size: Size;
  start: {at: string; id: string; subject: string};
}

function branchNowOf(
  change: AskChange,
  env: EnvLike,
  base: string,
  head: string,
): BranchNow {
  const {repo, what} = change;
  const range = /^(.*?)\.{2,3}(.*)$/u.exec(what);
  const words = range?.[2] ?? what;
  const notKnown = (reason: string): BranchNow => ({
    kind: 'notKnown',
    name: words,
    reason,
  });
  const named = branchOf(repo, env, words);
  if (named.kind === 'failed') return notKnown(named.reason);
  if (named.kind === 'none') {
    // A commit id or an expression such as HEAD~2 never was a branch.
    if (/^([0-9a-f]{4,64}|HEAD|@)$|[~^@{}]/u.test(words)) {
      return {kind: 'notABranch'};
    }
    const other = commitOf(repo, env, words);
    if (other.kind === 'failed') return notKnown(other.reason);
    return other.kind === 'found'
      ? {kind: 'notABranch'}
      : {kind: 'deleted', name: words};
  }
  if (named.id === head) return {kind: 'same'};
  const added = commitsIn(repo, env, [named.id, `^${head}`]);
  if (added.kind === 'failed') return notKnown(added.reason);
  const gone = commitsIn(repo, env, [head, `^${named.id}`, `^${base}`]);
  if (gone.kind === 'failed') return notKnown(gone.reason);
  // Against the default branch, as the question's own diff was; from the same
  // start when that would be empty because the branch was merged since.
  let from = range == null ? null : what;
  if (range == null) {
    const main = defaultBranchOf(repo, env);
    const split =
      main.kind === 'found' ? mergeBaseOf(repo, env, main.id, named.id) : main;
    from =
      main.kind === 'found' && split.kind === 'found' && split.id !== named.id
        ? `${main.name}...${words}`
        : `${change.base}...${words}`;
  }
  return {
    added: added.commits.length,
    command: `git -C ${zshWord(repo)} diff ${zshWord(from ?? what)}`,
    gone: gone.commits.length,
    kind: 'moved',
    name: words,
  };
}

/** S3: the stored change, read now from its two commits. */
export function readChangeNow(
  change: AskChange,
  options: {color: boolean; env: EnvLike; timeZone?: string},
): {kind: 'failed'; reason: string} | {kind: 'read'; now: ChangeNow} {
  const {env, timeZone} = options;
  const {repo} = change;
  const unreadable = repoReadable(repo);
  if (unreadable != null) return {kind: 'failed', reason: unreadable};
  const base = storedCommit(repo, env, change.base);
  if (base.kind === 'failed') return base;
  const head = storedCommit(repo, env, change.head);
  if (head.kind === 'failed') return head;
  const sized = sizeOf(repo, env, base.id, head.id);
  if (sized.kind === 'failed') return sized;
  const listed = commitsIn(repo, env, [head.id, `^${base.id}`]);
  if (listed.kind === 'failed') return listed;
  const ends = commitsIn(repo, env, ['--no-walk', base.id, head.id]);
  if (ends.kind === 'failed') return ends;
  const start = ends.commits.find((commit) => commit.id === base.id);
  const end = ends.commits.find((commit) => commit.id === head.id);
  if (start == null || end == null) {
    return {
      kind: 'failed',
      reason: `git log did not print both ends of the change in ${repo}`,
    };
  }
  const diff = git(repo, env, 'diff', [
    ...DIFF_FLAGS,
    options.color ? '--color=always' : '--no-color',
    base.id,
    head.id,
    '--',
  ]);
  if (!diff.ok) return {kind: 'failed', reason: diff.reason};
  if (diff.stdout.length === 0) {
    return {
      kind: 'failed',
      reason: `git diff printed nothing for ${change.base}..${change.head} in ${repo}, although the question says ${change.files} changed`,
    };
  }
  const worded = (commit: Commit) => ({
    at: absoluteWhen(commit.at, timeZone),
    id: commit.id,
    subject: commit.subject,
  });
  return {
    kind: 'read',
    now: {
      binary: sized.size.binary,
      branch: branchNowOf(change, env, base.id, head.id),
      commits: listed.commits.map(worded),
      diff: diff.stdout,
      end: worded(end),
      size: sized.size,
      start: worded(start),
    },
  };
}
