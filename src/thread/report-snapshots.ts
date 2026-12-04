/**
 * The local state behind shorter repeat reports (home-base-1rxt0.4 D6): one
 * snapshot per `thread status` run, and the end of Claude's previous turn
 * from the transcript. report-delta.ts decides from what this reads.
 *
 * Snapshots live in `<threads state dir>/report-snapshots/<session id>.jsonl`,
 * one JSON line per run, the newest REPORT_SNAPSHOTS_KEPT kept. Local state,
 * never beads (D6). Saved by every run of the session's own `thread status`,
 * whatever the trim guard knob says, because the markers need them too.
 *
 * Separate from the trim guard's status-blocks file on purpose: that one
 * holds rendered text, is written only with `trimGuard` on, and drops a run
 * whose block did not change, so it cannot say what the report at the end of
 * a turn contained.
 *
 * SHOWN (home-base-sg9q9.11 F1): each snapshot carries the digest of its
 * printed block, and the Stop hook marks `shownAt` on every snapshot whose
 * block is in the final assistant message (markReportsShown), whatever the
 * trim guard knob says. Only a shown snapshot can be the last report. Nothing
 * marked (the hook did not run, could not write, or the block was cut) leaves
 * the next report in full: the cautious direction.
 */

import type {StepBead, StepRead} from './chain-step';
import type {EnvLike} from './paths';
import type {
  ReportBaseline,
  ReportSnapshot,
  ReportTurn,
  SnapshotBlock,
  SnapshotItems,
  SnapshotsRead,
  TurnEndRead,
  TurnEndsRead,
} from './report-delta';
import type {NormalizedText} from './trim-guard';

