/**
 * The shapes worktree-retire records and compares (home-base-qxz04.31, plan
 * schema 3). No reading happens here.
 *
 * A HOLD is a typed value, not only a sentence: which check, what it found,
 * and, for C6, C7, C9, C17 and C4's one set-aside patch only, an acceptKey. The
 * key is a hash of exactly what was found, so accepting it stops working when
 * what is there changes. No other check may be accepted, whatever Justin says
 * about one worktree.
 */

import type {Measured} from '../worktree-salvage/status';

import {createHash} from 'crypto';
import {z} from 'zod';

/** The checks of the design, C1 to C17, each with what it protects. */
export const CHECKS = {
  C1: 'identity',
  C10: 'can be deleted whole',
  C11: 'no process uses it',
  C12: 'no Claude session or agent',
  C13: 'nothing outside points into it',
  C14: 'idle',
  C15: 'no open request or question',
  C16: 'commits only its reflog names',
  C17: 'nobody recorded that they still need it',
  C2: 'commits are safe',
  C3: 'the branch names HEAD',
  C4: 'nothing in progress',
  C5: 'no hidden edits',
  C6: 'uncommitted files',
  C7: 'no repository inside',
  C8: 'submodules',
  C9: 'ignored files',
} as const;
export type CheckId = keyof typeof CHECKS;

const CHECK_IDS = Object.keys(CHECKS) as [CheckId, ...CheckId[]];

export const HoldSchema = z.object({
  /** A hash of what was found (see acceptableHold). Null: cannot be accepted. */
  acceptKey: z.string().nullable(),
  check: z.enum(CHECK_IDS),
  detail: z.string(),
});
export type Hold = z.infer<typeof HoldSchema>;

export function hold(check: CheckId, detail: string): Hold {
  return {acceptKey: null, check, detail};
}

/** A check that could not run is a hold that says so (critical rule 7). */
export function couldNotCheck(check: CheckId, error: string): Hold {
  return hold(check, `could not check (${CHECKS[check]}): ${error}`);
}

export function keyOf(parts: readonly string[]): string {
  const hash = createHash('sha256');
  for (const part of parts) hash.update(`${part.length}:${part}`);
  return hash.digest('hex').slice(0, 16);
}

/** A hold Justin may accept: `found` is everything the key must vouch for. */
export function acceptableHold(
  check: 'C17' | 'C4' | 'C6' | 'C7' | 'C9',
  detail: string,
  found: readonly string[],
): Hold {
  return {acceptKey: keyOf([check, detail, ...found]), check, detail};
}

/**
 * One key for a whole worktree (`--accept <repo>/<name>=<key>`): set only when
 * every hold on it can be accepted, and made of all of their keys.
 */
export function combinedAcceptKey(holds: readonly Hold[]): string | null {
  const keys = holds.map((entry) => entry.acceptKey);
  return keys.length === 0 || keys.includes(null)
    ? null
    : keyOf(keys.map(String).sort());
}

function measured<T extends z.ZodTypeAny>(value: T) {
  return z.discriminatedUnion('ok', [
    z.object({error: z.string(), ok: z.literal(false)}),
    z.object({ok: z.literal(true), value}),
  ]);
}

/** One file that goes with no copy. */
const ListedFileSchema = z.object({
  bytes: z.number(),
  date: z.string(),
  path: z.string(),
});
export type ListedFile = z.infer<typeof ListedFileSchema>;

/** Files under one ignored path: how many, how big, and a hash of the list. */
const FolderFactsSchema = z.object({
  bytes: z.number(),
  /** Hash over every file's path, bytes, mtime and ctime. */
  digest: z.string(),
  files: z.number(),
  path: z.string(),
});
export type FolderFacts = z.infer<typeof FolderFactsSchema>;

/**
 * The most that is copied out of one worktree: of an accepted change, which is
 * discarded as junk, and of the native files. More is looked at by hand.
 */
export const CHANGE_LIMIT_BYTES = 20 * 1024 * 1024;

/** One file that is copied before the worktree goes, with the bytes it must have. */
const CopiedFileSchema = z.object({
  bytes: z.number(),
  /** A link's target; null for a file. */
  link: z.string().nullable(),
  /** Relative to the worktree root. */
  path: z.string(),
  /** Null for a link. */
  sha256: z.string().nullable(),
});
export type CopiedFile = z.infer<typeof CopiedFileSchema>;

/** One line that is equal only when the file still is. */
export function copiedLine(file: CopiedFile): string {
  return `${file.path} ${file.sha256 ?? `-> ${file.link ?? ''}`}`;
}

