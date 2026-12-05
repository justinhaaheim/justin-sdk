/**
 * The model and effort a Claude Code session runs on, read from its own main
 * transcript (home-base-en116 D1, D5, D6). `thread handoff` passes them on to
 * the successor it starts, and `thread show` prints them.
 *
 * Facts this relies on (measured 2026-12-05 on Claude Code 2.1.337, design
 * field of home-base-en116):
 *
 *   - Every reply of the main thread is an `assistant` record whose
 *     `message.model` is the model it ran on, a full id such as
 *     "claude-opus-5-5". A switch with /model shows from the next reply on.
 *   - An advisor call keeps the main model in `message.model`; the advisor's
 *     own model is only in `message.usage.iterations[].model` and in a
 *     top-level `advisorModel`. Neither is read here.
 *   - A client-made record says `"<synthetic>"`: it names no model.
 *   - A subagent's records are in their own file under `subagents/`, each with
 *     `isSidechain: true`. They name the subagent's model, not the session's.
 *   - Since about Claude Code 2.1.273 each reply also carries a top-level
 *     `effort` (low, medium, high, xhigh, max), the reasoning effort of its
 *     turn. Older transcripts have none.
 *   - The context-window variant chosen at launch (a "[1m]" spelling) is NOT
 *     in `message.model`: a session whose cost-state says "claude-opus-5[1m]"
 *     has replies that all say "claude-opus-5". It is not guessed.
 *
 * The NEWEST qualifying record wins, so a mid-session /model or /effort
 * change is followed. The file is read from its end in growing slices, so a
 * long transcript costs one small read in the usual case.
 *
 * Critical rule 7: a model that cannot be read is `unknown` with the reason,
 * never a default model name.
 */

import type {EnvLike} from './paths';

import {closeSync, fstatSync, openSync, readSync} from 'node:fs';
import {basename, dirname} from 'node:path';

import {findTranscript} from './facts';

/** What `claude --effort` accepts (Claude Code 2.1.337 `claude --help`). */
export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

export type EffortLevel = (typeof EFFORT_LEVELS)[number];

export function isEffortLevel(value: string): value is EffortLevel {
  return (EFFORT_LEVELS as readonly string[]).includes(value);
}

/** The effort levels as a refusal names them. */
export const EFFORT_LEVELS_TEXT = 'low, medium, high, xhigh or max';

/**
 * Claude Code sets this in every Bash call to the effort of the current turn
 * (its 2.1.337 binary: "Active effort level for the current turn … after any
 * silent downgrade for the selected model. Also exposed to hook commands and
 * Bash as the CLAUDE_EFFORT env var.").
 */
export const EFFORT_ENV = 'CLAUDE_EFFORT';

/** A full Claude model id as `message.model` spells it. */
const MODEL_ID = /^claude-[a-z0-9][a-z0-9.-]*$/u;

/** The first slice read from the end of a transcript; it doubles after that. */
const FIRST_SLICE_BYTES = 256 * 1024;

