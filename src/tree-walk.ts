/**
 * Listing and walking folders without following symlinks and without hiding a
 * failure. Moved here from home-base's src/reclaim/recipe-model.ts
 * (home-base-qxz04.31.1) so that reclaim and worktree-retire search a build
 * folder with one walk; reclaim re-exports it.
 */

import {type Dirent, existsSync, lstatSync, readdirSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';

import {err, ok, type Result} from './result';

function codeOf(error: unknown): string {
  const code = (error as {code?: unknown}).code;
  return typeof code === 'string' ? code : String(error);
}

/**
 * A folder's entries, or `missing` when it does not exist (a real "none"), or
 * an error naming the folder. Entries are lstat-typed by readdir: a symlink is
 * reported as a symlink, never followed.
 */
export type Listing =
  | {entries: Dirent[]; kind: 'listed'}
  | {kind: 'failed'; reason: string}
  | {kind: 'missing'};

export function listDir(path: string): Listing {
  try {
    const entries = readdirSync(path, {withFileTypes: true});
    // Sorted by name (code units) so a listing reads the same on every run.
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return {entries, kind: 'listed'};
  } catch (error) {
    const code = codeOf(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') return {kind: 'missing'};
    return {kind: 'failed', reason: `could not list ${path} (${code})`};
  }
}

/** True when `path` exists as a real folder (lstat: a symlink to one is not). */
export function isRealDir(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

export interface WalkEntry {
  dirent: Dirent;
  /** Absolute path. */
  path: string;
  /** Path relative to the walk root. */
  rel: string;
}

/**
 * Every entry under `root`, depth first, with NO depth cap. Symlinks are
 * reported and never followed. `visit` returning 'skip' does not descend into
 * that folder. A folder that cannot be listed fails the whole walk: a search
 * that silently skipped part of the tree would look complete and not be.
 */
export function walkTree(
  root: string,
  visit: (entry: WalkEntry) => 'skip' | undefined,
): Result<null> {
  const stack: string[] = [''];
  while (stack.length > 0) {
    const rel = stack.pop() ?? '';
    const dir = rel === '' ? root : join(root, rel);
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, {withFileTypes: true});
    } catch (error) {
      return err(`could not list ${dir} (${codeOf(error)})`);
    }
    for (const dirent of entries) {
      const childRel = rel === '' ? dirent.name : join(rel, dirent.name);
      const action = visit({dirent, path: join(root, childRel), rel: childRel});
      if (dirent.isDirectory() && action !== 'skip') stack.push(childRel);
    }
  }
  return ok(null);
}

/**
 * True only when nothing is at `path`. A link that leads nowhere, at `path` or on
 * the way to it, is NOT absent: what it stood for could not be read, which is
 * another fact than that there is none (home-base-qxz04.31.7, R4). THROWS when
 * that cannot be told.
 */
export function isAbsent(path: string): boolean {
  const full = resolve(path);
  let at = full;
  while (lstatSync(at, {throwIfNoEntry: false}) == null) at = dirname(at);
  return at !== full && existsSync(at);
}
