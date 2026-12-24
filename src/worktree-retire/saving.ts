/**
 * What is saved before a worktree goes, and the proof that each copy is good
 * (home-base-qxz04.31.2). Nothing here goes to Dropbox: everything lands in the
 * record's folder, and the beads files in $XDG_DATA_HOME/beads-backups.
 *
 *   - beads files, as before (copyBeads);
 *   - commits only git's private folder for it names: a ref for the newest of each
 *     line of them, under refs/retired-worktrees/<name>/<sha>, and git is asked
 *     whether those refs reach every one (M1);
 *   - an ACCEPTED uncommitted change: worktree-salvage's own save, so every
 *     changed and new file, every staged version, and the patch, each re-read;
 *   - the native files (contents.ts), under native/, links as links;
 *   - an accepted patch lint-staged set aside; the patch of a bun.lock;
 *   - tmp/ and the accepted ignored files, cloned to the archive (archive.ts).
 *
 * `stillSaved` is asked again after the second reading: a copy that no longer
 * equals its source keeps the worktree.
 */

import type {Manifest} from '../worktree-salvage/manifest';
import type {SaveSeams} from '../worktree-salvage/save';
import type {Measured} from '../worktree-salvage/status';
import type {BeadsFile, CopiedFile, WorktreeEvidence} from './evidence-types';
import type {Saved} from './record';

import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import {dirname, join} from 'path';

import {
  copyRegular,
  formatBytes,
  formatCount,
  saveCheckout,
  sha256OfFile,
} from '../worktree-salvage/save';
import {runGit} from '../worktree-salvage/status';
import {checkoutMatchesSave} from '../worktree-salvage/verify';
import {
  type Archived,
  archiveDiffers,
  type ArchivePlace,
  type ArchiveSeams,
  archiveWorktree,
  freeBytesAt,
} from './archive';
import {commitsNotIn, RETIRED_REFS} from './commits';
import {CHANGE_LIMIT_BYTES} from './evidence-types';
import {changeBytes} from './uncommitted';

/** Test seams. Production passes none. */
export interface SavingSeams extends ArchiveSeams {
  /** Copies one file and returns the bytes and sha256 it read. Default: worktree-salvage's copyRegular. */
  copyFile?: (
    source: string,
    dest: string,
    mode: number,
  ) => {bytes: number; sha256: string};
  /** worktree-salvage's own seams, for an accepted change. */
  salvage?: SaveSeams;
}

const FREE_SPACE_MARGIN = 16 * 1024 * 1024;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Null when `bytes` fit at `dir` with room to spare; else why not. */
function spaceProblem(
  dir: string,
  bytes: number,
  seams: SavingSeams,
): string | null {
  const free = (seams.freeBytes ?? freeBytesAt)(dir);
  if (free == null) return `the free space at ${dir} could not be measured`;
  return free < bytes + FREE_SPACE_MARGIN
    ? `${formatBytes(bytes)} to copy, but only ${formatBytes(free)} free at ${dir}`
    : null;
}

/** One verified copy: the copy's bytes and the source's, read again, equal what was read. */
function copyVerified(
  source: string,
  dest: string,
  label: string,
  seams: SavingSeams,
): Measured<{bytes: number; sha256: string}> {
  try {
    mkdirSync(dirname(dest), {recursive: true});
    const read = (seams.copyFile ?? copyRegular)(
      source,
      dest,
      lstatSync(source).mode,
    );
    const copied = sha256OfFile(dest);
    if (copied !== read.sha256) {
      return {
        error: `the copy of ${label} does not match what was read (sha256 ${copied.slice(0, 12)} against ${read.sha256.slice(0, 12)})`,
        ok: false,
      };
    }
    if (sha256OfFile(source) !== read.sha256) {
      return {error: `${label} changed while it was being copied`, ok: false};
    }
    return {ok: true, value: read};
  } catch (error) {
    return {error: `copying ${label} failed: ${messageOf(error)}`, ok: false};
  }
}

/**
 * Copy every beads file of `evidence` under `destDir`, verified. Never writes
 * into a directory that already exists.
 */
