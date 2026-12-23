/**
 * C17: nobody recorded that they still need it (home-base-qxz04.31.2).
 *
 * tmp/ may go with a worktree Claude Code made, so a bead that says "the paid
 * run is in tmp/bench-before of the context-audit worktree" was the only thing
 * that knew. Measured 2026-12-22: 8 of 544 worktrees, among them paid model
 * runs, a health-data backup and a spending ledger that exist nowhere else.
 *
 * An OPEN bead of the repo or of home-base holds a worktree when it names
 *   - the worktree, by its folder's name, its branch, or the first 8 characters
 *     of an agent's id, anywhere in the bead; and
 *   - a folder of it that git ignores and that has a file in it, by its path or
 *     its last part, as a WORD anywhere: tmp, ios, build, whichever it has. In
 *     what goes unsaved for good, tmp/ and the folders the config calls generated,
 *     every folder at any depth counts: "bench-before" alone names tmp/bench-before
 *     (L1 of home-base-qxz04.31.10).
 * By word and not by path, because a path can be written in more ways than can
 * be listed: with a glob, a line number, %20, `..` or a table's bar around it
 * (R3 of home-base-qxz04.31.7). Every one of them names the folder. A name that
 * is a common word can match a bead that means something else: that errs towards
 * holding, and the hold has an accept key. A bead's labels are read with its text,
 * and all of it is compared in one form (names.ts).
 *
 * NOT COUNTED: node_modules, .beads (copied) and .husky (copied).
 * NOT READ: beads of other repos than these two, and a bead that names the files
 * in other words ("the paid runs"), or by a file's name alone.
 */

import type {Measured} from '../worktree-salvage/status';
import type {Hold} from './evidence-types';

import {readFileSync, statSync} from 'fs';
import {basename, dirname, join} from 'path';

import {isAbsent} from '../tree-walk';
import {type FoundFile, lineOf, listFiles, withoutSlash} from './contents';
import {acceptableHold, couldNotCheck, hold} from './evidence-types';
import {folded} from './names';

export interface OpenBead {
  id: string;
  /** Everything it says, `folded`. */
  text: string;
  title: string;
}

/** An agent's worktree or branch, and the start of its id. */
const AGENT = /(?:^|[-/])agent-([0-9a-f]{8})[0-9a-f]*$/u;
/** Links an install writes again, and what is copied. */
const NOTHING_LOST = /(?:^|\/)(?:node_modules|\.beads|\.husky)(?:\/|$)/u;

/** One export file is read once per run, until it changes. */
const read = new Map<string, {beads: OpenBead[]; stamp: string}>();

function readExport(path: string): OpenBead[] {
  const stat = statSync(path);
  const stamp = `${stat.mtimeMs} ${stat.size}`;
  const known = read.get(path);
  if (known?.stamp === stamp) return known.beads;
  const beads: OpenBead[] = [];
  for (const line of readFileSync(path, 'utf-8').split('\n')) {
    if (line.trim() === '') continue;
    const issue = JSON.parse(line) as Record<string, unknown>;
    if (issue.status === 'closed' || issue.status === 'tombstone') continue;
    const text = [
      issue.title,
      issue.description,
      issue.design,
      issue.acceptance_criteria,
      issue.notes,
      ...(Array.isArray(issue.labels) ? (issue.labels as unknown[]) : []),
    ]
      .filter((part) => typeof part === 'string')
      .join('\n');
    beads.push({
      id: String(issue.id),
      text: folded(text),
      title: String(issue.title),
    });
  }
  read.set(path, {beads, stamp});
  return beads;
}

/** The open beads of the repo and of home-base. */
export function readOpenBeads(
  repoRoot: string,
  home: string,
): Measured<OpenBead[]> {
  const beads: OpenBead[] = [];
  for (const root of new Set([repoRoot, join(home, 'Dev', 'home-base')])) {
    // No .beads folder: that repo has no beads. One with no export is unread.
    const path = join(root, '.beads', 'issues.jsonl');
    try {
      if (isAbsent(join(root, '.beads'))) continue;
      beads.push(...readExport(path));
    } catch (error) {
      return {error: `${path}: ${String(error)}`, ok: false};
    }
  }
  return {ok: true, value: beads};
}

function escaped(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);
}

/** One of `words` as a whole word. */
function wordPattern(words: readonly string[]): string {
  return `(?<![\\w-])(?:${words.map(escaped).join('|')})(?![\\w-])`;
}

