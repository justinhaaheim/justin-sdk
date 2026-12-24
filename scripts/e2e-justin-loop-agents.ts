/**
 * e2e-justin-loop-agents.ts — how `bun run e2e:justin-loop` reads `claude
 * agents`, cleans up the sessions it started, and refuses to start while a
 * Claude Code session is open in a fixture folder (home-base-1r6d.33.17).
 *
 * Split out of scripts/e2e-justin-loop.ts, which runs `main()` when it is
 * loaded, so tests/e2e-justin-loop-agents.test.ts can drive every function here
 * with the `claude` call injected. No test ever runs a real `claude`.
 *
 * WHY THIS EXISTS. From Claude Code 2.1.283 on, `claude agents --json` lists
 * Justin's open INTERACTIVE sessions as rows with no `id` and with a `cwd`
 * (measured 2026-12-08: 86 such rows). The old cleanup mapped a missing id to
 * `''` and called a row "ours" when its `cwd` was the fixture repo, so an
 * interactive session left open in a fixture folder (the trust step opens one)
 * would have reached `claude stop ''` and `claude rm ''`, whose effect on an
 * empty id was never measured, and would have failed the run as a leftover.
 *
 * Three rules, each held by a test with a negative control:
 *
 *   - A row with no id is NEVER the subject of `claude stop` or `claude rm`. It
 *     is reported as a leftover, never acted on. This is the hard invariant.
 *   - A row of kind `interactive` is never the run's: the run starts only `--bg`
 *     sessions.
 *   - Before anything is emptied or dispatched, a live listing with any row
 *     whose `cwd` is a fixture `repo` (or inside one) refuses the run, and so
 *     does a listing that cannot be read.
 */
import {spawnSync} from 'node:child_process';

import {INTERACTIVE_KIND} from '../src/justin-loop/runner';

/** One `claude agents --json` row, as far as the e2e needs it. */
export interface AgentRowLite {
  /** null when the row carried no string `cwd`. */
  cwd: string | null;
  /** null when the row carried no usable id. NEVER `''` (33.17). */
  id: string | null;
  /** `background`, `interactive`, or null when absent. */
  kind: string | null;
  name: string;
  pid: number | null;
}

export type AgentsRead =
  | {ok: true; rows: AgentRowLite[]}
  | {ok: false; reason: string};

/** What one `claude <args>` call returned. */
export interface ClaudeCallResult {
  /** The call could not be made at all, or timed out. */
  error: string | null;
  status: number | null;
  stdout: string;
}

/** Runs `claude <args>`. Injected by tests; `realClaudeCall` otherwise. */
export type ClaudeCall = (args: string[]) => ClaudeCallResult;

export function realClaudeCall(claudeBin: string): ClaudeCall {
  return (args) => {
    const proc = spawnSync(claudeBin, args, {
      encoding: 'utf-8',
      maxBuffer: 32 * 1024 * 1024,
      timeout: 60_000,
    });
    return {
      error: proc.error == null ? null : proc.error.message,
      status: proc.status,
      stdout: proc.stdout ?? '',
    };
  };
}

/**
 * What the end-of-run `claude agents` sweep did and found.
 *
 * `leftover: null` means the listing could not be read, which is NOT the same
 * fact as "nothing was left over" and must never be spent as one.
 */