import {
  closeSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'fs';
import {dirname} from 'path';

import {reportSnapshotsPath} from './archive';
import {backLinkOf, stepBack} from './chain-step';
import {transcriptMarkOf} from './handoff-predecessor';
import {blockDigest, chooseBaseline, newestShownSnapshot} from './report-delta';
import {PICKED_UP_LABEL, SID_LABEL_PREFIX} from './session-bead';
import {normalizeText} from './trim-guard';

/**
 * How many snapshots one session keeps. A turn runs `thread status` two or
 * three times, so this covers well over ten turns; only the newest one before
 * the previous turn's end is ever read.
 */
export const REPORT_SNAPSHOTS_KEPT = 40;

/** The first window read from the transcript's end; it grows fourfold. */
export const TURN_END_FIRST_WINDOW = 256 * 1024;

function errorCode(error: unknown): string {
  return error != null && typeof error === 'object' && 'code' in error
    ? String((error as {code: unknown}).code)
    : '';
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isItems(value: unknown): value is SnapshotItems {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  return Object.values(value).every((entry) => typeof entry === 'string');
}

/** One optional field of a line: its value, or `ok: false` for a bad shape. */
type FieldRead<T> = {ok: false} | {ok: true; value: T | null};

/**
 * A snapshot's `block` field: absent (a snapshot saved before F1) is null; a
 * well-formed one is kept; anything else makes the line malformed.
 */
function blockField(value: unknown): FieldRead<SnapshotBlock> {
  if (value === undefined || value === null) return {ok: true, value: null};
  if (typeof value !== 'object' || Array.isArray(value)) return {ok: false};
  const {digest, lines} = value as {digest?: unknown; lines?: unknown};
  if (typeof digest !== 'string' || digest === '') return {ok: false};
  if (typeof lines !== 'number' || !Number.isInteger(lines) || lines < 1) {
    return {ok: false};
  }
  return {ok: true, value: {digest, lines}};
}

/** A snapshot's `shownAt`: absent is null; a readable time is kept. */
function shownAtField(value: unknown): FieldRead<string> {
  if (value === undefined || value === null) return {ok: true, value: null};
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
    return {ok: false};
  }
  return {ok: true, value};
}

/**
 * home-base-88y8m D4: a snapshot's `message`: absent (a snapshot saved before
 * D4) or null is null; a string is kept; anything else makes the line
 * malformed.
 */
function messageField(value: unknown): FieldRead<string> {
  if (value === undefined || value === null) return {ok: true, value: null};
  return typeof value === 'string' ? {ok: true, value} : {ok: false};
}

/**
 * home-base-eoesm.3: a snapshot's `turn`: absent or null is undefined (every
 * snapshot not made by `thread mod-report`); two readable times are kept;
 * anything else makes the line malformed.
 */
function turnField(value: unknown): FieldRead<ReportTurn> {
  if (value === undefined || value === null) return {ok: true, value: null};
  if (typeof value !== 'object' || Array.isArray(value)) return {ok: false};
  const {endedAt, startedAt} = value as {
    endedAt?: unknown;
    startedAt?: unknown;
  };
  if (
    typeof startedAt !== 'string' ||
    typeof endedAt !== 'string' ||
    Number.isNaN(Date.parse(startedAt)) ||
    Number.isNaN(Date.parse(endedAt))
  ) {
    return {ok: false};
  }
  return {ok: true, value: {endedAt, startedAt}};
}

/**
 * One snapshot as a line of the file, every field written; `turn` only when
 * the snapshot has one, so a line `thread status` saves is what it always was.
 */
function snapshotLine(entry: ReportSnapshot): string {
  return `${JSON.stringify({
    at: entry.at,
    block: entry.block,
    items: entry.items,
    message: entry.message,
    shownAt: entry.shownAt,
    ...(entry.turn == null ? {} : {turn: entry.turn}),
  })}\n`;
}

/**
 * The well-formed snapshots in a file's text, and how many lines were not.
 * home-base-88y8m.8 R4: also where each sits, by its 1-based line number in
 * the file, so a reader can tell a malformed line that came after a snapshot.
 */
function parseSnapshotsText(raw: string): {
  /** The line number of the last malformed line; null when there is none. */
  lastMalformedLine: number | null;
  lines: number;
  malformed: number;
  /** Each snapshot's line number, in the order of `snapshots`. */
  snapshotLines: number[];
  snapshots: ReportSnapshot[];
} {
  const snapshots: ReportSnapshot[] = [];
  const snapshotLines: number[] = [];
  let lastMalformedLine: number | null = null;
  let lines = 0;
  let malformed = 0;
  for (const [index, line] of raw.split('\n').entries()) {
    if (line.trim() === '') continue;
    lines += 1;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line) as unknown;
    } catch {
      malformed += 1;
      lastMalformedLine = index + 1;
      continue;
    }
    const entry = (parsed ?? {}) as {
      at?: unknown;
      block?: unknown;
      items?: unknown;
      message?: unknown;
      shownAt?: unknown;
      turn?: unknown;
    };
    const block = blockField(entry.block);
    const message = messageField(entry.message);
    const shownAt = shownAtField(entry.shownAt);
    const turn = turnField(entry.turn);
    if (
      typeof entry.at !== 'string' ||
      Number.isNaN(Date.parse(entry.at)) ||
      !isItems(entry.items) ||
      !block.ok ||
      !message.ok ||
      !shownAt.ok ||
      !turn.ok
    ) {
      malformed += 1;
      lastMalformedLine = index + 1;
      continue;
    }
    snapshots.push({
      at: entry.at,
      block: block.value,
      items: entry.items,
      message: message.value,
      shownAt: shownAt.value,
      ...(turn.value == null ? {} : {turn: turn.value}),
    });
    snapshotLines.push(index + 1);
  }
  return {lastMalformedLine, lines, malformed, snapshotLines, snapshots};
}

/**
 * This session's snapshot file, parsed, with its path. No file, or a file with
 * no lines, is `none`. An unreadable file, or one with lines and none
 * parseable, is `unknown`: never read as "no earlier report" (critical rule 7).
 */
function readSnapshotsFile(
  sessionId: string,
  env: EnvLike,
):
  | {kind: 'none'}
  | {
      kind: 'parsed';
      parsed: ReturnType<typeof parseSnapshotsText>;
      path: string;
    }
  | {kind: 'unknown'; reason: string} {
  const path = reportSnapshotsPath(sessionId, env);
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return {kind: 'none'};
    return {kind: 'unknown', reason: `read ${path}: ${errorText(error)}`};
  }
  const parsed = parseSnapshotsText(raw);
  if (parsed.lines === 0) return {kind: 'none'};
  if (parsed.snapshots.length === 0) {
    return {
      kind: 'unknown',
      reason: `${path}: none of its ${parsed.lines} line(s) could be parsed`,
    };
  }
  return {kind: 'parsed', parsed, path};
}

/**
 * This session's snapshots, oldest first. No file, or a file with no lines, is
 * `none`. An unreadable file, or one with lines and none parseable, is
 * `unknown`: never read as "no earlier report" (critical rule 7).
 */
