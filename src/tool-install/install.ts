/**
 * `justin-sdk tool install`, `tool upgrade` and `tool rollback`: stage a clone,
 * run the repo's own setup and check, then swap it in (home-base-5igc3.100
 * D1, D3, D4; dispatch home-base-5igc3.100.5).
 *
 *   <data>/<name>/current/          the install (D1)
 *   <data>/<name>/next/             staging; left for inspection when a run fails
 *   <data>/<name>/prev/             the copy before the last install, upgrade or rollback
 *   <data>/<name>/swap/             used only by rollback, between two renames
 *   <data>/<name>/installs.jsonl    one line per completed install, upgrade or rollback
 *   <data>/<name>/.tool-install.lock  held while a run changes the folder
 *
 * SAFETY (the prime directive; the `<name>/` folder is also the tool's own XDG
 * data folder, so claude-usage keeps months of samples beside its install):
 *   - Nothing in `<name>/` is created, renamed or deleted but `next/`, `prev/`,
 *     `swap/`, `current/`, `installs.jsonl` (appended) and the lock file, each
 *     by its exact path (`removeStaging` refuses any other).
 *   - A folder is deleted only when it is a real folder holding a `.git`
 *     folder. `prev/` and `swap/` must also hold no uncommitted change and no
 *     commit that no remote-tracking ref has: deleting them must never discard
 *     an edit (D4). `next/` is staging this command wrote; it needs only the
 *     `.git`. Anything else is refused, and the refusal names the folder.
 *   - `current/` is replaced only when it is an install (a real folder with a
 *     `.git` folder and a parseable `.installed.json`) of the same remote; a
 *     first install into a `<name>/` folder that holds data but no `current/`
 *     is allowed and leaves that data and any `prev/` alone.
 *   - Any failure before the swap leaves `current/` untouched and `next/` in
 *     place, and says both. `--dry-run` writes nothing at all: it reads the
 *     remote with `git ls-remote`, never a fetch.
 *   - git runs only through `runGit` (/usr/bin/git, a timeout, no prompts).
 *     Setup and check run with the caller's environment and terminal (a
 *     check may wait on Touch ID), so they have no timeout.
 */

import type {GitResult, GitRunner} from './git';

import {spawnSync} from 'child_process';
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'fs';
import {tmpdir} from 'os';
import {join, resolve} from 'path';

import {
  FETCH_TIMEOUT_MS,
  type FetchDeps,
  fetchInstall,
  gitBranch,
  gitHead,
  gitRemoteUrl,
  isDirty,
  LOCAL_GIT_TIMEOUT_MS,
} from './fetch';
import {
  isSafeInstallName,
  LOCAL_INSTALL_CONFIG_KEY,
  LOCAL_INSTALL_EXAMPLE,
  type LocalInstallBlock,
  type LocalInstallConfigRead,
  parseLocalInstallConfig,
  readLocalInstallConfig,
  resolveInstallName,
  SDK_CONFIG_FILE,
} from './local-install-config';
import {
  CURRENT_DIR_NAME,
  type Env,
  findInstalls,
  INSTALLED_MARKER_FILE,
  type InstalledMarker,
  parseInstalledMarker,
  TOOL_INSTALL_RECORD_VERSION,
  toolInstallPaths,
  type ToolInstallRecord,
  writeToolInstallRecord,
} from './tool-installs';

/** A clone of a big repository over a slow link takes a while. */
export const CLONE_TIMEOUT_MS = 10 * 60 * 1000;
export const LOCK_FILE = '.tool-install.lock';
export const LOG_FILE = 'installs.jsonl';

const SHA_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

// ─── paths ───────────────────────────────────────────────────────────────────

export interface ToolFolder {
  current: string;
  lock: string;
  log: string;
  next: string;
  prev: string;
  swap: string;
  toolDir: string;
}

export function toolFolder(dataDir: string, name: string): ToolFolder {
  const toolDir = join(dataDir, name);
  return {
    current: join(toolDir, CURRENT_DIR_NAME),
    lock: join(toolDir, LOCK_FILE),
    log: join(toolDir, LOG_FILE),
    next: join(toolDir, 'next'),
    prev: join(toolDir, 'prev'),
    swap: join(toolDir, 'swap'),
    toolDir,
  };
}

// ─── dependencies and results ────────────────────────────────────────────────

export type StepResult = {error: string; kind: 'failed'} | {kind: 'ok'};

/** Runs one setup or check argv in `cwd`. */
export type StepRunner = (
  argv: readonly string[],
  options: {cwd: string; env: Env},
) => StepResult;

export interface InstallDeps {
  /** Where `tool install` looks for the dev repo (the git toplevel of it). */
  cwd: string;
  env: Env;
  git: GitRunner;
  gitPath?: string;
  /** Whether a pid runs: true, false, or null when it cannot be told. */
  isAlive: (pid: number) => boolean | null;
  /** A fresh empty folder the caller may delete (`--from` reads the block there). */
  makeTempDir: () => string;
  now: () => Date;
  pid: number;
  runStep: StepRunner;
  /** One progress line, written at once (setup output shares the terminal). */
  say: (line: string) => void;
}

export type ToolAction = 'install' | 'rollback' | 'upgrade';

export type ToolRunResult =
  | {
      action: ToolAction;
      currentDir: string;
      kind: 'done';
      name: string;
      previousSha: string | null;
      sha: string;
      warnings: string[];
    }
  | {
      /** True when current/ is as it was before the run. */
      currentUnchanged: boolean;
      kind: 'failed';
      name: string | null;
      /** next/ when a failure left it there for inspection. */
      nextLeft: string | null;
      reason: string;
    }
  | {kind: 'noop'; name: string; sha: string; warnings: string[]}
  | {
      action: ToolAction;
      kind: 'planned';
      name: string;
      plan: string[];
      /** Why the real run would refuse, or null when it would go ahead. */
      refusal: string | null;
    }
  | {kind: 'refused'; name: string | null; reason: string};

/** 0 done, no-op or a plan that would go ahead; 1 failed; 2 refused. */
export function exitCodeOf(result: ToolRunResult): number {
  switch (result.kind) {
    case 'done':
    case 'noop':
      return 0;
    case 'planned':
      return result.refusal == null ? 0 : 2;
    case 'failed':
      return 1;
    case 'refused':
      return 2;
  }
}

// ─── small helpers ───────────────────────────────────────────────────────────

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string | null {
  const code = (error as {code?: unknown} | null)?.code;
  return typeof code === 'string' ? code : null;
}

function short(sha: string): string {
  return sha.slice(0, 7);
}

