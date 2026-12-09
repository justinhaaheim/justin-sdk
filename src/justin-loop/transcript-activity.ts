/**
 * justin-loop's SECOND liveness signal: the session's own transcript
 * (home-base-ttjq8, decision D1).
 *
 * WHY. On 2026-12-05 the life repo's 9am run was stopped while its one session
 * was still working: every `claude agents --json` poll from 09:10 ran past its
 * 60-second limit, and after `AGENTS_FAILURE_LIMIT` unreadable polls in a row
 * the runner ended the session as `agents-unreadable`. The session's transcript
 * held 11 records written after the listing went dark. The listing stays the
 * only source of an ENDED verdict (runner.ts); this module only answers "is
 * there evidence the session is still working?" while the listing cannot say.
 *
 * WHAT COUNTS AS ACTIVITY is never defined here. It is the existing definition,
 * reused:
 *   - the main transcript: `transcript-ending.ts` (stop marks, activity
 *     records, sidechain records skipped, idle record types ignored), through
 *     the transcript cache first (`cachedTranscriptEnding`). `cutOff` = a turn
 *     in flight, `replied` = the turn ended.
 *   - each subagent transcript: `readHelperTail` (transcript-messages.ts),
 *     through the cache first (`cachedHelperTail`), exactly as
 *     `session-model.ts` `readActivity` reads helpers for the status report. A
 *     helper counts when it is IN FLIGHT (session-status.ts `recentHelpers`,
 *     F10), and its time is its newest conversation record. A subagent counts
 *     even when the main turn has ended: a session waiting on a background
 *     subagent ends its turn and wakes on the task notification (the
 *     2026-12-05 session had one running).
 *
 * File mtime is NOT a signal: an idle session keeps writing `queue-operation`,
 * `last-prompt` and `away_summary` records (pkg CLAUDE.md, Gotchas), so mtime
 * would excuse a finished session forever.
 *
 * THREE ANSWERS, never collapsed (critical rule 7): `active` (with the newest
 * activity's time), `idle` (read, and nothing in flight), and `unavailable`
 * (could not tell, naming why). An unreadable subagent makes the whole answer
 * unavailable, as it does in `readActivity`: the newest of the files that
 * could be read is not the newest activity when one file is unknown.
 */
import type {EnvLike} from '../thread/paths';

import {statSync} from 'node:fs';
import {join} from 'node:path';

import {findTranscript, transcriptsRoot} from '../thread/facts';
import {subagentTranscripts} from '../thread/session-commits';
import {
  cachedHelperTail,
  cachedTranscriptEnding,
} from '../thread/transcript-cache';
import {
  IN_FLIGHT_WORDS,
  readTranscriptEnding,
} from '../thread/transcript-ending';
import {projectDirSlug, readHelperTail} from '../thread/transcript-messages';

/** Where the newest activity was seen. */
export type ActivitySource = 'main' | 'subagent';

/**
 * What the session's transcripts say about it right now. Times are epoch ms,
 * comparable with the runner's `deps.now()`.
 */
export type SessionActivity =
  /** A turn in flight, or a subagent in flight; `at` is the newest activity. */
  | {at: number; kind: 'active'; source: ActivitySource}
  /** Read: the main turn ended and no subagent is in flight. `at` when known. */
  | {at: number | null; kind: 'idle'}
  /** Could not tell, and why. Never a stand-in for idle. */
  | {kind: 'unavailable'; reason: string};

