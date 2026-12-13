/**
 * Whether a session is fully tracked, so safe to close and resume
 * (home-base-5igc3.80). Justin, 2026-12-11: "whatever we decide constitutes
 * 'this session is fully tracked, and is closable/resumable' -- we should
 * have something in the statusline that indicates whether that's true or not."
 *
 * D1, the definition is the close tool's, shared and not copied. A session is
 * fully tracked when both hold:
 *   (a) the inbox read of that one session, the same call `thread close`
 *       makes in its re-check before each close, finds its row, the row is
 *       tracked (it has a session bead) and its session bead loaded
 *       (close-all-except.ts sessionTrackingKeep, which sessionKeeps calls);
 *   (b) realResumeOf finds its transcript and builds its resume command (the
 *       call close's `assess` makes).
 * Never sessionKeeps whole: with no live set it adds an "is it working"
 * unknown, and marks and activity are not tracking (measured 2026-12-11).
 *
 * D2, three states, never fewer: tracked | notTracked | unknown, each with a
 * code and the close tool's own sentence (session-tracked-read.ts).
 *
 * This module costs the inbox read's import (46 to 61 ms, measured
 * 2026-12-11), so only the refresher child loads it. The statusline imports
 * session-tracked-read.ts alone.
 */

import type {RepoResolution} from '../repo-status/sessions';
import type {SessionFactsRead} from './close-all-except';
import type {EnvLike} from './paths';
import type {TrackedVerdict, TrackedVerdictFile} from './session-tracked-read';

import {mkdirSync, renameSync, statSync, unlinkSync, writeFileSync} from 'fs';
import {basename, dirname} from 'path';

import {findProjectRoot} from '../health-notices';
import {resolveRepoRoot} from '../repo-status/sessions';
import {
  isConfigProblem,
  readProjectConfig,
  readUserConfig,
} from '../sdk-config';
import {realReadSessionFacts, sessionTrackingKeep} from './close-all-except';
import {resolveThreadConfig} from './config';
import {findTranscript} from './facts';
import {tildeText} from './part-one';
import {
  readTrackedVerdict,
  TRACKED_VERDICT_VERSION,
  trackedVerdictDir,
  trackedVerdictPath,
} from './session-tracked-read';
import {extractTranscriptMessages} from './transcript-messages';

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ---------------------------------------------------------------------------
// (b) The resume command (moved here from close.ts, unchanged)
// ---------------------------------------------------------------------------

/** Where a session resumes from, read from its transcript, or why not. */
export type ResumeLookup =
  | {
      checkout: string;
      command: string;
      kind: 'found';
      repo: string | null;
      /** Set when the transcript's directory could not be confirmed. */
      warning: string | null;
    }
  | {kind: 'unknown'; reason: string};

/** The transcript's own resume command (buildResumeCommand, K4) and its repo. */
export function realResumeOf(
  sessionId: string,
  env: EnvLike,
  cache: Map<string, RepoResolution>,
): ResumeLookup {
  const found = findTranscript(sessionId, env);
  if (found.status === 'failed') {
    return {
      kind: 'unknown',
      reason: `the transcripts could not be searched: ${found.error}`,
    };
  }
  if (found.status === 'not-found') {
    return {
      kind: 'unknown',
      reason: `no transcript ${sessionId}.jsonl under ${tildeText(found.searched)}`,
    };
  }
  let messages: ReturnType<typeof extractTranscriptMessages>;
  try {
    messages = extractTranscriptMessages(found.path);
  } catch (error) {
    return {
      kind: 'unknown',
      reason: `its transcript ${tildeText(found.path)} could not be read: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const note =
    messages.failures.find((failure) => failure.startsWith('resumeCommand')) ??
    null;
  if (messages.resumeCommand == null || messages.resumeCwd == null) {
    return {
      kind: 'unknown',
      reason:
        note ??
        `no record of ${tildeText(found.path)} names a working directory`,
    };
  }
  const root = resolveRepoRoot(messages.resumeCwd, cache).root;
  return {
    checkout: messages.resumeCwd,
    command: messages.resumeCommand,
    kind: 'found',
    repo: root == null ? null : basename(root),
    warning: note,
  };
}

/** The close tool's sentence for a session with no resume command (`assess` keeps it). */
export function noResumeReason(sessionId: string, reason: string): string {
  return `no resume command could be built for session ${sessionId} (${reason}), so closing it could not be undone by hand`;
}

// ---------------------------------------------------------------------------
// The verdict (D2)
// ---------------------------------------------------------------------------

/** What (a), the session facts, says on its own. */
type FactsHalf =
  | Exclude<TrackedVerdict, {kind: 'tracked'}>
  | {kind: 'tracked'; sessionBeadId: string};

/** (a) of D1 for one session: sessionTrackingKeep's answer, with D2's code. */
function factsHalf(key: string, facts: SessionFactsRead): FactsHalf {
  if (facts.kind === 'failed') {
    return {
      code: 'inbox-unreadable',
      kind: 'unknown',
      reason: `unknown: the inbox could not be read for session ${key}: ${facts.reason}`,
    };
  }
  const tracking = sessionTrackingKeep(key, facts);
  if (tracking.kind === 'tracked') {
    const beadId = tracking.found.sessionBeadId;
    // Not seen in practice (a loaded row names its bead), but a tracked
    // verdict must name one: a missing fact is unknown (critical rule 7).
    return beadId == null
      ? {
          code: 'bead-not-loaded',
          kind: 'unknown',
          reason: `unknown: session ${key}'s inbox row is tracked and names no session bead`,
        }
      : {kind: 'tracked', sessionBeadId: beadId};
  }
  switch (tracking.code) {
    case 'no-session-bead':
      return {
        code: 'no-session-bead',
        kind: 'notTracked',
        reason: tracking.reason.text,
      };
    case 'bead-not-loaded':
    case 'index-partial':
    case 'test-session':
      return {
        code: tracking.code,
        kind: 'unknown',
        reason: tracking.reason.text,
      };
  }
}

