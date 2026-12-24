/**
 * What the list shows and the plan does not hold (home-base-qxz04.31.3), read
 * from disk when the page is made: how much each worktree that would go frees, whether
 * its tmp/ and accepted files are in the archive already, which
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
import {archivedPaths, type ArchiveOutlook, archiveOutlook} from './archive';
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
  /**
   * By worktree path: what is archived first, null for nothing. An error: it cannot be
   * archived now, so it would stay. Empty when archiving is off.
   */
  outlooks: ReadonlyMap<string, Measured<ArchiveOutlook | null>>;
  /**
   * By worktree path: the bytes that its removal frees, without node_modules. What is
   * archived is a clone, which keeps the space it shares now.
   */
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
async function sizeOf(paths: readonly string[]): Promise<Measured<number>> {
  if (paths.length === 0) return {ok: true, value: 0};
  const child = Bun.spawn(
    ['/usr/bin/du', '-skxc', '-I', 'node_modules', '--', ...paths],
    {stdio: ['ignore', 'pipe', 'pipe']},
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const kilobytes = /^(\d+)\ttotal$/mu.exec(stdout)?.[1];
  return code === 0 && kilobytes != null
    ? {ok: true, value: Number(kilobytes) * 1024}
    : {error: stderr.trim().split('\n')[0] ?? `du exited ${code}`, ok: false};
}

/** What the worktree takes, less what of it the archive keeps. */
async function freedBy(
  {evidence}: ReportRow,
  archiving: boolean,
): Promise<Measured<number>> {
  const all = await sizeOf([evidence.path]);
  if (!all.ok || !archiving || evidence.ignored?.ok !== true) return all;
  const paths = archivedPaths(evidence.ignored.value, evidence.holds);
  const kept = await sizeOf(paths.map((path) => join(evidence.path, path)));
  return kept.ok
    ? {ok: true, value: Math.max(0, all.value - kept.value)}
    : kept;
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

/**
 * Read the facts: `going` for sizes and media, `all` for the commit lines. `archive`:
 * its folder, or null when archiving is off.
 */
export async function readReportFacts(
  going: readonly ReportRow[],
  all: readonly ReportRow[],
  archive: string | null,
): Promise<ReportFacts> {
  const sizes = new Map<string, Measured<number>>();
  const queue = [...going];
  const work = async () => {
    for (let row = queue.shift(); row != null; row = queue.shift()) {
      sizes.set(row.evidence.path, await freedBy(row, archive != null));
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
  const outlooks = new Map(
    (archive == null ? [] : going).map(({evidence, repoName}) => [
      evidence.path,
      archiveOutlook(evidence, {repoName, root: archive ?? ''}),
    ]),
  );
  return {media, outlooks, sizes, subjects: readSubjects(all)};
}
