/**
 * C1 (the link back to its repo), C4, C5, C6 and C8: what git and git's private
 * folder for the worktree say.
 *
 * `git worktree remove` without --force deletes `.git/worktrees/<id>/` with the
 * folder, and looks at none of what these checks look at (measured 2026-12-22
 * on git 2.54): edits hidden by assume-unchanged or skip-worktree, a paused
 * rebase with a clean tree, and submodule repositories all go in silence.
 */

import type {Measured} from '../worktree-salvage/status';

import {existsSync, lstatSync, readdirSync, realpathSync} from 'fs';
import {join} from 'path';

import {commitsNoRemoteHas} from '../repo-status/branch-safety';
import {isRealDir, walkTree} from '../tree-walk';
import {formatBytes, formatCount, sha256OfFile} from '../worktree-salvage/save';
import {runGit} from '../worktree-salvage/status';
import {filesInEmptySubmodules} from '../worktree-salvage/submodule-files';
import {lines} from './commits';
import {classifyIgnored} from './contents';
import {
  acceptableHold,
  couldNotCheck,
  type Hold,
  hold,
  type ListedFile,
  type PrivateFile,
  type SubmoduleState,
} from './evidence-types';
import {ownGitDir, readStatuses} from './statuses';

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface CheckoutLink {
  /** `.git/worktrees/<id>` for a linked worktree. */
  gitDir: string;
  head: string;
}

/**
 * C1: the folder's own `.git` must lead to this repo. The repo's worktree list
 * is only its memory of the folder: someone may have made another repo there.
 */
export function readLink(
  root: string,
  commonDir: string,
): Measured<CheckoutLink> {
  const out = runGit(root, [
    'rev-parse',
    '--path-format=absolute',
    '--show-toplevel',
    '--git-common-dir',
    '--absolute-git-dir',
    'HEAD',
  ]);
  if (!out.ok) return out;
  const [top = '', common = '', gitDir = '', head = ''] = lines(out.value);
  try {
    if (realpathSync(top) !== root) {
      return {error: `git says its root is ${top}`, ok: false};
    }
    if (realpathSync(common) !== realpathSync(commonDir)) {
      return {error: `its .git leads to another repo, ${common}`, ok: false};
    }
    return {ok: true, value: {gitDir: realpathSync(gitDir), head}};
  } catch (error) {
    return {error: messageOf(error), ok: false};
  }
}

// ── C4 ───────────────────────────────────────────────────────────────────────

const IN_PROGRESS: Record<string, string> = {
  BISECT_LOG: 'a bisect is running',
  CHERRY_PICK_HEAD: 'a cherry-pick is not finished',
  MERGE_HEAD: 'a merge is not finished',
  REVERT_HEAD: 'a revert is not finished',
  'index.lock': 'a git command is writing its index, or died while writing',
  'rebase-apply': 'a rebase or `git am` is paused',
  'rebase-merge': 'a rebase is paused',
  sequencer: 'a cherry-pick or revert of several commits is paused',
};

/**
 * What may lie in a worktree's private folder with nothing lost when it goes:
 * git's own bookkeeping, and what Claude Code, the GitLab CLI and this SDK
 * write there (the names in 544 worktrees, 2026-12-22). ANY OTHER NAME IS A
 * HOLD.
 */
const PRIVATE_NAMES = new Set([
  'AUTO_MERGE',
  'CLAUDE_BASE',
  'COMMIT_EDITMSG',
  'FETCH_HEAD',
  'FETCH_LOG',
  'HEAD',
  'ORIG_HEAD',
  'REBASE_HEAD',
  'commondir',
  'gitdir',
  'glab-cli',
  'index',
  'justin-sdk',
  'locked',
  'logs',
  'modules',
  'refs',
]);

/**
 * Edits lint-staged set aside when it was stopped, which nothing else shows (4
 * real worktrees, 2026-12-22). Its own hold, and one that can be accepted: the
 * file is then copied into the record's folder before the removal (F5).
 */
const SET_ASIDE = 'lint-staged_unstaged.patch';

/** The set-aside patch, when it is there, and the hold for it. */
export function setAsidePatch(gitDir: string): {
  files: PrivateFile[];
  holds: Hold[];
} {
  const path = join(gitDir, SET_ASIDE);
  if (!existsSync(path)) return {files: [], holds: []};
  try {
    const {size} = lstatSync(path);
    const sha256 = sha256OfFile(path);
    return {
      files: [{bytes: size, name: SET_ASIDE, sha256}],
      holds: [
        acceptableHold(
          'C4',
          `${SET_ASIDE}, ${formatBytes(size)}: edits lint-staged set aside when it was stopped`,
          [sha256],
        ),
      ],
    };
  } catch (error) {
    return {files: [], holds: [couldNotCheck('C4', messageOf(error))]};
  }
}

