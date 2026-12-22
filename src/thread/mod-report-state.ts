/**
 * Where the status report by mod keeps its files, and whether a session is in
 * mod mode (home-base-eoesm.3 items 2 and 3; epic home-base-eoesm D4).
 *
 * Everything lives under `<threads state dir>/mod-reports/<session id>/`:
 *
 *  - `loaded.json`: written by the status-report mod at session start and at
 *    the end of every main-loop turn, `seenAt` its newest time
 *    (home-base-eoesm.4, .6 F8). This module owns the path and reads its time.
 *  - `view-loaded.json`: the same, written by the status-report-view mod, the
 *    one that answers /status-report (home-base-5igc3.83).
 *  - `report-<YYYY-MM-DD-HHMMSS>.md`: one full report per work turn, written by
 *    `thread mod-report`.
 *  - `changes-<YYYY-MM-DD-HHMMSS>.md`: the same turn's changes-only block, the
 *    one a session would paste (home-base-5igc3.54): what the view shows
 *    first.
 *  - `latest.json`: names the newest report file (`file`) and its changes
 *    block (`block`), written after both, by rename.
 *
 * MOD MODE for a session is `componentConfig.thread.reportByMod` on, that
 * session's `loaded.json` AND `view-loaded.json` present, AND evidence that
 * both mods were running at the end of the previous turn
 * (decideReportByModMode, F8, home-base-5igc3.83). The knob without the
 * runner's marker is NOT mod mode: a session that never loaded the mod keeps
 * the paste path, so it is never left without a report (D4). A marker that
 * went stale (the mod stopped loading while the session kept its id), or the
 * runner's marker without the view's, is not mod mode either, and `thread
 * status` says so in one loud line.
 *
 * Imports only node builtins and paths.ts: the Stop hook loads this.
 */

import type {EnvLike} from './paths';
import type {TurnEndsRead} from './report-delta';

