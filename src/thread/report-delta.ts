/**
 * Shorter repeat status reports (home-base-1rxt0.4, design D2, D3 and D6 on
 * that bead): what is new or changed since the last report, and which
 * questions print on one line. Justin, 2026-11-12 (verbatim on
 * home-base-sg9q9.2): "some sort of clear visual indicator for new/changed
 * items", "P2+ are in full the first time", and "the first status report after
 * the new handoff should print everything in full".
 *
 * PURE: no filesystem, no clock. report-snapshots.ts reads the saved
 * snapshots and the transcript's turn boundary, and Part 1 (part-one.ts)
 * renders what this module decides.
 *
 * D6: the LAST REPORT is the newest snapshot that Justin was SHOWN, among
 * those saved at or before the end of Claude's previous turn (the transcript's
 * newest `turn_duration`). Every run inside one turn therefore compares
 * against the same snapshot, so running `thread status` twice in a turn shows
 * the same markers both times.
 *
 * SHOWN (home-base-sg9q9.11 F1): a snapshot is shown once its block appeared
 * in a final assistant message. The Stop hook records that
 * (report-snapshots.ts markReportsShown), from the payload's
 * `last_assistant_message`. A report Claude ran and never pasted (a "waiting
 * for players" turn, a question-only turn, a handoff summary) is never the
 * last report: a question Justin never saw in full must not print on one line.
 *
 * Nothing here is ever a reassuring default (critical rule 7): with no last
 * report, or one that could not be read, nothing is marked AND every question
 * prints in full, and an unreadable one is said in Part 1. The one exception
 * is home-base-5igc3.4 D4 below: under `--changes`, with the full report
 * written to a file in the same run, an unknown last report folds P2 to P4
 * questions onto one line and says so.
 *
 * REVERSED (home-base-5igc3.4, Justin 2026-12-01: "every status report can
 * just be the diff from the last status report. So just what has changed"):
 *  - Justin's 2026-11-12 "the first status report after the new handoff
 *    should print everything in full". A session that continues another now
 *    compares its first report with the last report he saw from its chain
 *    (D1, report-snapshots.ts reportBaselineFor): the handoff pickup carries
 *    the same request and question beads, so that report is comparable. Only
 *    a session that continues nothing still prints everything (D2).
 *  - home-base-13h2s.8's "--changes is NOT used outside mayor sessions: he
 *    asked for the file, not a shorter chat block". Every session's send step
 *    now runs `--changes` (status-report-format.md, D6), and the full report
 *    still goes to him as the file.
 */

import type {AskBeadView} from './ask-render';

import {createHash} from 'crypto';

/** D2: a request or question new since the last report, or changed. */
export type ItemMark = 'changed' | 'new';

/** D2: before a request or question that is new since the last report. */
export const NEW_MARK = '🆕';

/** D2: before a request or question that changed since the last report. */
export const CHANGED_MARK = '🔄';

export function markEmoji(mark: ItemMark): string {
  return mark === 'new' ? NEW_MARK : CHANGED_MARK;
}

/**
 * One report's items: `r:<request id>` or `q:<question id>`, each to the
 * fingerprint of what the report showed for it.
 */
export type SnapshotItems = Record<string, string>;

/**
 * The printed block, as the trim guard compares it: the digest of its
 * normalized lines (trim-guard.ts normalizeText) and how many there are. A
 * reply shows the block when that many lines, from one of its block starts,
 * have the same digest (the trim guard's blockIsInReply, by digest).
 */
export interface SnapshotBlock {
  digest: string;
  lines: number;
}

/**
 * home-base-eoesm.3 item 4: the turn a `thread mod-report` snapshot was made
 * for, as the mod passed it (`--turn-started`, `--turn-ended`).
 */
export interface ReportTurn {
  endedAt: string;
  startedAt: string;
}

/** What one `thread status` run showed, saved in local state (D6). */
export interface ReportSnapshot {
  at: string;
  /** Null for a snapshot saved before F1: it can never count as shown. */
  block: SnapshotBlock | null;
  items: SnapshotItems;
  /**
   * home-base-88y8m D4: Claude's message (`thread status --message`), as the
   * block showed it under `## From Claude`. Null when the run had none, and
   * for every snapshot saved before D4.
   */
  message: string | null;
  /** When a final assistant message first held its block; null until then. */
  shownAt: string | null;
  /**
   * home-base-eoesm.3: present only on a snapshot `thread mod-report` made,
   * after the turn it reports on had ended. It is shown when it is saved (the
   * mod shows it), and it counts as the report at the end of that turn
   * (chooseBaseline). Absent on every other snapshot.
   */
  turn?: ReportTurn;
}