export function readReportSnapshots(
  sessionId: string,
  env: EnvLike = process.env,
): SnapshotsRead {
  const file = readSnapshotsFile(sessionId, env);
  if (file.kind !== 'parsed') return file;
  return {kind: 'found', snapshots: file.parsed.snapshots};
}

/** home-base-88y8m D4: what `thread show` reads for its `## From Claude`. */
export type ShownMessageRead =
  /** No snapshot was shown, or the newest shown one had no message. */
  | {kind: 'none'}
  | {
      at: string;
      /**
       * home-base-88y8m.8 R4: that snapshot's printed block, so `thread show`
       * can tell whether Claude's last message is that report; null when the
       * snapshot has none.
       */
      block: SnapshotBlock | null;
      kind: 'found';
      message: string;
    }
  | {kind: 'unknown'; reason: string};

/**
 * D4: the message of the NEWEST snapshot Justin was shown (any turn). A newest
 * shown snapshot without one is `none`: an older message would be stale. An
 * unreadable file is `unknown`, never `none` (critical rule 7).
 *
 * home-base-88y8m.8 R4: so is a file with a malformed line AFTER the newest
 * shown snapshot (or with no shown snapshot at all): that line may be a newer
 * shown snapshot, and its message, or its lack of one, cannot be read. An
 * older message must not then be shown as the current one.
 */
export function newestShownMessage(
  sessionId: string,
  env: EnvLike = process.env,
): ShownMessageRead {
  const file = readSnapshotsFile(sessionId, env);
  if (file.kind !== 'parsed') return file;
  const {lastMalformedLine, snapshotLines, snapshots} = file.parsed;
  let newestIndex = -1;
  for (let index = snapshots.length - 1; index >= 0; index -= 1) {
    if (snapshots[index]?.shownAt != null) {
      newestIndex = index;
      break;
    }
  }
  const newestLine = snapshotLines[newestIndex] ?? 0;
  if (lastMalformedLine != null && lastMalformedLine > newestLine) {
    return {
      kind: 'unknown',
      reason: `${file.path}: line ${lastMalformedLine} could not be parsed, and it comes after ${newestIndex < 0 ? 'every snapshot' : 'the newest report you were shown'}, so a newer report you saw may be in it`,
    };
  }
  const newest = snapshots[newestIndex];
  if (newest?.message == null) return {kind: 'none'};
  return {
    at: newest.at,
    block: newest.block,
    kind: 'found',
    message: newest.message,
  };
}

export type SnapshotSaveOutcome =
  | {error: string; kind: 'failed'; path: string}
  | {kind: 'saved'; path: string};

/**
 * F1: the block of a printed Part 1, as a snapshot holds it. `text` is what
 * the trim guard saves: renderPartOne in the plain style. Null when the text
 * holds no block start at its first line, so such a snapshot can never count
 * as shown.
 */
export function snapshotBlockOf(text: string): SnapshotBlock | null {
  const normalized = normalizeText(text);
  if (normalized.starts[0] !== 0 || normalized.lines.length === 0) return null;
  return {
    digest: blockDigest(normalized.lines),
    lines: normalized.lines.length,
  };
}

/**
 * F1: does the reply hold this block, as a consecutive run of its normalized
 * lines beginning at one of its block starts? The trim guard's blockIsInReply,
 * compared by digest.
 */
export function blockShownIn(
  block: SnapshotBlock,
  reply: NormalizedText,
): boolean {
  return reply.starts.some(
    (start) =>
      start + block.lines <= reply.lines.length &&
      blockDigest(reply.lines.slice(start, start + block.lines)) ===
        block.digest,
  );
}

/** Rewrite the file through a temporary file and a rename. Throws. */
function writeSnapshots(
  path: string,
  entries: readonly ReportSnapshot[],
): void {
  const temp = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(path), {recursive: true});
    writeFileSync(temp, entries.map(snapshotLine).join(''));
    renameSync(temp, path);
  } catch (error) {
    try {
      rmSync(temp, {force: true});
    } catch {
      // The temp file is the smaller problem; the caller reports the real one.
    }
    throw error;
  }
}

/**
 * Append one snapshot, keeping the newest REPORT_SNAPSHOTS_KEPT and every
 * field of the ones kept (a `shownAt` survives the next save). Rewrites
 * through a temporary file and a rename, so a reader never sees half a file.
 * NEVER THROWS: `thread status` still prints when this fails.
 */