function shown(argv: readonly string[]): string {
  return `\`${argv.map((part) => (/^[\w./:=@+-]+$/u.test(part) ? part : JSON.stringify(part))).join(' ')}\``;
}

function git(
  deps: InstallDeps,
  cwd: string,
  args: readonly string[],
  timeoutMs: number = LOCAL_GIT_TIMEOUT_MS,
): GitResult {
  return deps.git(args, {cwd, env: deps.env, gitPath: deps.gitPath, timeoutMs});
}

function fetchDepsOf(deps: InstallDeps, recordDir: string): FetchDeps {
  return {
    env: deps.env,
    git: deps.git,
    gitPath: deps.gitPath,
    now: deps.now,
    recordDir,
    timeoutMs: FETCH_TIMEOUT_MS,
  };
}

function shaFrom(stdout: string): string | null {
  const line = stdout.trim();
  return SHA_PATTERN.test(line) ? line : null;
}

/** `git rev-list --count <args>`; a failure is never a count (rule 7). */
function countCommits(
  deps: InstallDeps,
  cwd: string,
  args: readonly string[],
): {error: string} | {n: number} {
  const result = git(deps, cwd, ['rev-list', '--count', ...args]);
  if (result.kind === 'failed') return {error: result.error};
  const text = result.stdout.trim();
  return /^\d+$/u.test(text)
    ? {n: Number(text)}
    : {error: `git rev-list --count printed "${text}"`};
}

function hasCommit(deps: InstallDeps, cwd: string, sha: string): boolean {
  return git(deps, cwd, ['cat-file', '-e', `${sha}^{commit}`]).kind === 'ok';
}

function dirtyState(
  deps: InstallDeps,
  cwd: string,
): {dirty: boolean} | {error: string} {
  const result = git(deps, cwd, [
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=normal',
  ]);
  return result.kind === 'failed'
    ? {error: result.error}
    : {dirty: isDirty(result.stdout)};
}

/** The commit `refs/heads/<branch>` of `remote` names, read without a fetch. */
function remoteHead(
  deps: InstallDeps,
  cwd: string,
  remote: string,
  branch: string,
): {error: string} | {sha: string} {
  const ref = `refs/heads/${branch}`;
  const result = git(
    deps,
    cwd,
    ['ls-remote', '--', remote, ref],
    FETCH_TIMEOUT_MS,
  );
  if (result.kind === 'failed') return {error: result.error};
  const line = result.stdout
    .split('\n')
    .find((candidate) => candidate.endsWith(`\t${ref}`));
  const sha = line == null ? null : shaFrom(line.split('\t')[0] ?? '');
  return sha == null
    ? {error: `the remote ${remote} has no branch "${branch}"`}
    : {sha};
}

/** Fetch origin/<branch> into its remote-tracking ref; its commit after. */
function fetchBranch(
  deps: InstallDeps,
  cwd: string,
  branch: string,
): {error: string} | {sha: string} {
  const tracking = `refs/remotes/origin/${branch}`;
  const fetched = git(
    deps,
    cwd,
    [
      'fetch',
      '--quiet',
      '--no-tags',
      'origin',
      `+refs/heads/${branch}:${tracking}`,
    ],
    FETCH_TIMEOUT_MS,
  );
  if (fetched.kind === 'failed') return {error: fetched.error};
  const parsed = git(deps, cwd, [
    'rev-parse',
    '--verify',
    `${tracking}^{commit}`,
  ]);
  if (parsed.kind === 'failed') return {error: parsed.error};
  const sha = shaFrom(parsed.stdout);
  return sha == null
    ? {error: `git rev-parse ${tracking} printed no commit`}
    : {sha};
}

/** Two remotes are the same when they differ only by a trailing / or .git. */
function sameRemote(a: string, b: string): boolean {
  const norm = (url: string): string =>
    url
      .trim()
      .replace(/\/+$/u, '')
      .replace(/\.git$/u, '');
  return norm(a) === norm(b);
}

// ─── what a folder is ────────────────────────────────────────────────────────

type FolderState =
  | {
      kind: 'clone';
      /** Null when `.installed.json` is missing or cannot be parsed. */
      marker: InstalledMarker | null;
      markerProblem: string | null;
    }
  | {error: string; kind: 'unreadable'}
  | {kind: 'absent'}
  | {kind: 'other'; why: string};

/** Looks only; never follows a symbolic link. */
function folderState(dir: string): FolderState {
  let stat;
  try {
    stat = lstatSync(dir);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return {kind: 'absent'};
    return {error: errorText(error), kind: 'unreadable'};
  }
  if (stat.isSymbolicLink())
    return {kind: 'other', why: 'it is a symbolic link'};
  if (!stat.isDirectory()) return {kind: 'other', why: 'it is not a folder'};
  try {
    const dotGit = lstatSync(join(dir, '.git'));
    if (!dotGit.isDirectory()) {
      return {kind: 'other', why: 'its .git is not a folder'};
    }
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return {kind: 'other', why: 'it holds no .git, so it is not a git clone'};
    }
    return {error: errorText(error), kind: 'unreadable'};
  }
  let text: string;
  try {
    text = readFileSync(join(dir, INSTALLED_MARKER_FILE), 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return {
        kind: 'clone',
        marker: null,
        markerProblem: `it has no ${INSTALLED_MARKER_FILE}`,
      };
    }
    return {error: errorText(error), kind: 'unreadable'};
  }
  const parsed = parseInstalledMarker(text);
  return parsed.ok
    ? {kind: 'clone', marker: parsed.value, markerProblem: null}
    : {
        kind: 'clone',
        marker: null,
        markerProblem: `its ${INSTALLED_MARKER_FILE} cannot be read: ${parsed.error}`,
      };
}

/**
 * Null when deleting the clone at `dir` discards no work: no uncommitted
 * change (the marker aside) and no commit that no origin remote-tracking ref
 * has. Otherwise why not. A check that cannot run is a reason not to delete.
 */
function workInClone(deps: InstallDeps, dir: string): string | null {
  const dirty = dirtyState(deps, dir);
  if ('error' in dirty) return `its status could not be read: ${dirty.error}`;
  if (dirty.dirty) return 'it has uncommitted changes';
  const unpushed = countCommits(deps, dir, [
    'HEAD',
    '--not',
    '--remotes=origin',
  ]);
  if ('error' in unpushed) {
    return `whether it has unpushed commits could not be read: ${unpushed.error}`;
  }
  if (unpushed.n > 0) {
    return `it has ${unpushed.n} commit(s) that no origin remote-tracking ref has`;
  }
  return null;
}

const STAGING = new Set(['next', 'prev', 'swap']);

