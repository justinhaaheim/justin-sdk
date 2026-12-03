/**
 * A session's beads, as one tree (status report v4, epic home-base-vzwbj.4 D1;
 * built by home-base-vzwbj.4.3): the session bead, its requests, each
 * request's children, and every question — read from the `.beads/issues.jsonl`
 * EXPORT of every beads DB the sessions index names for the session: the
 * export br writes for that DB, located by `readBeadsExport` (which, for an
 * old worktree entry under a br that shares the primary's DB, is the
 * primary's file; home-base-dj5m9.1.2).
 *
 * WHY THE EXPORT AND NOT `br` (decided by home-base-vzwbj.4.3, measured on
 * home-base's real DB — the numbers are in that bead's notes). `br list --json`
 * carries no parent field, so the tree needs `br show` per request on top of a
 * `br list` per DB, and each br run costs ~270 ms against home-base's 11 MB DB
 * (dispatch 1's measurement). The export carries everything the tree needs —
 * labels, status, priority, description, close reason, AND each record's
 * `dependencies` with `type: parent-child` — so ONE file read per DB answers
 * the whole tree, which is also what the inbox (dispatch 4) needs for dozens of
 * sessions at once. br rewrites the export after every write (`sync.auto_flush:
 * true`, verified for `--db` writes by dispatch 1), so the export lags the DB
 * behind a writer that passed `--no-auto-flush`, a bead created `--ephemeral`
 * (never exported), and any write while the export holds conflict markers, which
 * br will not rewrite (measured 2026-11-06, home-base-jm5kg.11.2). That staleness
 * is the accepted price, and a session bead missing from the export is checked
 * against the database by loadSession; an export that cannot be READ is a named
 * problem, never an empty tree (rule 7).
 *
 * WHAT COUNTS AS WHAT
 *  - session bead: the record with the id the index names.
 *  - question: a record labelled `ask` + `sid:<id>` (open and closed).
 *  - request: a record labelled `request` + `sid:<id>`, OR a child of the
 *    session bead that is not a question (design item 1).
 *  - a request's children: records whose parent-child dependency names the
 *    request, one level down, that are not questions.
 *  - a request's questions (home-base-vzwbj.4.16 G1): questions carrying the
 *    request's `to:` label (`toLabel` — `thread ask` files every question
 *    under the SESSION bead and links the request by label), plus old-shape
 *    questions that are the request's parent-child children. They never
 *    decide "every child closed": only P0 blocks, and only through the
 *    status. They are shown once, under "Questions for you".
 *  - a record (home-base-qx61b.2.2): a record labelled `fyi` or `reply` +
 *    `sid:<id>` that is neither a question nor a request, found in pass 1
 *    only (design R1 of home-base-qx61b.2: a record has no parent, and
 *    carries neither `ask` nor `request`). Passes 2 and 3 never read the
 *    list, so a record never becomes a request or a question.
 *  - tombstones are skipped everywhere.
 *
 * ONE ID, TWO DBs. A worktree's export and its main checkout's share bead ids
 * (the JSONL is committed), so a session whose index names both can see one id
 * twice with diverged state. The record with the newer `updated_at` wins.
 */

import type {BrIssue} from '../beads/br';

import {readFileSync} from 'fs';
import {join} from 'path';

import {parseBrIssues} from '../beads/br';
import {BEADS_JSONL, recordedBeadsJsonl} from '../beads/jsonl';
import {parseInstant} from './answer-store';
import {ASK_LABEL, FYI_LABEL, REPLY_LABEL} from './ask-format';
import {createFileMemo} from './file-memo';
import {probeErrorMessage} from './paths';
import {REQUEST_LABEL, sidLabel, toLabel} from './session-bead';

/** A bead read from an export, with where it lives and who its parents are. */
export interface TreeIssue extends BrIssue {
  /** The `.beads/` directory whose export it came from. */
  beadsDir: string;
  /** Ids this bead is a parent-child CHILD of (normally one). */
  parentIds: string[];
}