/**
 * home-base-5igc3.4 D1: where a found last report came from. `own`: this
 * session's. `chain`: an earlier session of its handoff chain, the session
 * bead `beadId` (D3 reads the questions that left the report differently).
 */
export type BaselineSource = {beadId: string; kind: 'chain'} | {kind: 'own'};

/**
 * The report this one is compared with. `first`: there is none (the first
 * report of a session that continues no other, D2). `unknown`: it could not
 * be established, and `reason` says why, as a phrase with no final stop.
 */
export type ReportBaseline =
  | {kind: 'first'}
  | {kind: 'found'; snapshot: ReportSnapshot; source: BaselineSource}
  | {kind: 'unknown'; reason: string};

/** What `thread status` hands Part 1. */
export interface ReportDelta {
  baseline: ReportBaseline;
  /**
   * D3: unchanged P2 to P4 questions may print on one line. False when the
   * knob `componentConfig.thread.compactQuestions` is off or `--full` was
   * given.
   */
  compact: boolean;
}

/** How Part 1 shows one question. */
export interface QuestionShown {
  compact: boolean;
  mark: ItemMark | null;
}

export function requestKey(id: string): string {
  return `r:${id}`;
}

export function questionKey(id: string): string {
  return `q:${id}`;
}

function digest(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(value))
    .digest('hex')
    .slice(0, 16);
}

/** F1: a block's normalized lines, as one digest (SnapshotBlock). */
export function blockDigest(lines: readonly string[]): string {
  return digest(lines);
}

/**
 * A question's content: its title, priority and description (the context,
 * options, header and default all live in the description). Never its number
 * in the list, which moves when another question is filed.
 */
export function questionFingerprint(question: AskBeadView): string {
  return digest([
    question.title,
    question.priority,
    question.description ?? null,
  ]);
}

/** What Part 1 shows for a request, without its number. */
export interface RequestShape {
  children: readonly {icon: string; id: string; title: string}[];
  icon: string;
  stage: string | null;
  title: string;
}

/**
 * A request's content as Part 1 shows it: title, icon (done, open, blocked),
 * stage and children. Not the "blocked on question N" words, whose number
 * moves when another question is filed; the 🛑 icon already says it.
 */
export function requestFingerprint(request: RequestShape): string {
  return digest([
    request.title,
    request.icon,
    request.stage,
    request.children.map((child) => [child.id, child.icon, child.title]),
  ]);
}

/** D2: new, changed, or neither. Nothing is marked without a last report. */
export function markOf(
  key: string,
  fingerprint: string,
  baseline: ReportBaseline,
): ItemMark | null {
  if (baseline.kind !== 'found') return null;
  const before = baseline.snapshot.items[key];
  if (before === undefined) return 'new';
  return before === fingerprint ? null : 'changed';
}

/** D3: only P2 to P4 questions ever print on one line. */
export function compactPriority(priority: number | null): boolean {
  return priority === 2 || priority === 3 || priority === 4;
}

/**
 * D3: one line, or in full. One line only for a P2 to P4 question that the
 * last report showed with the same content. In full for P0, P1 and an unknown
 * priority, for a new or changed question, when there is no last report (the
 * first report of a session) or it could not be read, with the knob off, and
 * under `--full`.
 */
export function questionShown(
  question: AskBeadView,
  delta: ReportDelta | null,
): QuestionShown {
  if (delta == null) return {compact: false, mark: null};
  const fingerprint = questionFingerprint(question);
  const key = questionKey(question.id);
  const mark = markOf(key, fingerprint, delta.baseline);
  const compact =
    delta.compact &&
    delta.baseline.kind === 'found' &&
    compactPriority(question.priority) &&
    delta.baseline.snapshot.items[key] === fingerprint;
  return {compact, mark};
}

/** "3", "3 and 4", "3, 4 and 5". */
function numberList(numbers: readonly number[]): string {
  const words = numbers.map(String);
  if (words.length <= 1) return words.join('');
  return `${words.slice(0, -1).join(', ')} and ${words.at(-1) ?? ''}`;
}

/**
 * D3: the one line at the end of the questions, when any of them is on one
 * line. Null when none is.
 */
