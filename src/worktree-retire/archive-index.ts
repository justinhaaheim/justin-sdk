/**
 * INDEX.html at the top of the archive (home-base-qxz04.31.12, A8): every archived
 * folder on one page, for Justin's review. Made again after each archive, from the
 * archive.json files and from index-2026-12-23.json, which lists the 35 folders that
 * were made by hand on that day.
 *
 * IT NAMES PRIVATE FILES: never publish it. It loads nothing and has no script.
 *
 * The page is only a list. A folder that nothing describes, or a description that does
 * not read, is named on it, never left out. And a page that this command did not make
 * is moved aside, never written over.
 */

import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  writeFileSync,
} from 'fs';
import {dirname, extname, join, relative} from 'path';
import {z} from 'zod';

import {escapeHtml} from '../thread/answer-page';
import {isRealDir} from '../tree-walk';
import {formatBytes, formatCount} from '../worktree-salvage/save';
import {PAGE_STYLE} from './page-style';

const FileSchema = z.object({
  bytes: z.number(),
  rel: z.string(),
  sort: z.string(),
});
export type ArchiveRowFile = z.infer<typeof FileSchema>;

/** What archive.json holds: the row of 2026-12-23, without what can be counted again. */
export const ArchiveRowSchema = z.object({
  branch: z.string(),
  bytes: z.number(),
  /** The first and the last day a file in it was changed; null without a file. */
  dates: z.array(z.string().nullable()),
  files: z.array(FileSchema),
  folders: z.array(z.object({path: z.string(), what: z.string()})),
  head: z.string(),
  /** `<repo>/<worktree>`. */
  id: z.string(),
  links: z.number(),
  merged: z.string(),
  path: z.string(),
  /** What was not copied, one line each. */
  skipped: z.array(z.string()),
  subjects: z.array(z.string()),
});
export type ArchiveRow = z.infer<typeof ArchiveRowSchema>;

const HAND_MADE = 'index-2026-12-23.json';
const HandMadeSchema = z.object({
  rows: z.array(ArchiveRowSchema.extend({dest: z.string()})),
});

// ── What kind of file it is, as on the page of 2026-12-23 ────────────────────

const PICTURE = /\.(?:gif|heic|jpe?g|pdf|png|svg|tiff?|webp)$/iu;
const VIDEO = /\.(?:m4v|mov|mp4|webm)$/iu;
const SOUND = /\.(?:aac|caf|flac|m4a|mp3|opus|wav)$/iu;
const BUILD =
  /\.(?:a|car|d|dia|dylib|gcda|gcno|hbc|hmap|jsbundle|modulemap|nib|o|pch|pcm|priors|stringsdata|swiftconstvalues|swiftdeps|swiftdoc|swiftinterface|swiftmodule|swiftsourceinfo|xcactivitylog)$/iu;
const BUILD_FOLDER =
  /(?:^|\/)(?:\.build|DerivedData|Intermediates\.noindex|ModuleCache[^/]*|SourcePackages|_expo|build|dd-sim|node_modules)(?:\/|$)/iu;
const PROGRAM = new Set(['cafebabe', 'cefaedfe', 'cffaedfe']);
export const BUILT = 'build output';
const OTHER = 'notes, scripts and data';
const SORTS = ['pictures', 'videos', 'sounds', OTHER, 'logs', BUILT];

function isProgram(path: string): boolean {
  try {
    const file = openSync(path, 'r');
    try {
      const start = Buffer.alloc(4);
      readSync(file, start, 0, 4, 0);
      return PROGRAM.has(start.toString('hex'));
    } finally {
      closeSync(file);
    }
  } catch {
    // Then it is listed with the notes, where somebody looks at it.
    return false;
  }
}

export function sortOf(
  rel: string,
  bytes: number,
  mode: number,
  path: string,
): string {
  const built = BUILD_FOLDER.test(dirname(rel));
  if (PICTURE.test(rel) && !built) return 'pictures';
  if (VIDEO.test(rel)) return 'videos';
  if (SOUND.test(rel)) return 'sounds';
  if (built || BUILD.test(rel)) return BUILT;
  if (/\.log$/iu.test(rel)) return 'logs';
  return bytes > 4 &&
    (mode & 0o100) !== 0 &&
    extname(rel) === '' &&
    isProgram(path)
    ? BUILT
    : OTHER;
}

// ── Reading what is there ────────────────────────────────────────────────────

