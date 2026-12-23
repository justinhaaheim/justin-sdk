/**
 * Is every commit of one branch on main or on the remote?
 * (`repo-status branch <name> --safe`, and check C2 of worktree-retire;
 * home-base-qxz04.31, Justin 2026-12-22: "we should use the repo-status tool,
 * since it already has the ability to do these exact kinds of checks".)
 *
 * YES has three proofs, tried in this order:
 *   in main          HEAD is contained in local main or origin/main;
 *   content in main  every commit outside main is on main by its patch-id or by
 *                    its files (content.ts), merge commits included;
 *   on the remote    the branch's remote, asked now, has HEAD or a commit
 *                    known here to contain it.
 *
 * TWO BLIND SPOTS of the ledger are closed here:
 *   1. `git cherry` never lists a merge commit, so `allContentOnBaseline` says
 *      nothing of one. A merge can hold work of its own: a conflict resolved by
 *      hand, a file added in the merge. Each merge outside main must show that
 *      every path it changed against ALL its parents is on main as it left it.
 *   2. A remote-tracking ref is a memory of the last fetch. "On the remote"
 *      asks `git ls-remote`. A remote that is this very repo proves nothing.
 *
 * NO and UNKNOWN are different answers (critical rule 7): UNKNOWN means a
 * reading failed, or the remote did not answer, and nothing else proved it.
 */

import {execFileSync} from 'child_process';
import {existsSync, realpathSync} from 'fs';
import {resolve} from 'path';

import {gitEnv, gitTimeLimitMs} from '../git-env';
import {proveContentOnBaseline, withPathLookupMemo} from './content';

type Read = {error: string; ok: false} | {ok: true; value: string};

export interface Baseline {
  /** `main` or `origin/main`. */
  ref: string;
  sha: string;
}

export interface BranchSafety {
  answer: 'no' | 'unknown' | 'yes';
  /** Null for a detached HEAD. */
  branch: string | null;
  /** One sentence: the proof, or everything that is missing. */
  detail: string;
  head: string | null;
  /** Which proof said yes; null otherwise. */
  how: 'content in main' | 'in main' | 'on the remote' | null;
  /** Commits neither proven on main nor found on the remote. */
  unproven: {sha: string; subject: string}[];
}

const FULL_SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u;
const REMOTE_TIMEOUT_MS = 30_000;

/**
 * Never a password prompt, and a dead host answers within seconds. A repo's own
 * core.sshCommand names the key of its account, and the variable hides it, so it
 * is kept in front (home-base-qxz04.31.8 K10).
 */
function noPromptEnv(sshCommand: string): Record<string, string> {
  const ssh = sshCommand.trim() === '' ? 'ssh' : sshCommand.trim();
  return {
    GIT_SSH_COMMAND: `${ssh} -o BatchMode=yes -o ConnectTimeout=10`,
    GIT_TERMINAL_PROMPT: '0',
  };
}

function git(
  cwd: string,
  args: readonly string[],
  remote = false,
  input = '',
): Read {
  const own: Read = remote
    ? git(cwd, ['config', '--default', '', '--get', 'core.sshCommand'])
    : {ok: true, value: ''};
  if (!own.ok) return own;
  try {
    const value = execFileSync('git', ['--no-optional-locks', ...args], {
      cwd,
      encoding: 'utf-8',
      env: gitEnv(remote ? noPromptEnv(own.value) : {}),
      input,
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: remote
        ? Math.min(REMOTE_TIMEOUT_MS, gitTimeLimitMs())
        : gitTimeLimitMs(),
    });
    return {ok: true, value};
  } catch (error) {
    const {stderr: said} = error as {stderr?: unknown};
    const stderr = typeof said === 'string' ? said.trim() : '';
    const message = stderr === '' ? String(error) : stderr;
    return {
      error: `git ${args[0] ?? ''}: ${message.split('\n')[0] ?? ''}`,
      ok: false,
    };
  }
}

function commits(count: number): string {
  return `${count} ${count === 1 ? 'commit' : 'commits'}`;
}