/**
 * Delete `next/`, `prev/` or `swap/` of this tool folder, and nothing else:
 * the path must be one of those three exactly, a real folder, holding a .git
 * folder. Throws when it is not, so a bug upstream cannot widen a delete.
 */
function removeStaging(
  folder: ToolFolder,
  which: 'next' | 'prev' | 'swap',
): void {
  const target = folder[which];
  if (!STAGING.has(which) || target !== join(folder.toolDir, which)) {
    throw new Error(
      `refusing to delete ${target}: not a staging folder of ${folder.toolDir}`,
    );
  }
  const state = folderState(target);
  if (state.kind !== 'clone') {
    throw new Error(`refusing to delete ${target}: it is not a git clone`);
  }
  rmSync(target, {force: false, recursive: true});
}

// ─── the lock ────────────────────────────────────────────────────────────────

type Lock =
  | {kind: 'busy'; reason: string}
  | {kind: 'held'; release: () => void};

/** The real liveness probe: signal 0 checks without sending anything. */
export function pidAlive(pid: number): boolean | null {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = errorCode(error);
    if (code === 'ESRCH') return false;
    if (code === 'EPERM') return true;
    return null;
  }
}

/** The lock's content, or null when it cannot be read as an object. */
function readLockHolder(
  path: string,
): {pid?: unknown; startedAt?: unknown} | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return parsed != null && typeof parsed === 'object'
      ? (parsed as {pid?: unknown; startedAt?: unknown})
      : null;
  } catch {
    return null;
  }
}

/**
 * Take `<name>/.tool-install.lock` by exclusive create. A lock whose pid is
 * gone is stale and is replaced once; a live pid, a pid that cannot be
 * checked, or a lock that cannot be read is busy (the cautious verdict).
 */
function acquireLock(
  path: string,
  deps: InstallDeps,
  action: ToolAction,
): Lock {
  const body = `${JSON.stringify({action, pid: deps.pid, startedAt: deps.now().toISOString()})}\n`;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      writeFileSync(path, body, {flag: 'wx'});
      return {
        kind: 'held',
        release: () => {
          try {
            if (readFileSync(path, 'utf8') === body) rmSync(path);
          } catch {
            // Already gone; nothing else to release.
          }
        },
      };
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') {
        return {
          kind: 'busy',
          reason: `the lock ${path} could not be taken: ${errorText(error)}`,
        };
      }
    }
    const holder = readLockHolder(path);
    const pid = holder?.pid;
    if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) {
      return {
        kind: 'busy',
        reason: `the lock ${path} exists and does not name a process; if no install of this tool is running, remove it`,
      };
    }
    const alive = deps.isAlive(pid);
    if (alive !== false) {
      return {
        kind: 'busy',
        reason:
          alive === true
            ? `another install, upgrade or rollback of this tool is running (pid ${pid}, since ${String(holder?.startedAt)}); the lock is ${path}`
            : `the lock ${path} names pid ${pid}, and whether it still runs cannot be told; if it does not, remove the lock`,
      };
    }
    try {
      rmSync(path);
    } catch (error) {
      return {
        kind: 'busy',
        reason: `a stale lock ${path} could not be removed: ${errorText(error)}`,
      };
    }
  }
  return {
    kind: 'busy',
    reason: `the lock ${path} was taken by another run while this one waited`,
  };
}

// ─── the tool folder ─────────────────────────────────────────────────────────

interface Inspected {
  current:
    | {kind: 'absent'}
    | {
        headSha: string | null;
        kind: 'install';
        marker: InstalledMarker;
        remote: string;
      };
  /** next/ exists (a clone) and is deleted before the clone. */
  next: boolean;
  /** prev/ exists, is a clone, holds no work, and is deleted at the swap. */
  prev: boolean;
  toolDirExists: boolean;
}

/** Whether `<name>/` itself is usable: absent, or a real folder. */
function toolDirProblem(
  folder: ToolFolder,
): {exists: boolean} | {refusal: string} {
  try {
    const stat = lstatSync(folder.toolDir);
    if (stat.isSymbolicLink()) {
      return {
        refusal: `${folder.toolDir} is a symbolic link; installs are made only in a real folder`,
      };
    }
    if (!stat.isDirectory()) {
      return {refusal: `${folder.toolDir} exists and is not a folder`};
    }
    return {exists: true};
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return {exists: false};
    return {refusal: `${folder.toolDir} cannot be read: ${errorText(error)}`};
  }
}

/**
 * What the folder holds and whether a run may go ahead (reads only). `remote`
 * is the source an install comes from; null for an upgrade, which takes it
 * from current/ itself.
 */
function inspectFolder(
  deps: InstallDeps,
  folder: ToolFolder,
  remote: string | null,
): {inspected: Inspected} | {refusal: string} {
  const dir = toolDirProblem(folder);
  if ('refusal' in dir) return dir;
  const current = folderState(folder.current);
  let currentInfo: Inspected['current'];
  switch (current.kind) {
    case 'absent':
      currentInfo = {kind: 'absent'};
      break;
    case 'unreadable':
      return {refusal: `${folder.current} cannot be read: ${current.error}`};
    case 'other':
      return {
        refusal: `${folder.current} is not an install (${current.why}), so it is left alone`,
      };
    case 'clone': {
      if (current.marker == null) {
        return {
          refusal: `${folder.current} is a git clone but not an install (${current.markerProblem ?? 'no marker'}), so it is left alone`,
        };
      }
      const url = gitRemoteUrl(fetchDepsOf(deps, ''), folder.current);
      if (url.url == null) {
        return {
          refusal: `the remote of ${folder.current} could not be read: ${url.error}`,
        };
      }
      if (remote != null && !sameRemote(url.url, remote)) {
        return {
          refusal: `${folder.current} is an install of ${url.url}, not of ${remote}: an install of a different remote is refused`,
        };
      }
      const head = gitHead(fetchDepsOf(deps, ''), folder.current);
      currentInfo = {
        headSha: head.sha,
        kind: 'install',
        marker: current.marker,
        remote: url.url,
      };
      break;
    }
  }

  const next = folderState(folder.next);
  if (next.kind === 'unreadable') {
    return {refusal: `${folder.next} cannot be read: ${next.error}`};
  }
  if (next.kind === 'other') {
    return {
      refusal: `${folder.next} exists and is not a git clone (${next.why}): it is not this command's to delete; remove it by hand if it is a leftover`,
    };
  }

  let prev = false;
  if (currentInfo.kind === 'install') {
    const state = folderState(folder.prev);
    if (state.kind === 'unreadable') {
      return {refusal: `${folder.prev} cannot be read: ${state.error}`};
    }
    if (state.kind === 'other') {
      return {
        refusal: `${folder.prev} is not a git clone (${state.why}), and the swap would delete it: it is left alone, so nothing was changed; move it away by hand`,
      };
    }
    if (state.kind === 'clone') {
      const work = workInClone(deps, folder.prev);
      if (work != null) {
        return {
          refusal: `${folder.prev} would be deleted by the swap, but ${work}: nothing was changed`,
        };
      }
      prev = true;
    }
  }
  return {
    inspected: {
      current: currentInfo,
      next: next.kind === 'clone',
      prev,
      toolDirExists: dir.exists,
    },
  };
}