import {mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'fs';
import {dirname, join} from 'path';

import {threadsStateDir} from './paths';

export function modReportsDir(sessionId: string, env: EnvLike): string {
  return join(threadsStateDir(env), 'mod-reports', sessionId);
}

/** The mod's marker: it loaded in this session (written by the mod). */
export function modLoadedMarkerPath(sessionId: string, env: EnvLike): string {
  return join(modReportsDir(sessionId, env), 'loaded.json');
}

/**
 * The view mod's marker (home-base-5igc3.83): status-report-view loaded in
 * this session and will answer /status-report. Written by that mod at session
 * start and at the end of every main-loop turn, as the runner writes its own.
 */
export function modViewLoadedMarkerPath(
  sessionId: string,
  env: EnvLike,
): string {
  return join(modReportsDir(sessionId, env), 'view-loaded.json');
}

/** Names the newest report file; the view mod reads it. */
export function modReportLatestPath(sessionId: string, env: EnvLike): string {
  return join(modReportsDir(sessionId, env), 'latest.json');
}

/**
 * Written by the session's own `thread status` in mod mode (any flags): the
 * runner mod starts `thread mod-report` only when this exists with `at` at or
 * after the turn's start, so every other turn costs no process, and the mod
 * holds no copy of the mod-mode rule. mod-report renames it to
 * `pending.done.json` once it has made a report or decided none.
 */
export function modReportPendingPath(sessionId: string, env: EnvLike): string {
  return join(modReportsDir(sessionId, env), 'pending.json');
}

export function modReportPendingDonePath(
  sessionId: string,
  env: EnvLike,
): string {
  return join(modReportsDir(sessionId, env), 'pending.done.json');
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * `{"at","cwd","sessionId"}` by write-then-rename. Null when written, else why.
 *
 * `cwd` is the directory this `thread status` ran in (home-base-eoesm.8). The
 * runner mod runs `bun run --cwd <cwd> justin-sdk thread mod-report` there, so
 * the SDK that makes the report is the one that wrote this file, with the same
 * config, even when the session has moved to another folder or ran `thread
 * status` with `bun run --cwd`. A pending.json from v0.86.0 has no `cwd`; the
 * runner then uses the session's current folder, as it did before.
 */
export function writeModPending(input: {
  at: Date;
  cwd: string;
  env: EnvLike;
  sessionId: string;
}): null | string {
  const path = modReportPendingPath(input.sessionId, input.env);
  const temp = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(path), {recursive: true});
    writeFileSync(
      temp,
      `${JSON.stringify({at: input.at.toISOString(), cwd: input.cwd, sessionId: input.sessionId})}\n`,
    );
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

export type ModPendingRead =
  | {at: string; kind: 'found'}
  | {kind: 'failed'; reason: string}
  | {kind: 'none'};

/** pending.json's `at`. Missing is none; unreadable or malformed is failed. */
export function readModPending(
  sessionId: string,
  env: EnvLike,
): ModPendingRead {
  const path = modReportPendingPath(sessionId, env);
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    const code =
      error != null && typeof error === 'object' && 'code' in error
        ? String((error as {code: unknown}).code)
        : '';
    if (code === 'ENOENT') return {kind: 'none'};
    return {kind: 'failed', reason: `read ${path}: ${errorText(error)}`};
  }
  try {
    const at = (JSON.parse(raw) as {at?: unknown}).at;
    if (typeof at === 'string' && !Number.isNaN(Date.parse(at))) {
      return {at, kind: 'found'};
    }
  } catch {
    // Said below.
  }
  return {kind: 'failed', reason: `${path} holds no readable "at"`};
}

/** Rename pending.json to pending.done.json. Null when done or absent. */
export function retireModPending(
  sessionId: string,
  env: EnvLike,
): null | string {
  const path = modReportPendingPath(sessionId, env);
  try {
    renameSync(path, modReportPendingDonePath(sessionId, env));
    return null;
  } catch (error) {
    const code =
      error != null && typeof error === 'object' && 'code' in error
        ? String((error as {code: unknown}).code)
        : '';
    return code === 'ENOENT' ? null : errorText(error);
  }
}

/**
 * latest.json's text, the contract the view mod parses (its parseLatest;
 * home-base-5igc3.54 added `block`). `block` names the changes-only file,
 * `file` the full report.
 */
export function modReportLatestText(input: {
  block: string;
  chars: number;
  file: string;
  sessionId: string;
  turnEnded: string;
  turnStarted: string;
  writtenAt: string;
}): string {
  return `${JSON.stringify(
    {
      block: input.block,
      chars: input.chars,
      file: input.file,
      sessionId: input.sessionId,
      turnEnded: input.turnEnded,
      turnStarted: input.turnStarted,
      writtenAt: input.writtenAt,
    },
    null,
    2,
  )}\n`;
}

/** `YYYY-MM-DD-HHMMSS`, in this machine's local time. */
function localStamp(at: Date): string {
  const two = (value: number): string => String(value).padStart(2, '0');
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}`;
}

/** `report-YYYY-MM-DD-HHMMSS.md`, in this machine's local time. */
export function modReportFileName(at: Date): string {
  return `report-${localStamp(at)}.md`;
}

/**
 * `changes-YYYY-MM-DD-HHMMSS.md`, beside the report of the same stamp: the
 * block a session would paste, new and changed items only (home-base-5igc3.54).
 */
export function modReportChangesFileName(at: Date): string {
  return `changes-${localStamp(at)}.md`;
}

/**
 * Why a session is not in mod mode. `knobOff` and `notLoaded` are ordinary
 * states with nothing to say. `notAlive` (a mod loaded here once, but did not
 * run at the end of the last turn), `viewNotLoaded` (the runner loaded here,
 * the view mod that shows its report did not; home-base-5igc3.83) and
 * `unknown` (that could not be checked) are said in one loud line above Part 1
 * (modModeFallbackLine).
 */
export type ModModeOffKind =
  | 'knobOff'
  | 'notAlive'
  | 'notLoaded'
  | 'unknown'
  | 'viewNotLoaded';

export type ReportByModMode =
  | {
      kind: ModModeOffKind;
      /**
       * `view` on a `notAlive` that is the view mod's, not the runner's
       * (home-base-5igc3.83), so the loud line names the right mod. Absent:
       * the runner's.
       */
      mod?: 'view';
      on: false;
      why: string;
    }
  | {on: true};

/** The marker's newest sign of life: `seenAt`, else an older runner's `loadedAt`. */
export type ModMarkerRead =
  | {kind: 'failed'; reason: string}
  | {kind: 'found'; seenAt: string}
  | {kind: 'none'};

/** A marker file's newest time: `seenAt`, else `loadedAt` (readModMarker). */
function readMarkerAt(path: string): ModMarkerRead {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    const code =
      error != null && typeof error === 'object' && 'code' in error
        ? String((error as {code: unknown}).code)
        : '';
    if (code === 'ENOENT') return {kind: 'none'};
    return {kind: 'failed', reason: `read ${path}: ${errorText(error)}`};
  }
  try {
    const parsed = JSON.parse(raw) as {loadedAt?: unknown; seenAt?: unknown};
    for (const at of [parsed.seenAt, parsed.loadedAt]) {
      if (typeof at === 'string' && !Number.isNaN(Date.parse(at))) {
        return {kind: 'found', seenAt: at};
      }
    }
  } catch {
    // Said below.
  }
  return {
    kind: 'failed',
    reason: `${path} holds no readable "seenAt" or "loadedAt"`,
  };
}

/**
 * loaded.json's newest time. The runner writes `seenAt` at session start and
 * at the end of every main-loop turn (home-base-eoesm.6 F8); a marker from a
 * runner before F8 has only `loadedAt`, which is when it was last seen alive.
 */
export function readModMarker(sessionId: string, env: EnvLike): ModMarkerRead {
  return readMarkerAt(modLoadedMarkerPath(sessionId, env));
}

/**
 * view-loaded.json's newest time (home-base-5igc3.83), read as loaded.json
 * is: the view mod writes the same `{loadedAt, plugin, seenAt, sessionId}`.
 */
export function readModViewMarker(
  sessionId: string,
  env: EnvLike,
): ModMarkerRead {
  return readMarkerAt(modViewLoadedMarkerPath(sessionId, env));
}

/**
 * D4 as amended by home-base-eoesm.6 F8, pure. Mod mode needs the knob, the
 * mod's marker, AND evidence that the runner was alive at the end of the
 * previous main turn:
 *
 *   1. the knob off → knobOff;
 *   2. no marker → notLoaded (this session never loaded the mod);
 *   3. the marker unreadable → unknown;
 *   4. no view marker → viewNotLoaded (home-base-5igc3.83): the runner would
 *      run /status-report and nothing would answer it, so no report would be
 *      shown; said loudly, unlike notLoaded;
 *   5. the view marker unreadable, or the turn ends unreadable → unknown;
 *   6. no turn has ended yet → ON (there is no turn end it could have missed);
 *   7. the marker last written before the previous turn ended → notAlive: the
 *      runner refreshes it at every main-loop turn end, after the transcript's
 *      `turn_duration` record (16 to 19 ms after, measured in
 *      home-base-eoesm.7), so no tolerance is needed;
 *   8. the view marker last written before the previous turn ended → notAlive,
 *      the view's (`mod: 'view'`). No tolerance either: measured on
 *      2026-12-22 over 76 sessions' last turn ends, the view wrote 5 to 468 ms
 *      after the `turn_duration` record, never before it (home-base-5igc3.83);
 *   9. pending.json unreadable → unknown;
 *  10. pending.json written during the previous turn (after the turn before it
 *      ended, before the previous turn ended) still unretired → notAlive: the
 *      runner did not make that turn's report. Only the previous turn's: an
 *      older one was judged a turn ago, and nothing retires it (a failed
 *      `thread mod-report` keeps it), so counting it would keep the session
 *      off mod mode for good;
 *  11. otherwise ON.
 *
 * `turnEnds` is the end of the previous turn, then of the one before it, as
 * seen by the caller: during a turn (thread status, the Stop check) the
 * transcript's two newest `turn_duration` records, because the turn in
 * progress has written none yet; `thread mod-report` runs after its turn's
 * record, so it asks for the two before its turn began. Each read happens only
 * when the decision reaches it.
 */
export function decideReportByModMode(input: {
  knob: boolean;
  marker: () => ModMarkerRead;
  markerPath: string;
  pending: () => ModPendingRead;
  pendingPath: string;
  turnEnds: () => TurnEndsRead;
  /** view-loaded.json's newest time (home-base-5igc3.83). */
  viewMarker: () => ModMarkerRead;
  viewMarkerPath: string;
}): ReportByModMode {
  if (!input.knob) {
    return {
      kind: 'knobOff',
      on: false,
      why: 'componentConfig.thread.reportByMod is off',
    };
  }
  const marker = input.marker();
  if (marker.kind === 'none') {
    return {
      kind: 'notLoaded',
      on: false,
      why: `the status-report mod did not record that it loaded in this session (no ${input.markerPath})`,
    };
  }
  if (marker.kind === 'failed') {
    return {
      kind: 'unknown',
      on: false,
      why: `the mod's marker could not be read: ${marker.reason}`,
    };
  }
  // home-base-5igc3.83: the runner shows its report by running /status-report,
  // which only the view mod answers. Without the view, mod mode would show
  // nothing and the session would not paste.
  const view = input.viewMarker();
  if (view.kind === 'none') {
    return {
      kind: 'viewNotLoaded',
      on: false,
      why: `the status-report-view mod did not record that it loaded in this session (no ${input.viewMarkerPath})`,
    };
  }
  if (view.kind === 'failed') {
    return {
      kind: 'unknown',
      on: false,
      why: `the status-report-view mod's marker could not be read: ${view.reason}`,
    };
  }
  const ends = input.turnEnds();
  if (ends.kind === 'failed') {
    return {
      kind: 'unknown',
      on: false,
      why: `could not tell when the last turn ended: ${ends.reason}`,
    };
  }
  if (ends.kind === 'none') return {on: true};
  const [last, before] = ends.ends;
  const lastMs = last == null ? Number.NaN : Date.parse(last);
  const beforeMs = before == null ? null : Date.parse(before);
  if (Number.isNaN(lastMs) || (beforeMs != null && Number.isNaN(beforeMs))) {
    return {
      kind: 'unknown',
      on: false,
      why: `a turn end in the transcript has an unreadable time (${JSON.stringify(ends.ends)})`,
    };
  }
  if (Date.parse(marker.seenAt) < lastMs) {
    return {
      kind: 'notAlive',
      on: false,
      why: `it did not run then (its marker ${input.markerPath} was last written at ${marker.seenAt}; that turn ended at ${last})`,
    };
  }
  if (Date.parse(view.seenAt) < lastMs) {
    return {
      kind: 'notAlive',
      mod: 'view',
      on: false,
      why: `it did not run then (its marker ${input.viewMarkerPath} was last written at ${view.seenAt}; that turn ended at ${last})`,
    };
  }
  const pending = input.pending();
  if (pending.kind === 'failed') {
    return {
      kind: 'unknown',
      on: false,
      why: `pending.json could not be read: ${pending.reason}`,
    };
  }
  if (pending.kind === 'found') {
    const atMs = Date.parse(pending.at);
    if (atMs < lastMs && (beforeMs == null || atMs > beforeMs)) {
      return {
        kind: 'notAlive',
        on: false,
        why: `it did not make that turn's report (${input.pendingPath}, written at ${pending.at}, was never taken up)`,
      };
    }
  }
  return {on: true};
}

