/**
 * THE RECORD of one removal (home-base-qxz04.31, design RECORD), at
 * $XDG_STATE_HOME/worktree-retire/removed/<repo>/<stamp>-<name>.json, with a
 * folder of the same name beside it for what was saved.
 *
 * It is written BEFORE the removal, in state `removing`, with everything needed
 * to bring the worktree back, and completed after it. So a process killed at any
 * point leaves a record that is true: `removing` says only that a removal was
 * about to start, and record-truth.ts reads the disk for what became of it. Every
 * write is a new file renamed into place, so a record is whole or not there.
 */

import type {Measured} from '../worktree-salvage/status';

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'fs';
import {basename, dirname, join} from 'path';
import {z} from 'zod';

import {isAbsent} from '../tree-walk';
import {runGit} from '../worktree-salvage/status';
import {EvidenceSchema, HoldSchema} from './evidence-types';
import {nameKey} from './names';

export const RECORD_SCHEMA_VERSION = 3;

const SavedSchema = z.object({
  /**
   * tmp/ and the accepted files, cloned to `folder`/files (archive.ts). Null: there
   * were none, or archiving is off. Not in a record from before home-base-qxz04.31.12.
   */
  archive: z
    .object({bytes: z.number(), files: z.number(), folder: z.string()})
    .nullable()
    .default(null),
  /** The folder with the copied beads files; null when there were none. */
  beads: z.string().nullable(),
  /** The patch of the bun.lock that `bun install` rewrote. */
  bunLock: z.string().nullable(),
  /** The worktree-salvage save of an accepted uncommitted change. */
  change: z.string().nullable(),
  /** The folder with the native files, at their paths; null when there were none. */
  native: z.string().nullable(),
  /** Copies of files from git's private folder. */
  privateFiles: z.array(z.string()),
  /** refs/retired-worktrees/… that reach every commit of the evidence's reflogOnly. */
  refs: z.array(z.string()),
});
export type Saved = z.infer<typeof SavedSchema>;

export const RecordSchema = z.object({
  /** Holds that were accepted, and in whose words. */
  accepted: z.array(z.object({hold: HoldSchema, why: z.string()})),
  branch: z.string().nullable(),
  /** `finish`, `sweep` or `run`. */
  command: z.string(),
  endedAt: z.string().nullable(),
  /** What was read. The file lists of tmp/ are in `notSaved` instead. */
  evidence: EvidenceSchema,
  /** Why --force was passed; null when it was not. */
  forced: z.string().nullable(),
  head: z.string(),
  name: z.string(),
  /** What no command below brings back, one line each. */
  notBack: z.array(z.string()),
  /** Every file that went without a copy, but what can be made again. Not what is archived. */
  notSaved: z.array(
    z.object({bytes: z.number(), date: z.string(), path: z.string()}),
  ),
  path: z.string(),
  reason: z.string().nullable(),
  repoName: z.string(),
  repoRoot: z.string(),
  /** Shell commands, in order, that bring the worktree back. One with # is a remark. */
  restore: z.array(z.string()),
  saved: SavedSchema,
  schema: z.literal(RECORD_SCHEMA_VERSION),
  /** The commit of that SDK (sdkCommitAt); null when it is not known. */
  sdkCommit: z.string().nullable().default(null),
  /** The SDK that made the copies: an older one may bring back less (L7). */
  sdkVersion: z.string(),
  startedAt: z.string(),
  state: z.enum(['failed', 'not removed', 'removed', 'removing']),
});
export type RetireRecord = z.infer<typeof RecordSchema>;

const FULL_SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u;

/**
 * The home-base commit of the SDK at `root` (M6): two commits can carry one version.
 * A published SDK has it in .published-from, which sdk-publish writes. Else git says
 * it, when it tracks that very package.json: around an SDK in node_modules git
 * would name the commit of another repo. Null: not known.
 */
export function sdkCommitAt(root: string): string | null {
  const file = join(root, '.published-from');
  try {
    if (!isAbsent(file)) {
      const from = JSON.parse(readFileSync(file, 'utf-8')) as {
        homeBaseSha?: unknown;
      } | null;
      const sha = from?.homeBaseSha;
      return typeof sha === 'string' && FULL_SHA.test(sha) ? sha : null;
    }
  } catch {
    return null;
  }
  const own = runGit(root, ['ls-files', '--error-unmatch', 'package.json']);
  const head = runGit(root, ['rev-parse', '--verify', 'HEAD']);
  const changed = runGit(root, ['status', '--porcelain', '--', '.']);
  if (!own.ok || !head.ok || !changed.ok) return null;
  return `${head.value.trim()}${changed.value === '' ? '' : ', and changes in no commit'}`;
}

export interface RecordPlace {
  file: string;
  /** For what is saved. Made here, new and empty. */
  folder: string;
}

export function recordsDir(stateDir: string): string {
  return join(stateDir, 'removed');
}

/**
 * Claim a name nobody has used: `<stamp>-<name>`, else `-2`, `-3`… `mkdir`
 * without `recursive` is the claim, so an existing record folder, or another run
 * in the same second, never shares one. THROWS when the folder cannot be made.
 */