/** C4, by an allow list: a name this does not know is a hold, not a guess. */
export function progressHolds(gitDir: string): Hold[] {
  let names: string[];
  try {
    names = readdirSync(gitDir).sort();
  } catch (error) {
    return [couldNotCheck('C4', messageOf(error))];
  }
  const holds = names.flatMap((name) => {
    const known = IN_PROGRESS[name];
    if (known != null) return [hold('C4', known)];
    return PRIVATE_NAMES.has(name) || name === SET_ASIDE
      ? []
      : [
          hold(
            'C4',
            `git's private folder for it holds ${name}, which would go`,
          ),
        ];
  });
  const refs: string[] = [];
  if (existsSync(join(gitDir, 'refs'))) {
    const walked = walkTree(join(gitDir, 'refs'), (entry) => {
      if (!entry.dirent.isDirectory()) refs.push(`refs/${entry.rel}`);
      return undefined;
    });
    if (!walked.ok) holds.push(couldNotCheck('C4', walked.error));
  }
  if (refs.length > 0) {
    holds.push(hold('C4', `refs that only it has: ${refs.sort().join(', ')}`));
  }
  return holds;
}

// ── C8 ───────────────────────────────────────────────────────────────────────

/** Tracked paths, and which of them are submodules. */
export function readTracked(
  root: string,
): Measured<{paths: Set<string>; submodules: string[]}> {
  const out = runGit(root, ['ls-files', '-s', '-z']);
  if (!out.ok) return out;
  const paths = new Set<string>();
  const submodules: string[] = [];
  for (const record of out.value.split('\0')) {
    if (record === '') continue;
    const path = record.slice(record.indexOf('\t') + 1);
    paths.add(path);
    if (record.startsWith('160000 ')) submodules.push(path);
  }
  return {ok: true, value: {paths, submodules}};
}

/** What git itself writes in a repository's own folder, beside PRIVATE_NAMES. */
const REPOSITORY_NAMES = new Set([
  ...['branches', 'config', 'description', 'hooks', 'info', 'objects'],
  ...['packed-refs', 'shallow'],
]);

/** What somebody else put in a submodule's git folder, its own modules/ included. */
function strangeIn(gitDir: string): string[] {
  const hooks = join(gitDir, 'hooks');
  return [
    ...readdirSync(gitDir).filter(
      (name) =>
        name === 'modules' ||
        !(
          PRIVATE_NAMES.has(name) ||
          REPOSITORY_NAMES.has(name) ||
          name in IN_PROGRESS ||
          name === SET_ASIDE
        ),
    ),
    ...(existsSync(hooks) ? readdirSync(hooks) : [])
      .filter((name) => !name.endsWith('.sample'))
      .map((name) => `hooks/${name}`),
  ].sort();
}

/** What is paused or set aside in a repository's own git folder. */
function pausedIn(gitDir: string): string[] {
  return [
    ...Object.entries(IN_PROGRESS)
      .filter(([name]) => existsSync(join(gitDir, name)))
      .map(([, what]) => what),
    ...(existsSync(join(gitDir, SET_ASIDE))
      ? [`${SET_ASIDE}: edits lint-staged set aside`]
      : []),
  ];
}

export interface SubmoduleTask {
  /** The folders the removal deletes, where a remote is no copy. */
  doomed: readonly string[];
  /** Read what C14 needs too. */
  forIdle: boolean;
  mainRoot: string;
  root: string;
}

