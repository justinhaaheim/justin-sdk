/**
 * `thread mod-report` (home-base-eoesm.3 item 3; epic home-base-eoesm D2, D3):
 * the only process the status-report mod runs, at the end of each main-loop
 * turn. It decides whether the turn gets a report, writes it, and prints ONE
 * JSON line on stdout, nothing else there:
 *
 *   {"kind":"report","file":"<absolute path>","chars":<n>}   exit 0
 *   {"kind":"none","why":"<reason>"}                          exit 0
 *   {"kind":"failed","why":"<reason>"}                        exit 1
 *
 * A usage error (a missing or unreadable flag value) prints nothing on stdout,
 * says why on stderr and exits 2.
 *
 * THE DECISION (decideModReport, pure, in this order):
 *   1. not mod mode (the knob off, the runner's or the view mod's marker
 *      absent, or either mod not shown running at the end of the previous
 *      turn: mod-report-state.ts decideReportByModMode) → none; could not
 *      tell → failed;
 *   2. no session bead → none;
 *   3. a handoff was recorded for this session since the turn began → none:
 *      the handoff summary replaces the report (D3);
 *   4. no `thread status` run of this session since the turn began (no report
 *      snapshot of Claude's with `at` at or after `--turn-started`) → none: a
 *      question-only turn (D3);
 *   5. otherwise → report.
 * Anything one of those steps could not read is `failed`, never `none`
 * (critical rule 7).
 *
 * THE REPORT is threadStatusCore's report file, the same code `thread status
 * --changes --message <answer file> --report-file <path>` runs, with the
 * answer under "From Claude". An empty answer is allowed: the report is Part
 * 1 alone. A status block pasted into the answer is left out, and the line
 * then carries `"stripped":true` (home-base-eoesm.6 F1); any other line of 🛑,
 * ♒ or 🕉 is still failed. Its snapshot is saved SHOWN, with the turn, because the mod shows
 * it to Justin and no paste will (report-delta.ts chooseBaseline counts it by
 * its turn).
 *
 * FILES, under <threads state dir>/mod-reports/<session id>/ (mod-report-
 * state.ts): `report-<YYYY-MM-DD-HHMMSS>.md` (the full report, sent to Justin
 * as a file), `changes-<YYYY-MM-DD-HHMMSS>.md` (the changes-only block a
 * session would paste, which the view shows after the turn;
 * home-base-5igc3.54), then `latest.json` naming both (`file`, `block`),
 * written through a temporary file and a rename after them, so a reader never
 * sees half a file.
 */

import type {EnvLike} from './paths';
import type {SnapshotsRead} from './report-delta';
import type {TriageLinksReader} from './triage-links';

import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs';
import {isAbsolute, join, resolve} from 'path';

import {PLAIN_STYLE} from '../cli-style';
import {isSafeSessionId} from './message-log';
import {
  type ModPendingRead,
  modReportChangesFileName,
  modReportFileName,
  modReportLatestPath,
  modReportLatestText,
  modReportsDir,
  readModPending,
  type ReportByModMode,
  reportByModMode,
  retireModPending,
} from './mod-report-state';
import {partOneBlockOf, stripPastedPartOne} from './part-one';
import {threadsStateDir} from './paths';

/**
 * The one line on stdout. `stripped` is present, and true, only when the
 * answer held a pasted status block that the report left out (F1).
 */
export type ModReportLine =
  | {chars: number; file: string; kind: 'report'; stripped?: true}
  | {kind: 'failed'; why: string}
  | {kind: 'none'; why: string};

/** What the decision returns: a report to write, or the line to print. */
export type ModReportDecision =
  | {kind: 'failed'; why: string}
  | {kind: 'none'; why: string}
  | {kind: 'report'};

export type SessionBeadRead =
  | {kind: 'failed'; reason: string}
  | {kind: 'found'}
  | {kind: 'none'; reason: string};

export type HandoffSinceRead =
  | {at: string; kind: 'found'; via: string}
  | {kind: 'failed'; reason: string}
  | {kind: 'none'};

export type StatusRunsRead =
  | {count: number; kind: 'found'}
  | {kind: 'failed'; reason: string}
  | {kind: 'none'};

/**
 * The decision's reads. Each is called only when the decision reaches it, so a
 * session not in mod mode reads nothing past its config and marker.
 */
export interface ModReportReads {
  handoffSince: () => HandoffSinceRead;
  mode: () => ReportByModMode;
  sessionBead: () => SessionBeadRead;
  statusRunsSince: () => StatusRunsRead;
}