export function claimRecord(
  stateDir: string,
  repoName: string,
  name: string,
  stamp: string,
): RecordPlace {
  const dir = join(recordsDir(stateDir), repoName);
  mkdirSync(dir, {recursive: true});
  for (let attempt = 1; attempt < 1000; attempt += 1) {
    const stem = `${stamp}-${name}${attempt === 1 ? '' : `-${attempt}`}`;
    const file = join(dir, `${stem}.json`);
    if (existsSync(file)) continue;
    try {
      mkdirSync(join(dir, stem));
      return {file, folder: join(dir, stem)};
    } catch (error) {
      if ((error as {code?: unknown}).code !== 'EEXIST') throw error;
    }
  }
  throw new Error(`no free record name for ${name} under ${dir}`);
}

/** Write it whole or not at all, and read it back. THROWS when it cannot be written. */
export function writeRecord(file: string, record: RetireRecord): void {
  const text = `${JSON.stringify(record)}\n`;
  const temporary = `${file}.${process.pid}.new`;
  writeFileSync(temporary, text);
  if (readFileSync(temporary, 'utf-8') !== text) {
    throw new Error(`${temporary} does not read back as it was written`);
  }
  renameSync(temporary, file);
}

export function readRecord(file: string): Measured<RetireRecord> {
  try {
    const parsed = RecordSchema.safeParse(
      JSON.parse(readFileSync(file, 'utf-8')),
    );
    return parsed.success
      ? {ok: true, value: parsed.data}
      : {
          error: `${file} is not a record: ${parsed.error.issues[0]?.message ?? ''}`,
          ok: false,
        };
  } catch (error) {
    return {error: `${file}: ${String(error)}`, ok: false};
  }
}

/** Every record file, oldest first, and every folder that a run left without one. */
export function listRecords(stateDir: string): Measured<{
  files: string[];
  unfinished: string[];
}> {
  const root = recordsDir(stateDir);
  const files: string[] = [];
  const unfinished: string[] = [];
  try {
    // A folder that cannot be reached is not one where nothing was removed (L12).
    if (isAbsent(root)) return {ok: true, value: {files, unfinished}};
    for (const repo of readdirSync(root)) {
      // A record is a file, and what was saved is a folder: a worktree may be
      // called v1.json, and then its folder looks like a record (K10).
      const entries = readdirSync(join(root, repo), {withFileTypes: true});
      const records = new Set(
        entries
          .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
          .map((entry) => entry.name),
      );
      files.push(...[...records].map((name) => join(root, repo, name)));
      unfinished.push(
        ...entries
          .filter(
            (entry) =>
              entry.isDirectory() && !records.has(`${entry.name}.json`),
          )
          .map((entry) => join(root, repo, entry.name)),
      );
    }
  } catch (error) {
    return {error: String(error), ok: false};
  }
  const stem = (path: string) => path.slice(path.lastIndexOf('/') + 1);
  const byStem = (a: string, b: string) => (stem(a) < stem(b) ? -1 : 1);
  return {
    ok: true,
    value: {files: files.sort(byStem), unfinished: unfinished.sort(byStem)},
  };
}

/**
 * Why each record that may be about this worktree does not read (M4); none when all
 * of them do. Such a record may say that the worktree was removed, and it is there
 * again because somebody brought it back, so while it does not read nobody takes the
 * worktree. All that is known of it is where it lies: its folder is the repo's name,
 * and its file name holds the worktree's. A longer name that holds this one counts.
 */
export function unreadRecordsOf(
  files: readonly string[],
  repoName: string,
  name: string,
): string[] {
  return files
    .filter(
      (file) =>
        nameKey(basename(dirname(file))) === nameKey(repoName) &&
        nameKey(basename(file)).includes(nameKey(name)),
    )
    .flatMap((file) => {
      const read = readRecord(file);
      return read.ok ? [] : [read.error];
    });
}

export interface RemovedBefore {
  /** The record. */
  file: string;
  path: string;
  startedAt: string;
  /** `<repo>/<name>`. */
  worktree: string;
}

/**
 * Every removal a run confirmed, newest first, and each record that did not read. An
 * error: the records could not be listed, so nobody knows what was removed.
 */
export function removedWorktrees(stateDir: string): Measured<{
  files: string[];
  problems: string[];
  removed: RemovedBefore[];
}> {
  const listed = listRecords(stateDir);
  if (!listed.ok) return listed;
  const problems: string[] = [];
  const removed: RemovedBefore[] = [];
  for (const file of listed.value.files) {
    const read = readRecord(file);
    if (!read.ok) problems.push(read.error);
    else if (read.value.state === 'removed') {
      const {name, path, repoName, startedAt} = read.value;
      removed.push({file, path, startedAt, worktree: `${repoName}/${name}`});
    }
  }
  return {
    ok: true,
    value: {
      files: listed.value.files,
      problems,
      removed: removed.sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1)),
    },
  };
}