// ─── where an install comes from ─────────────────────────────────────────────

interface Source {
  block: LocalInstallBlock;
  branch: string;
  /** The dev repo's toplevel, or null for `--from`. */
  devRepo: string | null;
  name: string;
  remote: string;
}

function blockRefusal(
  read: LocalInstallConfigRead,
  where: string,
): string | null {
  switch (read.status) {
    case 'ok':
      return null;
    case 'absent':
      return `${where} has no ${LOCAL_INSTALL_CONFIG_KEY} block in ${SDK_CONFIG_FILE}, so how to set up and check it is not known (nothing is guessed). Add:\n\n${LOCAL_INSTALL_EXAMPLE}`;
    case 'invalid':
      return `the ${LOCAL_INSTALL_CONFIG_KEY} block in ${read.source} is wrong: ${read.reason}`;
    case 'unreadable':
      return `${read.source} cannot be read: ${read.reason}`;
  }
}

/** `tool install` in a dev repo: the block from its working tree (D4). */
function devSource(deps: InstallDeps): {refusal: string} | {source: Source} {
  const top = git(deps, deps.cwd, ['rev-parse', '--show-toplevel']);
  if (top.kind === 'failed') {
    return {
      refusal: `${deps.cwd} is not inside a git repository: run \`justin-sdk tool install\` in the tool's dev repo, or pass --from <git url or path> (${top.error})`,
    };
  }
  const devRepo = top.stdout.trim();
  const read = readLocalInstallConfig(devRepo);
  const refusal = blockRefusal(read, devRepo);
  if (refusal != null || read.status !== 'ok') {
    return {refusal: refusal ?? 'the block could not be read'};
  }
  const url = gitRemoteUrl(fetchDepsOf(deps, ''), devRepo);
  if (url.url == null) {
    return {
      refusal: `${devRepo} has no origin remote to install from: ${url.error}`,
    };
  }
  const name = resolveInstallName(read.block, url.url);
  if (name.name == null) return {refusal: name.error};
  return {
    source: {
      block: read.block,
      branch: read.block.branch,
      devRepo,
      name: name.name,
      remote: url.url,
    },
  };
}

/**
 * `tool install --from <url or path>`: the name and branch come from the
 * block on the remote's default branch, read from a shallow clone in a
 * temporary folder that is deleted at once (nothing under the data folder).
 */
function fromSource(
  deps: InstallDeps,
  from: string,
): {refusal: string} | {source: Source} {
  const localPath = resolve(deps.cwd, from);
  const remote = existsSync(localPath) ? localPath : from;
  const temp = deps.makeTempDir();
  try {
    const clone = join(temp, 'repo');
    const cloned = git(
      deps,
      temp,
      [
        'clone',
        '--quiet',
        '--no-checkout',
        '--depth',
        '1',
        '--',
        remote,
        clone,
      ],
      CLONE_TIMEOUT_MS,
    );
    if (cloned.kind === 'failed') {
      return {refusal: `${remote} could not be read: ${cloned.error}`};
    }
    const listed = git(deps, clone, [
      'ls-tree',
      '--name-only',
      'HEAD',
      '--',
      SDK_CONFIG_FILE,
    ]);
    if (listed.kind === 'failed') {
      return {
        refusal: `${remote}'s default branch could not be read: ${listed.error}`,
      };
    }
    let read: LocalInstallConfigRead;
    if (listed.stdout.trim() === '') {
      read = {source: `${remote} (default branch)`, status: 'absent'};
    } else {
      const shownFile = git(deps, clone, ['show', `HEAD:${SDK_CONFIG_FILE}`]);
      if (shownFile.kind === 'failed') {
        return {
          refusal: `${SDK_CONFIG_FILE} on ${remote} could not be read: ${shownFile.error}`,
        };
      }
      read = parseLocalInstallConfig(
        shownFile.stdout,
        `${SDK_CONFIG_FILE} on ${remote}'s default branch`,
      );
    }
    const refusal = blockRefusal(read, `${remote}'s default branch`);
    if (refusal != null || read.status !== 'ok') {
      return {refusal: refusal ?? 'the block could not be read'};
    }
    const name = resolveInstallName(read.block, remote);
    if (name.name == null) return {refusal: name.error};
    return {
      source: {
        block: read.block,
        branch: read.block.branch,
        devRepo: null,
        name: name.name,
        remote,
      },
    };
  } finally {
    rmSync(temp, {force: true, recursive: true});
  }
}

/**
 * D4: what is installed is what is on the remote, so a dev repo whose branch
 * has commits origin/<branch> lacks is refused. The real run fetches first;
 * a dry run reads the remote with ls-remote and fetches nothing.
 */
function devPushCheck(
  deps: InstallDeps,
  source: Source,
  dryRun: boolean,
): {failure: string} | {notes: string[]; ok: true} | {refusal: string} {
  const devRepo = source.devRepo;
  if (devRepo == null) return {notes: [], ok: true};
  const {branch} = source;
  let remoteSha: string;
  if (dryRun) {
    const head = remoteHead(deps, devRepo, source.remote, branch);
    if ('error' in head)
      return {failure: `the remote could not be read: ${head.error}`};
    remoteSha = head.sha;
  } else {
    const fetched = fetchBranch(deps, devRepo, branch);
    if ('error' in fetched) {
      return {
        failure: `git fetch of origin/${branch} in ${devRepo} failed: ${fetched.error}`,
      };
    }
    remoteSha = fetched.sha;
  }
  const local = git(deps, devRepo, [
    'rev-parse',
    '--verify',
    '--quiet',
    `refs/heads/${branch}^{commit}`,
  ]);
  if (local.kind === 'failed') {
    return {
      notes: [
        `the dev repo has no local ${branch}, so it has nothing unpushed`,
      ],
      ok: true,
    };
  }
  const exact = !dryRun || hasCommit(deps, devRepo, remoteSha);
  const unpushed = countCommits(
    deps,
    devRepo,
    exact
      ? [`${remoteSha}..refs/heads/${branch}`]
      : [`refs/heads/${branch}`, '--not', '--remotes=origin'],
  );
  if ('error' in unpushed) {
    return {
      failure: `whether ${branch} has unpushed commits could not be read: ${unpushed.error}`,
    };
  }
  if (unpushed.n > 0) {
    return {
      refusal: `the dev repo's ${branch} has ${unpushed.n} commit(s) that origin/${branch} lacks${exact ? '' : ' (as of its last fetch)'}: push first, so what is installed is what is on the remote`,
    };
  }
  return {notes: [], ok: true};
}