/** The handoff summary replaces the report (D3). */
export const NONE_HANDOFF_WORDS = 'the handoff summary replaces the report';

/** No `thread status` run this turn (D3). */
export const NONE_QUESTION_ONLY =
  'question-only turn: thread status did not run in this session since the turn began';

/** The decision, in the order the header gives. Pure. */
export function decideModReport(reads: ModReportReads): ModReportDecision {
  const mode = reads.mode();
  // home-base-eoesm.6 F8: a mode that could not be checked is failed, never
  // none: the runner starts this only after a mod-mode `thread status` run
  // this turn wrote pending.json, so Claude did not paste, and a none would
  // lose the report without a word.
  if (!mode.on && mode.kind === 'unknown') {
    return {
      kind: 'failed',
      why: `could not tell whether this session is in mod mode: ${mode.why}`,
    };
  }
  if (!mode.on) return {kind: 'none', why: `not in mod mode: ${mode.why}`};
  const bead = reads.sessionBead();
  if (bead.kind === 'failed') {
    return {
      kind: 'failed',
      why: `could not tell whether this session has a session bead: ${bead.reason}`,
    };
  }
  if (bead.kind === 'none') {
    return {kind: 'none', why: `no session bead: ${bead.reason}`};
  }
  const handoff = reads.handoffSince();
  if (handoff.kind === 'failed') {
    return {
      kind: 'failed',
      why: `could not tell whether this session handed off this turn: ${handoff.reason}`,
    };
  }
  if (handoff.kind === 'found') {
    return {
      kind: 'none',
      why: `a handoff was recorded for this session this turn (${handoff.via}, ${handoff.at}): ${NONE_HANDOFF_WORDS}`,
    };
  }
  const runs = reads.statusRunsSince();
  if (runs.kind === 'failed') {
    return {
      kind: 'failed',
      why: `could not tell whether thread status ran this turn: ${runs.reason}`,
    };
  }
  if (runs.kind === 'none') return {kind: 'none', why: NONE_QUESTION_ONLY};
  return {kind: 'report'};
}

/** A `- YYYY-MM-DD HH:MM: handed off…` line of a session bead's notes. */
const HANDOFF_NOTE = /^- (\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}): handed off\b/;

/**
 * Step 3, pure. `thread handoff` saves its block to
 * <threads state dir>/handoffs/<session id>.md on every path that recorded
 * anything (session-handoff.ts, handoff-successor.ts, handoff-compaction.ts),
 * and notes "handed off…" on the session bead (session-marks.ts appendNote,
 * local time to the minute). The block file's time is exact. The note is the
 * fallback for a block file that could not be saved: it counts when any part
 * of its minute is at or after the turn's start, so a handoff earlier in the
 * same minute also counts (the cautious side for a note: no report, and the
 * next report still compares with the last one Justin saw).
 */
export function handoffSinceOf(input: {
  blockFileMtimeMs: null | number;
  notes: null | string;
  turnStartedMs: number;
}): HandoffSinceRead {
  if (
    input.blockFileMtimeMs != null &&
    input.blockFileMtimeMs >= input.turnStartedMs
  ) {
    return {
      at: new Date(input.blockFileMtimeMs).toISOString(),
      kind: 'found',
      via: 'the handoff block file',
    };
  }
  const lines = (input.notes ?? '').split('\n').reverse();
  for (const line of lines) {
    const match = HANDOFF_NOTE.exec(line.trim());
    if (match == null) continue;
    const [, year, month, day, hour, minute] = match.map(Number);
    const noteMs = new Date(
      year ?? 0,
      (month ?? 1) - 1,
      day ?? 1,
      hour ?? 0,
      minute ?? 0,
    ).getTime();
    if (noteMs + 60_000 > input.turnStartedMs) {
      return {
        at: line.trim().slice(2, 18),
        kind: 'found',
        via: "the session bead's note",
      };
    }
    // The newest handoff note is older than the turn: so is every other.
    return {kind: 'none'};
  }
  return {kind: 'none'};
}

/**
 * Step 4, pure: Claude's own `thread status` runs since the turn began. A
 * snapshot `thread mod-report` made (it has a `turn`) is not Claude's run, so
 * a second mod-report for the same turn does not count its own first one.
 */