/**
 * D2: the verdict from (a) the session facts and (b) the resume lookup. Pure.
 * D1 needs both, so a definite "no" from either is the answer even when the
 * other could not be told: no session bead first, then no resume command.
 * Only then does an unknown (a) make the verdict unknown.
 */
export function trackingVerdict(
  sessionId: string,
  facts: SessionFactsRead,
  resume: ResumeLookup,
): TrackedVerdict {
  const key = sessionId.toLowerCase();
  const a = factsHalf(key, facts);
  if (a.kind === 'notTracked') return a;
  if (resume.kind === 'unknown') {
    return {
      code: 'no-resume',
      kind: 'notTracked',
      reason: noResumeReason(key, resume.reason),
    };
  }
  if (a.kind === 'unknown') return a;
  return {
    kind: 'tracked',
    resumeCommand: resume.command,
    sessionBeadId: a.sessionBeadId,
  };
}

// ---------------------------------------------------------------------------
// D9: is session tracking on where the session works?
// ---------------------------------------------------------------------------

/**
 * D9 (home-base-5igc3.80.4): `componentConfig.thread.sessionBeads` at `cwd`,
 * resolved as `thread status` resolves it (default, then the user file, then
 * the project file); null when it cannot be read. resolveThreadConfig never
 * throws: a config file it cannot read or parse it drops and falls back to
 * the default, false, which would read as "off in this repo" (the reassuring
 * direction, critical rule 7). So null, not the resolved value, when:
 *   - `cwd` does not exist (the checkout is gone; resolveThreadConfig would
 *     walk up to whatever config is above it, or to the default);
 *   - the user or the project config file exists and cannot be read, parsed
 *     or validated.
 * A folder with no config file at all (a repo not enrolled, ~/Dev/azad) is
 * false: no session bead is ever filed there. Throws only on a failure no
 * reader here catches; the judge records that as null.
 */
export function realSessionBeadsAt(cwd: string, env: EnvLike): boolean | null {
  try {
    if (!statSync(cwd).isDirectory()) return null;
  } catch {
    return null;
  }
  if (isConfigProblem(readUserConfig(env))) return null;
  if (isConfigProblem(readProjectConfig(findProjectRoot(cwd)))) return null;
  return resolveThreadConfig({cwd, env}).sessionBeads;
}

// ---------------------------------------------------------------------------
// The real judgment
// ---------------------------------------------------------------------------

/** What the judge reads; injected so tests need no real index or transcript. */
export interface JudgeSeams {
  readFacts?: typeof realReadSessionFacts;
  resumeOf?: (sessionId: string) => ResumeLookup;
  /** D9: the session beads knob at a checkout. A throw records null. */
  sessionBeadsAt?: (cwd: string, env: EnvLike) => boolean | null;
}

/** What one judge run found: the verdict (D2), and D9's fact beside it. */
export interface TrackedJudgment {
  /** D9: see TrackedVerdictFile.sessionBeadsOn. */
  sessionBeadsOn: boolean | null;
  verdict: TrackedVerdict;
}

