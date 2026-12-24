/**
 * Files that can hold keys or passwords, in what would be archived (A2 of
 * home-base-qxz04.31.12). The archive never gets one, so such a file would go for
 * good with a tmp/ that is said to be archived. Its name in a hold is what a person
 * decides on. By name alone: nothing here opens one to look for a key.
 */

import type {Hold, IgnoredClasses, ListedFile} from './evidence-types';

import {basename} from 'path';

import {
  firstFew,
  type FoundFile,
  lineOf,
  listedFile,
  listFiles,
  sameAsMain,
} from './contents';
import {acceptableHold, couldNotCheck} from './evidence-types';

const KEY_NAME =
  /^(?:\.env(?:\..*)?|.*\.(?:key|p12|pem|pfx)|id_(?:ed25519|rsa).*)$/isu;
const NO_KEY = /^\.env\.(?:example|sample)$/iu;

export function isKeyFile(path: string): boolean {
  const name = basename(path);
  return KEY_NAME.test(name) && !NO_KEY.test(name);
}

/**
 * The key files of a reading. A plan from before they were listed says it only of a held
 * path that is one itself; one deeper in a folder changes the holds, so that plan's
 * worktree is left alone anyway.
 */
export function keysOf({held, keys}: Pick<IgnoredClasses, 'held' | 'keys'>): {
  bytes: number | null;
  path: string;
}[] {
  return (
    keys ??
    held
      .filter((entry) => !entry.path.endsWith('/') && isKeyFile(entry.path))
      .map(({bytes, path}) => ({bytes, path}))
  );
}

export interface KeyTask {
  mainRoot: string;
  root: string;
  tracked: ReadonlySet<string>;
}

export const HOLDS_KEYS = 'holds files that can hold keys';

/**
 * The key files at or below each of `paths`, and a hold for each path that has one.
 * Not one that git tracks, nor one with the bytes of the main checkout's: that one is
 * no loss. A path that is such a file itself is held already, by C9's last rule.
 */
export function keyFindings(
  task: KeyTask,
  paths: readonly string[],
): {holds: Hold[]; keys: ListedFile[]} {
  const holds: Hold[] = [];
  const keys: ListedFile[] = [];
  const {mainRoot, root, tracked} = task;
  const isKey = (file: FoundFile) =>
    isKeyFile(file.rel) &&
    !tracked.has(file.rel) &&
    !sameAsMain(root, mainRoot, file);
  for (const path of paths) {
    const listed = listFiles(root, path);
    if (!listed.ok) {
      holds.push(couldNotCheck('C9', `${path}: ${listed.error}`));
      continue;
    }
    const found = listed.value.filter(isKey);
    keys.push(...found.map(listedFile));
    if (found.length === 0 || found[0]?.rel === path) continue;
    holds.push(
      acceptableHold(
        'C9',
        `${path}/: ${HOLDS_KEYS}, which are never archived: ${firstFew(found.map((file) => file.rel))}`,
        found.map(lineOf),
      ),
    );
  }
  return {holds, keys};
}
