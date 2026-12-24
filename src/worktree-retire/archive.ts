/**
 * THE ARCHIVE (home-base-qxz04.31.12, A0 to A5): before a worktree goes, its tmp/
 * folders and every ignored path whose hold was accepted are cloned to
 *
 *   <archive>/<repo>/<worktree>/<stamp>/   files/, README.txt, SHA256SUMS, archive.json
 *
 * LOCAL ONLY. Browser screenshots in a tmp/ can show Justin's accounts, so nothing of
 * this goes to Dropbox, and files that can hold keys are never copied (key-files.ts).
 *
 * CLONES, never copies: one clonefile call for each file shares its blocks with the
 * original, so gigabytes take no space until the worktree is deleted. Where a clone
 * cannot be made there is no archive, and the worktree stays (A3).
 *
 * NOTHING HERE DELETES ANYTHING. A folder is written as <stamp>.partial and gets its
 * name when every copy was read back; one of a failed run stays, and is named.
 *
 * WHETHER IT IS ARCHIVED ALREADY is read from the bytes alone (A5): every file of the
 * earlier folder and of the worktree is hashed now. SHA256SUMS and archive.json are
 * written for people and for the index page, and are never evidence.
 */

import type {Measured} from '../worktree-salvage/status';
import type {Hold, IgnoredClasses, WorktreeEvidence} from './evidence-types';

import {dlopen, FFIType, ptr} from 'bun:ffi';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  renameSync,
  statfsSync,
  utimesSync,
  writeFileSync,
} from 'fs';
import {dirname, join, resolve} from 'path';

import {formatBytes, formatCount, sha256OfFile} from '../worktree-salvage/save';
import {runGit} from '../worktree-salvage/status';
import {
  type ArchiveRow,
  type ArchiveRowFile,
  sortOf,
  writeIndex,
} from './archive-index';
import {isUnder, repositoryOf, withoutSlash} from './contents';
import {assertUnderInterlock} from './interlock';
import {keysOf} from './key-files';

export interface ArchivePlace {
  repoName: string;
  /** The archive's own top folder. */
  root: string;
  stamp: string;
}

/** Test seams. Production passes none. */
export interface ArchiveSeams {
  /** Clones one file or link. THROWS when it cannot. Default: clonefile(2). */
  cloneFile?: (from: string, to: string) => void;
  /** Free bytes at a directory, or null when unknown. Default: statfs. */
  freeBytes?: (dir: string) => number | null;
}

/** Below this much free space nothing is cloned: every program needs some of it. */
export const ARCHIVE_MIN_FREE = 1e9;

