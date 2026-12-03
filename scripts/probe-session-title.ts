#!/usr/bin/env bun
/**
 * home-base-ej8ag.5 I6 probe: can a hook rename a running Claude Code session
 * after a compaction? A hook command for `live:handoff --scenario X` only. It
 * appends every payload it gets to `--log`, and prints a `sessionTitle`
 * (through hook-output.ts, the one builder of hook JSON) when:
 *
 *   --event SessionStart       the payload's source is `compact` (route a)
 *   --event UserPromptSubmit   the prompt holds `--when-prompt-includes` (route b)
 *
 * It never blocks: every path exits 0. The harness reads the transcript's
 * `custom-title` records afterwards to see which title Claude Code applied.
 */

import {appendFileSync, mkdirSync, readFileSync} from 'node:fs';
import {dirname} from 'node:path';

import {emitHookOutput} from '../src/hook-output';

const USAGE = `probe-session-title.ts --event <SessionStart|UserPromptSubmit> --log <file> --title <text> [--when-prompt-includes <text>]

A hook command for live:handoff scenario X (home-base-ej8ag.5 I6). Logs each
payload to --log and prints hookSpecificOutput.sessionTitle = --title on a
SessionStart with source compact, or on a UserPromptSubmit whose prompt holds
--when-prompt-includes. Always exits 0.`;

function arg(name: string): null | string {
  const at = process.argv.indexOf(name);
  return at < 0 ? null : (process.argv[at + 1] ?? null);
}

function main(): void {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log(USAGE);
    return;
  }
  const event = arg('--event');
  const log = arg('--log');
  const title = arg('--title');
  const promptHas = arg('--when-prompt-includes');
  let payload: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(0, 'utf8'));
    if (parsed != null && typeof parsed === 'object') {
      payload = parsed as Record<string, unknown>;
    }
  } catch {
    payload = {};
  }
  const fire =
    title != null &&
    ((event === 'SessionStart' && payload.source === 'compact') ||
      (event === 'UserPromptSubmit' &&
        promptHas != null &&
        typeof payload.prompt === 'string' &&
        payload.prompt.includes(promptHas)));
  if (log != null) {
    try {
      mkdirSync(dirname(log), {recursive: true});
      appendFileSync(
        log,
        `${JSON.stringify({at: new Date().toISOString(), event, fired: fire, payload})}\n`,
      );
    } catch {
      // A probe never blocks the session.
    }
  }
  if (fire && event != null) {
    emitHookOutput({event, forClaude: '', sessionTitle: title});
  }
}

main();