export function copyBeads(
  evidence: WorktreeEvidence,
  destDir: string,
  seams: SavingSeams = {},
): Measured<{bytes: number; files: BeadsFile[]; manifest: string | null}> {
  if (evidence.beads?.ok !== true) {
    return {error: 'the beads files were not listed', ok: false};
  }
  const files = evidence.beads.value;
  if (files.length === 0) {
    return {ok: true, value: {bytes: 0, files: [], manifest: null}};
  }
  const bytes = files.reduce((sum, file) => sum + file.bytes, 0);
  try {
    mkdirSync(dirname(destDir), {recursive: true});
    mkdirSync(destDir);
  } catch (error) {
    return {
      error: `cannot create ${destDir}: ${messageOf(error)}`,
      ok: false,
    };
  }
  const space = spaceProblem(destDir, bytes, seams);
  if (space != null) return {error: space, ok: false};
  const copied: BeadsFile[] = [];
  for (const file of files) {
    const read = copyVerified(
      join(evidence.path, file.path),
      join(destDir, file.path),
      file.path,
      seams,
    );
    if (!read.ok) return read;
    copied.push({...read.value, path: file.path});
  }
  const manifest = join(destDir, 'manifest.json');
  try {
    writeFileSync(
      manifest,
      `${JSON.stringify(
        {
          branch: evidence.branch,
          files: copied,
          head: evidence.head,
          worktree: evidence.path,
        },
        null,
        2,
      )}\n`,
      {flag: 'wx'},
    );
  } catch (error) {
    return {
      error: `writing ${manifest} failed: ${messageOf(error)}`,
      ok: false,
    };
  }
  return {ok: true, value: {bytes, files: copied, manifest}};
}

/** Copy one native file. Null when the copy equals what the evidence read, else why not. */
function copyNative(
  root: string,
  dir: string,
  file: CopiedFile,
  seams: SavingSeams,
): string | null {
  const source = join(root, file.path);
  const dest = join(dir, file.path);
  if (file.link != null) {
    try {
      mkdirSync(dirname(dest), {recursive: true});
      symlinkSync(file.link, dest);
      return readlinkSync(dest) === file.link &&
        readlinkSync(source) === file.link
        ? null
        : `the link ${file.path} changed after it was read`;
    } catch (error) {
      return `copying the link ${file.path} failed: ${messageOf(error)}`;
    }
  }
  const read = copyVerified(source, dest, file.path, seams);
  if (!read.ok) return read.error;
  return read.value.sha256 === file.sha256
    ? null
    : `${file.path} changed after it was read`;
}

/** Everything a save made, with what `stillSaved` needs to check it again. */
export interface Kept {
  /** Null: archiving is off. `made` null: there was nothing to archive. */
  archive: {made: Archived | null} | null;
  beads: BeadsFile[];
  bunLockDiff: string | null;
  change: Manifest | null;
  gitDir: string;
  saved: Saved;
}

/** A ref may not hold every character a folder name may; the sha keeps it unique. */
function refFor(name: string, sha: string): string {
  return `${RETIRED_REFS}/${name.replaceAll(/[^\w-]/gu, '-')}/${sha}`;
}

function refProblem(repoRoot: string, ref: string): string | null {
  const read = runGit(repoRoot, ['rev-parse', '--verify', '--quiet', ref]);
  if (!read.ok) return `${ref} cannot be read back: ${read.error}`;
  return ref.endsWith(`/${read.value.trim()}`)
    ? null
    : `${ref} names ${read.value.trim()}`;
}