/** C9: every ignored path in exactly one class. */
export const IgnoredSchema = z.object({
  /** Under `.beads/`: copied before removal, or an old snapshot (see `beads`). */
  beads: z.array(z.string()),
  /** Files in rebuildable folders that are copied first (R2). */
  copied: z.array(CopiedFileSchema),
  /** The user config's `generated` list names it. Not saved. */
  declared: z.array(FolderFactsSchema),
  /** Holds no files, so nothing is lost. */
  empty: z.array(z.string()),
  /** Each one is a C9 hold. The size of the whole path; null when it was not read. */
  held: z.array(
    z.object({
      bytes: z.number().nullable(),
      detail: z.string(),
      /** As in a tmp/; not there when it was not read, or in an older plan. */
      digest: z.string().optional(),
      files: z.number().nullable(),
      path: z.string(),
    }),
  ),
  /** Every file equals the main checkout's file at the same path. */
  identical: z.array(z.string()),
  /**
   * Files that can hold keys, in what would be archived (A2): never copied there. Not
   * in a plan or a record from before home-base-qxz04.31.12.
   */
  keys: z.array(ListedFileSchema).optional(),
  /**
   * `why` is the evidence beside it. `list` names the test results in it. What a
   * person may have written there is in `copied`.
   */
  rebuildable: z.array(
    z.object({
      list: z.array(ListedFileSchema),
      path: z.string(),
      why: z.string(),
    }),
  ),
  /** A tmp/ in a worktree Claude Code made: deletable. Every file is listed. */
  tmp: z.array(
    FolderFactsSchema.extend({
      list: z.array(ListedFileSchema),
    }),
  ),
});
export type IgnoredClasses = z.infer<typeof IgnoredSchema>;

export const BeadsFileSchema = z.object({
  bytes: z.number(),
  /** Relative to the worktree root, e.g. `.beads/beads.db`. */
  path: z.string(),
  /** Recorded for the DB files (`*.db`, `-wal`, `-shm`); null for the rest. */
  sha256: z.string().nullable(),
});
export type BeadsFile = z.infer<typeof BeadsFileSchema>;

export const SubmoduleSchema = z.object({
  detail: z.string(),
  head: z.string().nullable(),
  initialized: z.boolean(),
  /** With `plan --idle`: the newest file read in it, below the worktree root (C14). */
  newest: z.object({ms: z.number(), what: z.string()}).optional(),
  path: z.string(),
  /**
   * The test results in its folders that can be made again, below the worktree root:
   * they go unsaved. Not there without any, nor before home-base-qxz04.31.13.
   */
  results: z.array(ListedFileSchema).optional(),
  /** Files in the folder of a submodule nobody initialised: git never names them. */
  strays: z.array(z.string()),
  /** Initialized, clean, pushed, and nothing ignored inside that would hold. */
  verified: z.boolean(),
});
export type SubmoduleState = z.infer<typeof SubmoduleSchema>;

export const IDENTITIES = [
  'linked worktree',
  'main checkout',
  'not a worktree of this repo',
  'directory is gone',
  /** git's list still has it, its folder is there, and its .git file is not. */
  'half removed',
] as const;

/** C6: the change a hold is about, for whoever judges it. */
export const ChangesSchema = z.object({
  /** Tracked files against HEAD, as a patch: the first 200 kB. */
  diff: z.string(),
  diffBytes: z.number(),
  diffCut: z.boolean(),
  /**
   * For each changed path that still has content: is exactly that content
   * already somewhere in main's history? For whoever judges the change; it is no
   * verdict, and an error here holds nothing.
   */
  inMain: measured(z.array(z.object({inMain: z.boolean(), path: z.string()}))),
  untracked: z.array(z.object({bytes: z.number(), path: z.string()})),
});
export type Changes = z.infer<typeof ChangesSchema>;

/** A file in git's private folder that is copied before an accepted removal (C4). */
export const PrivateFileSchema = z.object({
  bytes: z.number(),
  name: z.string(),
  sha256: z.string(),
});
export type PrivateFile = z.infer<typeof PrivateFileSchema>;

/** Why its commits are safe (C2), or that they are not. */
export const CommitsSchema = z.object({
  detail: z.string(),
  kind: z.enum(['in main', 'content in main', 'on the remote', 'nowhere']),
});
export type CommitsState = z.infer<typeof CommitsSchema>;

/**
 * What finish-one.ts must do before the removal: keep the patch of a bun.lock
 * that `bun install` rewrote, keep the commits only a reflog names, clear a dead
 * session's lock. None of them is a hold.
 */
export const PreparationSchema = z.object({
  detail: z.string(),
  kind: z.enum(['drop bun.lock change', 'keep commits', 'clear stale lock']),
});
export type Preparation = z.infer<typeof PreparationSchema>;

export const VERDICTS = ['eligible', 'held'] as const;