// ─── the install and upgrade flow ────────────────────────────────────────────

interface FlowInput {
  action: 'install' | 'upgrade';
  block: LocalInstallBlock | null;
  branch: string;
  dryRun: boolean;
  folder: ToolFolder;
  name: string;
  notes: string[];
  recordDir: string;
  remote: string;
}

function failedBeforeSwap(
  name: string,
  folder: ToolFolder,
  reason: string,
): ToolRunResult {
  return {
    currentUnchanged: true,
    kind: 'failed',
    name,
    nextLeft: existsSync(folder.next) ? folder.next : null,
    reason,
  };
}

function stepLines(block: LocalInstallBlock | null, origin: string): string[] {
  if (block == null) {
    return [
      `the setup and check of the new commit's ${LOCAL_INSTALL_CONFIG_KEY} block, read once it is cloned (a commit without the block is refused)`,
    ];
  }
  return [
    ...block.setup.map((argv) => `setup: ${shown(argv)} ${origin}`),
    ...block.check.map((argv) => `check: ${shown(argv)} ${origin}`),
    ...(block.check.length === 0 ? ['no check is configured'] : []),
  ];
}

function planInstall(
  deps: InstallDeps,
  input: FlowInput,
  inspected: Inspected,
): ToolRunResult {
  const {branch, folder, name, remote} = input;
  const plan: string[] = [...input.notes];
  const base = {action: input.action, kind: 'planned' as const, name};
  const head = remoteHead(
    deps,
    inspected.current.kind === 'install' ? folder.current : deps.cwd,
    remote,
    branch,
  );
  if ('error' in head) {
    return {
      ...base,
      plan,
      refusal: `the remote could not be read, so the run would fail: ${head.error}`,
    };
  }
  plan.push(`target: ${branch} of ${remote}, at ${short(head.sha)}`);
  if (existsSync(folder.lock)) {
    plan.push(
      `a lock file is present at ${folder.lock}: the real run checks whether its process still runs`,
    );
  }
  let block = input.block;
  if (inspected.current.kind === 'install') {
    const cur = inspected.current;
    plan.push(
      `current/: an install at ${cur.headSha == null ? 'an unreadable HEAD' : short(cur.headSha)}`,
    );
    const dirty = dirtyState(deps, folder.current);
    if ('error' in dirty) {
      return {
        ...base,
        plan,
        refusal: `the status of ${folder.current} could not be read: ${dirty.error}`,
      };
    }
    if (dirty.dirty) {
      return {
        ...base,
        plan,
        refusal: `${folder.current} has uncommitted changes (besides ${INSTALLED_MARKER_FILE}); an upgrade never discards an edit`,
      };
    }
    const exact = hasCommit(deps, folder.current, head.sha);
    const unpushed = countCommits(
      deps,
      folder.current,
      exact ? [`${head.sha}..HEAD`] : ['HEAD', '--not', '--remotes=origin'],
    );
    if ('error' in unpushed) {
      return {
        ...base,
        plan,
        refusal: `whether ${folder.current} has commits the remote lacks could not be read: ${unpushed.error}`,
      };
    }
    if (unpushed.n > 0) {
      return {
        ...base,
        plan,
        refusal: `${folder.current} has ${unpushed.n} commit(s) the remote lacks${exact ? '' : ' (as of its last fetch)'}; an upgrade never discards them`,
      };
    }
    const curBranch = gitBranch(fetchDepsOf(deps, ''), folder.current);
    if (curBranch.branch === branch && cur.headSha === head.sha) {
      plan.push(`already at ${head.sha}: nothing to do`);
      return {...base, plan, refusal: null};
    }
    if (curBranch.branch !== branch) {
      plan.push(
        `the branch changes from ${curBranch.branch ?? 'none (a detached HEAD)'} to ${branch}`,
      );
    }
    if (block == null) {
      const installed = readLocalInstallConfig(folder.current);
      if (installed.status === 'ok') block = installed.block;
    }
  } else {
    plan.push(
      inspected.toolDirExists
        ? `current/: none, a first install into ${folder.toolDir}; the files already there are left alone`
        : `current/: none, a first install; ${folder.toolDir} is created`,
    );
  }
  const origin =
    input.action === 'install'
      ? "(as the dev repo has it; the run uses the new commit's own)"
      : "(as the installed commit has it; the run uses the new commit's own)";
  const steps = [
    ...(inspected.next
      ? [`delete ${folder.next}, a clone left by an earlier run`]
      : []),
    `clone ${branch} of ${remote} into ${folder.next}`,
    `write next/${INSTALLED_MARKER_FILE} and list it in next/.git/info/exclude`,
    ...stepLines(block, origin),
    ...(inspected.current.kind === 'install'
      ? [
          ...(inspected.prev
            ? [
                `delete ${folder.prev} (it holds no uncommitted change and no unpushed commit)`,
              ]
            : []),
          `rename current/ to prev/, then next/ to current/`,
        ]
      : [
          `rename next/ to current/${existsSync(folder.prev) ? ' (prev/ is left alone)' : ''}`,
        ]),
    `append a line to ${folder.log}, and rewrite the record`,
  ];
  plan.push(...steps.map((step, index) => `${index + 1}. ${step}`));
  return {...base, plan, refusal: null};
}

function writeMarkerAndExclude(next: string, sha: string, now: Date): void {
  writeFileSync(
    join(next, INSTALLED_MARKER_FILE),
    `${JSON.stringify({installedAt: now.toISOString(), sha}, null, 2)}\n`,
  );
  const info = join(next, '.git', 'info');
  mkdirSync(info, {recursive: true});
  const exclude = join(info, 'exclude');
  let text = '';
  try {
    text = readFileSync(exclude, 'utf8');
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
  }
  const line = `/${INSTALLED_MARKER_FILE}`;
  if (
    !text
      .split('\n')
      .some((l) => l.trim() === line || l.trim() === INSTALLED_MARKER_FILE)
  ) {
    const sep = text === '' || text.endsWith('\n') ? '' : '\n';
    appendFileSync(exclude, `${sep}${line}\n`);
  }
}