export interface RequestNode {
  /** Its children that are not questions, oldest first. */
  children: TreeIssue[];
  /**
   * The questions (`ask`) for this request, open and closed: its `to:` label,
   * or (old shape) its parent-child children. An old-shape one is the one
   * whose `parentIds` holds the request's id.
   */
  questions: TreeIssue[];
  request: TreeIssue;
}

export interface SessionTree {
  /** Exports that could not be read or parsed, each named. */
  problems: string[];
  /** Every question of the session (`ask` + `sid:`), open and closed. */
  questions: TreeIssue[];
  /**
   * home-base-qx61b.2.2: every light record of the session (`fyi` or `reply`
   * + `sid:`, filed by `thread fyi` and `thread reply`), open and closed,
   * oldest first. Never a request or a question (see the header).
   */
  records: TreeIssue[];
  requests: RequestNode[];
  /**
   * The session bead, or null when no export that COULD be read holds it —
   * `problems` then says why (an unreadable export), or it is absent there.
   */
  session: TreeIssue | null;
  /** Set when `session` is null and every export was read: it is not there. */
  sessionMissing: string | null;
}

export type ExportRead =
  | {kind: 'failed'; path: string; reason: string}
  | {kind: 'read'; path: string; text: string};

/** The failed read of an export whose file could not be located. */
function unlocatedExport(beadsDir: string, reason: string): ExportRead {
  return {kind: 'failed', path: join(beadsDir, BEADS_JSONL), reason};
}

/** The export at `path`, whole; a failure names the file. */
function readExportAt(path: string): ExportRead {
  try {
    return {kind: 'read', path, text: readFileSync(path, 'utf8')};
  } catch (error) {
    const code =
      error != null && typeof error === 'object' && 'code' in error
        ? String((error as {code: unknown}).code)
        : null;
    return {
      kind: 'failed',
      path,
      // Still a FAILURE (the tree is unknown, not empty) — said in fewer words.
      reason:
        code === 'ENOENT'
          ? `${path} does not exist`
          : `could not read ${path}: ${probeErrorMessage(error)}`,
    };
  }
}

/**
 * The export br writes for the beads of `beadsDir`, whole. The file is the one
 * beside the DB br uses (`recordedBeadsJsonl`, home-base-dj5m9.1.2): for a
 * linked worktree whose br shares its primary checkout's DB (br 0.4.1 on),
 * the PRIMARY's export, not the worktree's own copy, which stays at the
 * branch's last commit. Under br before 0.4.1 it is `beadsDir`'s own, as
 * before. Not knowing which file it is is a failed read, never a guess.
 */
export function readBeadsExport(beadsDir: string): ExportRead {
  const located = recordedBeadsJsonl(beadsDir);
  return located.kind === 'failed'
    ? unlocatedExport(beadsDir, located.reason)
    : readExportAt(located.path);
}

/** The parent ids in a record's `dependencies` (type parent-child). */
function parentIdsOf(record: Record<string, unknown>, id: string): string[] {
  const deps = record.dependencies;
  if (!Array.isArray(deps)) return [];
  const parents: string[] = [];
  for (const dep of deps) {
    if (dep == null || typeof dep !== 'object') continue;
    const value = dep as Record<string, unknown>;
    if (value.type !== 'parent-child') continue;
    if (value.issue_id !== undefined && value.issue_id !== id) continue;
    if (typeof value.depends_on_id === 'string') {
      parents.push(value.depends_on_id);
    }
  }
  return parents;
}

/**
 * One export line parsed into everything a TreeIssue holds but the `.beads/`
 * directory it is read for (home-base-qzftf.24.1), or why it is not a record.
 */
export type ExportRecordParse =
  | {issue: BrIssue; ok: true; parentIds: string[]}
  | {ok: false; reason: string};

function parseExportRecord(raw: string): ExportRecordParse {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    return {ok: false, reason: `not JSON: ${probeErrorMessage(error)}`};
  }
  const parsed = parseBrIssues([value]);
  if (!parsed.ok) return {ok: false, reason: parsed.reason};
  const [issue] = parsed.issues;
  if (issue == null) return {ok: false, reason: 'no record'};
  return {
    issue,
    ok: true,
    parentIds: parentIdsOf(value as Record<string, unknown>, issue.id),
  };
}