interface Listed extends ArchiveRow {
  /** Relative to the archive. */
  folder: string;
}

export interface ArchiveList {
  /** Folders and files that nothing describes, or whose description does not read. */
  problems: string[];
  rows: Listed[];
}

function firstIssue(error: z.ZodError): string {
  const [issue] = error.issues;
  return `${issue?.path.join('.') ?? ''}: ${issue?.message ?? ''}`;
}

/** THROWS when the archive itself cannot be listed. */
export function readArchiveList(root: string): ArchiveList {
  const rows: Listed[] = [];
  const problems: string[] = [];
  const handMade = new Map<string, ArchiveRow>();
  if (existsSync(join(root, HAND_MADE))) {
    try {
      const read = HandMadeSchema.safeParse(
        JSON.parse(readFileSync(join(root, HAND_MADE), 'utf-8')),
      );
      if (!read.success) throw new Error(firstIssue(read.error));
      for (const {dest, ...row} of read.data.rows) {
        handMade.set(relative(root, dest), row);
      }
    } catch (error) {
      problems.push(`${HAND_MADE} does not read: ${String(error)}`);
    }
  }
  const foldersIn = (dir: string) =>
    readdirSync(join(root, dir))
      .sort()
      .map((name) => join(dir, name))
      .filter((path) => isRealDir(join(root, path)));
  for (const folder of foldersIn('').flatMap(foldersIn).flatMap(foldersIn)) {
    const known = handMade.get(folder);
    const file = join(root, folder, 'archive.json');
    if (folder.endsWith('.partial')) {
      problems.push(
        `${folder} was not finished, so it may not hold everything`,
      );
    } else if (known != null) rows.push({...known, folder});
    else if (!existsSync(file)) problems.push(`nothing says what ${folder} is`);
    else {
      try {
        const read = ArchiveRowSchema.safeParse(
          JSON.parse(readFileSync(file, 'utf-8')),
        );
        if (!read.success) throw new Error(firstIssue(read.error));
        rows.push({...read.data, folder});
      } catch (error) {
        problems.push(`${folder}/archive.json does not read: ${String(error)}`);
      }
    }
  }
  return {problems, rows};
}

// ── The page ─────────────────────────────────────────────────────────────────

const MARKER =
  '<meta name="generator" content="worktree-retire archive index">';
const STYLE = `${PAGE_STYLE}
main{max-width:1000px}.scroll{overflow-x:auto}table{border-collapse:collapse;font-size:15px;width:100%}th,td{text-align:right;padding:8px 10px;border-top:1px solid var(--line)}th{border-top:0}th{overflow-wrap:normal}td{white-space:nowrap}th:first-child,td:first-child{text-align:left;white-space:normal;overflow-wrap:anywhere;min-width:12em}
details{margin:8px 0}summary{cursor:pointer}details li{margin:0 0 4px;overflow-wrap:anywhere;font-size:15px}h3{overflow-wrap:anywhere}
`;

const e = escapeHtml;

function hrefOf(path: string): string {
  return e(path.split('/').map(encodeURIComponent).join('/'));
}

const inSort = (row: ArchiveRow, sorts: readonly string[]) =>
  row.files.filter((file) => sorts.includes(file.sort));

function tableOf(rows: readonly Listed[]): string {
  const cell = (row: Listed, ...sorts: string[]) => {
    const {length} = inSort(row, sorts);
    return `<td>${length === 0 ? '' : length.toLocaleString('en-US')}</td>`;
  };
  return `<div class="scroll"><table><thead><tr><th>Worktree</th><th>Pictures</th><th>Videos, sounds</th><th>Notes, scripts, data</th><th>Logs</th><th>Build output</th><th>Size</th></tr></thead><tbody>${rows
    .map(
      (row) =>
        `<tr><td><a href="#${e(row.folder)}">${e(row.id)}</a></td>${cell(row, 'pictures')}${cell(row, 'videos', 'sounds')}${cell(row, OTHER)}${cell(row, 'logs')}${cell(row, BUILT)}<td>${formatBytes(row.bytes)}</td></tr>`,
    )
    .join('')}</tbody></table></div>`;
}