export interface AgentsSweep {
  leftover: string[] | null;
  ok: boolean;
  reason: string | null;
  removed: string[];
  stopped: string[];
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

/**
 * What one `claude agents [--all] --json` call printed, kept RAW (home-base
 * -4k2kc.3, K7): the rows exactly as Claude Code wrote them, every field, so a
 * recording can be read again later by any parser. A call that could not run,
 * exited non-zero, or printed something that is not a JSON array is the
 * `ok: false` member, never an empty `rows` (critical rule 7).
 */
export type AgentsCapture =
  | {command: string; ok: false; reason: string}
  | {command: string; ok: true; rows: unknown[]};

/** `JSON.parse` and the array check, shared by every reader of the output. */
function parseAgentsArray(
  stdout: string,
  label: string,
): {ok: false; reason: string} | {ok: true; rows: unknown[]} {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch (err) {
    return {
      ok: false,
      reason: `${label} was unparseable: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (!Array.isArray(raw)) {
    return {ok: false, reason: `${label} did not return an array`};
  }
  return {ok: true, rows: raw as unknown[]};
}

/** The rows of one listing, already known to be an array. */
function parseAgentRows(raw: unknown[], label: string): AgentsRead {
  const rows: AgentRowLite[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item == null || Array.isArray(item)) {
      return {
        ok: false,
        reason: `${label} returned an element that is not an object`,
      };
    }
    const r = item as Record<string, unknown>;
    rows.push({
      cwd: stringOrNull(r.cwd),
      // A missing or blank id is null, never '' (33.17): '' is a legal string
      // and was once passed straight to `claude stop` and `claude rm`.
      id: stringOrNull(r.id),
      kind: stringOrNull(r.kind),
      name: typeof r.name === 'string' ? r.name : '',
      pid: typeof r.pid === 'number' ? r.pid : null,
    });
  }
  return {ok: true, rows};
}

/** Parse `claude agents [--all] --json` stdout. `label` names the call. */
export function parseAgents(stdout: string, label: string): AgentsRead {
  const parsed = parseAgentsArray(stdout, label);
  if (!parsed.ok) return parsed;
  return parseAgentRows(parsed.rows, label);
}

/**
 * One `claude agents [--all] --json` call, its rows kept raw (K7). The e2e
 * records this as the listing taken after the runner exits and before the
 * cleanup, which is where a session `--keep-final-session` left running must
 * still be.
 */
export function captureAgents(call: ClaudeCall, all: boolean): AgentsCapture {
  const args = ['agents', ...(all ? ['--all'] : []), '--json'];
  const command = `claude ${args.join(' ')}`;
  const result = call(args);
  if (result.error != null) {
    return {
      command,
      ok: false,
      reason: `${command} could not run: ${result.error}`,
    };
  }
  if (result.status !== 0) {
    return {
      command,
      ok: false,
      reason: `${command} exited ${result.status ?? 'without a status (killed)'}`,
    };
  }
  const parsed = parseAgentsArray(result.stdout, command);
  return parsed.ok
    ? {command, ok: true, rows: parsed.rows}
    : {command, ok: false, reason: parsed.reason};
}

/**
 * `claude agents --json`, or with `--all` the ended sessions too. The plain
 * listing is the LIVE one: a stopped session leaves it within seconds.
 */
export function listAgents(call: ClaudeCall, all: boolean): AgentsRead {
  const captured = captureAgents(call, all);
  if (!captured.ok) return {ok: false, reason: captured.reason};
  return parseAgentRows(captured.rows, captured.command);
}

/**
 * A row this run is responsible for: named after our slug, or in our fixture.
 *
 * Never an interactive row (33.17): the run starts only `--bg` sessions, so an
 * interactive row in the fixture folder is Justin's, left open after the trust
 * step or opened since. It is not a leftover and is never stopped.
 */
export function isOurs(row: AgentRowLite, slug: string, repo: string): boolean {
  if (row.kind === INTERACTIVE_KIND) return false;
  return row.name.includes(slug) || row.cwd === repo;
}

function describeLeftover(row: AgentRowLite): string {
  return `${row.id ?? '(no id)'} ${row.name}`;
}

/**
 * Stop and remove every session this run started, then LOOK AGAIN.
 *
 * The second look is the point: "we issued the removals" is not the same claim
 * as "nothing is left", and only the second one is worth asserting. An
 * unreadable listing leaves `leftover: null` so the check fails rather than
 * reporting a clean sweep nobody verified.
 *
 * THE HARD INVARIANT (33.17): a row without an id is never passed to `claude
 * stop` or `claude rm`. It stays listed, so the second look reports it as a
 * leftover by name, and the sweep check fails on it, which is the honest
 * answer: the run could not clean it up.
 */
export function sweepAgents(
  call: ClaudeCall,
  slug: string,
  repo: string,
): AgentsSweep {
  const before = listAgents(call, true);
  if (!before.ok) {
    return {
      leftover: null,
      ok: false,
      reason: before.reason,
      removed: [],
      stopped: [],
    };
  }
  const mine = before.rows.filter((r) => isOurs(r, slug, repo));
  const stopped: string[] = [];
  const removed: string[] = [];
  for (const row of mine) {
    const id = row.id;
    if (id == null || id.trim() === '') continue;
    if (call(['stop', id]).status === 0) stopped.push(id);
    if (call(['rm', id]).status === 0) removed.push(id);
  }
  const after = listAgents(call, true);
  if (!after.ok) {
    return {leftover: null, ok: false, reason: after.reason, removed, stopped};
  }
  return {
    leftover: after.rows
      .filter((r) => isOurs(r, slug, repo))
      .map(describeLeftover),
    ok: true,
    reason: null,
    removed,
    stopped,
  };
}

function isInside(cwd: string, folder: string): boolean {
  const base = folder.replace(/\/+$/, '');
  const at = cwd.replace(/\/+$/, '');
  return at === base || at.startsWith(`${base}/`);
}

function describeOpenSession(row: AgentRowLite): string {
  const parts = [
    row.kind ?? 'unknown kind',
    row.id == null ? 'no id' : `id ${row.id}`,
    row.pid == null ? null : `pid ${row.pid}`,
    row.name === '' ? null : `name ${JSON.stringify(row.name)}`,
  ].filter((part): part is string => part != null);
  return parts.join(', ');
}

/**
 * The refusal when a Claude Code session is open in a fixture `repo` (33.17);
 * null when none is. `folders` lists each scenario's repo, in every spelling
 * the run knows it by (the real path and the configured one).
 *
 * Read from the LIVE listing, not `--all`: an ended session (the trust step's,
 * once Justin typed /exit) stays under `--all` and must not refuse every run.
 * An unreadable listing refuses: "could not look" is not "nothing is open".
 */
export function openSessionRefusal(
  read: AgentsRead,
  folders: readonly {repos: readonly string[]; scenario: string}[],
): string | null {
  if (!read.ok) {
    return `could not check that no Claude Code session is open in a fixture folder: ${read.reason}. Run again once \`claude agents --json\` works.`;
  }
  const found: string[] = [];
  for (const {repos, scenario} of folders) {
    const open = read.rows.filter(
      (row) =>
        row.cwd != null && repos.some((repo) => isInside(row.cwd ?? '', repo)),
    );
    if (open.length === 0) continue;
    found.push(
      [
        `scenario ${scenario.toUpperCase()}: ${open.length === 1 ? 'a Claude Code session is' : `${open.length} Claude Code sessions are`} open in ${repos[0] ?? '(unknown folder)'}:`,
        ...open.map((row) => `    ${describeOpenSession(row)}`),
        '  The run empties that folder before it starts. Close that session first (type /exit in it; a background one: `claude stop <id>`), then run again.',
      ].join('\n'),
    );
  }
  return found.length === 0 ? null : found.join('\n\n');
}