/** The record after a completed swap: measured locally, no network. */
function recordAfterSwap(
  deps: InstallDeps,
  input: {currentDir: string; name: string; recordDir: string; sha: string},
): string | null {
  const checkedAt = deps.now().toISOString();
  const dirty = dirtyState(deps, input.currentDir);
  const record: ToolInstallRecord =
    'error' in dirty
      ? {
          behindSince: null,
          checkedAt,
          error: `installed ${short(input.sha)}, but its status could not be read: ${dirty.error}`,
          headSha: input.sha,
          name: input.name,
          result: 'failed',
          version: TOOL_INSTALL_RECORD_VERSION,
        }
      : {
          ahead: 0,
          behind: 0,
          behindSince: null,
          checkedAt,
          dirty: dirty.dirty,
          headSha: input.sha,
          name: input.name,
          remoteSha: input.sha,
          result: 'checked',
          version: TOOL_INSTALL_RECORD_VERSION,
        };
  const written = writeToolInstallRecord(input.recordDir, record);
  if (written.kind === 'failed')
    return `the record could not be written (${written.error}); \`justin-sdk tool fetch ${input.name}\` writes it`;
  if ('dirty' in dirty && dirty.dirty) {
    return `the setup or check left changes in ${input.currentDir} besides ${INSTALLED_MARKER_FILE}: \`tool upgrade\` refuses this install until they are committed or gitignored in the tool's repo`;
  }
  if ('error' in dirty)
    return `its status could not be read, so its record says could not check: ${dirty.error}`;
  return null;
}

function appendLog(
  folder: ToolFolder,
  entry: Record<string, unknown>,
): string | null {
  try {
    appendFileSync(folder.log, `${JSON.stringify(entry)}\n`);
    return null;
  } catch (error) {
    return `${folder.log} could not be appended to: ${errorText(error)}`;
  }
}

function runFlow(deps: InstallDeps, input: FlowInput): ToolRunResult {
  const {branch, folder, name, remote} = input;
  const dir = toolDirProblem(folder);
  if ('refusal' in dir) return {kind: 'refused', name, reason: dir.refusal};
  if (input.dryRun) {
    const looked = inspectFolder(
      deps,
      folder,
      input.action === 'install' ? remote : null,
    );
    if ('refusal' in looked) {
      return {
        action: input.action,
        kind: 'planned',
        name,
        plan: input.notes,
        refusal: looked.refusal,
      };
    }
    return planInstall(deps, input, looked.inspected);
  }

  mkdirSync(folder.toolDir, {recursive: true});
  const lock = acquireLock(folder.lock, deps, input.action);
  if (lock.kind === 'busy') return {kind: 'refused', name, reason: lock.reason};
  try {
    const looked = inspectFolder(
      deps,
      folder,
      input.action === 'install' ? remote : null,
    );
    if ('refusal' in looked)
      return {kind: 'refused', name, reason: looked.refusal};
    const {inspected} = looked;
    const warnings: string[] = [];
    let previousSha: string | null = null;

    if (inspected.current.kind === 'install') {
      if (input.action === 'install') {
        deps.say(
          `current/ already holds an install of this remote, so this install behaves as an upgrade`,
        );
      }
      deps.say(`fetching the installed copy's remote`);
      const outcome = fetchInstall(fetchDepsOf(deps, input.recordDir), {
        currentDir: folder.current,
        name,
      });
      if (outcome.kind === 'failed') {
        return {
          currentUnchanged: true,
          kind: 'failed',
          name,
          nextLeft: null,
          reason: `the installed copy could not be fetched: ${outcome.error}`,
        };
      }
      if (outcome.kind === 'unwritten')
        warnings.push(`its record could not be written: ${outcome.error}`);
      const {record} = outcome;
      if (record.dirty) {
        return {
          kind: 'refused',
          name,
          reason: `${folder.current} has uncommitted changes (besides ${INSTALLED_MARKER_FILE}); an upgrade never discards an edit: commit and push them from the dev repo, or discard them, then run it again`,
        };
      }
      if (record.ahead > 0) {
        return {
          kind: 'refused',
          name,
          reason: `${folder.current} has ${record.ahead} commit(s) its remote lacks; an upgrade never discards them: push them, or reset the install, then run it again`,
        };
      }
      const curBranch = gitBranch(fetchDepsOf(deps, ''), folder.current);
      if (curBranch.branch === branch && record.behind === 0) {
        return {kind: 'noop', name, sha: record.headSha, warnings};
      }
      previousSha = record.headSha;
    }

    if (inspected.next) {
      deps.say(`deleting ${folder.next}, a clone left by an earlier run`);
      removeStaging(folder, 'next');
    }
    deps.say(`cloning ${branch} of ${remote}`);
    const cloned = git(
      deps,
      folder.toolDir,
      ['clone', '--quiet', '--branch', branch, '--', remote, folder.next],
      CLONE_TIMEOUT_MS,
    );
    if (cloned.kind === 'failed')
      return failedBeforeSwap(
        name,
        folder,
        `the clone failed: ${cloned.error}`,
      );
    const head = gitHead(fetchDepsOf(deps, ''), folder.next);
    if (head.sha == null)
      return failedBeforeSwap(
        name,
        folder,
        `the clone's HEAD could not be read: ${head.error}`,
      );
    const sha = head.sha;

    const read = readLocalInstallConfig(folder.next);
    const blockProblem = blockRefusal(
      read,
      `the commit being installed (${short(sha)})`,
    );
    if (blockProblem != null || read.status !== 'ok') {
      return failedBeforeSwap(
        name,
        folder,
        blockProblem ?? 'its block could not be read',
      );
    }
    const committedName = resolveInstallName(read.block, remote);
    if (committedName.name !== name) {
      return failedBeforeSwap(
        name,
        folder,
        `the commit being installed (${short(sha)}) names the install "${committedName.name ?? committedName.error}", not "${name}": commit and push the ${LOCAL_INSTALL_CONFIG_KEY} block you mean`,
      );
    }
    if (read.block.branch !== branch) {
      return failedBeforeSwap(
        name,
        folder,
        `the commit being installed (${short(sha)}) says branch "${read.block.branch}", but this install follows "${branch}": install it again from the dev repo to change branch`,
      );
    }

    writeMarkerAndExclude(folder.next, sha, deps.now());
    const steps: [string, readonly string[]][] = [
      ...read.block.setup.map((argv): [string, readonly string[]] => [
        'setup',
        argv,
      ]),
      ...read.block.check.map((argv): [string, readonly string[]] => [
        'check',
        argv,
      ]),
    ];
    for (const [kind, argv] of steps) {
      deps.say(`${kind}: ${shown(argv)}`);
      const ran = deps.runStep(argv, {cwd: folder.next, env: deps.env});
      if (ran.kind === 'failed') {
        return failedBeforeSwap(
          name,
          folder,
          `${kind} ${shown(argv)} ${ran.error}`,
        );
      }
    }

    // The swap. Re-check prev/ at this moment: setup and check can take minutes.
    let movedCurrent = false;
    if (inspected.current.kind === 'install') {
      const prevState = folderState(folder.prev);
      if (prevState.kind === 'clone') {
        const work = workInClone(deps, folder.prev);
        if (work != null)
          return failedBeforeSwap(
            name,
            folder,
            `${folder.prev} would be deleted by the swap, but ${work}`,
          );
        removeStaging(folder, 'prev');
      } else if (prevState.kind !== 'absent') {
        return failedBeforeSwap(
          name,
          folder,
          `${folder.prev} is not a git clone, and the swap would delete it`,
        );
      }
      try {
        renameSync(folder.current, folder.prev);
        movedCurrent = true;
      } catch (error) {
        return failedBeforeSwap(
          name,
          folder,
          `current/ could not be moved to prev/: ${errorText(error)}`,
        );
      }
    }
    try {
      renameSync(folder.next, folder.current);
    } catch (error) {
      let undo = '';
      if (movedCurrent) {
        try {
          renameSync(folder.prev, folder.current);
          undo = '; current/ was moved back, so it is unchanged';
        } catch (undoError) {
          undo = `; current/ is now at ${folder.prev} and could not be moved back (${errorText(undoError)}): move it back by hand`;
        }
      }
      return {
        currentUnchanged: !movedCurrent || undo.includes('unchanged'),
        kind: 'failed',
        name,
        nextLeft: existsSync(folder.next) ? folder.next : null,
        reason: `next/ could not be moved to current/: ${errorText(error)}${undo}`,
      };
    }

    const logProblem = appendLog(folder, {
      action: input.action,
      at: deps.now().toISOString(),
      branch,
      previousSha,
      remote,
      sha,
    });
    if (logProblem != null) warnings.push(logProblem);
    const recordProblem = recordAfterSwap(deps, {
      currentDir: folder.current,
      name,
      recordDir: input.recordDir,
      sha,
    });
    if (recordProblem != null) warnings.push(recordProblem);
    return {
      action: input.action,
      currentDir: folder.current,
      kind: 'done',
      name,
      previousSha,
      sha,
      warnings,
    };
  } finally {
    lock.release();
  }
}