/** Save what the evidence says must be saved. The first thing that fails ends it. */
export function saveWorktree(
  evidence: WorktreeEvidence,
  places: {
    /** Null: the user config turned archiving off. */
    archive: ArchivePlace | null;
    beads: string;
    folder: string;
    gitDir: string;
    repoRoot: string;
  },
  changeAccepted: boolean,
  seams: SavingSeams = {},
): Measured<Kept> {
  const {folder, gitDir, repoRoot} = places;
  const saved: Saved = {
    archive: null,
    beads: null,
    bunLock: null,
    change: null,
    native: null,
    privateFiles: [],
    refs: [],
  };
  let change: Manifest | null = null;

  if (evidence.ignored?.ok !== true) {
    return {error: 'the ignored files were not listed', ok: false};
  }
  // A file that can hold keys is copied nowhere, whatever folder it is in (A2).
  const keys = new Set(evidence.ignored.value.keys?.map((file) => file.path));
  const natives = evidence.ignored.value.copied.filter(
    (file) => !keys.has(file.path),
  );
  let bytes = [...evidence.privateFiles, ...natives].reduce(
    (sum, file) => sum + file.bytes,
    0,
  );
  if (changeAccepted) {
    if (evidence.uncommitted?.ok !== true || evidence.changes == null) {
      return {error: 'the uncommitted change was not read', ok: false};
    }
    const size = changeBytes(
      evidence.path,
      evidence.uncommitted.value,
      evidence.changes.diffBytes,
    );
    if (!size.ok) return size;
    if (size.value > CHANGE_LIMIT_BYTES) {
      return {
        error: `the uncommitted change is ${formatBytes(size.value)}, more than the ${formatBytes(CHANGE_LIMIT_BYTES)} this command copies before it discards one`,
        ok: false,
      };
    }
    bytes += size.value;
  }
  const space = spaceProblem(folder, bytes, seams);
  if (space != null) return {error: space, ok: false};

  if (changeAccepted) {
    const dir = join(folder, 'change');
    const result = saveCheckout({
      checkout: evidence.path,
      destination: {configFile: '', dir, source: 'flag'},
      includeIgnored: false,
      seams: {freeBytes: seams.freeBytes, ...seams.salvage},
    });
    if (result.kind !== 'saved') {
      return {
        error: `the uncommitted change could not be saved: ${result.kind === 'failed' ? result.reason : 'there was nothing to save'}`,
        ok: false,
      };
    }
    saved.change = result.stampDir;
    change = result.manifest;
  }
  if (natives.length > 0) {
    saved.native = join(folder, 'native');
    for (const file of natives) {
      const problem = copyNative(evidence.path, saved.native, file, seams);
      if (problem != null) return {error: problem, ok: false};
    }
  }
  for (const file of evidence.privateFiles) {
    const dest = join(folder, file.name);
    const read = copyVerified(join(gitDir, file.name), dest, file.name, seams);
    if (!read.ok) return read;
    if (read.value.sha256 !== file.sha256) {
      return {error: `${file.name} changed after it was read`, ok: false};
    }
    saved.privateFiles.push(dest);
  }
  if (evidence.bunLockDiff != null) {
    const dest = join(folder, 'bun.lock.patch');
    try {
      writeFileSync(dest, evidence.bunLockDiff, {flag: 'wx'});
      if (readFileSync(dest, 'utf-8') !== evidence.bunLockDiff) {
        return {error: `${dest} does not read back as written`, ok: false};
      }
    } catch (error) {
      return {error: `writing ${dest} failed: ${messageOf(error)}`, ok: false};
    }
    saved.bunLock = dest;
  }
  const beads = copyBeads(evidence, places.beads, seams);
  if (!beads.ok) {
    return {error: `the beads copy failed: ${beads.error}`, ok: false};
  }
  if (beads.value.files.length > 0) saved.beads = places.beads;

  // After everything that is quick to fail: this can read gigabytes.
  let archive: Kept['archive'] = null;
  if (places.archive != null) {
    const made = archiveWorktree(evidence, places.archive, seams);
    if (!made.ok) return made;
    archive = {made: made.value};
    if (made.value != null) {
      const {bytes: size, files, folder: at} = made.value;
      saved.archive = {bytes: size, files, folder: at};
    }
  }

  if (evidence.reflogOnly?.ok !== true || evidence.reflogTips == null) {
    return {error: 'the reflog commits were not listed', ok: false};
  }
  for (const sha of evidence.reflogTips) {
    const ref = refFor(evidence.name, sha);
    const made = runGit(repoRoot, ['update-ref', ref, sha]);
    if (!made.ok) return {error: `${ref}: ${made.error}`, ok: false};
    const problem = refProblem(repoRoot, ref);
    if (problem != null) return {error: problem, ok: false};
    saved.refs.push(ref);
  }
  const lost = commitsNotIn(repoRoot, evidence.reflogOnly.value, saved.refs);
  if (!lost.ok) return lost;
  if (lost.value.length > 0) {
    return {
      error: `no ref keeps ${formatCount(lost.value.length, 'commit')}, such as ${lost.value[0] ?? ''}`,
      ok: false,
    };
  }
  return {
    ok: true,
    value: {
      archive,
      beads: beads.value.files,
      bunLockDiff: evidence.bunLockDiff,
      change,
      gitDir,
      saved,
    },
  };
}

/** What no longer equals its copy. `now` is the second reading. Empty: all of it does. */
export function stillSaved(
  kept: Kept,
  now: WorktreeEvidence,
  repoRoot: string,
): string[] {
  const problems: string[] = [];
  const listed = now.beads?.ok === true ? now.beads.value : null;
  const paths = (files: readonly BeadsFile[]) =>
    files
      .map((file) => file.path)
      .sort()
      .join('\n');
  if (listed == null || paths(listed) !== paths(kept.beads)) {
    problems.push('the list of beads files changed after the copy');
  }
  const same = (path: string, sha256: string | null) => {
    try {
      return sha256OfFile(path) === sha256;
    } catch {
      return false;
    }
  };
  for (const file of kept.beads) {
    if (!same(join(now.path, file.path), file.sha256)) {
      problems.push(`${file.path} changed after the copy`);
    }
  }
  for (const file of now.privateFiles) {
    if (!same(join(kept.gitDir, file.name), file.sha256)) {
      problems.push(`${file.name} changed after the copy`);
    }
  }
  if (kept.change != null) {
    const match = checkoutMatchesSave(kept.change, now.path);
    if (!match.ok) {
      problems.push(`the saved change could not be compared: ${match.error}`);
    } else if (!match.value.matches) problems.push(...match.value.reasons);
  }
  if (kept.archive != null) {
    problems.push(...archiveDiffers(kept.archive.made, now));
  }
  for (const ref of kept.saved.refs) {
    const problem = refProblem(repoRoot, ref);
    if (problem != null) problems.push(problem);
  }
  return problems;
}