export function statusRunsSinceOf(
  read: SnapshotsRead,
  turnStartedMs: number,
): StatusRunsRead {
  if (read.kind === 'unknown') return {kind: 'failed', reason: read.reason};
  if (read.kind === 'none') return {kind: 'none'};
  const count = read.snapshots.filter((snapshot) => {
    if (snapshot.turn != null) return false;
    const atMs = Date.parse(snapshot.at);
    return !Number.isNaN(atMs) && atMs >= turnStartedMs;
  }).length;
  return count === 0 ? {kind: 'none'} : {count, kind: 'found'};
}

/**
 * Step 4's evidence, pure (conductor addition, 2026-12-04): pending.json,
 * which the session's own `thread status` writes in mod mode and the runner
 * mod gates on, with `at` at or after the turn's start. Claude's report
 * snapshots are the fallback, so a pending.json that could not be written or
 * read does not take a report away. Unreadable with no snapshot evidence is
 * failed, never none.
 */
export function statusRanSinceOf(input: {
  pending: ModPendingRead;
  snapshots: () => SnapshotsRead;
  turnStartedMs: number;
}): StatusRunsRead {
  const {pending} = input;
  if (
    pending.kind === 'found' &&
    Date.parse(pending.at) >= input.turnStartedMs
  ) {
    return {count: 1, kind: 'found'};
  }
  const runs = statusRunsSinceOf(input.snapshots(), input.turnStartedMs);
  if (runs.kind === 'none' && pending.kind === 'failed') {
    return {kind: 'failed', reason: pending.reason};
  }
  return runs;
}

/**
 * home-base-eoesm.6 F1, pure: the answer with every pasted status block left
 * out. A session in mod mode may still paste one, out of habit or because
 * Justin asked for the full report in chat; the mod's report already carries
 * Part 1, so the paste is dropped and the rest of the answer goes under From
 * Claude. Only a real Part 1 is stripped (part-one.ts: the 🛑 rule, the
 * Session field, through the ♒ separator); any other line of 🛑, ♒ or 🕉 is
 * left, and messageTextOf still refuses it. An answer with no block is
 * returned as it came, byte for byte.
 */
export function answerWithoutPastedBlock(raw: string): {
  stripped: boolean;
  text: string;
} {
  const text = raw.replace(/\r\n?/g, '\n');
  if (partOneBlockOf(text) == null) return {stripped: false, text: raw};
  return {stripped: true, text: stripPastedPartOne(text)};
}

/** What stderr says when F1 left a pasted block out of the report. */
export const STRIPPED_WORDS =
  'the answer held a pasted status block: the report leaves it out and puts the rest of the answer under From Claude';

export interface ModReportOptions {
  answerFile: null | string;
  cwd?: string;
  env?: EnvLike;
  now?: Date;
  sessionId: null | string;
  /**
   * IANA zone for the report's printed times, passed to the status core as
   * `thread status`'s own `timeZone`; undefined = this machine's, which is
   * what both CLIs use (home-base-eoesm.6 F10). Tests pin it, as they pin
   * `thread status`'s, so the two reports match whatever zone the test
   * process is in.
   */
  timeZone?: string;
  /** home-base-5igc3.124 TL4, as in ThreadStatusOptions; for tests. */
  triageLinks?: TriageLinksReader;
  turnEnded: null | string;
  turnStarted: null | string;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string {
  return error != null && typeof error === 'object' && 'code' in error
    ? String((error as {code: unknown}).code)
    : '';
}

/** Print the one line; its exit code. */
async function emit(line: ModReportLine): Promise<number> {
  const {writeStdout} = await import('../write-stdout');
  await writeStdout(`${JSON.stringify(line)}\n`);
  return line.kind === 'failed' ? 1 : 0;
}

/** A usage error: stderr only, exit 2. */
function usage(why: string): number {
  console.error(
    `thread mod-report: ${why}. Run \`thread mod-report --help\`. Nothing was read or written.`,
  );
  return 2;
}

/** An ISO time, or why not. */
function readTime(
  flag: string,
  value: null | string,
): {ms: number; ok: true} | {ok: false; why: string} {
  if (value == null || value.trim() === '') {
    return {ok: false, why: `--${flag} is required`};
  }
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) {
    return {
      ok: false,
      why: `--${flag} ${JSON.stringify(value)} is not a time (use ISO 8601, such as 2026-12-04T10:00:00.000Z)`,
    };
  }
  return {ms, ok: true};
}