/** A transcript timestamp as epoch ms, or null when absent or unparseable. */
function msOf(at: string | null): number | null {
  if (at == null) return null;
  const ms = Date.parse(at);
  return Number.isNaN(ms) ? null : ms;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The session's main transcript: `<root>/<projectDirSlug(cwd)>/<id>.jsonl`
 * first, because that is where a session started in `cwd` writes it, then
 * `findTranscript`'s scan of every project directory.
 */
export function locateTranscript(
  cwd: string,
  fullSessionId: string,
  env: EnvLike = process.env,
): {kind: 'found'; path: string} | {kind: 'unavailable'; reason: string} {
  const direct = join(
    transcriptsRoot(env),
    projectDirSlug(cwd),
    `${fullSessionId}.jsonl`,
  );
  try {
    if (statSync(direct).isFile()) return {kind: 'found', path: direct};
  } catch {
    // Not where a session started in cwd writes it: fall back to the scan,
    // which says "not found" and "could not look" apart.
  }
  const scan = findTranscript(fullSessionId, env);
  if (scan.status === 'found') return {kind: 'found', path: scan.path};
  if (scan.status === 'failed') {
    return {
      kind: 'unavailable',
      reason: `could not search for its transcript: ${scan.error}`,
    };
  }
  return {
    kind: 'unavailable',
    reason: `no transcript ${fullSessionId}.jsonl under ${scan.searched}`,
  };
}

/** `readSessionActivity`'s body; it may throw, and only that guard calls it. */
function probeSessionActivity(
  cwd: string,
  fullSessionId: string | null,
  options: {env?: EnvLike; now: number},
): SessionActivity {
  if (fullSessionId == null) {
    return {
      kind: 'unavailable',
      reason:
        'its full session id was never read from `claude agents`, so its transcript cannot be found',
    };
  }
  const located = locateTranscript(cwd, fullSessionId, options.env);
  if (located.kind === 'unavailable') return located;
  const {path} = located;

  // A throw here is caught by readSessionActivity's guard (F1).
  const ending = cachedTranscriptEnding(path) ?? readTranscriptEnding(path);
  if (ending.kind === 'unknown') {
    return {
      kind: 'unavailable',
      reason: `its transcript's last turn could not be read: ${ending.reason}`,
    };
  }

  const subagents = subagentTranscripts(path);
  if (!subagents.ok) return {kind: 'unavailable', reason: subagents.reason};

  let newest: {at: number; source: ActivitySource} | null = null;
  if (ending.kind === 'cutOff') {
    const ms = msOf(ending.at);
    if (ms != null) newest = {at: ms, source: 'main'};
  }
  const now = new Date(options.now);
  for (const file of subagents.files) {
    const read = cachedHelperTail(file, {now}) ?? readHelperTail(file, {now});
    if (read.kind === 'failed') {
      return {
        kind: 'unavailable',
        reason: `a subagent transcript could not be read: ${read.reason}`,
      };
    }
    // `none`: a subagent file with no conversation record, measured empty.
    if (read.kind !== 'found' || !read.inFlight) continue;
    // An in-flight helper whose time cannot be read is not counted, as in
    // session-status.ts `recentHelpers`: its age cannot be measured.
    const ms = msOf(read.at);
    if (ms == null) continue;
    if (newest == null || ms > newest.at) newest = {at: ms, source: 'subagent'};
  }

  if (newest != null) return {...newest, kind: 'active'};
  if (ending.kind === 'replied') return {at: msOf(ending.at), kind: 'idle'};
  return {
    kind: 'unavailable',
    reason: `its turn is in flight (${IN_FLIGHT_WORDS[ending.inFlight]}), but the newest activity record carries no readable time`,
  };
}

/**
 * D1's probe. `now` is only `readHelperTail`'s: whether a text-ended helper
 * tail is young enough to need its open-shell scan. The caller compares `at`
 * with its own clock.
 *
 * NEVER THROWS (home-base-ttjq8 F1). The runner calls this on a poll, inside
 * `watchSession`; a throw there would reject the watch and end the whole run,
 * which is worse than the failure the probe exists to prevent. So the whole
 * body is guarded here, at its outer edge: any throw, from the readers it
 * calls, the cache's file I/O under memory pressure, or a later change, is
 * `unavailable` naming the throw. Unavailable ends the session exactly as it
 * ended before the second signal existed.
 */
export function readSessionActivity(
  cwd: string,
  fullSessionId: string | null,
  options: {env?: EnvLike; now: number},
): SessionActivity {
  try {
    return probeSessionActivity(cwd, fullSessionId, options);
  } catch (error) {
    return {
      kind: 'unavailable',
      reason: `the transcript probe threw: ${errorMessage(error)}`,
    };
  }
}
