/**
 * Is a file's exact content already somewhere in main's history? For whoever
 * judges an uncommitted change (C6): on 2026-12-22 it settled the biggest case,
 * 177 changed files, at once (home-base-qxz04.31.3). A NOTE, never a verdict.
 *
 * `git hash-object` without -w writes nothing. The list of main's objects takes
 * about a second per repo, so it is read once per repo and commit.
 */

import type {Measured} from '../worktree-salvage/status';

import {createHash} from 'crypto';
import {lstatSync, readlinkSync} from 'fs';
import {join} from 'path';

import {runGit} from '../worktree-salvage/status';

const BATCH = 200;
const objects = new Map<string, Measured<Set<string>>>();

function mainObjects(root: string, sha: string): Measured<Set<string>> {
  const known = objects.get(sha);
  if (known != null) return known;
  const out = runGit(root, ['rev-list', '--objects', sha]);
  const read: Measured<Set<string>> = out.ok
    ? {
        ok: true,
        value: new Set(
          out.value.split('\n').map((line) => line.split(' ', 1)[0] ?? ''),
        ),
      }
    : out;
  objects.set(sha, read);
  return read;
}

/** git's id of a symlink: its target is the content. hash-object would follow it. */
function linkId(path: string): string {
  const target = Buffer.from(readlinkSync(path));
  return createHash('sha1')
    .update(`blob ${target.length}\0`)
    .update(target)
    .digest('hex');
}

/** One answer per path that still has content; a deleted one has none and is left out. */
export function readInMain(
  root: string,
  paths: readonly string[],
  mainSha: string | null,
): Measured<{inMain: boolean; path: string}[]> {
  if (mainSha == null) return {error: 'main has no commit', ok: false};
  const main = mainObjects(root, mainSha);
  if (!main.ok) return main;
  const ids = new Map<string, string>();
  const files: string[] = [];
  for (const path of paths) {
    try {
      const stat = lstatSync(join(root, path));
      if (stat.isSymbolicLink()) ids.set(path, linkId(join(root, path)));
      else if (stat.isFile()) files.push(path);
    } catch (error) {
      if ((error as {code?: unknown}).code === 'ENOENT') continue;
      return {error: `${path}: ${String(error)}`, ok: false};
    }
  }
  for (let at = 0; at < files.length; at += BATCH) {
    const batch = files.slice(at, at + BATCH);
    const out = runGit(root, ['hash-object', '--', ...batch]);
    if (!out.ok) return out;
    const found = out.value.trim().split('\n');
    if (found.length !== batch.length) {
      return {error: 'hash-object gave another number of answers', ok: false};
    }
    batch.forEach((path, index) => ids.set(path, found[index] ?? ''));
  }
  return {
    ok: true,
    value: paths.flatMap((path) => {
      const id = ids.get(path);
      return id == null ? [] : [{inMain: main.value.has(id), path}];
    }),
  };
}