export function saveReportSnapshot(args: {
  at: Date;
  /** F1: the printed block (snapshotBlockOf); null when there was none. */
  block: SnapshotBlock | null;
  env?: EnvLike;
  items: SnapshotItems;
  /** home-base-88y8m D4: the `--message` text; null or absent for none. */
  message?: string | null;
  /**
   * home-base-eoesm.3: `thread mod-report`'s run. The snapshot is saved shown
   * at `shownAt` (the mod shows it, so no paste will mark it) and carries the
   * turn it was made for. Null or absent: an ordinary `thread status` run.
   */
  modReport?: null | {shownAt: Date; turn: ReportTurn};
  sessionId: string;
}): SnapshotSaveOutcome {
  const env = args.env ?? process.env;
  const path = reportSnapshotsPath(args.sessionId, env);
  try {
    let raw = '';
    try {
      raw = readFileSync(path, 'utf8');
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error;
    }
    const mod = args.modReport ?? null;
    const next: ReportSnapshot[] = [
      ...parseSnapshotsText(raw).snapshots,
      {
        at: args.at.toISOString(),
        block: args.block,
        items: args.items,
        message: args.message ?? null,
        shownAt: mod == null ? null : mod.shownAt.toISOString(),
        ...(mod == null ? {} : {turn: mod.turn}),
      },
    ].slice(-REPORT_SNAPSHOTS_KEPT);
    writeSnapshots(path, next);
    return {kind: 'saved', path};
  } catch (error) {
    return {error: errorText(error), kind: 'failed', path};
  }
}

export type MarkShownOutcome =
  /** The reply holds no block start: nothing was read. */
  | {kind: 'noBlock'}
  /** The file is missing or holds no snapshot whose block the reply holds. */
  | {kind: 'noMatch'}
  | {error: string; kind: 'failed'; path: string}
  /** `at` of each snapshot newly marked shown. */
  | {kind: 'marked'; marked: string[]; path: string};

/**
 * F1, at Stop: mark `shownAt` on every snapshot whose block is in `reply`, the
 * payload's `last_assistant_message` (what Justin was shown). The cheap case,
 * a reply with no block, reads nothing. NEVER THROWS: a failure marks nothing,
 * and the next report is in full.
 */
export function markReportsShown(args: {
  env?: EnvLike;
  now: Date;
  reply: string;
  sessionId: string;
}): MarkShownOutcome {
  const reply = normalizeText(args.reply);
  if (reply.starts.length === 0) return {kind: 'noBlock'};
  const env = args.env ?? process.env;
  const path = reportSnapshotsPath(args.sessionId, env);
  try {
    let raw: string;
    try {
      raw = readFileSync(path, 'utf8');
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return {kind: 'noMatch'};
      throw error;
    }
    // A malformed line is dropped by the rewrite, as saveReportSnapshot does.
    const {snapshots} = parseSnapshotsText(raw);
    const marked: string[] = [];
    const next = snapshots.map((snapshot) => {
      if (
        snapshot.shownAt != null ||
        snapshot.block == null ||
        !blockShownIn(snapshot.block, reply)
      ) {
        return snapshot;
      }
      marked.push(snapshot.at);
      return {...snapshot, shownAt: args.now.toISOString()};
    });
    if (marked.length === 0) return {kind: 'noMatch'};
    writeSnapshots(path, next);
    return {kind: 'marked', marked, path};
  } catch (error) {
    return {error: errorText(error), kind: 'failed', path};
  }
}

/**
 * The ends of the transcript's newest turns (`turn_duration` records), newest
 * first: up to `count` of them, and only those dated before `beforeMs` when it
 * is given (home-base-eoesm.6 F8: `thread mod-report` runs after its own
 * turn's record is written, so it asks for the ends before its turn began).
 * Never the message log's `event: "Stop"`, which is rewritten as `backfill`
 * (pkg CLAUDE.md, Gotchas); a Stop a hook blocked writes only
 * `stop_hook_summary`, so it is not a turn end. Read from the end in a window
 * that grows fourfold until enough records are found or the whole file was
 * read, so a long current turn cannot hide the previous turn's end. The
 * record's shape is transcriptMarkOf's, so a subagent's record never counts.
 * A record with no timestamp, or (with `beforeMs`) one whose time cannot be
 * read, fails the read: whatever it hides is not skipped.
 */
