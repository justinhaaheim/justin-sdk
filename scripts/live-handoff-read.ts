/**
 * Pure readers for the live handoff test (scripts/live-handoff.ts): the S1
 * model and effort checks (home-base-en116) and scenario V, a private
 * session's handoff (home-base-eckbt). They take text the harness already
 * read and return what it says, or null when it says nothing; they never read
 * a file themselves, so tests/live-handoff-read.test.ts can feed them
 * fixtures.
 *
 * They are written apart from the product's own readers on purpose: a check
 * that read the model with readSessionModelAt would pass whenever that reader
 * and the handoff agreed, right or wrong.
 */

import {stripVTControlCharacters} from 'node:util';

/** A main-thread reply's model and effort, as the transcript stores them. */
export interface MainReply {
  at: null | string;
  /** The record's top-level `effort`; null when it carries none. */
  effort: null | string;
  model: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The newest reply of the session's own thread: an `assistant` record that is
 * not a subagent's (`isSidechain` not true) and whose `message.model` names a
 * Claude model (so `<synthetic>` is skipped). null: there is none.
 */
export function newestMainReply(records: readonly unknown[]): MainReply | null {
  for (let index = records.length - 1; index >= 0; index -= 1) {
    const record = records[index];
    if (!isObject(record) || record.type !== 'assistant') continue;
    if (record.isSidechain === true) continue;
    const message = isObject(record.message) ? record.message : null;
    const model = message?.model;
    if (typeof model !== 'string' || !model.startsWith('claude-')) continue;
    return {
      at: typeof record.timestamp === 'string' ? record.timestamp : null,
      effort: typeof record.effort === 'string' ? record.effort : null,
      model,
    };
  }
  return null;
}

/** The parts of a transcript tool call that finalHandoffCall reads. */
export interface HandoffCallView {
  at: null | string;
  command: string;
  name: string;
  result: null | {text: string};
}

/**
 * The handoff rule says: on exit 4 (deferred) run the same command again at
 * once, up to 3 more times. Claude Code's Bash result for a non-zero exit
 * starts with "Exit code <n>".
 */
export const HANDOFF_ATTEMPTS = 4;

export function isDeferredResult(text: string): boolean {
  return /^Exit code 4\b/u.test(text.trimStart());
}

/** The last thread handoff call of a session's retries, and whether it is final. */
export interface FinalHandoffCall<T extends HandoffCallView> {
  /** How many thread handoff calls were made at or after `sinceIso`. */
  attempts: number;
  call: T;
  /**
   * True when the newest call has a result that ends the retries: any exit
   * but 4, or a 4th exit 4. False: no result yet, or an exit 4 that the
   * session may still retry.
   */
  final: boolean;
}

/**
 * The newest Bash call running `thread handoff` at or after `sinceIso`, with
 * the number of such calls, or null when there is none (home-base-eckbt live
 * run 20261205T114705Z: V's first call exited 4 and its retry started the
 * successor, but the harness read only the first).
 */
export function finalHandoffCall<T extends HandoffCallView>(
  calls: readonly T[],
  sinceIso: string,
): FinalHandoffCall<T> | null {
  const handoffs = calls.filter(
    (entry) =>
      entry.name === 'Bash' &&
      entry.command.includes('thread handoff') &&
      (entry.at ?? '') >= sinceIso,
  );
  const call = handoffs.at(-1);
  if (call == null) return null;
  const attempts = handoffs.length;
  const final =
    call.result != null &&
    (!isDeferredResult(call.result.text) || attempts >= HANDOFF_ATTEMPTS);
  return {attempts, call, final};
}

/** What the launch note on the handing-off session's bead says it typed. */
export interface LaunchNote {
  /** The effort typed, or "claude's default" when none was. */
  effort: string;
  line: string;
  /** The model typed, or "claude's default" when none was. */
  model: string;
}

/**
 * The newest `successor launch started:` line of a session bead's notes
 * (handoff-gate.ts recordLaunch), which ends ", model <m>, effort <e>"
 * (home-base-en116 AC3). null: no such line, or one without those words.
 */
export function launchNoteOf(notes: string): LaunchNote | null {
  const lines = notes
    .split('\n')
    .filter((line) => line.includes('successor launch started:'));
  const line = lines.at(-1);
  if (line == null) return null;
  const match = /, model (.+), effort (.+)$/u.exec(line.trimEnd());
  if (match == null) return null;
  return {effort: match[2] ?? '', line: line.trim(), model: match[1] ?? ''};
}

/**
 * The value of one field in thread handoff's output, the first one when it
 * appears more than once. Both spellings are read: `Label:   value` (cli-style
 * fieldLines, the exit-0 fields) and `- **Label:** value` (the handoff
 * summary without colour, handoff-summary.ts), with any ANSI codes removed.
 */
export function outputField(text: string, label: string): null | string {
  const field = new RegExp(
    `^(?:- )?(?:\\*\\*)?${label.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}:(?:\\*\\*)?\\s+(.+)$`,
    'u',
  );
  for (const line of text.split('\n')) {
    const value = field
      .exec(stripVTControlCharacters(line).trim())?.[1]
      ?.trim();
    if (value != null && value !== '') return value;
  }
  return null;
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/**
 * Every distinct id that a `claude --session-id <uuid>` in the text names, in
 * order (privacy.ts privateStartCommand, home-base-eckbt D3).
 */
export function privateStartIds(text: string): string[] {
  const ids = [
    ...text.matchAll(new RegExp(`claude --session-id (${UUID})`, 'gu')),
  ].map((match) => match[1] ?? '');
  return [...new Set(ids.filter((id) => id !== ''))];
}

/** A private mark's fields (privacy.ts markSessionPrivate). */
export interface PrivateMarkFields {
  inheritedFrom: null | string;
  sessionId: null | string;
}

/** The mark file's fields, or null when it is not a JSON object. */
export function privateMarkFields(text: string): null | PrivateMarkFields {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(parsed)) return null;
  const field = (key: string): null | string => {
    const value = parsed[key];
    return typeof value === 'string' && value !== '' ? value : null;
  };
  return {inheritedFrom: field('inheritedFrom'), sessionId: field('sessionId')};
}

/** One capture run of a session, from capture.jsonl (capture.ts captureRunRecord). */
export interface CaptureRun {
  at: null | string;
  outcome: string;
}

/**
 * The capture runs recorded for `sessionId`, oldest first. A line that is not
 * JSON (one still being written) is passed over.
 */
export function captureRunsOf(text: string, sessionId: string): CaptureRun[] {
  const runs: CaptureRun[] = [];
  for (const line of text.split('\n')) {
    if (!line.includes(sessionId)) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isObject(parsed) || parsed.sessionId !== sessionId) continue;
    runs.push({
      at: typeof parsed.at === 'string' ? parsed.at : null,
      outcome: typeof parsed.outcome === 'string' ? parsed.outcome : '?',
    });
  }
  return runs;
}