/** Write through a temporary file and a rename. Null when written. */
function writeWhole(path: string, text: string): null | string {
  const temp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, text);
    renameSync(temp, path);
    return null;
  } catch (error) {
    try {
      rmSync(temp, {force: true});
    } catch {
      // The temp file is the smaller problem; the caller reports the real one.
    }
    return errorText(error);
  }
}

/** The real reads, for one session and turn. Each never throws. */
async function realReads(input: {
  cwd: string;
  env: EnvLike;
  sessionId: string;
  turnStartedMs: number;
}): Promise<ModReportReads> {
  const {env, sessionId} = input;
  const {resolveThreadConfig} = await import('./config');
  const {selectSession} = await import('./session-select');
  const {readReportSnapshots, readTurnEnds} = await import(
    './report-snapshots'
  );
  const {findTranscript} = await import('./facts');
  const config = resolveThreadConfig({cwd: input.cwd, env});
  let notes: null | string = null;
  return {
    handoffSince: () => {
      const path = join(threadsStateDir(env), 'handoffs', `${sessionId}.md`);
      let mtimeMs: null | number = null;
      try {
        mtimeMs = statSync(path).mtimeMs;
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') {
          return {kind: 'failed', reason: `stat ${path}: ${errorText(error)}`};
        }
      }
      return handoffSinceOf({
        blockFileMtimeMs: mtimeMs,
        notes,
        turnStartedMs: input.turnStartedMs,
      });
    },
    // home-base-eoesm.6 F8: the rule thread status and the Stop check use.
    // This runs after its turn's turn_duration was written, so the previous
    // turn's end is the newest one before the turn began.
    mode: () =>
      reportByModMode({
        env,
        knob: config.reportByMod,
        sessionId,
        turnEnds: () => {
          const lookup = findTranscript(sessionId, env);
          if (lookup.status !== 'found') {
            return {
              kind: 'failed',
              reason:
                lookup.status === 'failed'
                  ? `could not look for the transcript: ${lookup.error}`
                  : `no transcript ${sessionId}.jsonl under ${lookup.searched}`,
            };
          }
          return readTurnEnds(lookup.path, {
            beforeMs: input.turnStartedMs,
            count: 2,
          });
        },
      }),
    sessionBead: () => {
      if (!config.sessionBeads) {
        return {
          kind: 'none',
          reason: `componentConfig.thread.sessionBeads is not true (resolved from: ${config.sessionBeadsSource})`,
        };
      }
      try {
        const selected = selectSession({
          env,
          selector: null,
          sessionIdOption: sessionId,
        });
        switch (selected.kind) {
          case 'found':
            notes = selected.session.bead.notes ?? null;
            return {kind: 'found'};
          case 'noSession':
            return {kind: 'none', reason: selected.reason};
          case 'failed':
            return {kind: 'failed', reason: selected.reason};
          case 'checkoutMissing':
            return {
              kind: 'failed',
              reason: `this session's checkout ${selected.checkoutPath} is gone`,
            };
        }
      } catch (error) {
        return {kind: 'failed', reason: errorText(error)};
      }
    },
    statusRunsSince: () =>
      statusRanSinceOf({
        pending: readModPending(sessionId, env),
        snapshots: () => readReportSnapshots(sessionId, env),
        turnStartedMs: input.turnStartedMs,
      }),
  };
}

/**
 * pending.json to pending.done.json once a report was made or none decided,
 * so a later turn with no `thread status` run does not reuse it. Not on
 * failed: a retry still sees it. A failed rename is said on stderr only: the
 * turn's line is already decided, and the next turn's start is later than
 * this pending.json's `at`, so the mod's gate ignores it.
 */
function retire(sessionId: string, env: EnvLike): void {
  const error = retireModPending(sessionId, env);
  if (error != null) {
    console.error(
      `thread mod-report: could not rename pending.json to pending.done.json: ${error}`,
    );
  }
}