/** A parsed record as the TreeIssue read for `beadsDir`. */
function treeIssueOf(
  parsed: Extract<ExportRecordParse, {ok: true}>,
  beadsDir: string,
): TreeIssue {
  return {...parsed.issue, beadsDir, parentIds: parsed.parentIds};
}

/** Parse one export line into a TreeIssue, or say why it is not one. */
export function parseExportLine(
  raw: string,
  beadsDir: string,
): {issue: TreeIssue; ok: true} | {ok: false; reason: string} {
  const parsed = parseExportRecord(raw);
  if (!parsed.ok) return parsed;
  return {issue: treeIssueOf(parsed, beadsDir), ok: true};
}

/** What looking one id up in one export found. */
export type ExportRecordLookup =
  | {issue: TreeIssue; kind: 'found'}
  | {kind: 'absent'}
  | {kind: 'deleted'}
  | {kind: 'failed'; reason: string};

/**
 * The record with id `id` in one export's text, without splitting the whole
 * file (home-base's export is ~8 MB): `"id":"<id>"` appears only on that
 * record's own line, because dependencies name their ends `issue_id` and
 * `depends_on_id` (the same fact session-created.ts's JSON_ID relies on). A
 * line holding the needle that does not parse is a failure, never "absent":
 * it could be the very record (rule 7).
 */
export function exportRecordById(
  text: string,
  id: string,
  beadsDir: string,
  path: string,
): ExportRecordLookup {
  const needle = `"id":${JSON.stringify(id)}`;
  let from = 0;
  for (;;) {
    const at = text.indexOf(needle, from);
    if (at === -1) return {kind: 'absent'};
    const start = text.lastIndexOf('\n', at) + 1;
    const newline = text.indexOf('\n', at);
    const end = newline === -1 ? text.length : newline;
    const parsed = parseExportLine(text.slice(start, end), beadsDir);
    if (!parsed.ok) {
      return {
        kind: 'failed',
        reason: `a line of ${path} naming ${id} is not a bead record (${parsed.reason})`,
      };
    }
    if (parsed.issue.id === id) {
      return parsed.issue.status === 'tombstone'
        ? {kind: 'deleted'}
        : {issue: parsed.issue, kind: 'found'};
    }
    from = end;
  }
}

/**
 * Every record of `text` whose line contains one of `needles`, parsed. A line
 * that contains a needle but does not parse is a FAILURE, not a skip: it could
 * be the very bead being looked for.
 */
export function recordsMatching(
  text: string,
  needles: readonly string[],
  beadsDir: string,
  path: string,
): {issues: TreeIssue[]; ok: true} | {ok: false; reason: string} {
  const issues: TreeIssue[] = [];
  if (needles.length === 0) return {issues, ok: true};
  if (!needles.some((needle) => text.includes(needle))) {
    return {issues, ok: true};
  }
  const lines = text.split('\n');
  for (const [index, raw] of lines.entries()) {
    if (raw.trim() === '') continue;
    if (!needles.some((needle) => raw.includes(needle))) continue;
    const parsed = parseExportLine(raw, beadsDir);
    if (!parsed.ok) {
      return {
        ok: false,
        reason: `line ${index + 1} of ${path} is not a bead record (${parsed.reason})`,
      };
    }
    if (parsed.issue.status === 'tombstone') continue;
    issues.push(parsed.issue);
  }
  return {issues, ok: true};
}

/**
 * One export, parsed ONCE and indexed by the three keys readSessionTree looks
 * records up by: id, label, parent id (home-base-9uzxw.7, folded into
 * home-base-9ihcl.4). Built per inbox run, in memory, in the run's LoadCache:
 * the inbox loads ~200 sessions, and recordsMatching split and scanned the
 * whole export (11 MB for home-base) three times for each of them, about 4.6 s
 * of main-thread time per load (profile 2026-11-10, home-base-9ihcl.4 notes).
 *
 * The answers are exactly recordsMatching's, by construction:
 *  - every record keeps its raw line, and a lookup keeps only the records
 *    whose line contains one of the needles, as recordsMatching's prefilter
 *    did (so a record br wrote in some other spelling is missed exactly as
 *    before);
 *  - results come back in file order;
 *  - a line that does not parse is kept, and a lookup with a needle in such a
 *    line FAILS with recordsMatching's own words, never reads as "no records"
 *    (critical rule 7): it could be the very record.
 */