function linesOf(text: string): string[] {
  return text.split('\n').filter((line) => line.trim() !== '');
}

/** Local main and origin/main, whichever exist. `defaultBranch` may be `origin/main`. */
export function readBaselines(
  cwd: string,
  defaultBranch: string,
): Baseline[] | {error: string} {
  const short = defaultBranch.replace(/^origin\//u, '');
  const out = git(cwd, [
    'for-each-ref',
    '--format=%(objectname) %(refname:short)',
    `refs/heads/${short}`,
    `refs/remotes/origin/${short}`,
  ]);
  if (!out.ok) return {error: out.error};
  return linesOf(out.value).map((line) => {
    const space = line.indexOf(' ');
    return {ref: line.slice(space + 1), sha: line.slice(0, space)};
  });
}

/** The commits a rev-list names, or why it failed. */
function revList(
  cwd: string,
  args: readonly string[],
): {error: string} | string[] {
  const out = git(cwd, ['rev-list', ...args]);
  return out.ok ? linesOf(out.value) : {error: out.error};
}

/**
 * True when a merge holds nothing main lacks: every path that differs from all
 * of its parents (`diff-tree -c`) has the same object on main, or is gone on
 * both. Null when git could not say.
 */
function mergeIsOnMain(
  cwd: string,
  merge: string,
  baseline: string,
): boolean | null {
  const out = git(cwd, [
    'diff-tree',
    ...['-r', '-c', '-z', '--no-commit-id', '--name-only', merge],
  ]);
  if (!out.ok) return null;
  const paths = out.value.split('\0').filter((path) => path !== '');
  if (paths.length === 0) return true;
  const objects = (rev: string) =>
    git(cwd, [
      '--literal-pathspecs',
      'ls-tree',
      '-r',
      '-z',
      rev,
      '--',
      ...paths,
    ]);
  const mine = objects(merge);
  const theirs = objects(baseline);
  return mine.ok && theirs.ok ? mine.value === theirs.value : null;
}

const askedRemotes = new Map<string, Read>();
/** `git ls-remote`, tags included, once per process for each address. */
const askedAddresses = new Map<string, Read>();

/** For tests that change a remote between two readings. */
export function forgetRemotes(): void {
  askedAddresses.clear();
  askedRemotes.clear();
}

/** `git ls-remote --heads`, once per process for each repo and remote. */
function remoteHeads(cwd: string, remote: string): Read {
  const key = `${cwd}\0${remote}`;
  const known = askedRemotes.get(key);
  if (known != null) return known;
  const read = git(cwd, ['ls-remote', '--heads', '--', remote], true);
  askedRemotes.set(key, read);
  return read;
}

/** The one git folder all checkouts of the repo at `cwd` share, real path. */
function commonDirOf(cwd: string): string | null {
  const common = git(cwd, [
    ...['rev-parse', '--path-format=absolute', '--git-common-dir'],
  ]);
  try {
    return common.ok ? realpathSync(common.value.trim()) : null;
  } catch {
    return null;
  }
}

/**
 * True when the remote is no second copy: it leads to this very repo (C3), or
 * into one of the `doomed` folders, which a removal is about to delete. Asked of
 * the address git really uses: a `url.….insteadOf` rule, a linked worktree or a
 * link can each lead back here under another name.
 */
function isNoCopy(
  cwd: string,
  address: string,
  doomed: readonly string[],
): boolean {
  const full = resolve(cwd, address.replace(/^file:\/\/(?:localhost)?/u, ''));
  if (!existsSync(full)) return false;
  const real = realpathSync(full);
  if (doomed.some((folder) => real === folder || real.startsWith(`${folder}/`)))
    return true;
  const mine = commonDirOf(cwd);
  // Not to know where this repo lives is no proof that the other is another.
  return mine == null || commonDirOf(real) === mine;
}

/** The address git would ask for `remote`, with every rewriting rule applied. */
function addressOf(cwd: string, remote: string): Read {
  return git(cwd, ['ls-remote', '--get-url', '--', remote]);
}

/** What the branch's remote says now: the proof, null for "it lacks them", or why it is unknown. */
function onRemote(
  cwd: string,
  branch: string,
  head: string,
): {detail: string} | {error: string} | null {
  const setting = (key: string): Read =>
    git(cwd, ['config', '--default', '', '--get', key]);
  const own = setting(`branch.${branch}.remote`);
  const merge = setting(`branch.${branch}.merge`);
  if (!own.ok) return {error: own.error};
  if (!merge.ok) return {error: merge.error};
  const remote = own.value.trim() === '' ? 'origin' : own.value.trim();
  if (remote === '.') return null;
  const ref =
    own.value.trim() !== '' && merge.value.trim() !== ''
      ? merge.value.trim()
      : `refs/heads/${branch}`;
  const url = setting(`remote.${remote}.url`);
  if (!url.ok) return {error: url.error};
  if (url.value.trim() === '') return null;
  const address = addressOf(cwd, remote);
  if (!address.ok) return {error: address.error};
  if (isNoCopy(cwd, address.value.trim(), [])) return null;
  const heads = remoteHeads(cwd, remote);
  if (!heads.ok) return {error: `${remote} did not answer: ${heads.error}`};
  const sha =
    linesOf(heads.value)
      .find((line) => line.split('\t')[1] === ref)
      ?.split('\t')[0] ?? '';
  if (!FULL_SHA.test(sha)) return null;
  if (sha === head) return {detail: `${remote} has it now, at ${ref}`};
  // An unknown commit makes this fail, and then it proves nothing.
  const missing = revList(cwd, ['--max-count=1', head, '--not', sha]);
  return Array.isArray(missing) && missing.length === 0
    ? {detail: `${remote} has ${ref} at ${sha.slice(0, 8)} now, which holds it`}
    : null;
}

/**
 * The commits of a whole REPOSITORY that no remote of it has NOW: everything a
 * branch, a tag, a stash, HEAD or a reflog names (home-base-qxz04.31.4, A3 and
 * A4). For a repository that a removal deletes with its worktree, where, other
 * than for a branch of the main repo, a wrong "it is safe" loses the commits.
 *
 * A remote-tracking ref is a memory of the remote and proves nothing: the
 * remote is asked. A commit it names that is not here cannot be compared, so it
 * proves nothing either, and a remote that does not answer is an error unless
 * the others have everything.
 */
export function commitsNoRemoteHas(
  cwd: string,
  options: {
    /** Folders the removal deletes: a remote in one is no copy. */
    doomed: readonly string[];
  },
): {error: string} | string[] {
  const {doomed} = options;
  const own = (args: readonly string[], input = '') =>
    git(cwd, args, false, input);
  const all = own(['rev-list', '--max-count=1', '--all', '--reflog']);
  if (!all.ok) return {error: all.error};
  if (linesOf(all.value).length === 0) return [];
  const remotes = own(['remote']);
  if (!remotes.ok) return {error: remotes.error};
  const has = new Set<string>();
  const errors: string[] = [];
  for (const remote of linesOf(remotes.value)) {
    const address = own(['ls-remote', '--get-url', '--', remote]);
    if (!address.ok) {
      errors.push(address.error);
      continue;
    }
    const url = address.value.trim();
    if (isNoCopy(cwd, url, doomed)) continue;
    const said =
      askedAddresses.get(url) ?? git(cwd, ['ls-remote', '--', remote], true);
    askedAddresses.set(url, said);
    if (!said.ok) {
      errors.push(`${remote} could not be asked: ${said.error}`);
      continue;
    }
    for (const line of linesOf(said.value)) {
      const sha = line.split('\t')[0] ?? '';
      if (FULL_SHA.test(sha)) has.add(sha);
    }
  }
  const known = own(
    ['cat-file', '--batch-check=%(objectname) %(objecttype)'],
    [...has].map((sha) => `${sha}\n`).join(''),
  );
  if (!known.ok) return {error: known.error};
  const tips = linesOf(known.value).flatMap((line) => {
    const [sha = '', type] = line.split(' ');
    return type === 'commit' || type === 'tag' ? [`^${sha}\n`] : [];
  });
  const missing = own(
    ['rev-list', '--all', '--reflog', '--stdin'],
    tips.join(''),
  );
  if (!missing.ok) return {error: missing.error};
  const only = linesOf(missing.value);
  return only.length > 0 && errors.length > 0
    ? {error: errors.join('; ')}
    : only;
}

/** The question of the file header, for one branch (or a detached HEAD). */
export function proveBranchSafe(options: {
  baselines: readonly Baseline[];
  /** Null for a detached HEAD, which no remote is asked about. */
  branch: string | null;
  cwd: string;
  head: string;
}): BranchSafety {
  const {baselines, branch, cwd, head} = options;
  const base = {branch, head, how: null, unproven: []};
  const unknown = (detail: string): BranchSafety => ({
    ...base,
    answer: 'unknown',
    detail,
  });
  if (baselines.length === 0) return unknown('main names no commit');
  const mains = baselines.map((baseline) => baseline.sha);
  const outside = revList(cwd, [head, '--not', ...mains]);
  if (!Array.isArray(outside)) return unknown(outside.error);
  if (outside.length === 0) {
    return {
      ...base,
      answer: 'yes',
      detail: 'every commit is in main',
      how: 'in main',
    };
  }
  const merges = revList(cwd, ['--merges', head, '--not', ...mains]);
  if (!Array.isArray(merges)) return unknown(merges.error);

  // One side to compare content with: the one that holds the other, if any.
  const baseline =
    baselines.find((one) =>
      baselines.every((other) => {
        const extra = revList(cwd, [
          '--max-count=1',
          other.sha,
          '--not',
          one.sha,
        ]);
        return Array.isArray(extra) && extra.length === 0;
      }),
    ) ?? baselines[0];
  if (baseline == null) return unknown('main names no commit');
  const proof = withPathLookupMemo(() =>
    proveContentOnBaseline(branch ?? head, baseline.ref, cwd, {
      baseline: baseline.sha,
      branch: head,
    }),
  );
  // A failed `git cherry` gives no commits at all, which must not read as none.
  const listed = new Set([
    ...proof.uniqueCommits.map((commit) => commit.sha),
    ...merges,
  ]);
  const readWhole = outside.every((sha) => listed.has(sha));
  const mergeStates = new Map(
    merges.map((sha) => [sha, mergeIsOnMain(cwd, sha, baseline.sha)]),
  );
  const mergesNotOnMain = merges.filter((sha) => mergeStates.get(sha) !== true);
  const mergesRead = ![...mergeStates.values()].includes(null);
  if (readWhole && proof.allContentOnBaseline && mergesNotOnMain.length === 0) {
    return {
      ...base,
      answer: 'yes',
      detail: `${commits(outside.length)} outside main, each on ${baseline.ref} by its patch or its files`,
      how: 'content in main',
    };
  }
  const remote = branch == null ? null : onRemote(cwd, branch, head);
  if (remote != null && 'detail' in remote) {
    return {
      ...base,
      answer: 'yes',
      detail: remote.detail,
      how: 'on the remote',
    };
  }
  const unproven = [
    ...proof.unaccountedCommits
      .filter((commit) => outside.includes(commit.sha))
      .map(({sha, subject}) => ({sha, subject})),
    ...mergesNotOnMain.map((sha) => ({
      sha,
      subject: '(a merge commit with content of its own)',
    })),
  ];
  const why = [
    `${commits(outside.length)} outside main`,
    readWhole
      ? `${unproven.length} not proven on ${baseline.ref}`
      : 'git cherry failed, so none is proven there',
    ...(mergesNotOnMain.length > 0
      ? [`merges with content of their own: ${mergesNotOnMain.length}`]
      : []),
    remote == null
      ? 'and the remote does not have them'
      : `and the remote could not be asked: ${remote.error}`,
  ].join(', ');
  return {
    ...base,
    answer: remote == null && readWhole && mergesRead ? 'no' : 'unknown',
    detail: why,
    unproven,
  };
}