export function compactQuestionsNote(
  numbers: readonly number[],
): string | null {
  if (numbers.length === 0) return null;
  return numbers.length === 1
    ? `Question ${numberList(numbers)} has not changed since the last report, so it is on one line. Ask for the full report to see it in full.`
    : `Questions ${numberList(numbers)} have not changed since the last report, so each is on one line. Ask for the full report to see them in full.`;
}

/** Said in Part 1 when the last report could not be established. */
export function baselineProblem(baseline: ReportBaseline): string | null {
  return baseline.kind === 'unknown'
    ? `Nothing is marked new or changed, and every question is in full: ${baseline.reason}`
    : null;
}

// ---------------------------------------------------------------------------
// home-base-88y8m D1: `thread status --changes`, only what changed
// ---------------------------------------------------------------------------

/**
 * D1: said in Progress when `--changes` has no last report to compare with
 * (the `first` baseline), so every item is printed. home-base-88y8m.8 R6:
 * says only what is known. chooseBaseline returns `first` when no report was
 * ever saved, and also when none was marked shown (the Stop hook did not run
 * or could not write, or the block was cut) or the one shown fell out of the
 * REPORT_SNAPSHOTS_KEPT kept, so "you have not seen one" would be a claim.
 * home-base-5igc3.4 D2: since D1 a session that continues another never gets
 * `first`, so this line belongs to a session that continues no other, whose
 * report shows only its own requests and questions.
 */
export const CHANGES_ALL_SHOWN_FIRST =
  'Every request and question is shown: no report of this session that you saw could be found.';

/**
 * D1: the one line for the items of a section that `--changes` leaves out,
 * against a FOUND last report only (critical rule 7: "unchanged" is a claim,
 * and without a last report nothing was compared). Null when the section is
 * empty or every item in it is shown.
 */
export function unchangedCountLine(
  kind: 'question' | 'request',
  shown: number,
  total: number,
): string | null {
  const unchanged = total - shown;
  if (total <= 0 || unchanged <= 0) return null;
  if (shown === 0) {
    return `No ${kind} has changed since the last report (${unchanged} unchanged).`;
  }
  return unchanged === 1
    ? `1 more ${kind} has not changed since the last report.`
    : `${unchanged} more ${kind}s have not changed since the last report.`;
}

/**
 * D1: the question ids the last report listed that are not open now, in the
 * last report's order. Empty unless the baseline was found.
 */
export function questionsLeftSince(
  baseline: ReportBaseline,
  openIds: ReadonlySet<string>,
): string[] {
  if (baseline.kind !== 'found') return [];
  return Object.keys(baseline.snapshot.items)
    .filter((key) => key.startsWith('q:'))
    .map((key) => key.slice(2))
    .filter((id) => !openIds.has(id));
}

/** The questions a line names: each id and, when read, its title. */
function namedEntries(
  entries: readonly {id: string; title: null | string}[],
): string {
  return entries
    .map((entry) =>
      entry.title == null ? entry.id : `${entry.id} (${entry.title})`,
    )
    .join(', ');
}

/**
 * D1: "Answered or closed since the last report: Q105 (title), Q107." Each
 * entry is its id and, when its title could be read, the title in brackets.
 * Null for none.
 */
export function answeredSinceLine(
  entries: readonly {id: string; title: null | string}[],
): string | null {
  if (entries.length === 0) return null;
  return `Answered or closed since the last report: ${namedEntries(entries)}.`;
}

/**
 * home-base-5igc3.4 D3: one question that left the report since a last report
 * from the handoff chain, and what a read of it showed. `settled` is true
 * when the read shows it answered or closed, false when it shows it open, and
 * null when it could not be read. `id` is as the report names it (`Q123`).
 */
export interface LeftQuestionRead {
  id: string;
  settled: boolean | null;
  title: null | string;
}

/**
 * D3: under a chain baseline, the questions that left the report and are not
 * shown answered or closed by a read: one the pickup failed to carry would
 * otherwise read as answered (critical rule 7). Null for none.
 */
export function notKnownAnsweredLine(
  entries: readonly {id: string; title: null | string}[],
): string | null {
  if (entries.length === 0) return null;
  return `No longer in this report, and not known to be answered: ${namedEntries(entries)}.`;
}

/**
 * home-base-5igc3.4 D4: under `--changes`, when the last report could not be
 * established and the full report went to a file in the same run, the one
 * line that says why and what was done. Never "unchanged": nothing was
 * compared.
 */
export function changesFoldedLine(reason: string): string {
  return `Could not tell which report you saw last: ${reason}. Nothing is marked new or changed; P2 to P4 questions are on one line here and in full in the report file.`;
}

