/**
 * THE /budget GUARD (home-base-5pvrz.3, epic home-base-5pvrz B6): `thread
 * budget approve`, `deny` and `grant` refuse unless the running session's
 * latest typed line is a /budget command, read from its own transcript, so no
 * session can grant itself budget.
 *
 * The session is CLAUDE_CODE_SESSION_ID; its main transcript is found under
 * the transcripts root. The transcript is read BACK from its end, one line at
 * a time, until the first line Justin typed:
 *
 *   - a typed slash command record (`<command-name>/budget</command-name>`,
 *     estimates-view.ts `typedCommandsOf`): /budget passes, any other command
 *     refuses;
 *   - a queued prompt (typed while the session was busy) whose text starts
 *     with `/budget`: passes;
 *   - any other line he typed (quota-read.ts `typedTimeOf`, the definition
 *     every reader of "what Justin said" uses): refuses.
 *
 * Lines he did not type (a task notification, a hook's text, a tool result, a
 * skill's expansion) are passed over. Anything that cannot be read refuses.
 *
 * KNOWN LIMITS, stated rather than hidden: a subagent shares its parent's
 * session id, so it passes when its parent's latest typed line is /budget;
 * and a command run with another session's CLAUDE_CODE_SESSION_ID is judged
 * by that session's transcript.
 */

import {closeSync, fstatSync, openSync, readSync} from 'node:fs';

import {typedCommandsOf} from './estimates-view';
import {classifyUserLine} from './handoff-chain';
import {typedTimeOf} from './quota-read';
import {queuedPromptText} from './transcript-messages';

const CHUNK_BYTES = 256 * 1024;

export const BUDGET_COMMAND = 'budget';

export type LatestTypedRead =
  | {kind: 'budget'}
  | {kind: 'failed'; reason: string}
  | {kind: 'none'}
  | {kind: 'other'; text: string};

/** What one parsed record says, or null when Justin did not type it. */
export function classifyTypedRecord(
  record: Record<string, unknown>,
): LatestTypedRead | null {
  const commands = typedCommandsOf(record);
  if (commands.length > 0) {
    return commands.includes(BUDGET_COMMAND)
      ? {kind: 'budget'}
      : {kind: 'other', text: `/${commands.join(' /')}`};
  }
  const queued = queuedPromptText(
    record as Parameters<typeof queuedPromptText>[0],
  );
  if (queued != null) {
    if (/^\/budget(\s|$)/.test(queued.trim())) return {kind: 'budget'};
    if (classifyUserLine(queued) === 'typed') {
      return {kind: 'other', text: queued.slice(0, 80)};
    }
    return null;
  }
  if (typedTimeOf(record) !== undefined) {
    const message = record.message as {content?: unknown} | undefined;
    const content =
      typeof message?.content === 'string' ? message.content : '(not text)';
    return {kind: 'other', text: content.slice(0, 80)};
  }
  return null;
}

/** The latest line Justin typed in a transcript, judged for /budget. */
export function latestTypedLine(path: string): LatestTypedRead {
  let fd: number | null = null;
  try {
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size;
    // `later`: the start of a line whose end was in the chunk read before.
    let later = Buffer.alloc(0);
    let end = size;
    while (end > 0) {
      const start = Math.max(0, end - CHUNK_BYTES);
      const chunk = Buffer.alloc(end - start);
      readSync(fd, chunk, 0, chunk.length, start);
      const buffer = later.length === 0 ? chunk : Buffer.concat([chunk, later]);
      let lineEnd = buffer.length;
      const firstNewline = buffer.indexOf(0x0a);
      for (;;) {
        const newline =
          lineEnd === 0 ? -1 : buffer.lastIndexOf(0x0a, lineEnd - 1);
        if (newline === -1 && start !== 0) break; // Its start is further back.
        const line = buffer.subarray(newline + 1, lineEnd);
        if (
          line.includes('"type":"user"') ||
          line.includes('"queued_command"')
        ) {
          let parsed: unknown = null;
          try {
            parsed = JSON.parse(line.toString('utf8'));
          } catch {
            // A line mid-append: not a typed line yet.
          }
          if (parsed != null && typeof parsed === 'object') {
            const verdict = classifyTypedRecord(
              parsed as Record<string, unknown>,
            );
            if (verdict != null) return verdict;
          }
        }
        if (newline === -1) break;
        lineEnd = newline;
      }
      later =
        start === 0
          ? Buffer.alloc(0)
          : buffer.subarray(
              0,
              firstNewline === -1 ? buffer.length : firstNewline,
            );
      end = start;
    }
    return {kind: 'none'};
  } catch (error) {
    return {
      kind: 'failed',
      reason: error instanceof Error ? error.message : String(error),
    };
  } finally {
    if (fd != null) closeSync(fd);
  }
}
