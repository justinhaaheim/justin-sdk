/**
 * The subagent transcripts of a main Claude Code transcript (moved here from
 * session-cost.ts for home-base-z2ynt.6, so the statusline can stat them
 * without loading the pricing code: importing session-cost costs a redraw
 * about 1.5 ms more than this file). session-cost.ts re-exports it.
 *
 * A subagent's transcript lives at
 * `<main transcript minus .jsonl>/subagents/agent-<agent id>.jsonl`.
 */
import {readdirSync} from 'node:fs';
import {join} from 'node:path';

/** Every subagent transcript of `mainPath`, sorted; [] when it has none. Throws when the folder cannot be listed. */
export function subagentTranscriptPaths(mainPath: string): string[] {
  const dir = join(mainPath.replace(/\.jsonl$/, ''), 'subagents');
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (error) {
    if ((error as {code?: string}).code === 'ENOENT') return [];
    throw error;
  }
  return names
    .filter((name) => name.startsWith('agent-') && name.endsWith('.jsonl'))
    .sort()
    .map((name) => join(dir, name));
}