/** `thread mod-report`: decide, write, print one line; the exit code. */
export async function runThreadModReport(
  options: ModReportOptions,
): Promise<number> {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const now = options.now ?? new Date();
  const sessionId = options.sessionId?.trim() ?? '';
  if (sessionId === '') return usage('--session is required');
  if (!isSafeSessionId(sessionId)) {
    return usage(`--session ${JSON.stringify(sessionId)} is not a valid id`);
  }
  const started = readTime('turn-started', options.turnStarted);
  if (!started.ok) return usage(started.why);
  const ended = readTime('turn-ended', options.turnEnded);
  if (!ended.ok) return usage(ended.why);
  if (ended.ms < started.ms) {
    return usage('--turn-ended is before --turn-started');
  }
  if (options.answerFile == null || options.answerFile.trim() === '') {
    return usage('--answer-file is required');
  }
  const answerPath = resolve(cwd, options.answerFile);

  // The answer is read first: an answer that cannot go into a report is said,
  // never dropped (home-base-88y8m D4's rule, here with empty allowed).
  let raw: string;
  try {
    raw = readFileSync(answerPath, 'utf8');
  } catch (error) {
    return await emit({
      kind: 'failed',
      why: `the answer file ${answerPath} could not be read: ${errorText(error)}`,
    });
  }
  const {messageTextOf, threadStatusCore} = await import('./session-report');
  // F1: a pasted block is left out, never a reason for no report.
  const pasted = answerWithoutPastedBlock(raw);
  const answer = messageTextOf(pasted.text);
  if (!answer.ok) {
    return await emit({
      kind: 'failed',
      why: `the answer in ${answerPath} cannot go into the report: ${answer.why}`,
    });
  }

  const decision = decideModReport(
    await realReads({cwd, env, sessionId, turnStartedMs: started.ms}),
  );
  if (decision.kind === 'none') retire(sessionId, env);
  if (decision.kind !== 'report') return await emit(decision);

  const dir = modReportsDir(sessionId, env);
  const file = join(dir, modReportFileName(now));
  try {
    mkdirSync(dir, {recursive: true});
  } catch (error) {
    return await emit({
      kind: 'failed',
      why: `could not make ${dir}: ${errorText(error)}`,
    });
  }
  const turn = {
    endedAt: new Date(ended.ms).toISOString(),
    startedAt: new Date(started.ms).toISOString(),
  };
  const result = await threadStatusCore({
    changes: true,
    cwd,
    env,
    modReport: {
      message: answer.text === '' ? null : answer.text,
      shownAt: now,
      turn,
    },
    now,
    reportFile: file,
    sessionId,
    style: PLAIN_STYLE,
    timeZone: options.timeZone,
    ...(options.triageLinks == null ? {} : {triageLinks: options.triageLinks}),
  });
  if (result.code !== 0) {
    return await emit({
      kind: 'failed',
      why: `the report was not written to ${file} (the report path exited ${result.code}; its reason is on stderr)`,
    });
  }
  let chars: number;
  try {
    chars = readFileSync(file, 'utf8').length;
  } catch (error) {
    return await emit({
      kind: 'failed',
      why: `the report at ${file} could not be read back: ${errorText(error)}`,
    });
  }
  // home-base-5igc3.54: the changes-only block, the one a session would
  // paste, beside the report; the view shows it first. A latest.json without
  // `block` must only ever mean an SDK from before this, so a block that
  // could not be written is failed, never left out.
  const blockFile = join(dir, modReportChangesFileName(now));
  if (result.block == null) {
    return await emit({
      kind: 'failed',
      why: `the report was written to ${file}, but the report path gave no changes block for ${blockFile}`,
    });
  }
  const blockError = writeWhole(blockFile, `${result.block}\n`);
  if (blockError != null) {
    return await emit({
      kind: 'failed',
      why: `the report was written to ${file}, but its changes block ${blockFile} was not: ${blockError}`,
    });
  }
  if (result.snapshot?.kind === 'failed') {
    // The report exists and is whole; only the next report's markers suffer,
    // in the cautious direction. Said, never hidden.
    console.error(
      `thread mod-report: the report was written, but it could not be marked shown at ${result.snapshot.path}: ${result.snapshot.error}`,
    );
  }
  const latestPath = modReportLatestPath(sessionId, env);
  const latestError = writeWhole(
    latestPath,
    modReportLatestText({
      block: blockFile,
      chars,
      file,
      sessionId,
      turnEnded: turn.endedAt,
      turnStarted: turn.startedAt,
      writtenAt: now.toISOString(),
    }),
  );
  if (latestError != null) {
    return await emit({
      kind: 'failed',
      why: `the report was written to ${file}, but ${latestPath} was not: ${latestError}`,
    });
  }
  retire(sessionId, env);
  if (pasted.stripped) console.error(`thread mod-report: ${STRIPPED_WORDS}.`);
  return await emit({
    chars,
    file: isAbsolute(file) ? file : resolve(file),
    kind: 'report',
    ...(pasted.stripped ? {stripped: true as const} : {}),
  });
}