function recordDirOf(deps: InstallDeps): {dataDir: string; recordDir: string} {
  return toolInstallPaths(deps.env);
}

/** `tool install [--from <url or path>] [--dry-run]`. */
export function installTool(
  deps: InstallDeps,
  options: {dryRun: boolean; from: string | null},
): ToolRunResult {
  const resolved =
    options.from == null ? devSource(deps) : fromSource(deps, options.from);
  if ('refusal' in resolved)
    return {kind: 'refused', name: null, reason: resolved.refusal};
  const {source} = resolved;
  if (!isSafeInstallName(source.name)) {
    return {
      kind: 'refused',
      name: null,
      reason: `"${source.name}" is not a safe folder name`,
    };
  }
  const pushed = devPushCheck(deps, source, options.dryRun);
  if ('refusal' in pushed) {
    return options.dryRun
      ? {
          action: 'install',
          kind: 'planned',
          name: source.name,
          plan: [],
          refusal: pushed.refusal,
        }
      : {kind: 'refused', name: source.name, reason: pushed.refusal};
  }
  if ('failure' in pushed) {
    return {
      currentUnchanged: true,
      kind: 'failed',
      name: source.name,
      nextLeft: null,
      reason: pushed.failure,
    };
  }
  const paths = recordDirOf(deps);
  return runFlow(deps, {
    action: 'install',
    block: source.block,
    branch: source.branch,
    dryRun: options.dryRun,
    folder: toolFolder(paths.dataDir, source.name),
    name: source.name,
    notes: [
      `from: ${source.devRepo == null ? source.remote : `the dev repo ${source.devRepo} (its origin ${source.remote})`}`,
      ...pushed.notes,
    ],
    recordDir: paths.recordDir,
    remote: source.remote,
  });
}

/** `tool upgrade <name> [--dry-run]`: from the install's own remote and branch. */
export function upgradeTool(
  deps: InstallDeps,
  name: string,
  options: {dryRun: boolean},
): ToolRunResult {
  if (!isSafeInstallName(name)) {
    return {
      kind: 'refused',
      name,
      reason: `"${name}" is not an install name (letters, digits, ".", "_" and "-")`,
    };
  }
  const paths = recordDirOf(deps);
  const folder = toolFolder(paths.dataDir, name);
  const current = folderState(folder.current);
  if (current.kind !== 'clone' || current.marker == null) {
    const why =
      current.kind === 'absent'
        ? 'there is no install by that name'
        : current.kind === 'clone'
          ? `it is not an install (${current.markerProblem ?? 'no marker'})`
          : current.kind === 'other'
            ? `it is not an install (${current.why})`
            : `it cannot be read: ${current.error}`;
    return {kind: 'refused', name, reason: `${folder.current}: ${why}`};
  }
  const fd = fetchDepsOf(deps, '');
  const url = gitRemoteUrl(fd, folder.current);
  if (url.url == null)
    return {
      kind: 'refused',
      name,
      reason: `the remote of ${folder.current} could not be read: ${url.error}`,
    };
  const branch = gitBranch(fd, folder.current);
  if (branch.branch == null)
    return {
      kind: 'refused',
      name,
      reason: `${folder.current} follows no branch: ${branch.error}`,
    };
  return runFlow(deps, {
    action: 'upgrade',
    block: null,
    branch: branch.branch,
    dryRun: options.dryRun,
    folder,
    name,
    notes: [],
    recordDir: paths.recordDir,
    remote: url.url,
  });
}

/** `tool upgrade --all`: each install in turn, going on after a failure. */
export function upgradeAll(
  deps: InstallDeps,
  options: {dryRun: boolean},
  onResult: (result: ToolRunResult) => void,
): {error: string} | {results: ToolRunResult[]} {
  const {dataDir} = recordDirOf(deps);
  const found = findInstalls(dataDir);
  if (found.kind === 'unreadable')
    return {error: `${dataDir} could not be listed: ${found.error}`};
  const results: ToolRunResult[] = [];
  for (const entry of found.entries) {
    const result: ToolRunResult =
      entry.kind === 'install'
        ? upgradeTool(deps, entry.name, options)
        : {
            kind: 'refused',
            name: entry.name,
            reason:
              entry.kind === 'broken'
                ? `broken install: ${entry.problem}`
                : `could not be examined: ${entry.error}`,
          };
    results.push(result);
    onResult(result);
  }
  return {results};
}