export function freeBytesAt(dir: string): number | null {
  try {
    const stats = statfsSync(dir);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return null;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ── What is archived ─────────────────────────────────────────────────────────

/**
 * The top folders and files that are archived: every tmp/, every path with a C9 hold,
 * and every repository whose C7 hold a key can accept. Asked of a worktree that goes,
 * so each of those holds was accepted. Not what can be made again, nor what the user
 * config calls generated (A2).
 */
export function archivedPaths(
  {held, tmp}: Pick<IgnoredClasses, 'held' | 'tmp'>,
  holds: readonly Hold[],
): string[] {
  const all = new Set([
    ...[...tmp, ...held].map((entry) => withoutSlash(entry.path)),
    ...holds.map(repositoryOf).filter((path) => path != null),
  ]);
  return [...all]
    .filter(
      (path) => ![...all].some((one) => one !== path && isUnder(path, one)),
    )
    .sort();
}

interface Entry {
  bytes: number;
  ctimeMs: number;
  kind: 'file' | 'folder' | 'link' | 'other';
  mode: number;
  mtimeMs: number;
  rel: string;
  target: string | null;
}

/** All of `paths` below `root`, and the folders they lie in; a folder before what is in it. THROWS. */
function entriesOf(root: string, paths: readonly string[]): Entry[] {
  const found = new Map<string, Entry>();
  const add = (rel: string) => {
    const path = join(root, rel);
    const stat = lstatSync(path);
    const kind = stat.isDirectory()
      ? 'folder'
      : stat.isFile()
        ? 'file'
        : stat.isSymbolicLink()
          ? 'link'
          : 'other';
    found.set(rel, {
      bytes: stat.size,
      ctimeMs: stat.ctimeMs,
      kind,
      mode: stat.mode & 0o777,
      mtimeMs: stat.mtimeMs,
      rel,
      target: kind === 'link' ? readlinkSync(path) : null,
    });
    return kind;
  };
  const walk = (rel: string) => {
    if (add(rel) !== 'folder') return;
    for (const name of readdirSync(join(root, rel))) walk(`${rel}/${name}`);
  };
  for (const path of paths) {
    for (let at = dirname(path); at !== '.'; at = dirname(at)) add(at);
    walk(path);
  }
  return [...found.values()].sort((a, b) => (a.rel < b.rel ? -1 : 1));
}

interface Originals {
  /** Folders, files and links. */
  entries: Entry[];
  /** Files that can hold keys: never copied. */
  keys: string[];
  /** Sockets, pipes and devices: there is nothing in them to copy. */
  others: string[];
}

/** What of the worktree has to be in its archive. THROWS when a folder does not read. */
function originalsOf(evidence: WorktreeEvidence): Originals {
  if (evidence.ignored?.ok !== true) {
    throw new Error('the ignored files were not listed');
  }
  const {value} = evidence.ignored;
  const keys = new Set(keysOf(value).map((file) => file.path));
  const paths = archivedPaths(value, evidence.holds);
  const all = entriesOf(
    evidence.path,
    paths.filter((path) => !keys.has(path)),
  ).filter((entry) => !keys.has(entry.rel));
  return {
    entries: all.filter((entry) => entry.kind !== 'other'),
    keys: [...keys].filter((key) => paths.some((path) => isUnder(key, path))),
    others: all
      .filter((entry) => entry.kind === 'other')
      .map((entry) => entry.rel),
  };
}

const isContent = (entry: Entry) => entry.kind !== 'folder';

function sumsOf(
  root: string,
  entries: readonly Entry[],
): ReadonlyMap<string, string> {
  return new Map(
    entries
      .filter((entry) => entry.kind === 'file')
      .map(({rel}) => [rel, sha256OfFile(join(root, rel))]),
  );
}

function shapeOf({bytes, kind, rel, target}: Entry): string {
  return kind === 'link'
    ? `the link ${rel} to ${target ?? ''}`
    : `the ${kind} ${rel}${kind === 'folder' ? '' : ` of ${bytes} bytes`}`;
}

/**
 * What differs between the originals and the files/ of `folder`, in both directions:
 * names, kinds, sizes, links, and when those agree the sha256 of every file, read now.
 * Empty: they hold the same bytes. THROWS when a file of either does not read.
 */
function differences(
  entries: readonly Entry[],
  sums: ReadonlyMap<string, string>,
  folder: string,
): string[] {
  const files = join(folder, 'files');
  const copies = entriesOf(files, readdirSync(files));
  const mine = new Set(entries.map(shapeOf));
  const theirs = new Set(copies.map(shapeOf));
  const shapes = [
    ...[...mine]
      .filter((shape) => !theirs.has(shape))
      .map((shape) => `${shape} is not in the archive`),
    ...[...theirs]
      .filter((shape) => !mine.has(shape))
      .map((shape) => `${shape} is only in the archive`),
  ];
  if (shapes.length > 0) return shapes;
  return [...sumsOf(files, copies)]
    .filter(([rel, sum]) => sums.get(rel) !== sum)
    .map(([rel]) => `${rel} has other bytes in the archive`);
}

/** The earlier archive with exactly these bytes, or null. One that does not read is none. */
function sameArchive(
  dir: string,
  entries: readonly Entry[],
  sums: ReadonlyMap<string, string>,
): string | null {
  if (!existsSync(dir)) return null;
  for (const name of readdirSync(dir).sort()) {
    const folder = join(dir, name);
    if (name.endsWith('.partial') || !existsSync(join(folder, 'files'))) {
      continue;
    }
    try {
      if (differences(entries, sums, folder).length === 0) return folder;
    } catch {
      // Then nobody knows what is in it, and a new one is made.
    }
  }
  return null;
}

// ── Cloning ──────────────────────────────────────────────────────────────────

const CLONE_NOFOLLOW = 1;

/**
 * clonefile(2). The library is loaded HERE and never at the top of the module: that
 * would break every command of the SDK on Linux (A3).
 */
function loadClone(): (from: string, to: string) => void {
  const {symbols} = dlopen('libSystem.dylib', {
    clonefile: {
      args: [FFIType.ptr, FFIType.ptr, FFIType.u32],
      returns: FFIType.i32,
    },
  });
  return (from, to) => {
    const source = Buffer.from(`${from}\0`);
    const target = Buffer.from(`${to}\0`);
    if (symbols.clonefile(ptr(source), ptr(target), CLONE_NOFOLLOW) !== 0) {
      throw new Error(`macOS refused to clone ${from}`);
    }
  };
}

function spaceProblem(dir: string, seams: ArchiveSeams): string | null {
  const free = (seams.freeBytes ?? freeBytesAt)(dir);
  if (free == null) return `the free space at ${dir} could not be measured`;
  return free < ARCHIVE_MIN_FREE
    ? `only ${formatBytes(free)} are free at ${dir}, and it needs ${formatBytes(ARCHIVE_MIN_FREE)}`
    : null;
}

/** Why nothing can be cloned from `from` into `root`; null when nothing is known against it. */
function cloneProblem(
  from: string,
  root: string,
  seams: ArchiveSeams,
): string | null {
  if (process.platform !== 'darwin') {
    return 'files can be cloned only on macOS';
  }
  let there = root;
  while (!existsSync(there)) there = dirname(there);
  if (lstatSync(from).dev !== lstatSync(resolve(there, '.')).dev) {
    return `${root} is on another volume, where nothing can be cloned to`;
  }
  return spaceProblem(there, seams);
}

// ── Before: what would be archived ───────────────────────────────────────────

export interface ArchiveOutlook {
  bytes: number;
  /** Files and links. */
  files: number;
  /** The folder that holds exactly these bytes already; null when a new one is made. */
  found: string | null;
  /** Where the archives of this worktree are. */
  place: string;
}

interface Looked extends Originals {
  outlook: ArchiveOutlook;
  sums: ReadonlyMap<string, string>;
}

function look(
  evidence: WorktreeEvidence,
  {repoName, root}: Pick<ArchivePlace, 'repoName' | 'root'>,
): Measured<Looked | null> {
  assertUnderInterlock(root);
  try {
    const originals = originalsOf(evidence);
    const contents = originals.entries.filter(isContent);
    if (contents.length === 0) return {ok: true, value: null};
    const sums = sumsOf(evidence.path, originals.entries);
    const place = join(root, repoName, evidence.name);
    return {
      ok: true,
      value: {
        ...originals,
        outlook: {
          bytes: contents.reduce((sum, entry) => sum + entry.bytes, 0),
          files: contents.length,
          found: sameArchive(place, originals.entries, sums),
          place,
        },
        sums,
      },
    };
  } catch (error) {
    return {
      error: `what has to be archived first could not be read: ${messageOf(error)}`,
      ok: false,
    };
  }
}

/** Read-only, for a dry run and the page. Null: there is nothing to archive. */
export function archiveOutlook(
  evidence: WorktreeEvidence,
  place: Pick<ArchivePlace, 'repoName' | 'root'>,
  seams: ArchiveSeams = {},
): Measured<ArchiveOutlook | null> {
  const looked = look(evidence, place);
  if (!looked.ok || looked.value == null) return looked as Measured<null>;
  const {outlook} = looked.value;
  const problem =
    outlook.found == null
      ? cloneProblem(evidence.path, place.root, seams)
      : null;
  return problem == null
    ? {ok: true, value: outlook}
    : {error: `it cannot be archived: ${problem}`, ok: false};
}

// ── The archive itself ───────────────────────────────────────────────────────

export interface Archived {
  bytes: number;
  files: number;
  folder: string;
  /** Why the index page could not be made again; null when it was, or need not be. */
  indexProblem: string | null;
  /** Every file and link that is in it, relative to the worktree. */
  paths: ReadonlySet<string>;
}

/** The first of `<stamp>`, `<stamp>-2`, … that nobody used. Made here, as .partial. */
function claimFolder(dir: string, stamp: string): string {
  mkdirSync(dir, {recursive: true});
  for (let attempt = 1; attempt < 1000; attempt += 1) {
    const folder = join(dir, attempt === 1 ? stamp : `${stamp}-${attempt}`);
    if (existsSync(folder)) continue;
    try {
      mkdirSync(`${folder}.partial`);
      return folder;
    } catch (error) {
      if ((error as {code?: unknown}).code !== 'EEXIST') throw error;
    }
  }
  throw new Error(`no free name for an archive in ${dir}`);
}

/** Every field of the originals that a change would move. */
function stateOf(entries: readonly Entry[]): string {
  return JSON.stringify(
    entries.map((entry) => ({
      ...entry,
      // A folder's own size says nothing, and its names are entries of their own.
      bytes: entry.kind === 'folder' ? 0 : entry.bytes,
    })),
  );
}

/** Which copies have another name, size, mode or date than their original. */
function unlikeOriginals(entries: readonly Entry[], files: string): string[] {
  const copies = new Map(
    entriesOf(files, readdirSync(files)).map((entry) => [entry.rel, entry]),
  );
  const unlike = entries.filter((entry) => {
    const copy = copies.get(entry.rel);
    return (
      copy == null ||
      shapeOf(copy) !== shapeOf(entry) ||
      copy.mode !== entry.mode ||
      // A folder's date is set again, which does not keep the last nanoseconds.
      Math.abs(copy.mtimeMs - entry.mtimeMs) >= 2
    );
  });
  const own = new Set(entries.map((entry) => entry.rel));
  return [
    ...unlike.map((entry) => entry.rel),
    ...[...copies.keys()].filter((rel) => !own.has(rel)),
  ];
}

/** `shasum` reads a name with a line break or a backslash only in this form. */
function sumLine(rel: string, sum: string): string {
  const escaped = rel.replaceAll('\\', '\\\\').replaceAll('\n', '\\n');
  return `${escaped === rel ? '' : '\\'}${sum}  ${escaped}`;
}

const MERGED: Record<string, string> = {
  'content in main': 'merged into main, as other commits with the same changes',
  'in main': 'merged into main',
  'on the remote': 'NOT merged into main; its commits are on the remote',
};

function rowOf(
  evidence: WorktreeEvidence,
  repoName: string,
  {entries, keys, others}: Originals,
): ArchiveRow {
  const files: ArchiveRowFile[] = entries
    .filter((entry) => entry.kind === 'file')
    .map(({bytes, mode, rel}) => ({
      bytes,
      rel,
      sort: sortOf(rel, bytes, mode, join(evidence.path, rel)),
    }));
  const dates = entries
    .filter((entry) => entry.kind === 'file')
    .map((entry) => new Date(entry.mtimeMs).toISOString().slice(0, 10))
    .sort();
  const {commits} = evidence;
  const log = runGit(evidence.path, [
    ...['log', '-3', '--no-merges', '--format=%cs  %s'],
  ]);
  const ignored = evidence.ignored?.ok === true ? evidence.ignored.value : null;
  return {
    branch: evidence.branch ?? '(detached)',
    bytes: files.reduce((sum, file) => sum + file.bytes, 0),
    dates: [dates[0] ?? null, dates.at(-1) ?? null],
    files,
    folders: (ignored == null
      ? []
      : archivedPaths(ignored, evidence.holds)
    ).map((path) => ({
      path,
      what:
        ignored?.held.find((entry) => withoutSlash(entry.path) === path)
          ?.detail ?? '',
    })),
    head: evidence.head ?? '',
    id: `${repoName}/${evidence.name}`,
    links: entries.filter((entry) => entry.kind === 'link').length,
    merged:
      commits?.ok === true
        ? (MERGED[commits.value.kind] ?? commits.value.kind)
        : 'not known',
    path: evidence.path,
    skipped: [
      ...keys.map((path) => `${path}: a file that can hold keys`),
      ...others.map((path) => `${path}: a socket, a pipe or a device`),
    ],
    subjects: log.ok
      ? log.value.split('\n').filter((line) => line !== '')
      : [`could not be read: ${log.error}`],
  };
}

function readmeOf(
  row: ArchiveRow,
  entries: readonly Entry[],
  stamp: string,
): string {
  const links = entries.filter((entry) => entry.kind === 'link');
  return [
    `Files of the worktree ${row.id}, copied at ${stamp} by justin-sdk worktree-retire, right before it was to remove that worktree.`,
    'To see what became of the worktree, and how to bring it back: justin-sdk-latest worktree-retire log',
    '',
    'WHERE THEY CAME FROM',
    `  folder:   ${row.path}`,
    `  branch:   ${row.branch}`,
    `  commit:   ${row.head}`,
    `  state:    ${row.merged}`,
    `  dates:    files last changed between ${row.dates[0] ?? '-'} and ${row.dates[1] ?? '-'}`,
    '',
    'WHAT THE WORK WAS (its last commits)',
    ...row.subjects.map((line) => `  ${line}`),
    '',
    'WHAT IS HERE',
    `  ${formatCount(row.files.length, 'file')}, ${formatBytes(row.bytes)}, and ${formatCount(links.length, 'link')}. In files/ each one keeps the path it had in the worktree.`,
    ...row.folders.map(
      ({path, what}) => `  ${path}${what === '' ? '' : `: ${what}`}`,
    ),
    '',
    ...(links.length === 0
      ? []
      : [
          'LINKS (copied as links; one that points into the worktree leads nowhere once that is gone)',
          ...links.map((entry) => `  ${entry.rel} -> ${entry.target ?? ''}`),
          '',
        ]),
    ...(row.skipped.length === 0
      ? []
      : ['NOT COPIED', ...row.skipped.map((line) => `  ${line}`), '']),
    'HOW IT WAS CHECKED',
    '  Each copy was read again and has the sha256 of its original. To check now:',
    '  cd files && shasum -a 256 -c ../SHA256SUMS',
    '',
  ].join('\n');
}

/** Write one folder. THROWS on whatever is wrong, and leaves the .partial as it is. */
function writeArchive(
  evidence: WorktreeEvidence,
  {repoName, stamp}: ArchivePlace,
  {entries, keys, others, sums}: Looked,
  folder: string,
  seams: ArchiveSeams,
): void {
  const partial = `${folder}.partial`;
  const files = join(partial, 'files');
  const clone = seams.cloneFile ?? loadClone();
  mkdirSync(files);
  for (const {kind, rel} of entries) {
    const space = spaceProblem(partial, seams);
    if (space != null) throw new Error(space);
    if (kind === 'folder') mkdirSync(join(files, rel));
    else clone(join(evidence.path, rel), join(files, rel));
  }
  for (const [rel, sum] of sums) {
    if (sha256OfFile(join(files, rel)) !== sum) {
      throw new Error(`the copy of ${rel} does not match its original`);
    }
  }
  const row = rowOf(evidence, repoName, {entries, keys, others});
  if (stateOf(originalsOf(evidence).entries) !== stateOf(entries)) {
    throw new Error('the originals changed while they were being archived');
  }
  // Deepest first: a date set on a folder moves when something is written in it.
  // files/ itself stands for the worktree's own folder.
  const own = lstatSync(evidence.path);
  for (const {mode, mtimeMs, rel} of [
    ...entries.filter((entry) => entry.kind === 'folder').reverse(),
    {mode: own.mode & 0o777, mtimeMs: own.mtimeMs, rel: ''},
  ]) {
    chmodSync(join(files, rel), mode);
    utimesSync(join(files, rel), mtimeMs / 1000, mtimeMs / 1000);
  }
  const unlike = unlikeOriginals(entries, files);
  if (unlike.length > 0) {
    throw new Error(
      `${formatCount(unlike.length, 'copy', 'copies')} with another name, size or date than the original, such as ${unlike[0] ?? ''}`,
    );
  }
  const text: [string, string][] = [
    [
      'SHA256SUMS',
      [...sums].map(([rel, sum]) => `${sumLine(rel, sum)}\n`).join(''),
    ],
    ['README.txt', readmeOf(row, entries, stamp)],
    ['archive.json', `${JSON.stringify(row)}\n`],
  ];
  for (const [name, content] of text) {
    writeFileSync(join(partial, name), content, {flag: 'wx', mode: 0o600});
  }
  if (existsSync(folder)) throw new Error(`${folder} is there already`);
  renameSync(partial, folder);
}

/**
 * Archive what has to be archived of a worktree that goes. Null: there is nothing.
 * An error: it is not archived, so the worktree must stay.
 */
export function archiveWorktree(
  evidence: WorktreeEvidence,
  place: ArchivePlace,
  seams: ArchiveSeams = {},
): Measured<Archived | null> {
  const looked = look(evidence, place);
  if (!looked.ok || looked.value == null) return looked as Measured<null>;
  const {entries, outlook} = looked.value;
  const {bytes, files, found} = outlook;
  const paths = new Set(entries.filter(isContent).map((entry) => entry.rel));
  if (found != null) {
    return {
      ok: true,
      value: {bytes, files, folder: found, indexProblem: null, paths},
    };
  }
  let folder: string | null = null;
  try {
    const problem = cloneProblem(evidence.path, place.root, seams);
    if (problem != null) throw new Error(problem);
    folder = claimFolder(outlook.place, place.stamp);
    writeArchive(evidence, place, looked.value, folder, seams);
  } catch (error) {
    return {
      error: `it could not be archived: ${messageOf(error)}${folder == null ? '' : `. What was copied so far stays at ${folder}.partial`}`,
      ok: false,
    };
  }
  return {
    ok: true,
    value: {
      bytes,
      files,
      folder,
      indexProblem: writeIndex(place.root, place.stamp),
      paths,
    },
  };
}

/**
 * What no longer equals its archive, asked again right before the removal (A4).
 * `archived` null: there was nothing to archive, and there must still be nothing.
 */
export function archiveDiffers(
  archived: Archived | null,
  now: WorktreeEvidence,
): string[] {
  try {
    const {entries} = originalsOf(now);
    if (archived == null) {
      return entries.some(isContent)
        ? ['there are files to archive now, and there were none']
        : [];
    }
    return differences(entries, sumsOf(now.path, entries), archived.folder)
      .slice(0, 5)
      .map((line) => `the archive ${archived.folder} differs: ${line}`);
  } catch (error) {
    return [`the archive could not be compared: ${messageOf(error)}`];
  }
}