/**
 * D4 and F8 with the real reads. `turnEnds` is the caller's (see
 * decideReportByModMode); it is read only past the knob and the marker.
 */
export function reportByModMode(input: {
  env: EnvLike;
  knob: boolean;
  sessionId: string;
  turnEnds: () => TurnEndsRead;
}): ReportByModMode {
  const markerPath = modLoadedMarkerPath(input.sessionId, input.env);
  return decideReportByModMode({
    knob: input.knob,
    marker: () => readModMarker(input.sessionId, input.env),
    markerPath,
    pending: () => readModPending(input.sessionId, input.env),
    pendingPath: modReportPendingPath(input.sessionId, input.env),
    turnEnds: input.turnEnds,
    viewMarker: () => readModViewMarker(input.sessionId, input.env),
    viewMarkerPath: modViewLoadedMarkerPath(input.sessionId, input.env),
  });
}

/**
 * F8: the one loud line `thread status` prints above Part 1 when the mod
 * loaded in this session but is not shown to be running, or the view mod that
 * shows its report is not (home-base-5igc3.83), so the session pastes the
 * report as usual. Null in mod mode, and when the knob is off or the runner
 * mod never loaded here (nothing to say).
 */
export function modModeFallbackLine(mode: ReportByModMode): null | string {
  if (mode.on) return null;
  if (mode.kind === 'notAlive' && mode.mod === 'view') {
    return `⚠️ The status-report-view mod did not run at the end of the last turn, so this report is pasted as usual: ${mode.why}.`;
  }
  if (mode.kind === 'notAlive') {
    return `⚠️ The status-report mod did not report at the end of the last turn, so this report is pasted as usual: ${mode.why}.`;
  }
  // home-base-5igc3.83: the why is the whole sentence ("the status-report-view
  // mod did not record that it loaded …"), as thread mod-report prints it.
  if (mode.kind === 'viewNotLoaded') {
    return `⚠️ ${mode.why.charAt(0).toUpperCase()}${mode.why.slice(1)}, so this report is pasted as usual.`;
  }
  if (mode.kind === 'unknown') {
    return `⚠️ Could not tell whether the status-report mod is running, so this report is pasted as usual: ${mode.why}.`;
  }
  return null;
}