export function readTurnEnds(
  path: string,
  want: {beforeMs: null | number; count: number},
  firstWindow: number = TURN_END_FIRST_WINDOW,
): TurnEndsRead {
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch (error) {
    return {
      kind: 'failed',
      reason: `${path} could not be opened: ${errorText(error)}`,
    };
  }
  try {
    const size = fstatSync(fd).size;
    let window = Math.min(size, Math.max(1, firstWindow));
    for (;;) {
      const buffer = Buffer.alloc(window);
      let read = 0;
      while (read < window) {
        const got = readSync(
          fd,
          buffer,
          read,
          window - read,
          size - window + read,
        );
        if (got === 0) break;
        read += got;
      }
      if (read < window) {
        return {
          kind: 'failed',
          reason: `${path} gave ${read} of ${window} bytes (it shrank while being read)`,
        };
      }
      const lines = buffer.toString('utf8').split('\n');
      // A window that starts mid-file starts mid-line; the last piece is ''
      // after a final newline, or a line Claude Code is still writing.
      if (window < size) lines.shift();
      lines.pop();
      const ends: string[] = [];
      for (let index = lines.length - 1; index >= 0; index -= 1) {
        const line = lines[index] ?? '';
        if (!line.includes('turn_duration')) continue;
        let record: unknown;
        try {
          record = JSON.parse(line) as unknown;
        } catch {
          continue;
        }
        const mark = transcriptMarkOf(record);
        if (mark?.kind !== 'turnEnd') continue;
        if (mark.at == null) {
          return {
            kind: 'failed',
            reason: `the ${ends.length === 0 ? 'newest' : 'second newest'} turn_duration record in ${path} has no timestamp`,
          };
        }
        if (want.beforeMs != null) {
          const atMs = Date.parse(mark.at);
          if (Number.isNaN(atMs)) {
            return {
              kind: 'failed',
              reason: `a turn_duration record in ${path} has an unreadable time ${JSON.stringify(mark.at)}`,
            };
          }
          if (atMs >= want.beforeMs) continue;
        }
        ends.push(mark.at);
        if (ends.length >= want.count) return {ends, kind: 'found'};
      }
      if (window >= size) {
        return ends.length === 0 ? {kind: 'none'} : {ends, kind: 'found'};
      }
      window = Math.min(size, window * 4);
    }
  } catch (error) {
    return {
      kind: 'failed',
      reason: `${path} could not be read: ${errorText(error)}`,
    };
  } finally {
    closeSync(fd);
  }
}

/**
 * The time of the transcript's newest `turn_duration` record: the end of
 * Claude's previous turn (readTurnEnds, one end, no time limit).
 */
export function readNewestTurnEnd(
  path: string,
  firstWindow: number = TURN_END_FIRST_WINDOW,
): TurnEndRead {
  const read = readTurnEnds(path, {beforeMs: null, count: 1}, firstWindow);
  if (read.kind !== 'found') return read;
  const [at] = read.ends;
  return at == null ? {kind: 'none'} : {at, kind: 'found'};
}

/**
 * home-base-5igc3.4 D1: what reportBaselineFor needs to look behind this
 * session in its handoff chain.
 */
export interface ChainBaselineInput {
  /**
   * This session's bead, its id and labels; null when it could not be read,
   * and then nothing is looked up (the report stays `first`: every item whole).
   */
  bead: null | StepBead;
  /** The most earlier sessions to step back through (CHAIN_WALK_LIMIT). */
  limit: number;
  /**
   * Made only when the bead carries `continues:`, so a session that continues
   * nothing reads nothing more (D1: lazy). The real one is chain-walk.ts's
   * realChainWalkReaders, the readers every chain reader uses.
   */
  readers: () => {readBead: (beadId: string) => StepRead<StepBead>};
}

/** "No report you saw … could be found", after `taken` earlier sessions. */
function noneSeenWords(taken: number): string {
  if (taken === 0) return 'no report you saw from this session could be found';
  const sessions = taken === 1 ? 'the session' : `the ${taken} sessions`;
  return `no report you saw from this session or ${sessions} it continues could be found`;
}

/**
 * D1: the last report Justin saw from the sessions this one continues, one
 * step back at a time (chain-step.ts stepBack, the step every chain reader
 * takes), skipping an ancestor that has none. Not walkChain or
 * chainPredecessors: they fail the whole walk on a problem anywhere in the
 * chain, and a problem behind the ancestor that supplies the report must not
 * matter. Anything that stops the walk before a report is found is `unknown`
 * with its reason in words, never `first` (critical rule 7).
 */