export interface ExportIndex {
  beadsDir: string;
  byId: Map<string, IndexedRecord[]>;
  byLabel: Map<string, IndexedRecord[]>;
  byParent: Map<string, IndexedRecord[]>;
  path: string;
  /** Lines that did not parse, in file order. */
  unparsed: {lineNumber: number; raw: string; reason: string}[];
}

/** A parsed export line: the record, its line, and where it is in the file. */
export interface IndexedRecord {
  issue: TreeIssue;
  /** 1-based, as recordsMatching numbers lines. */
  lineNumber: number;
  raw: string;
}

export type ExportIndexRead =
  | {index: ExportIndex; kind: 'read'}
  | {kind: 'failed'; path: string; reason: string};

function pushTo(
  map: Map<string, IndexedRecord[]>,
  key: string,
  record: IndexedRecord,
): void {
  const list = map.get(key);
  if (list == null) map.set(key, [record]);
  else list.push(record);
}

/**
 * One export's text, split and parsed ONCE, before any `.beads/` directory is
 * stamped on its records (home-base-qzftf.24.1): every non-blank line with its
 * 1-based number, its raw text and its parse. Tombstones are kept here and
 * skipped by `indexParsedExport`, as `indexExport` always skipped them.
 */
export interface ParsedExport {
  lines: ({lineNumber: number; raw: string} & ExportRecordParse)[];
  path: string;
}

/** Split and parse one export's text; no `.beads/` directory is needed. */
export function parseExport(path: string, text: string): ParsedExport {
  const lines: ParsedExport['lines'] = [];
  for (const [at, raw] of text.split('\n').entries()) {
    if (raw.trim() === '') continue;
    lines.push({lineNumber: at + 1, raw, ...parseExportRecord(raw)});
  }
  return {lines, path};
}

/**
 * The index of a parsed export as read for `beadsDir`: each record a TreeIssue
 * that names `beadsDir`. The one place an index is built, for the memo and
 * for the uncached read alike, so the two cannot differ.
 */
export function indexParsedExport(
  parsed: ParsedExport,
  beadsDir: string,
): ExportIndexRead {
  const index: ExportIndex = {
    beadsDir,
    byId: new Map(),
    byLabel: new Map(),
    byParent: new Map(),
    path: parsed.path,
    unparsed: [],
  };
  for (const line of parsed.lines) {
    const {lineNumber, raw} = line;
    if (!line.ok) {
      index.unparsed.push({lineNumber, raw, reason: line.reason});
      continue;
    }
    // recordsMatching skips tombstones, so the index never holds them.
    if (line.issue.status === 'tombstone') continue;
    const issue = treeIssueOf(line, beadsDir);
    const record: IndexedRecord = {issue, lineNumber, raw};
    pushTo(index.byId, issue.id, record);
    for (const label of new Set(issue.labels)) {
      pushTo(index.byLabel, label, record);
    }
    for (const parent of new Set(issue.parentIds)) {
      pushTo(index.byParent, parent, record);
    }
  }
  return {index, kind: 'read'};
}

/** Index one export read. A failed read stays a failure, with its reason. */
export function indexExport(
  read: ExportRead,
  beadsDir: string,
): ExportIndexRead {
  if (read.kind === 'failed') return read;
  return indexParsedExport(parseExport(read.path, read.text), beadsDir);
}

/**
 * home-base-9uzxw.12: each export, kept in memory until the file changes
 * (file-memo.ts), so a long-lived process (the --web server) does not read
 * and index every export again on every refresh.
 *
 * home-base-qzftf.24.1: the memo is keyed by the export's PATH alone, and
 * holds the parsed lines, not an index. Several `.beads/` directories can
 * share one export (a worktree whose br uses its primary's DB: three of
 * home-base's on 2026-12-02), and with the directory in the key each of them
 * read and parsed home-base's 18 MB export again, 4 reads in one inbox load.
 * Now the export is read and parsed once per change of the file, and each
 * directory's index is built from those lines (`indexParsedExport`) and kept
 * beside them: `indexesByExport` is keyed by the parsed object itself, which
 * the memo replaces whenever the file's size or times change, so an index can
 * never outlive the bytes it was built from.
 */
