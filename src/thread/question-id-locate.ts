/**
 * Where a question id lives (home-base-4wfoz; D2 in home-base-l2ejg.3).
 *
 * `thread answer --ask Q<n>` answers only a question of the session it runs
 * in. When that session does not hold the id, the refusal names where it does
 * live, so Justin (or the session relaying him) can tell which question he
 * meant: its repo, the session bead it was filed under, and its title. This
 * runs only on that refusal path, so it may read every known export whole.
 *
 * READ-ONLY. A failed read is listed in `problems`, never taken as "not there"
 * (critical rule 7).
 */

import type {EnvLike} from './paths';
import type {TreeIssue} from './session-tree';

import {statSync} from 'fs';
import {basename, dirname} from 'path';

import {recordedBeadsJsonl} from '../beads/jsonl';
import {parseQuestionIdLabel} from './question-ids';
import {readSessionIndex} from './session-index';
import {newestRecord, readExportIndex} from './session-tree';

/**
 * A recorded dir with no database br would use and no export file: a gone
 * worktree, which holds nothing (the measured absence holders.ts and the
 * question counter skip too).
 */
function goneWithoutDatabase(dir: string): boolean {
  const located = recordedBeadsJsonl(dir);
  if (located.kind !== 'found' || located.via !== 'noDatabase') return false;
  try {
    statSync(located.path);
    return false;
  } catch (error) {
    return (
      error != null &&
      typeof error === 'object' &&
      'code' in error &&
      (error as {code: unknown}).code === 'ENOENT'
    );
  }
}

export interface LocatedQuestion {
  /** `machine` for a `qid:<n>` label; `chain` for an old per-chain one. */
  form: 'chain' | 'machine';
  id: string;
  /**
   * home-base-88y8m D5: the whole record, so a report can show the question
   * whole (its description, priority and close reason), as renderAsks does.
   */
  issue: TreeIssue;
  /** The bead it was filed under (its session bead), with its title. */
  parent: LocatedParent | null;
  repo: string;
  status: string;
  title: string;
}

/**
 * The bead a question was filed under. `labels` are its newest record's
 * (home-base-zoaly D2: its `session` and `sid:` labels make it a session
 * bead; a request carries a `sid:` label too); null or
 * absent when its record is not in the export read, so whether it is a
 * session bead is not known (critical rule 7).
 */
export interface LocatedParent {
  id: string;
  labels?: null | readonly string[];
  title: string | null;
}

export interface LocatedQuestionId {
  found: LocatedQuestion[];
  /** Exports or the index that could not be read: the id may be there too. */
  problems: string[];
}

/**
 * Why an id found in no export may still be a question: this lookup reads
 * exports, and br writes one a moment after a question is filed. Said by the
 * relay's refusal and by the report's note for an unfound id
 * (home-base-88y8m.8 R3), so both say it the same way.
 */
export const EXPORT_MAY_TRAIL =
  'An export can trail its database by a moment after a question is filed.';

/**
 * The repo a `.beads/` dir belongs to, for a reader: `home-base`. Shared with
 * the relay (question-relay.ts).
 */
export function repoOfBeadsDir(beadsDir: string, named: string | null): string {
  if (named != null && named !== '') return named;
  const checkout = dirname(beadsDir);
  const marker = '/.claude/worktrees/';
  const at = checkout.indexOf(marker);
  return basename(at === -1 ? checkout : checkout.slice(0, at));
}

/**
 * home-base-qzftf.34.2 F3: a beads export a lookup could not read, by the
 * repo it belongs to, so a listing can name each one and count them.
 */
export interface UnreadExport {
  path: string;
  reason: string;
  repo: string;
}

/**
 * Every beads export the lookups read, once each: `firstDirs`, then every dir
 * the sessions index knows, without a gone worktree. Each is read whole, once
 * per path; one that cannot be read is in `problems` and `unread`, never
 * skipped silently. `indexProblem` says the sessions index could not be read,
 * so which exports to read is itself unknown.
 */
function knownExports(input: {env: EnvLike; firstDirs?: readonly string[]}): {
  exports: {
    dir: string;
    index: Extract<ReturnType<typeof readExportIndex>, {kind: 'read'}>['index'];
    named: null | string;
  }[];
  indexProblem: null | string;
  problems: string[];
  unread: UnreadExport[];
} {
  const problems: string[] = [];
  const unread: UnreadExport[] = [];
  let indexProblem: null | string = null;
  const repoOf = new Map<string, null | string>();
  for (const dir of input.firstDirs ?? []) repoOf.set(dir, null);
  const index = readSessionIndex(input.env);
  if (index.kind === 'failed') {
    indexProblem = `the sessions index ${index.path}: ${index.error}`;
    problems.push(indexProblem);
  }
  if (index.kind === 'read') {
    for (const session of index.sessions) {
      for (const sighting of session.sightings) {
        if (repoOf.get(sighting.beadsDir) == null) {
          repoOf.set(sighting.beadsDir, sighting.repo);
        }
      }
    }
  }
  const exports: ReturnType<typeof knownExports>['exports'] = [];
  const readPaths = new Set<string>();
  for (const [dir, named] of repoOf) {
    if (goneWithoutDatabase(dir)) continue;
    const read = readExportIndex(dir);
    if (read.kind === 'failed') {
      problems.push(`${read.path}: ${read.reason}`);
      unread.push({
        path: read.path,
        reason: read.reason,
        repo: repoOfBeadsDir(dir, named),
      });
      continue;
    }
    if (readPaths.has(read.index.path)) continue;
    readPaths.add(read.index.path);
    exports.push({dir, index: read.index, named});
  }
  return {exports, indexProblem, problems, unread};
}