function readSubmodule(
  {doomed, forIdle, mainRoot, root}: SubmoduleTask,
  prefix: string,
  sha: string,
  path: string,
): SubmoduleState {
  if (prefix === '-') {
    const files = filesInEmptySubmodules(root, [path]);
    const strays = files.ok ? files.value : [];
    return {
      detail: !files.ok
        ? `not initialized, and its folder could not be read: ${files.error}`
        : strays.length === 0
          ? 'not initialized'
          : `not initialized, and git says nothing of the ${formatCount(strays.length, 'file')} in its folder: ${strays.slice(0, 5).join(', ')}${strays.length > 5 ? `, and ${strays.length - 5} more` : ''}`,
      head: sha,
      initialized: false,
      path,
      strays: files.ok ? strays : [path],
      verified: false,
    };
  }
  const sub = join(root, path);
  const gitDir = ownGitDir(sub);
  if (!gitDir.ok) {
    return {
      detail: `unknown: ${gitDir.error}`,
      head: null,
      initialized: true,
      path,
      strays: [],
      verified: false,
    };
  }
  const problems: string[] = [];
  if (prefix !== ' ') {
    problems.push(
      prefix === '+'
        ? 'its checked-out commit differs from the one recorded'
        : 'it has merge conflicts',
    );
  }
  const head = runGit(sub, ['rev-parse', 'HEAD']);
  const status = readStatuses(sub);
  const tracked = readTracked(sub);
  for (const read of [head, status, tracked]) {
    if (!read.ok) problems.push(`unknown: ${read.error}`);
  }
  problems.push(...pausedIn(gitDir.value));
  try {
    const strange = strangeIn(gitDir.value);
    if (strange.length > 0) {
      problems.push(
        `its git folder holds what git did not write: ${strange.slice(0, 5).join(', ')}`,
      );
    }
  } catch (error) {
    problems.push(`unknown: ${messageOf(error)}`);
  }
  if (tracked.ok) {
    const deeper = filesInEmptySubmodules(sub, tracked.value.submodules);
    if (!deeper.ok) problems.push(`unknown: ${deeper.error}`);
    else if (deeper.value.length > 0) {
      problems.push(
        `files git does not name, in a submodule of it: ${deeper.value.slice(0, 5).join(', ')}`,
      );
    }
  }
  let results: ListedFile[] = [];
  let newest: SubmoduleState['newest'];
  if (status.ok) {
    const changed = status.value.uncommitted.length;
    if (changed > 0) problems.push(`${changed} uncommitted paths`);
    if (status.value.hidden.length > 0) {
      problems.push(`hidden edits: ${status.value.hidden.join(', ')}`);
    }
    if (status.value.filtered.length > 0) {
      problems.push(
        `a filter may hide edits in: ${status.value.filtered.slice(0, 5).join(', ')}`,
      );
    }
    // The superproject's status never shows what a submodule ignores. Nothing is
    // copied or archived out of one, so whatever this reading says must hold the
    // worktree or be named: every hold, not only those with a path in `held`.
    if (tracked.ok) {
      const read = classifyIgnored({
        beadsAreCopied: false,
        claudeMade: false,
        declared: {ok: true, value: []},
        forIdle,
        ignored: status.value.ignored,
        mainRoot: isRealDir(join(mainRoot, path)) ? join(mainRoot, path) : null,
        root: sub,
        tracked: tracked.value.paths,
      });
      for (const {detail} of read.holds) {
        problems.push(`ignored inside it: ${detail}`);
      }
      results = read.classes.rebuildable.flatMap((folder) =>
        folder.list.map((file) => ({...file, path: join(path, file.path)})),
      );
      if (forIdle && read.newest != null) {
        const {ms, what} = read.newest;
        newest = {ms, what: join(path, what)};
      }
    }
  }
  // A stash is commits too, and so is what only a tag or a reflog names (A3).
  const only = commitsNoRemoteHas(sub, {doomed});
  if (!Array.isArray(only)) problems.push(`unknown: ${only.error}`);
  else if (only.length > 0) {
    problems.push(
      `${formatCount(only.length, 'commit')} that no remote has now`,
    );
  }
  const verified = problems.length === 0;
  return {
    detail: verified
      ? 'clean, and a remote has every commit of it now'
      : problems.join('; '),
    head: head.ok ? head.value.trim() : null,
    initialized: true,
    ...(newest == null ? {} : {newest}),
    path,
    ...(results.length === 0 ? {} : {results}),
    strays: [],
    verified,
  };
}

export function readSubmodules(
  task: SubmoduleTask,
): Measured<SubmoduleState[]> {
  const out = runGit(task.root, ['submodule', 'status']);
  if (!out.ok) return out;
  const states: SubmoduleState[] = [];
  for (const line of lines(out.value)) {
    const match = /^([ +\-U])([0-9a-f]+) (.+?)(?: \([^()]*\))?$/u.exec(line);
    if (match?.[1] == null || match[2] == null || match[3] == null) {
      return {
        error: `unrecognised \`git submodule status\` line: ${line}`,
        ok: false,
      };
    }
    states.push(readSubmodule(task, match[1], match[2], match[3]));
  }
  return {ok: true, value: states};
}

/**
 * What a removal deletes with the private folder's modules/, and no submodule in
 * the tree answers for: a repository whose submodule left it, or any file. git
 * refuses such a worktree without --force, and a repository there can hold work
 * in more ways than can be listed (F3), so it holds and nobody can accept it.
 */
export function moduleHolds(
  gitDir: string,
  root: string,
  /** The initialised submodules: readSubmodule answers for their repositories. */
  initialized: readonly string[],
): Hold[] {
  const modules = join(gitDir, 'modules');
  if (!existsSync(modules)) return [];
  const answered: string[] = [];
  for (const path of initialized) {
    const own = ownGitDir(join(root, path));
    if (!own.ok) return [couldNotCheck('C8', own.error)];
    answered.push(realpathSync(own.value));
  }
  const left: string[] = [];
  const walked = walkTree(modules, (entry) => {
    if (answered.includes(entry.path)) return 'skip';
    if (answered.some((dir) => dir.startsWith(`${entry.path}/`))) {
      return undefined;
    }
    left.push(entry.rel);
    return 'skip';
  });
  if (!walked.ok) return [couldNotCheck('C8', walked.error)];
  return left.length === 0 && initialized.length > 0
    ? []
    : [
        hold(
          'C8',
          `a modules/ folder kept in git's private folder for it holds what no submodule in the tree uses: ${left.length === 0 ? 'nothing, but git refuses all the same' : left.sort().slice(0, 5).join(', ')}${left.length > 5 ? `, and ${left.length - 5} more` : ''}`,
        ),
      ];
}
