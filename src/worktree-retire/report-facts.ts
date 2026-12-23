/**
 * What the list shows and the plan does not hold (home-base-qxz04.31.3), read
 * from disk when the page is made: how big each worktree that would go is, which
 * pictures, videos and sound files in its tmp/ have no identical copy in the
 * project's main folder, and what its last commit says. Read-only.
 *
 * A reading that failed stays a failure here, and the page says "could not
 * check". It is never 0 and never an empty list.
 */

import type {Measured} from '../worktree-salvage/status';
import type {ReportRow} from './report-groups';

import {lstatSync} from 'fs';
import {extname, join} from 'path';

import {walkTree} from '../tree-walk';
import {sha256OfFile} from '../worktree-salvage/save';
import {runGit} from '../worktree-salvage/status';
import {MAX_READERS} from './readers';

export interface MediaFacts {
  /** All pictures, videos and sound files in its tmp/. */
  count: number;
  /** Largest first; paths relative to the worktree. */
  noCopy: {bytes: number; path: string}[];
  /** Files that are gone since the plan, or could not be read. */
  unread: number;
}

export interface ReportFacts {
  /** By worktree path. Only worktrees with a tmp/ that would go. */
  media: ReadonlyMap<string, Measured<MediaFacts>>;
  /** By worktree path: bytes on disk, without node_modules. */
  sizes: ReadonlyMap<string, Measured<number>>;
  /** The first line of each worktree's last commit, by commit. */
  subjects: ReadonlyMap<string, string>;
}

const KINDS = {
  pictures: 'gif heic jpeg jpg png svg tiff webp',
  'sound files': 'aac aiff caf flac m4a mp3 ogg opus wav',
  'text and logs': 'csv diff html jsonl log md patch tsv txt',
  videos: 'm4v mov mp4 webm',
} as const;
export type Kind = keyof typeof KINDS | 'other files';
const MEDIA: readonly Kind[] = ['pictures', 'sound files', 'videos'];

export function kindOf(path: string): Kind {
  const ending = extname(path).slice(1).toLowerCase();
  const kinds = Object.keys(KINDS) as (keyof typeof KINDS)[];
  return (
    kinds.find((kind) => KINDS[kind].split(' ').includes(ending)) ??
    'other files'
  );
}

export function isMedia(path: string): boolean {
  return MEDIA.includes(kindOf(path));
}

function tmpFiles(row: ReportRow): {bytes: number; path: string}[] {
  const {ignored} = row.evidence;
  return ignored?.ok === true
    ? ignored.value.tmp.flatMap((folder) => folder.list)
    : [];
}

/** The media files of a main checkout by size: a copy must have the same size. */
function mediaBySize(repoRoot: string): Measured<Map<number, string[]>> {
  const bySize = new Map<number, string[]>();
  const walked = walkTree(repoRoot, ({dirent, path, rel}) => {
    if (dirent.isDirectory()) {
      const skip =
        dirent.name === '.git' ||
        dirent.name === 'node_modules' ||
        rel === '.claude/worktrees';
      return skip ? 'skip' : undefined;
    }
    if (!dirent.isFile() || !isMedia(path)) return undefined;
    try {
      const {size} = lstatSync(path);
      bySize.set(size, [...(bySize.get(size) ?? []), path]);
    } catch {
      // Gone since it was listed: then it is no copy.
    }
    return undefined;
  });
  return walked.ok
    ? {ok: true, value: bySize}
    : {error: walked.error, ok: false};
}

function readMedia(
  row: ReportRow,
  main: Measured<Map<number, string[]>>,
  hash: (path: string) => string,
): Measured<MediaFacts> {
  const files = tmpFiles(row).filter((file) => isMedia(file.path));
  if (files.length === 0) {
    return {ok: true, value: {count: 0, noCopy: [], unread: 0}};
  }
  if (!main.ok) return main;
  const noCopy: MediaFacts['noCopy'] = [];
  let unread = 0;
  for (const file of files) {
    const path = join(row.evidence.path, file.path);
    try {
      const {size} = lstatSync(path);
      const sameSize = main.value.get(size) ?? [];
      const mine = sameSize.length === 0 ? null : hash(path);
      if (mine == null || !sameSize.some((other) => hash(other) === mine)) {
        noCopy.push({bytes: size, path: file.path});
      }
    } catch {
      unread += 1;
    }
  }
  noCopy.sort((a, b) => b.bytes - a.bytes);
  return {ok: true, value: {count: files.length, noCopy, unread}};
}

/**
 * node_modules is left out: Bun installs it as shared copies of its cache, so
 * deleting it frees almost nothing (src/reclaim/CLAUDE.md, 2026-11-28).
 */
async function sizeOf(path: string): Promise<Measured<number>> {
  const child = Bun.spawn(['/usr/bin/du', '-skx', '-I', 'node_modules', path], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const kilobytes = /^(\d+)\t/u.exec(stdout)?.[1];
  return code === 0 && kilobytes != null
    ? {ok: true, value: Number(kilobytes) * 1024}
    : {error: stderr.trim().split('\n')[0] ?? `du exited ${code}`, ok: false};
}

/** One read per repo. A commit that is missing here has no line on the page. */
function readSubjects(rows: readonly ReportRow[]): Map<string, string> {
  const subjects = new Map<string, string>();
  for (const [root, own] of Map.groupBy(rows, (row) => row.repoRoot)) {
    const heads = own
      .map((row) => row.evidence.head)
      .filter((head) => head != null);
    if (heads.length === 0) continue;
    const out = runGit(root, [
      ...['log', '--no-walk', '--ignore-missing', '--format=%H %s'],
      ...new Set(heads),
    ]);
    if (!out.ok) continue;
    for (const line of out.value.split('\n')) {
      const space = line.indexOf(' ');
      if (space > 0) subjects.set(line.slice(0, space), line.slice(space + 1));
    }
  }
  return subjects;
}

/** Read the facts: `going` for sizes and media, `all` for the commit lines. */
export async function readReportFacts(
  going: readonly ReportRow[],
  all: readonly ReportRow[],
): Promise<ReportFacts> {
  const sizes = new Map<string, Measured<number>>();
  const queue = [...going];
  const work = async () => {
    for (let row = queue.shift(); row != null; row = queue.shift()) {
      sizes.set(row.evidence.path, await sizeOf(row.evidence.path));
    }
  };
  await Promise.all(Array.from({length: MAX_READERS}, work));

  const hashes = new Map<string, string>();
  const hash = (path: string) => {
    const known = hashes.get(path) ?? sha256OfFile(path);
    hashes.set(path, known);
    return known;
  };
  const media = new Map<string, Measured<MediaFacts>>();
  const withTmp = going.filter((row) => tmpFiles(row).length > 0);
  for (const [root, rows] of Map.groupBy(withTmp, (row) => row.repoRoot)) {
    const main = rows.some((row) => tmpFiles(row).some((f) => isMedia(f.path)))
      ? mediaBySize(root)
      : {ok: true as const, value: new Map<number, string[]>()};
    for (const row of rows) {
      media.set(row.evidence.path, readMedia(row, main, hash));
    }
  }
  return {media, sizes, subjects: readSubjects(all)};
}