export interface SessionModelRecord {
  /** The record's timestamp, or null when it has none. */
  at: string | null;
  /** The turn's effort, or null when the record carries none. */
  effort: EffortLevel | null;
  model: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The model of one transcript record when it is a reply of the main thread,
 * else null: another record type, a subagent's record (isSidechain), a
 * `<synthetic>` record, or a model that is not a Claude model id.
 */
export function sessionModelOfRecord(
  record: unknown,
): null | SessionModelRecord {
  if (!isObject(record) || record.type !== 'assistant') return null;
  if (record.isSidechain === true) return null;
  const message = isObject(record.message) ? record.message : null;
  const model = message?.model;
  if (typeof model !== 'string' || !MODEL_ID.test(model)) return null;
  const effort = record.effort;
  return {
    at: typeof record.timestamp === 'string' ? record.timestamp : null,
    effort: typeof effort === 'string' && isEffortLevel(effort) ? effort : null,
    model,
  };
}

export type SessionModelRead =
  | ({kind: 'read'; path: string} & SessionModelRecord)
  | {kind: 'unknown'; reason: string};

/** `<session dir>/subagents/agent-*.jsonl` (pkg CLAUDE.md). */
function isSubagentFile(path: string): boolean {
  return (
    basename(dirname(path)) === 'subagents' &&
    basename(path).startsWith('agent-')
  );
}

/**
 * The newest main-thread reply in the transcript at `path`, read from the
 * file's end. A line that is not valid JSON is not a reply and is passed
 * over; a file with no reply that names a Claude model is `unknown`.
 */
export function readSessionModelAt(
  path: string,
  options: {firstSliceBytes?: number} = {},
): SessionModelRead {
  if (isSubagentFile(path)) {
    return {
      kind: 'unknown',
      reason: `${path} is a subagent's transcript, not the session's own`,
    };
  }
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch (error) {
    return {
      kind: 'unknown',
      reason: `its transcript ${path} could not be opened: ${String(error)}`,
    };
  }
  try {
    const size = fstatSync(fd).size;
    let slice = Math.max(1, options.firstSliceBytes ?? FIRST_SLICE_BYTES);
    // `end`: where the unread part of the file stops. `carry`: the start of
    // a line whose beginning is still unread.
    let end = size;
    let carry: Buffer = Buffer.alloc(0);
    while (end > 0) {
      const start = Math.max(0, end - slice);
      const buffer = Buffer.alloc(end - start);
      let got = 0;
      while (got < buffer.length) {
        const n = readSync(fd, buffer, got, buffer.length - got, start + got);
        if (n === 0) break;
        got += n;
      }
      const bytes = Buffer.concat([buffer.subarray(0, got), carry]);
      // Unless the read reached the file's start, the bytes before the first
      // newline are the end of a line that began earlier: kept as raw bytes,
      // since the slice may have cut a UTF-8 character in two.
      const newline = start > 0 ? bytes.indexOf(0x0a) : -1;
      if (start > 0 && newline === -1) {
        carry = bytes;
        end = start;
        slice *= 2;
        continue;
      }
      const head = start > 0 ? bytes.subarray(0, newline) : Buffer.alloc(0);
      const body = start > 0 ? bytes.subarray(newline + 1) : bytes;
      const lines = body.toString('utf8').split('\n');
      for (let index = lines.length - 1; index >= 0; index -= 1) {
        const line = lines[index] ?? '';
        if (line.trim() === '') continue;
        let record: unknown;
        try {
          record = JSON.parse(line);
        } catch {
          // A line still being written, or not JSON: not a reply.
          continue;
        }
        const found = sessionModelOfRecord(record);
        if (found != null) return {kind: 'read', path, ...found};
      }
      carry = head;
      end = start;
      slice *= 2;
    }
    return {
      kind: 'unknown',
      reason: `no reply of the main thread in ${path} names a Claude model`,
    };
  } catch (error) {
    return {
      kind: 'unknown',
      reason: `its transcript ${path} could not be read: ${String(error)}`,
    };
  } finally {
    closeSync(fd);
  }
}

/** The model of session `sessionId`, from its transcript under the root. */
export function readSessionModel(
  sessionId: string,
  env: EnvLike,
): SessionModelRead {
  const found = findTranscript(sessionId, env);
  if (found.status === 'failed') {
    return {
      kind: 'unknown',
      reason: `its transcript could not be looked for: ${found.error}`,
    };
  }
  if (found.status === 'not-found') {
    return {
      kind: 'unknown',
      reason: `no transcript ${sessionId}.jsonl was found under ${found.searched}`,
    };
  }
  return readSessionModelAt(found.path);
}

/** Where an inherited effort came from, or why there is none. */
export type InheritedEffort =
  | {effort: EffortLevel; kind: 'read'; source: string}
  | {kind: 'unknown'; reason: string};

/**
 * The effort of the session that runs the command (D5): CLAUDE_EFFORT, which
 * Claude Code sets to the current turn's effort, else the newest reply's
 * `effort` in its transcript, else unknown with both reasons.
 */
export function inheritedEffort(
  env: EnvLike,
  model: SessionModelRead,
): InheritedEffort {
  const fromEnv = (env[EFFORT_ENV] ?? '').trim();
  if (fromEnv !== '' && isEffortLevel(fromEnv)) {
    return {effort: fromEnv, kind: 'read', source: EFFORT_ENV};
  }
  const envWhy =
    fromEnv === ''
      ? `${EFFORT_ENV} is not set`
      : `${EFFORT_ENV} is ${JSON.stringify(fromEnv)}, not one of ${EFFORT_LEVELS_TEXT}`;
  if (model.kind === 'read' && model.effort != null) {
    return {effort: model.effort, kind: 'read', source: 'its transcript'};
  }
  const transcriptWhy =
    model.kind === 'read'
      ? `its newest reply in ${model.path} carries no effort`
      : model.reason;
  return {kind: 'unknown', reason: `${envWhy}, and ${transcriptWhy}`};
}