/**
 * home-base-5igc3.4 D3: questions by bead id, in the same exports
 * locateQuestionId reads. Each id maps to the newest record of it in each
 * export that holds it. An export that could not be read is in `problems`,
 * so an id missing from `found` is not known to be absent; an id with two
 * records in one export whose newest cannot be told is in `unsure`.
 */
export function locateQuestionBeads(input: {
  env: EnvLike;
  firstDirs?: readonly string[];
  ids: readonly string[];
}): {
  found: ReadonlyMap<string, TreeIssue[]>;
  problems: string[];
  unsure: ReadonlySet<string>;
} {
  const {exports, problems} = knownExports(input);
  const found = new Map<string, TreeIssue[]>();
  const unsure = new Set<string>();
  for (const {index} of exports) {
    for (const id of input.ids) {
      const newest = newestRecord(
        (index.byId.get(id) ?? []).map((record) => record.issue),
      );
      if (newest == null) continue;
      if (!newest.decided) unsure.add(id);
      found.set(id, [...(found.get(id) ?? []), newest.issue]);
    }
  }
  return {found, problems, unsure};
}

/**
 * home-base-qzftf.34 DU4: every bead whose newest record carries `label`, in
 * every export the sessions index knows (and `firstDirs`), once each, with the
 * repo its export belongs to. An export that could not be read is in
 * `unread`, by repo (home-base-qzftf.34.2 F3), as is one with a line that
 * names the label and does not parse: a bead missing from `found` is then not
 * known to be absent. `indexProblem` says the sessions index could not be
 * read, so which repos there are is unknown. `readRepos` counts the repos
 * whose exports were read whole.
 */
export function locateLabelledBeads(input: {
  env: EnvLike;
  firstDirs?: readonly string[];
  label: string;
}): {
  found: {issue: TreeIssue; repo: string}[];
  indexProblem: null | string;
  readRepos: number;
  unread: UnreadExport[];
} {
  const {exports, indexProblem, unread} = knownExports(input);
  const found = new Map<string, {issue: TreeIssue; repo: string}>();
  const readRepos = new Set<string>();
  // The label as it is written in an export line: a line holding it that does
  // not parse may be such a bead (critical rule 7).
  const needle = JSON.stringify(input.label);
  for (const {dir, index, named} of exports) {
    const repo = repoOfBeadsDir(dir, named);
    const broken = index.unparsed.find((line) => line.raw.includes(needle));
    if (broken != null) {
      unread.push({
        path: index.path,
        reason: `line ${broken.lineNumber} names the label ${input.label} and is not a bead record (${broken.reason})`,
        repo,
      });
    } else {
      readRepos.add(repo);
    }
    for (const record of index.byLabel.get(input.label) ?? []) {
      const {id} = record.issue;
      if (found.has(id)) continue;
      const newest = newestRecord(
        (index.byId.get(id) ?? []).map((entry) => entry.issue),
      );
      if (newest == null) continue;
      // Its newest record may have lost the label since.
      if (!newest.issue.labels.includes(input.label)) continue;
      found.set(id, {issue: newest.issue, repo});
    }
  }
  // A repo with one export read and another not is not read whole.
  for (const entry of unread) readRepos.delete(entry.repo);
  return {
    found: [...found.values()],
    indexProblem,
    readRepos: readRepos.size,
    unread,
  };
}

/** Every question, in every export the sessions index knows, holding `number`. */
export function locateQuestionId(input: {
  env: EnvLike;
  /** Dirs to read first (the session's own). */
  firstDirs?: readonly string[];
  number: number;
}): LocatedQuestionId {
  const {exports, problems} = knownExports(input);
  const found = new Map<string, LocatedQuestion>();
  for (const {dir, index: exportIndex, named} of exports) {
    const holders: {form: 'chain' | 'machine'; issue: TreeIssue}[] = [];
    for (const [label, records] of exportIndex.byLabel) {
      const parsed = parseQuestionIdLabel(label);
      if (parsed == null || parsed.form === 'unreadable') continue;
      if (parsed.number !== input.number) continue;
      for (const record of records) {
        holders.push({form: parsed.form, issue: record.issue});
      }
    }
    for (const {form, issue} of holders) {
      if (found.has(issue.id)) continue;
      const [parentId] = issue.parentIds;
      const parentRecord =
        parentId == null
          ? null
          : (newestRecord(
              (exportIndex.byId.get(parentId) ?? []).map(
                (record) => record.issue,
              ),
            )?.issue ?? null);
      found.set(issue.id, {
        form,
        id: issue.id,
        issue,
        parent:
          parentId == null
            ? null
            : {
                id: parentId,
                labels: parentRecord?.labels ?? null,
                title: parentRecord?.title ?? null,
              },
        repo: repoOfBeadsDir(dir, named),
        status: issue.status,
        title: issue.title,
      });
    }
  }
  // Open questions first, then D2 ids before old ones, then by id.
  const rank = (entry: LocatedQuestion): number =>
    (entry.status === 'closed' ? 2 : 0) + (entry.form === 'chain' ? 1 : 0);
  return {
    found: [...found.values()].sort((a, b) => {
      const byRank = rank(a) - rank(b);
      return byRank !== 0
        ? byRank
        : a.id.localeCompare(b.id, 'en', {numeric: true});
    }),
    problems,
  };
}

/** One located question in words, for a refusal. */
export function locatedWords(entry: LocatedQuestion): string {
  const under =
    entry.parent == null
      ? ''
      : `, filed under ${entry.parent.id}${entry.parent.title == null ? '' : ` "${entry.parent.title}"`}`;
  const old = entry.form === 'chain' ? ', an old per-chain id' : '';
  return `${entry.id} in ${entry.repo}${under}: "${entry.title}" (${entry.status}${old})`;
}