// ---------------------------------------------------------------------------
// D6: which saved snapshot is the last report
// ---------------------------------------------------------------------------

/** The end of Claude's previous turn, from the transcript. */
export type TurnEndRead =
  | {at: string; kind: 'found'}
  | {kind: 'failed'; reason: string}
  | {kind: 'none'};

/**
 * home-base-eoesm.6 F8: the ends of the newest turns, newest first (at most as
 * many as asked for, at least one when found).
 */
export type TurnEndsRead =
  | {ends: readonly string[]; kind: 'found'}
  | {kind: 'failed'; reason: string}
  | {kind: 'none'};

/** This session's saved snapshots, oldest first. */
export type SnapshotsRead =
  | {kind: 'found'; snapshots: readonly ReportSnapshot[]}
  | {kind: 'none'}
  | {kind: 'unknown'; reason: string};

function atOrBefore(iso: string, endMs: number): boolean {
  const ms = Date.parse(iso);
  return !Number.isNaN(ms) && ms <= endMs;
}

/**
 * home-base-eoesm.3 item 4: a `thread mod-report` snapshot is saved about 2 s
 * AFTER its turn ended, so its `at` never passes atOrBefore against that
 * turn's end. It counts as the report at the end of the turn it was made for:
 * that turn ended by `endMs` when the turn STARTED before it, or ENDED at or
 * before it. Either is enough, because the mod's clock and the transcript's
 * `turn_duration` stamp may differ by milliseconds, and a turn starts well
 * before it ends; a snapshot for a later turn fails both. An unreadable time
 * fails its own test.
 */
function modTurnEndedBy(turn: ReportTurn, endMs: number): boolean {
  const startedMs = Date.parse(turn.startedAt);
  return (
    (!Number.isNaN(startedMs) && startedMs < endMs) ||
    atOrBefore(turn.endedAt, endMs)
  );
}

/**
 * D6: the newest SHOWN snapshot saved at or before the end of the previous
 * turn (F1). None shown is the first report: nothing marked, every question in
 * full. The transcript is read only when there are snapshots to choose from.
 * home-base-eoesm.3: a snapshot `thread mod-report` made counts by its turn
 * (modTurnEndedBy), not by when it was saved.
 */
export function chooseBaseline(
  snapshots: SnapshotsRead,
  readTurnEnd: () => TurnEndRead,
): ReportBaseline {
  if (snapshots.kind === 'unknown') {
    return {
      kind: 'unknown',
      reason: `could not read the earlier reports of this session: ${snapshots.reason}`,
    };
  }
  if (snapshots.kind === 'none') return {kind: 'first'};
  const end = readTurnEnd();
  if (end.kind === 'failed') {
    return {
      kind: 'unknown',
      reason: `could not tell when the previous turn ended: ${end.reason}`,
    };
  }
  // No turn has ended yet: every report so far is this turn's.
  if (end.kind === 'none') return {kind: 'first'};
  const endMs = Date.parse(end.at);
  if (Number.isNaN(endMs)) {
    return {
      kind: 'unknown',
      reason: `the previous turn's end has an unreadable time ${JSON.stringify(end.at)}`,
    };
  }
  for (let index = snapshots.snapshots.length - 1; index >= 0; index -= 1) {
    const snapshot = snapshots.snapshots[index];
    // F1: a report nobody pasted is not a report Justin saw.
    if (snapshot?.shownAt == null) continue;
    if (
      snapshot.turn == null
        ? atOrBefore(snapshot.at, endMs)
        : modTurnEndedBy(snapshot.turn, endMs)
    ) {
      return {kind: 'found', snapshot, source: {kind: 'own'}};
    }
  }
  // No earlier turn showed Justin a report (every snapshot is from this turn,
  // or none was pasted): `first`, which report-snapshots.ts reportBaselineFor
  // then looks behind in the handoff chain (home-base-5igc3.4 D1).
  return {kind: 'first'};
}

/**
 * home-base-5igc3.4 D1: an earlier session's last report, the newest of its
 * snapshots that Justin was shown. Its turn end is not read: every turn of a
 * session that handed off is over. Null when none was shown.
 */
export function newestShownSnapshot(
  snapshots: readonly ReportSnapshot[],
): null | ReportSnapshot {
  for (let index = snapshots.length - 1; index >= 0; index -= 1) {
    const snapshot = snapshots[index];
    if (snapshot?.shownAt != null) return snapshot;
  }
  return null;
}