const parsedExportMemo = createFileMemo<ParsedExport>();
const indexesByExport = new WeakMap<
  ParsedExport,
  Map<string, ExportIndexRead>
>();

/**
 * The index of the export at `path` as read for `beadsDir`: from the memo
 * when the file has not changed, else read once (whichever directory asks
 * first) and parsed once. When the memo cannot give it (off, or any failure)
 * the file is read here exactly as before, and a failed read is never cached.
 */
export function readExportIndexAt(
  path: string,
  beadsDir: string,
): ExportIndexRead {
  const parsed = parsedExportMemo.read(path, (bytes) =>
    parseExport(path, bytes.toString('utf8')),
  );
  if (parsed == null) return indexExport(readExportAt(path), beadsDir);
  let byDir = indexesByExport.get(parsed);
  if (byDir == null) {
    byDir = new Map();
    indexesByExport.set(parsed, byDir);
  }
  const known = byDir.get(beadsDir);
  if (known != null) return known;
  const index = indexParsedExport(parsed, beadsDir);
  byDir.set(beadsDir, index);
  return index;
}

/**
 * `indexExport(readBeadsExport(beadsDir), beadsDir)`, from the memo when the
 * export has not changed. Which export to read is decided on every call (the
 * locator is never cached), and a failed read is never cached.
 */
export function readExportIndex(beadsDir: string): ExportIndexRead {
  const located = recordedBeadsJsonl(beadsDir);
  if (located.kind === 'failed') {
    return indexExport(unlocatedExport(beadsDir, located.reason), beadsDir);
  }
  return readExportIndexAt(located.path, beadsDir);
}

/**
 * recordsMatching over an index: of `candidates` (records found by key), the
 * ones whose line holds one of `needles`, in file order; or the same failure
 * recordsMatching gives when a line that does not parse holds a needle.
 */
export function indexedRecordsMatching(
  index: ExportIndex,
  needles: readonly string[],
  candidates: readonly IndexedRecord[],
): {issues: TreeIssue[]; ok: true} | {ok: false; reason: string} {
  if (needles.length === 0) return {issues: [], ok: true};
  const broken = index.unparsed.find((line) =>
    needles.some((needle) => line.raw.includes(needle)),
  );
  if (broken != null) {
    return {
      ok: false,
      reason: `line ${broken.lineNumber} of ${index.path} is not a bead record (${broken.reason})`,
    };
  }
  const seen = new Set<IndexedRecord>();
  const kept: IndexedRecord[] = [];
  for (const record of candidates) {
    if (seen.has(record)) continue;
    seen.add(record);
    if (needles.some((needle) => record.raw.includes(needle))) {
      kept.push(record);
    }
  }
  kept.sort((a, b) => a.lineNumber - b.lineNumber);
  return {issues: kept.map((record) => record.issue), ok: true};
}

function isQuestion(issue: TreeIssue): boolean {
  return issue.labels.includes(ASK_LABEL);
}

/** home-base-qx61b.2.2: a light record, by its `fyi` or `reply` label (R1). */
export function isRecord(issue: {labels: readonly string[]}): boolean {
  return issue.labels.includes(FYI_LABEL) || issue.labels.includes(REPLY_LABEL);
}

/** Oldest first by created_at, then by id, so the order is stable. */
function byCreated(a: TreeIssue, b: TreeIssue): number {
  const at = parseInstant(a.createdAt);
  const bt = parseInstant(b.createdAt);
  if (at != null && bt != null && at !== bt) return at - bt;
  return a.id.localeCompare(b.id, 'en', {numeric: true});
}

/** Keep the newer of two records with one id (see the header). */
function newer(a: TreeIssue, b: TreeIssue): TreeIssue {
  const at = parseInstant(a.updatedAt);
  const bt = parseInstant(b.updatedAt);
  if (at == null) return b;
  if (bt == null) return a;
  return bt > at ? b : a;
}