function chainBaseline(
  bead: StepBead,
  chain: ChainBaselineInput,
  readSnapshots: (sessionId: string) => SnapshotsRead,
): ReportBaseline {
  if (!bead.labels.includes(PICKED_UP_LABEL)) {
    return {
      kind: 'unknown',
      reason: `the handoff pickup has not finished (${bead.id} has no ${PICKED_UP_LABEL} label), so the requests and questions carried from the session this one continues may not all be in this report`,
    };
  }
  const {readBead} = chain.readers();
  const state = {limit: chain.limit, seen: new Set([bead.id]), taken: 0};
  let current: StepBead = bead;
  const notFound = (): string => noneSeenWords(state.taken);
  for (;;) {
    const step = stepBack(current, state, readBead);
    switch (step.kind) {
      case 'root':
        return {kind: 'unknown', reason: notFound()};
      case 'loop':
        return {
          kind: 'unknown',
          reason: `${notFound()}, and the chain loops back to ${step.id}`,
        };
      case 'tooLong':
        return {
          kind: 'unknown',
          reason: `${notFound()}, and the chain is longer than ${chain.limit} sessions; the walk stopped at ${current.id}`,
        };
      case 'twoPredecessors':
        return {
          kind: 'unknown',
          reason: `${notFound()}, and ${current.id} names ${step.ids.length} predecessors (${step.ids.join(', ')})`,
        };
      case 'unreadable':
        return {
          kind: 'unknown',
          reason: `${notFound()}, and ${current.id} continues ${step.id}, which could not be read: ${step.read.reason}`,
        };
      case 'next':
        break;
    }
    state.taken += 1;
    current = step.bead;
    const sids = current.labels
      .filter((label) => label.startsWith(SID_LABEL_PREFIX))
      .map((label) => label.slice(SID_LABEL_PREFIX.length));
    const [sessionId] = sids;
    if (sessionId == null || sids.length > 1) {
      return {
        kind: 'unknown',
        reason: `${current.id}, a session this one continues, has ${sids.length === 0 ? `no ${SID_LABEL_PREFIX} label` : `${sids.length} ${SID_LABEL_PREFIX} labels`}, so which reports are its own is unknown`,
      };
    }
    const read = readSnapshots(sessionId);
    if (read.kind === 'unknown') {
      return {
        kind: 'unknown',
        reason: `could not read the reports of ${current.id}, a session this one continues: ${read.reason}`,
      };
    }
    const shown =
      read.kind === 'found' ? newestShownSnapshot(read.snapshots) : null;
    if (shown != null) {
      return {
        kind: 'found',
        snapshot: shown,
        source: {beadId: current.id, kind: 'chain'},
      };
    }
    // No report of it was shown: the one before it may have been.
  }
}

/**
 * D6: the last report for `thread status` in this session. home-base-5igc3.4
 * D1: when this session has shown none (`first`) and its bead carries
 * `continues:`, the last one Justin saw from its handoff chain.
 */
export function reportBaselineFor(input: {
  /** D1; null or absent: this session's own reports only. */
  chain?: ChainBaselineInput | null;
  env: EnvLike;
  /** Any session's snapshots, by Claude session id; tests inject it. */
  readSnapshots?: (sessionId: string) => SnapshotsRead;
  sessionId: string;
  /** The transcript's path, or why it is not known. */
  transcript: {ok: true; path: string} | {ok: false; reason: string};
}): ReportBaseline {
  const readSnapshots =
    input.readSnapshots ??
    ((sessionId: string) => readReportSnapshots(sessionId, input.env));
  const own = chooseBaseline(readSnapshots(input.sessionId), () =>
    input.transcript.ok
      ? readNewestTurnEnd(input.transcript.path)
      : {kind: 'failed', reason: input.transcript.reason},
  );
  // Own `found` wins and own `unknown` stays: only `first` looks further.
  if (own.kind !== 'first') return own;
  const chain = input.chain ?? null;
  const bead = chain?.bead ?? null;
  if (chain == null || bead == null) return own;
  // D2: a session that continues nothing owns everything its report shows.
  if (backLinkOf(bead.labels).kind === 'root') return own;
  return chainBaseline(bead, chain, readSnapshots);
}
