/**
 * What git status says of one checkout, read twice (C5, C6): the worktree
 * itself, a submodule of it, or a clone a tool made in it.
 */

import type {Measured} from '../worktree-salvage/status';

import {existsSync, mkdtempSync, realpathSync, rmSync} from 'fs';
import {tmpdir} from 'os';
import {join} from 'path';

import {parsePorcelainV2, runGit} from '../worktree-salvage/status';

export interface Statuses {
  /**
   * Tracked paths with a `filter` attribute other than lfs (A10). Git compares
   * what the filter makes of a file, not the file, so an edit the filter takes
   * out shows in no status at all.
   */
  filtered: string[];
  /** Paths that differ from HEAD and that a normal `git status` does not show. */
  hidden: string[];
  ignored: string[];
  /** Untracked repositories: git names them and does not look inside. */
  nestedRepos: string[];
  /** Submodules with changes: their paths. */
  submodules: string[];
  /** `XY path`, submodules included. */
  uncommitted: string[];
}

const STATUS = [
  'status',
  '--porcelain=v2',
  '-z',
  '--untracked-files=all',
  '--ignore-submodules=none',
  '--no-renames',
];

function readStatus(
  root: string,
  extra: readonly string[],
  env: Record<string, string> = {},
) {
  const out = runGit(root, [...STATUS, ...extra], {env});
  return out.ok ? parsePorcelainV2(out.value) : out;
}

/**
 * The git folder of the repository AT `at`, a folder below a worktree. With a
 * damaged .git (an empty HEAD is enough) git goes up and answers for the repository
 * AROUND it, which is clean (M2). So before anything else is asked in such a folder,
 * git's own top folder, or for a bare one its git folder, must be that very folder.
 */
export function ownGitDir(at: string): Measured<string> {
  const bare = !existsSync(join(at, '.git'));
  const read = runGit(at, [
    ...['rev-parse', '--path-format=absolute', '--absolute-git-dir'],
    ...(bare ? [] : ['--show-toplevel']),
  ]);
  if (!read.ok) return read;
  const [gitDir = '', top = ''] = read.value.split('\n');
  const answered = bare ? gitDir : top;
  try {
    return realpathSync(answered) === realpathSync(at)
      ? {ok: true, value: gitDir}
      : {error: `git answers for ${answered} there`, ok: false};
  } catch (error) {
    return {error: String(error), ok: false};
  }
}

const ATTR_BATCH = 500;

/** See Statuses.filtered. */
function readFiltered(root: string): Measured<string[]> {
  const named = runGit(root, [
    ...['ls-files', '-z', '--', ':(exclude,attr:!filter)'],
  ]);
  if (!named.ok) return named;
  const paths = named.value.split('\0').filter((path) => path !== '');
  const filtered: string[] = [];
  for (let at = 0; at < paths.length; at += ATTR_BATCH) {
    const batch = paths.slice(at, at + ATTR_BATCH);
    const out = runGit(root, ['check-attr', '-z', 'filter', '--', ...batch]);
    if (!out.ok) return out;
    // Three fields each: the path, the attribute, its value.
    const fields = out.value.split('\0');
    if (fields.length < batch.length * 3) {
      return {error: 'git check-attr gave too few answers', ok: false};
    }
    batch.forEach((path, index) => {
      const value = fields[index * 3 + 2];
      if (value !== 'lfs' && value !== 'unset') filtered.push(path);
    });
  }
  return {ok: true, value: filtered};
}

/**
 * Two readings. The normal one trusts the index: its saved sizes and times, and
 * its assume-unchanged and skip-worktree flags. The second one has a new, empty
 * index made from HEAD, in a temporary folder outside the repo, so git must
 * compare every file's bytes. A path only the second shows is a hidden edit.
 */
export function readStatuses(root: string): Measured<Statuses> {
  const normal = readStatus(root, ['--ignored=matching']);
  if (!normal.ok) return normal;
  const temp = mkdtempSync(join(tmpdir(), 'worktree-retire-index-'));
  try {
    const env = {GIT_INDEX_FILE: join(temp, 'index')};
    const made = runGit(root, ['read-tree', 'HEAD'], {env});
    if (!made.ok) return made;
    const fresh = readStatus(root, [], env);
    if (!fresh.ok) return fresh;
    const filtered = readFiltered(root);
    if (!filtered.ok) return filtered;
    const shown = new Set([
      ...normal.value.entries.map((entry) => entry.path),
      ...normal.value.nested.map((entry) => entry.path),
    ]);
    const submodules = normal.value.nested.filter(
      (entry) => entry.kind === 'submodule',
    );
    return {
      ok: true,
      value: {
        filtered: filtered.value,
        hidden: [...fresh.value.entries, ...fresh.value.nested]
          .map((entry) => entry.path)
          .filter((path) => !shown.has(path))
          .sort(),
        ignored: normal.value.ignored,
        nestedRepos: normal.value.nested
          .filter((entry) => entry.kind === 'nested-repository')
          .map((entry) => entry.path),
        submodules: submodules.map((entry) => entry.path),
        uncommitted: [
          ...normal.value.entries.map(
            (entry) => `${entry.status} ${entry.path}`,
          ),
          ...submodules.map(
            (entry) => `${entry.submoduleState ?? 'S'} ${entry.path}`,
          ),
        ],
      },
    };
  } finally {
    rmSync(temp, {force: true, recursive: true});
  }
}