export const EvidenceSchema = z.object({
  /** One key for all of its holds; null when one of them cannot be accepted. */
  acceptKey: z.string().nullable(),
  beads: measured(z.array(BeadsFileSchema)).nullable(),
  branch: z.string().nullable(),
  /** The patch of a bun.lock that `bun install` rewrote; null when it did not. */
  bunLockDiff: z.string().nullable(),
  /** What a C6 hold is about; null without one. */
  changes: ChangesSchema.nullable(),
  commits: measured(CommitsSchema).nullable(),
  head: z.string().nullable(),
  holds: z.array(HoldSchema),
  identity: z.enum(IDENTITIES),
  /** `plan --idle` only (C14): when it was last worked in, and by what sign. */
  idle: measured(z.object({at: z.string(), what: z.string()})).nullable(),
  ignored: measured(IgnoredSchema).nullable(),
  /** Registered worktrees below it, of any repo in ~/Dev, as `<repo>/<name>` (K1). */
  inside: z.array(z.string()),
  name: z.string(),
  /** Worth knowing and no reason to keep it: a stash entry, what lies in tmp/. */
  notes: z.array(z.string()),
  path: z.string(),
  preparations: z.array(PreparationSchema),
  /** Edits lint-staged set aside in git's private folder (C4). */
  privateFiles: z.array(PrivateFileSchema),
  /** C16: commits that only git's private folder for this worktree still names. */
  reflogOnly: measured(z.array(z.string())).nullable(),
  /** The newest of them, one ref each (ReflogOnly in commits.ts). Null: not read. */
  reflogTips: z.array(z.string()).nullable().default(null),
  submodules: measured(z.array(SubmoduleSchema)).nullable(),
  transcripts: z.object({dir: z.string(), files: measured(z.number())}),
  uncommitted: measured(z.array(z.string())).nullable(),
  verdict: z.enum(VERDICTS),
});
export type WorktreeEvidence = z.infer<typeof EvidenceSchema>;

/** The evidence before the verdict is worked out from it. */
export type Findings = Omit<WorktreeEvidence, 'acceptKey' | 'verdict'>;

/** The verdict is worked out here and nowhere else. */
export function withVerdict(findings: Findings): WorktreeEvidence {
  return {
    ...findings,
    acceptKey: combinedAcceptKey(findings.holds),
    verdict: findings.holds.length > 0 ? 'held' : 'eligible',
  };
}

function show<T>(reading: Measured<T> | null, describe: (value: T) => string) {
  if (reading == null) return 'not read';
  return reading.ok ? describe(reading.value) : `unknown (${reading.error})`;
}

function listOrNone(items: readonly string[]): string {
  return items.length === 0 ? 'none' : items.join('\n');
}

function resultLines(files: readonly ListedFile[]): string[] {
  return files.map((file) => `${file.path} ${file.bytes} ${file.date}`);
}

/** The submodules, in lines that are equal only while each is as it was read. */
export function submoduleLines(states: readonly SubmoduleState[]): string[] {
  return states.flatMap((state) => [
    `${state.path} at ${state.head ?? '?'}: ${state.detail}`,
    ...resultLines(state.results ?? []),
  ]);
}

function folders(items: readonly FolderFacts[]): string {
  return listOrNone(
    items.map((item) => `${item.path} ${item.files} files ${item.digest}`),
  );
}

/**
 * The evidence as one flat record of strings. `run` reads the worktree again
 * and skips it when any field differs from the plan's. A failed reading shows
 * as `unknown (…)`, so it never equals a clean one. Deliberately absent: the
 * size of rebuildable folders, the beads files and the transcripts, which are
 * not evidence that work would be lost.
 */
export function recheckKey(evidence: WorktreeEvidence): Record<string, string> {
  return {
    'accept key': evidence.acceptKey ?? 'none',
    branch: evidence.branch ?? '(detached)',
    'bun.lock change': evidence.bunLockDiff ?? 'none',
    commits: show(evidence.commits, (state) => state.kind),
    head: evidence.head ?? '(none)',
    holds: listOrNone(
      evidence.holds.map((entry) => `${entry.check}: ${entry.detail}`),
    ),
    identity: evidence.identity,
    'ignored, copied': show(evidence.ignored, (classes) =>
      listOrNone(classes.copied.map(copiedLine)),
    ),
    'ignored, held': show(evidence.ignored, (classes) =>
      listOrNone(
        classes.held.map((entry) => `${entry.path} (${entry.detail})`),
      ),
    ),
    'ignored, not saved': show(evidence.ignored, (classes) =>
      listOrNone([
        folders([...classes.tmp, ...classes.declared]),
        ...classes.rebuildable.flatMap((entry) => resultLines(entry.list)),
      ]),
    ),
    path: evidence.path,
    preparations: listOrNone(
      evidence.preparations.map((entry) => `${entry.kind}: ${entry.detail}`),
    ),
    'reflog-only commits': show(evidence.reflogOnly, listOrNone),
    submodules: show(evidence.submodules, (states) =>
      listOrNone(submoduleLines(states)),
    ),
    uncommitted: show(evidence.uncommitted, listOrNone),
  };
}

/** Each field that differs, as `field: was …, now …`. Empty when nothing changed. */
export function recheckDifferences(
  planned: WorktreeEvidence,
  now: WorktreeEvidence,
): string[] {
  const before = recheckKey(planned);
  const after = recheckKey(now);
  return Object.keys(before)
    .filter((field) => before[field] !== after[field])
    .map(
      (field) =>
        `${field}: was ${JSON.stringify(before[field])}, now ${JSON.stringify(after[field])}`,
    );
}