function entryOf(row: Listed): string {
  const [first, last] = row.dates;
  const lists = SORTS.filter((sort) => sort !== BUILT).flatMap((sort) => {
    const files = inSort(row, [sort]);
    return files.length === 0
      ? []
      : [
          `<details><summary>${formatCount(files.length, 'file')}: ${sort}</summary><ul>${files
            .map(
              (file) =>
                `<li><a href="${hrefOf(join(row.folder, 'files', file.rel))}">${e(file.rel)}</a> <span class="muted">${formatBytes(file.bytes)}</span></li>`,
            )
            .join('')}</ul></details>`,
        ];
  });
  const built = inSort(row, [BUILT]);
  return `<h3 id="${e(row.folder)}">${e(row.id)}</h3>
<p>${e(row.subjects[0] ?? '')}</p>
<p class="meta">${formatCount(row.files.length, 'file')}, ${formatBytes(row.bytes)}${first == null ? '' : `, last changed from ${e(first)} to ${e(last ?? first)}`}<br>Branch ${e(row.branch)} at ${e(row.head.slice(0, 9))}, ${e(row.merged)}<br>Came from <code>${e(row.path)}</code><br>Is in <a href="${hrefOf(row.folder)}/">${e(row.folder)}</a></p>
<ul>${row.folders.map(({path, what}) => `<li><b>${e(path)}</b> ${e(what)}</li>`).join('')}${row.skipped.map((line) => `<li class="warn">Not copied: ${e(line)}</li>`).join('')}</ul>
${lists.join('')}${built.length === 0 ? '' : `<p>${formatCount(built.length, 'file')} of build output, ${formatBytes(built.reduce((sum, file) => sum + file.bytes, 0))}. They are not listed here.</p>`}`;
}

export function renderIndex({problems, rows}: ArchiveList): string {
  const bytesIn = (sorts: readonly string[]) =>
    formatBytes(
      rows
        .flatMap((row) => inSort(row, sorts))
        .reduce((sum, file) => sum + file.bytes, 0),
    );
  const files = rows.reduce((sum, row) => sum + row.files.length, 0);
  const onlyBuilt = rows.filter((row) =>
    row.files.every((file) => file.sort === BUILT),
  );
  const worth = rows.filter((row) => !onlyBuilt.includes(row));
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
${MARKER}
<title>Archived files of removed worktrees</title><style>${STYLE}</style></head><body><main>
<h1>Files from ${formatCount(rows.length, 'worktree')}</h1>
<p>A worktree is a second copy of a project folder, which Claude makes for each piece of work. Before the clean-up deletes one, it copies the files here that git does not keep: the tmp/ folder, and what somebody judged to be junk. You can review them here at any time. Nothing here is ever deleted by the clean-up.</p>
${problems.length === 0 ? '' : `<p class="warn">Not on this page:</p><ul>${problems.map((line) => `<li class="warn">${e(line)}</li>`).join('')}</ul>`}
<ul><li><b>What is here:</b> ${formatCount(files, 'file')}, ${bytesIn(SORTS)}. ${bytesIn([BUILT])} of it is build output.</li>
<li><b>Where each file came from:</b> each folder is named project / worktree. In files/ every file keeps the path it had in the worktree. A README in each folder names the branch, the commit and the work.</li>
<li><b>Checked:</b> every copy had the same checksum as its original when it was made.</li>
<li><b>Only on this Mac:</b> some pictures come from browser sessions and can show your accounts, so this archive is not in Dropbox.</li></ul>
<h2>Worth a look: ${worth.length}</h2><p>These hold pictures, videos, sounds, notes, scripts or logs.</p>${tableOf(worth)}
<h2>Only build output: ${onlyBuilt.length}</h2><p>Programs and files that a build made. They can be built again from the code.</p>${tableOf(onlyBuilt)}
<h2>Every folder</h2>${rows.map(entryOf).join('')}
</main></body></html>
`;
}

/** Make the page again. Null, or why not: a removal never waits for this page. */
export function writeIndex(root: string, stamp: string): string | null {
  const page = join(root, 'INDEX.html');
  try {
    const html = renderIndex(readArchiveList(root));
    const temporary = join(root, `INDEX.html.${process.pid}.new`);
    writeFileSync(temporary, html, {mode: 0o600});
    if (existsSync(page) && !readFileSync(page, 'utf-8').includes(MARKER)) {
      const aside = join(root, `INDEX-until-${stamp}.html`);
      if (existsSync(aside)) return `${page} is not a page of this command`;
      renameSync(page, aside);
    }
    renameSync(temporary, page);
    return null;
  } catch (error) {
    return `${page}: ${String(error)}`;
  }
}