/**
 * Of several records with one id, in file order: the one newer() keeps, as
 * readSessionTree does, and whether updated_at decided it. It did not when a
 * record's updated_at does not parse or the newest instant is shared: the
 * pick then fell to file order alone (home-base-hg6lz.4 R2). One record is
 * always decided. Null for none.
 */
export function newestRecord(
  records: readonly TreeIssue[],
): {decided: boolean; issue: TreeIssue} | null {
  const [first, ...rest] = records;
  if (first == null) return null;
  let issue = first;
  for (const next of rest) issue = newer(issue, next);
  if (rest.length === 0) return {decided: true, issue};
  const instants = records.map((record) => parseInstant(record.updatedAt));
  const known = instants.filter((at): at is number => at != null);
  if (known.length < instants.length) return {decided: false, issue};
  const newest = Math.max(...known);
  return {
    decided: known.filter((at) => at === newest).length === 1,
    issue,
  };
}

function addTo(map: Map<string, TreeIssue>, issue: TreeIssue): void {
  const existing = map.get(issue.id);
  map.set(issue.id, existing == null ? issue : newer(existing, issue));
}

/** The keys a lookup's records are found by in an index (ids, labels, parents). */
interface LookupKeys {
  ids: readonly string[];
  labels: readonly string[];
  parents: readonly string[];
}

/** One export as readSessionTree reads it: scanned text, or an index. */
interface TreeSource {
  beadsDir: string;
  /** recordsMatching's answer for `needles`; an index finds its candidates by `keys`. */
  find: (
    needles: readonly string[],
    keys: LookupKeys,
  ) => {issues: TreeIssue[]; ok: true} | {ok: false; reason: string};
  path: string;
}

function textSource(beadsDir: string, path: string, text: string): TreeSource {
  return {
    beadsDir,
    find: (needles) => recordsMatching(text, needles, beadsDir, path),
    path,
  };
}

function indexSource(index: ExportIndex): TreeSource {
  return {
    beadsDir: index.beadsDir,
    find: (needles, keys) => {
      const candidates: IndexedRecord[] = [];
      for (const id of keys.ids) candidates.push(...(index.byId.get(id) ?? []));
      for (const label of keys.labels) {
        candidates.push(...(index.byLabel.get(label) ?? []));
      }
      for (const parent of keys.parents) {
        candidates.push(...(index.byParent.get(parent) ?? []));
      }
      return indexedRecordsMatching(index, needles, candidates);
    },
    path: index.path,
  };
}

/**
 * The session's tree from the exports of `beadsDirs` (the session bead's own
 * DB first, then every other DB the index names).
 */