/** `tool rollback <name> [--dry-run]`: swap prev/ and current/ through swap/. */
export function rollbackTool(
  deps: InstallDeps,
  name: string,
  options: {dryRun: boolean},
): ToolRunResult {
  if (!isSafeInstallName(name)) {
    return {kind: 'refused', name, reason: `"${name}" is not an install name`};
  }
  const paths = recordDirOf(deps);
  const folder = toolFolder(paths.dataDir, name);
  const fd = fetchDepsOf(deps, paths.recordDir);

  const check = ():
    | {curSha: string; prevSha: string; swap: boolean}
    | {refusal: string} => {
    const dir = toolDirProblem(folder);
    if ('refusal' in dir) return dir;
    const current = folderState(folder.current);
    if (current.kind !== 'clone' || current.marker == null) {
      const swapNote =
        folderState(folder.swap).kind === 'clone'
          ? ` (${folder.swap} holds a clone: an earlier rollback may have stopped part way)`
          : '';
      return {refusal: `${folder.current} is not an install${swapNote}`};
    }
    const prev = folderState(folder.prev);
    if (prev.kind === 'absent')
      return {
        refusal: `there is nothing to roll back to: ${folder.prev} does not exist`,
      };
    if (prev.kind !== 'clone' || prev.marker == null) {
      return {
        refusal: `${folder.prev} is not an install, so it cannot become current/`,
      };
    }
    const swap = folderState(folder.swap);
    if (swap.kind === 'other' || swap.kind === 'unreadable') {
      return {
        refusal: `${folder.swap} exists and is not a git clone: it is not this command's to delete`,
      };
    }
    if (swap.kind === 'clone') {
      const work = workInClone(deps, folder.swap);
      if (work != null)
        return {refusal: `${folder.swap} would be deleted, but ${work}`};
    }
    const curHead = gitHead(fd, folder.current);
    const prevHead = gitHead(fd, folder.prev);
    if (curHead.sha == null)
      return {
        refusal: `HEAD of ${folder.current} could not be read: ${curHead.error}`,
      };
    if (prevHead.sha == null)
      return {
        refusal: `HEAD of ${folder.prev} could not be read: ${prevHead.error}`,
      };
    return {
      curSha: curHead.sha,
      prevSha: prevHead.sha,
      swap: swap.kind === 'clone',
    };
  };

  const first = check();
  if (options.dryRun) {
    if ('refusal' in first)
      return {
        action: 'rollback',
        kind: 'planned',
        name,
        plan: [],
        refusal: first.refusal,
      };
    const plan = [
      `current/: ${short(first.curSha)}; prev/: ${short(first.prevSha)}`,
      ...[
        ...(first.swap
          ? [`delete ${folder.swap}, a clone left by an earlier run`]
          : []),
        'rename current/ to swap/, prev/ to current/, then swap/ to prev/',
        `append a line to ${folder.log}`,
        'fetch the install and rewrite its record',
      ].map((step, index) => `${index + 1}. ${step}`),
    ];
    return {action: 'rollback', kind: 'planned', name, plan, refusal: null};
  }
  if ('refusal' in first) return {kind: 'refused', name, reason: first.refusal};

  const lock = acquireLock(folder.lock, deps, 'rollback');
  if (lock.kind === 'busy') return {kind: 'refused', name, reason: lock.reason};
  try {
    const state = check();
    if ('refusal' in state)
      return {kind: 'refused', name, reason: state.refusal};
    if (state.swap) removeStaging(folder, 'swap');
    const moves: [string, string][] = [
      [folder.current, folder.swap],
      [folder.prev, folder.current],
      [folder.swap, folder.prev],
    ];
    for (let index = 0; index < moves.length; index += 1) {
      const [from, to] = moves[index] ?? ['', ''];
      try {
        renameSync(from, to);
      } catch (error) {
        const undone: string[] = [];
        for (let back = index - 1; back >= 0; back -= 1) {
          const [a, b] = moves[back] ?? ['', ''];
          try {
            renameSync(b, a);
            undone.push(`${b} -> ${a}`);
          } catch (undoError) {
            return {
              currentUnchanged: false,
              kind: 'failed',
              name,
              nextLeft: null,
              reason: `the rollback stopped at ${from} -> ${to} (${errorText(error)}) and could not be undone (${b} -> ${a}: ${errorText(undoError)}): look in ${folder.toolDir}`,
            };
          }
        }
        return {
          currentUnchanged: true,
          kind: 'failed',
          name,
          nextLeft: null,
          reason: `the rollback stopped at ${from} -> ${to}: ${errorText(error)}; ${undone.length === 0 ? 'nothing had moved' : 'it was undone'}`,
        };
      }
    }
    const warnings: string[] = [];
    const url = gitRemoteUrl(fd, folder.current);
    const branch = gitBranch(fd, folder.current);
    const logProblem = appendLog(folder, {
      action: 'rollback',
      at: deps.now().toISOString(),
      branch: branch.branch,
      previousSha: state.curSha,
      remote: url.url,
      sha: state.prevSha,
    });
    if (logProblem != null) warnings.push(logProblem);
    deps.say('fetching the install to rewrite its record');
    const fetched = fetchInstall(fd, {currentDir: folder.current, name});
    if (fetched.kind === 'failed') {
      warnings.push(
        `the fetch after the rollback failed, so its record says could not check: ${fetched.error}`,
      );
    } else if (fetched.kind === 'unwritten') {
      warnings.push(`its record could not be written: ${fetched.error}`);
    }
    return {
      action: 'rollback',
      currentDir: folder.current,
      kind: 'done',
      name,
      previousSha: state.curSha,
      sha: state.prevSha,
      warnings,
    };
  } finally {
    lock.release();
  }
}

// ─── the real environment ────────────────────────────────────────────────────

/** Setup and check share the terminal: a check may prompt for Touch ID. */
export const runStepInherit: StepRunner = (argv, options) => {
  const [command, ...args] = argv;
  if (command == null) return {error: 'is empty', kind: 'failed'};
  const child = spawnSync(command, args, {
    cwd: options.cwd,
    env: {...options.env},
    stdio: 'inherit',
  });
  if (child.error != null)
    return {error: `could not run: ${child.error.message}`, kind: 'failed'};
  if (child.status == null)
    return {
      error: `was killed by ${child.signal ?? 'a signal'}`,
      kind: 'failed',
    };
  if (child.status !== 0)
    return {error: `exited ${child.status}`, kind: 'failed'};
  return {kind: 'ok'};
};

export function makeTempDirReal(): string {
  return mkdtempSync(join(tmpdir(), 'justin-sdk-tool-install-'));
}