/**
 * D1's real read of one session: realReadSessionFacts with `only` that
 * session and no live set (close's re-check before each close), then
 * realResumeOf. Never throws: a throw is unknown/judge-failed.
 *
 * D9: it also reads whether session beads are on at the session's checkout
 * (the resume lookup's, else `cwd`). That never changes the verdict; a throw
 * there records null and leaves the verdict as it is.
 */
export async function judgeSessionTracked(input: {
  cwd: string;
  env: EnvLike;
  now: Date;
  /** Tests only. */
  seams?: JudgeSeams;
  sessionId: string;
}): Promise<TrackedJudgment> {
  const key = input.sessionId.toLowerCase();
  try {
    const readFacts = input.seams?.readFacts ?? realReadSessionFacts;
    const facts = await readFacts({
      cwd: input.cwd,
      env: input.env,
      live: new Set<string>(),
      now: input.now,
      only: new Set([key]),
    });
    const resumeOf =
      input.seams?.resumeOf ??
      ((sessionId: string) =>
        realResumeOf(sessionId, input.env, new Map<string, RepoResolution>()));
    const resume = resumeOf(key);
    const checkout = resume.kind === 'found' ? resume.checkout : input.cwd;
    let sessionBeadsOn: boolean | null;
    try {
      sessionBeadsOn = (input.seams?.sessionBeadsAt ?? realSessionBeadsAt)(
        checkout,
        input.env,
      );
    } catch {
      sessionBeadsOn = null;
    }
    return {sessionBeadsOn, verdict: trackingVerdict(key, facts, resume)};
  } catch (error) {
    return {
      sessionBeadsOn: null,
      verdict: {
        code: 'judge-failed',
        kind: 'unknown',
        reason: `unknown: the tracked check of session ${key} failed: ${errorText(error)}`,
      },
    };
  }
}

// ---------------------------------------------------------------------------
// The verdict file (D3)
// ---------------------------------------------------------------------------

/** What the writer touches; injected so tests can fail a step. */
export interface WriteSeams {
  rename?: (from: string, to: string) => void;
  writeText?: (path: string, text: string) => void;
}

export type TrackedVerdictWrite =
  | {file: TrackedVerdictFile; kind: 'written'; path: string}
  | {kind: 'failed'; reason: string};

/**
 * D3: writes one session's verdict file through a temporary file and a
 * rename in the same folder, so a reader sees the old file or the new one,
 * never half of one. firstNotTrackedAtMs carries over from the previous file
 * while the verdict is not tracked, and is null once it is. Never throws.
 */
export function writeTrackedVerdict(input: {
  env: EnvLike;
  judgedAtMs: number;
  /** Tests only. */
  seams?: WriteSeams;
  /** D9: from the same judgment as `verdict`. */
  sessionBeadsOn: boolean | null;
  sessionId: string;
  verdict: TrackedVerdict;
}): TrackedVerdictWrite {
  const {judgedAtMs, sessionBeadsOn, verdict} = input;
  const key = input.sessionId.toLowerCase();
  const path = trackedVerdictPath(input.env, key);
  if (path == null) {
    return {
      kind: 'failed',
      reason: `the session id ${JSON.stringify(input.sessionId)} is not a uuid`,
    };
  }
  const writeText =
    input.seams?.writeText ??
    ((to: string, text: string) => {
      writeFileSync(to, text);
    });
  const rename = input.seams?.rename ?? renameSync;
  let temp: null | string = null;
  try {
    mkdirSync(trackedVerdictDir(input.env), {recursive: true});
    const previous = readTrackedVerdict(path);
    const carried =
      previous.kind === 'ok' && previous.file.sessionId === key
        ? previous.file.firstNotTrackedAtMs
        : null;
    const file: TrackedVerdictFile = {
      firstNotTrackedAtMs:
        verdict.kind === 'tracked' ? null : (carried ?? judgedAtMs),
      judgedAtMs,
      sessionBeadsOn,
      sessionId: key,
      verdict,
      version: TRACKED_VERDICT_VERSION,
    };
    temp = `${dirname(path)}/.${key}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    writeText(temp, `${JSON.stringify(file, null, 2)}\n`);
    rename(temp, path);
    temp = null;
    return {file, kind: 'written', path};
  } catch (error) {
    if (temp != null) {
      try {
        unlinkSync(temp);
      } catch {
        // Never written.
      }
    }
    return {
      kind: 'failed',
      reason: `the verdict file ${tildeText(path)} could not be written: ${errorText(error)}`,
    };
  }
}
