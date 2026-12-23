/**
 * Files that lie in the folder of a submodule nobody initialised there
 * (home-base-qxz04.31.4, A2). `git status` says nothing about them, not even
 * with --ignored: git knows the folder as a submodule and looks no further. So
 * neither a save nor a check of the checkout ever names them, and a removal
 * deletes them in silence.
 *
 * A submodule that has its own `.git` is not listed: its files are git's to
 * report, and worktree-retire (C8) answers for it.
 */

import type {Measured} from './status';

import {existsSync, lstatSync} from 'fs';
import {join} from 'path';

import {walkTree} from '../tree-walk';

/** Every file in such a folder, relative to `root`; an error when one could not be read. */
export function filesInEmptySubmodules(
  root: string,
  submodules: readonly string[],
): Measured<string[]> {
  const files: string[] = [];
  for (const path of submodules) {
    const folder = join(root, path);
    if (!existsSync(folder) || existsSync(join(folder, '.git'))) continue;
    if (!lstatSync(folder).isDirectory()) {
      files.push(path);
      continue;
    }
    const walked = walkTree(folder, (entry) => {
      if (!entry.dirent.isDirectory()) files.push(join(path, entry.rel));
      return undefined;
    });
    if (!walked.ok) return {error: walked.error, ok: false};
  }
  return {ok: true, value: files.sort()};
}