/** The open beads that name the worktree, which goes by `names`. */
export function findNeeds(
  beads: Measured<OpenBead[]>,
  given: readonly string[],
): {holds: Hold[]; needs: OpenBead[]} {
  if (!beads.ok) {
    return {holds: [couldNotCheck('C17', beads.error)], needs: []};
  }
  const names = given.map(folded);
  const ids = names.flatMap((name) => AGENT.exec(name)?.[1] ?? []);
  const named = new RegExp(
    [
      wordPattern(names.flatMap((name) => [name, `worktree-${name}`])),
      ...ids.map((id) => `(?<![0-9a-z])${id}`),
    ].join('|'),
    'iu',
  );
  return {holds: [], needs: beads.value.filter(({text}) => named.test(text))};
}

/** Does `text` write `word`, as a whole word? Both are folded. */
function writes(text: string, word: string): boolean {
  for (
    let at = text.indexOf(word);
    at !== -1;
    at = text.indexOf(word, at + 1)
  ) {
    const around = [text[at - 1] ?? '', text[at + word.length] ?? ''];
    if (!around.some((letter) => /[\w-]/u.test(letter))) return true;
  }
  return false;
}

interface IgnoredFolder {
  /** It goes unsaved for good, so each folder below it counts too. */
  lost: boolean;
  /** Git's ignored paths in it. */
  paths: string[];
}

/**
 * The folders that git ignores. git names a folder when all of it is ignored. Of
 * one that also holds tracked files it names the files, and then a tmp/ or a
 * folder the config calls generated counts as a whole, for its files go unsaved.
 */
function ignoredFolders(
  ignored: readonly string[],
  unsaved: readonly string[],
): Map<string, IgnoredFolder> {
  const found = new Map<string, IgnoredFolder>();
  for (const path of ignored) {
    // The outermost one: the names below it cover the others.
    const [lost] = unsaved
      .flatMap((name) => {
        const at = `/${path}`.indexOf(`/${name}/`);
        return at === -1 ? [] : [path.slice(0, at + name.length)];
      })
      .sort((a, b) => a.length - b.length);
    const folder = lost ?? (path.endsWith('/') ? withoutSlash(path) : null);
    if (folder == null || NOTHING_LOST.test(folder)) continue;
    const {paths} = found.get(folder) ?? {paths: []};
    found.set(folder, {lost: lost != null, paths: [...paths, path]});
  }
  return found;
}

/** `folder` and every folder in it that has a file, by name; the outermost of a name. */
function folderNames(
  folder: string,
  files: readonly FoundFile[],
): Map<string, string> {
  const all = new Set<string>();
  for (const {rel} of files) {
    for (
      let at = dirname(rel);
      at.length > folder.length && !all.has(at);
      at = dirname(at)
    ) {
      all.add(at);
    }
  }
  const names = new Map([[folded(basename(folder)), folder]]);
  for (const path of [...all].sort((a, b) => a.length - b.length)) {
    const name = folded(basename(path));
    if (!names.has(name)) names.set(name, path);
  }
  return names;
}

/** One hold per bead and folder. Its key vouches for the files that are there now. */
export function needHolds(
  root: string,
  needs: readonly OpenBead[],
  /** Git's ignored paths. */
  ignored: readonly string[],
  /** The folders of the user config that may go unsaved. */
  generated: readonly string[] = [],
): Hold[] {
  if (needs.length === 0) return [];
  const unsaved = ['tmp', ...generated.map(withoutSlash)];
  return [...ignoredFolders(ignored, unsaved)].flatMap(
    ([folder, {lost, paths}]) => {
      const own = folded(basename(folder));
      if (!lost && !needs.some(({text}) => writes(text, own))) return [];
      const files: FoundFile[] = [];
      let problem: string | null = null;
      for (const path of paths) {
        const listed = listFiles(root, withoutSlash(path));
        if (listed.ok) files.push(...listed.value);
        else problem = listed.error;
      }
      const names = [...folderNames(folder, lost ? files : [])];
      return needs.flatMap(({id, text, title}) => {
        const [, path] = names.find(([name]) => writes(text, name)) ?? [];
        const detail = `the open bead ${id} (${title}) names ${path ?? folder} in it`;
        // Which names it has is unknown then, so each bead that names it holds.
        if (problem != null) {
          return [
            hold('C17', `${detail}, and it could not be read: ${problem}`),
          ];
        }
        // No file: such as the .claude/.cc-writes that Claude Code leaves empty.
        return path == null || files.length === 0
          ? []
          : [acceptableHold('C17', detail, files.map(lineOf))];
      });
    },
  );
}