export function readSessionTree(input: {
  beadsDirs: readonly string[];
  /**
   * How an export is read; default `readBeadsExport`. The inbox passes a
   * reader that reads each export once per run (home-base-vzwbj.4.9 F7).
   */
  readExport?: (beadsDir: string) => ExportRead;
  /**
   * home-base-9uzxw.7: an export already indexed (indexExport), read once per
   * run by the inbox. Given, it is used instead of `readExport`, with the same
   * answers; omitted, each export's text is scanned as before, which is
   * cheaper for one session than indexing a whole export.
   */
  readIndex?: (beadsDir: string) => ExportIndexRead;
  sessionBeadId: string;
  sessionId: string;
}): SessionTree {
  const {sessionBeadId, sessionId} = input;
  const readExport = input.readExport ?? readBeadsExport;
  const label = sidLabel(sessionId);
  const problems: string[] = [];
  const texts: TreeSource[] = [];
  for (const beadsDir of [...new Set(input.beadsDirs)]) {
    if (input.readIndex != null) {
      const indexed = input.readIndex(beadsDir);
      if (indexed.kind === 'failed') {
        problems.push(indexed.reason);
        continue;
      }
      texts.push(indexSource(indexed.index));
      continue;
    }
    const read = readExport(beadsDir);
    if (read.kind === 'failed') {
      problems.push(read.reason);
      continue;
    }
    texts.push(textSource(beadsDir, read.path, read.text));
  }

  // Pass 1: everything carrying the session's label, and the session bead.
  const labelled = new Map<string, TreeIssue>();
  const quoted = (id: string): string => JSON.stringify(id);
  for (const source of texts) {
    const found = source.find(
      [quoted(label), `"id":${quoted(sessionBeadId)}`],
      {ids: [sessionBeadId], labels: [label], parents: []},
    );
    if (!found.ok) {
      problems.push(found.reason);
      continue;
    }
    for (const issue of found.issues) {
      // The substring is a prefilter; the LABEL (or the id) decides.
      if (issue.id === sessionBeadId || issue.labels.includes(label)) {
        addTo(labelled, issue);
      }
    }
  }
  const session = labelled.get(sessionBeadId) ?? null;
  const requests = new Map<string, TreeIssue>();
  const questions = new Map<string, TreeIssue>();
  const records = new Map<string, TreeIssue>();
  for (const issue of labelled.values()) {
    if (issue.id === sessionBeadId) continue;
    if (isQuestion(issue)) addTo(questions, issue);
    else if (issue.labels.includes(REQUEST_LABEL)) addTo(requests, issue);
    // home-base-qx61b.2.2: last, so a question or a request is never also a
    // record, and nothing below reads `records`.
    else if (isRecord(issue)) addTo(records, issue);
  }

  // Pass 2: children of the session bead that are not questions are requests.
  // Pass 3: children of every request. One scan each, prefiltered on the ids.
  const childrenOf = (
    parentIds: readonly string[],
  ): {issues: TreeIssue[]; problems: string[]} => {
    const parents = new Set(parentIds);
    const issues = new Map<string, TreeIssue>();
    const childProblems: string[] = [];
    for (const source of texts) {
      const found = source.find(parentIds.map(quoted), {
        ids: [],
        labels: [],
        parents: parentIds,
      });
      if (!found.ok) {
        childProblems.push(found.reason);
        continue;
      }
      for (const issue of found.issues) {
        if (issue.parentIds.some((parent) => parents.has(parent))) {
          addTo(issues, issue);
        }
      }
    }
    return {issues: [...issues.values()], problems: childProblems};
  };

  const sessionChildren = childrenOf([sessionBeadId]);
  problems.push(...sessionChildren.problems);
  for (const child of sessionChildren.issues) {
    if (isQuestion(child)) addTo(questions, child);
    else addTo(requests, child);
  }

  const requestChildren = childrenOf([...requests.keys()]);
  problems.push(...requestChildren.problems);

  // An `ask` under a request (the OLD shape) is that session's question even
  // when it lacks the sid label (filed with plain br): it is listed once, with
  // the rest.
  for (const issue of requestChildren.issues) {
    if (isQuestion(issue)) addTo(questions, issue);
  }

  const nodes: RequestNode[] = [...requests.values()]
    .sort(byCreated)
    .map((request) => {
      const under = requestChildren.issues.filter((issue) =>
        issue.parentIds.includes(request.id),
      );
      // home-base-vzwbj.4.16 G1: a question is this request's when it carries
      // the request's `to:` label (the shape `thread ask` files), OR when it
      // is the request's parent-child child (the old shape, still in exports).
      const link = toLabel(request.id);
      const linked = new Map<string, TreeIssue>();
      for (const question of questions.values()) {
        if (
          question.labels.includes(link) ||
          question.parentIds.includes(request.id)
        ) {
          addTo(linked, question);
        }
      }
      return {
        children: under.filter((issue) => !isQuestion(issue)).sort(byCreated),
        questions: [...linked.values()].sort(byCreated),
        request,
      };
    });

  const uniqueProblems = [...new Set(problems)];
  return {
    problems: uniqueProblems,
    questions: [...questions.values()].sort(byCreated),
    records: [...records.values()].sort(byCreated),
    requests: nodes,
    session,
    sessionMissing:
      session == null && uniqueProblems.length === 0
        ? `${sessionBeadId} is not in ${texts.map((source) => source.path).join(' or ')}`
        : null,
  };
}