/** What the threads repo's export says about session ids, and nothing else. */
export interface ThreadsExportIds {
  ids: Set<string>;
  /** Lines that could not be parsed: their ids could not be read. */
  unreadable: number;
}

/**
 * Every `metadata.sessionId` in the threads repo's issues.jsonl. Only that
 * field is read: no other text of any record is kept or returned, because
 * other sessions' records may be private (home-base-eckbt).
 */
export function threadsExportSessionIds(text: string): ThreadsExportIds {
  const ids = new Set<string>();
  let unreadable = 0;
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      unreadable += 1;
      continue;
    }
    if (!isObject(parsed)) {
      unreadable += 1;
      continue;
    }
    let meta: unknown = parsed.metadata;
    if (typeof meta === 'string') {
      try {
        meta = JSON.parse(meta);
      } catch {
        unreadable += 1;
        continue;
      }
    }
    if (isObject(meta) && typeof meta.sessionId === 'string') {
      ids.add(meta.sessionId);
    }
  }
  return {ids, unreadable};
}

/**
 * The `ps -axww -o pid=,command=` line of the process whose arguments hold
 * `claude` and `--session-id <id>`, or null. ps prints arguments unquoted, so
 * only whole flags are looked for, never the values with spaces.
 */
export function claudeProcessLine(
  psOutput: string,
  sessionId: string,
): null | string {
  return (
    psOutput
      .split('\n')
      .map((line) => line.trim())
      .find(
        (line) =>
          /(^|\s|\/)claude(\s|$)/u.test(line) &&
          line.includes(` --session-id ${sessionId}`),
      ) ?? null
  );
}

/**
 * Whether a claude process line carries `--remote-control` and `--name`
 * before `--session-id`, the word order handoff-successor.ts types
 * (successorClaudeWords: --remote-control, --name, [--session-id], ...).
 */
export function hasSuccessorFlags(line: string): boolean {
  const remote = line.indexOf(' --remote-control ');
  const name = line.indexOf(' --name ');
  const id = line.indexOf(' --session-id ');
  return remote >= 0 && name > remote && id > name;
}
