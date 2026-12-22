/**
 * The tool summaries at session start (home-base-5igc3.115, D3 to D8). The
 * decision: a session's starting context names the tools its repo already has,
 * with what each one does and when to use it.
 *
 * The repo lists its tools in justin-sdk.config.json:
 *
 *   "tool-summaries": {"tools": [{"name": "…", "command": ["bun", "run", …]}]}
 *
 * session-start runs each command with `--help=summary` added and puts what
 * they print into Claude's context. Nothing is copied by hand. A repo with no
 * list gets nothing, and its session-start output does not change.
 *
 * OFF SWITCH (D4): `{"componentConfig": {"tool-summaries": {"enabled":
 * false}}}` in ~/.config/justin-sdk/config.json turns it off in every repo,
 * whatever the repo says; the same key in the repo's own file turns it off
 * there.
 *
 * A FAILURE IS NAMED, NEVER LEFT OUT (D5, critical rule 7): a tool that does
 * not start, exits non-zero, passes its time limit, prints nothing or prints
 * more than SUMMARY_MAX_CHARS has its name and the reason in Claude's text and
 * in Justin's header. So does a list that cannot be read.
 *
 * Read by hand, not through sdk-config's schema: that reader drops the whole
 * file for one wrong key in any block. The schema entry is for `config schema`
 * and doctor. Loaded with `await import` from session-start, because
 * health-notices must stay off the path cli-main.ts loads.
 */

import type {HookPayload} from './first-prompt';

import {spawn} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

import {
  PROJECT_CONFIG_FILENAME,
  silencedChildEnv,
  xdgConfigHome,
} from './health-notices';
import {SUMMARY_HELP_FLAG} from './help-summary';

type EnvLike = Record<string, string | undefined>;

/** The key under `componentConfig`. */
export const TOOL_SUMMARIES_KEY = 'tool-summaries';

/** `enabled` when no file sets it: on, wherever a repo lists tools (D4). */
export const TOOL_SUMMARIES_ENABLED_DEFAULT = true;

/** The most one tool's summary may hold, in characters (D7). */
export const SUMMARY_MAX_CHARS = 600;

/**
 * The time limit of one tool. The tools run together, so this is also the most
 * the block can add to a session start.
 */
export const SUMMARY_TIMEOUT_MS = 5_000;

/** The line above the summaries. */
export const TOOL_SUMMARIES_HEADING =
  'Tools this repo already has, each described by itself:';

/** A failure's reason is one line of at most this many characters. */
const REASON_MAX_CHARS = 200;

export interface ListedTool {
  /** argv; `--help=summary` is added at the end. */
  command: string[];
  name: string;
}

/** What session-start adds. */
export interface ToolSummariesBlock {
  /** For Claude's context. Never empty. */
  forClaude: string;
  /** Header parts for Justin: failures only, [] when every tool answered. */
  problems: string[];
}

/** One tool's answer: its text, or why there is none. */
export type SummaryRun =
  | {kind: 'failed'; name: string; reason: string}
  | {kind: 'printed'; name: string; text: string};

// ─── when ────────────────────────────────────────────────────────────────────

/**
 * D6: every start but a resume, whose conversation already holds the text. A
 * missing or unknown source gets the block.
 */
export function startWantsToolSummaries(payload: HookPayload | null): boolean {
  return payload?.source !== 'resume';
}

// ─── the setting ─────────────────────────────────────────────────────────────

type BlockRead =
  | {block: Record<string, unknown>; kind: 'read'}
  | {kind: 'none'}
  | {kind: 'unreadable'; reason: string};

export type ToolListRead =
  | {
      kind: 'listed';
      /** Why the off switch could not be read, or null. The block stays on. */
      switchProblem: string | null;
      tools: ListedTool[];
    }
  | {kind: 'none'}
  | {kind: 'off'}
  | {kind: 'unreadable'; reason: string};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

/** One config file's `componentConfig["tool-summaries"]`. */
function readBlock(path: string): BlockRead {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    // Only ENOENT is absence.
    return (error as {code?: unknown} | null)?.code === 'ENOENT'
      ? {kind: 'none'}
      : {kind: 'unreadable', reason: `${path}: ${errorText(error)}`};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return {
      kind: 'unreadable',
      reason: `${path} is not valid JSON: ${errorText(error)}`,
    };
  }
  const config = isRecord(parsed) ? parsed.componentConfig : undefined;
  const block = isRecord(config) ? config[TOOL_SUMMARIES_KEY] : undefined;
  if (block === undefined) return {kind: 'none'};
  return isRecord(block)
    ? {block, kind: 'read'}
    : {
        kind: 'unreadable',
        reason: `${path}: componentConfig["${TOOL_SUMMARIES_KEY}"] is not an object`,
      };
}

function parseTool(value: unknown): ListedTool | null {
  if (!isRecord(value)) return null;
  const {command, name} = value;
  return typeof name === 'string' &&
    name.trim() !== '' &&
    Array.isArray(command) &&
    command.length > 0 &&
    command.every(
      (part): part is string => typeof part === 'string' && part !== '',
    )
    ? {command, name}
    : null;
}

/** `enabled` in one file: what it says, or why that cannot be told. */
function readSwitch(
  read: BlockRead,
  path: string,
): {off: boolean; problem: string | null} {
  if (read.kind === 'unreadable') return {off: false, problem: read.reason};
  const enabled = read.kind === 'read' ? read.block.enabled : undefined;
  if (enabled === undefined || typeof enabled === 'boolean') {
    return {off: enabled === false, problem: null};
  }
  return {
    off: false,
    problem: `${path}: "enabled" is ${JSON.stringify(enabled)}, not true or false`,
  };
}

/** The repo's list, after the off switch in either file (D3, D4). */
export function readToolList(args: {
  env: EnvLike;
  projectRoot: string;
}): ToolListRead {
  const projectPath = join(args.projectRoot, PROJECT_CONFIG_FILENAME);
  const project = readBlock(projectPath);
  if (project.kind === 'none') return {kind: 'none'};

  const userPath = join(xdgConfigHome(args.env), 'justin-sdk', 'config.json');
  const user = readSwitch(readBlock(userPath), userPath);
  if (user.off) return {kind: 'off'};
  if (project.kind === 'unreadable') return project;
  const own = readSwitch(project, projectPath);
  if (own.off) return {kind: 'off'};

  const listed = project.block.tools;
  if (listed === undefined) return {kind: 'none'};
  if (!Array.isArray(listed)) {
    return {
      kind: 'unreadable',
      reason: `${projectPath}: "tools" is not a list`,
    };
  }
  const tools: ListedTool[] = [];
  for (const [index, value] of listed.entries()) {
    const tool = parseTool(value);
    if (tool == null) {
      return {
        kind: 'unreadable',
        reason: `${projectPath}: tool ${index + 1} of the list needs a "name" and a "command" list of words`,
      };
    }
    tools.push(tool);
  }
  return tools.length === 0
    ? {kind: 'none'}
    : {
        kind: 'listed',
        switchProblem: user.problem ?? own.problem,
        tools,
      };
}

// ─── running the tools ───────────────────────────────────────────────────────

/** The first stderr line that says something; `bun run` echoes `$ <script>`. */
function stderrReason(stderr: string): string | null {
  return (
    stderr
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line !== '' && !line.startsWith('$ ')) ?? null
  );
}

function oneLine(reason: string): string {
  const line = reason.replaceAll(/\s+/g, ' ').trim();
  return line.length <= REASON_MAX_CHARS
    ? line
    : `${line.slice(0, REASON_MAX_CHARS - 1)}…`;
}

/** Run one tool with `--help=summary`. Never throws, never outlives its limit. */
export async function runSummary(
  tool: ListedTool,
  options: {cwd: string; env: EnvLike; timeoutMs: number},
): Promise<SummaryRun> {
  const failed = (reason: string): SummaryRun => ({
    kind: 'failed',
    name: tool.name,
    reason: oneLine(reason),
  });
  const [file, ...args] = [...tool.command, SUMMARY_HELP_FLAG];
  if (file == null) return failed('its command is empty');

  return await new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    // Its own process group: `bun run <script>` starts the tool as a child,
    // and a kill of the parent alone leaves that child running and holding
    // the pipe, so 'close' would never come.
    const child = spawn(file, args, {
      cwd: options.cwd,
      detached: true,
      env: silencedChildEnv(options.env),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const timer = setTimeout(() => {
      try {
        if (child.pid != null) process.kill(-child.pid, 'SIGKILL');
      } catch {
        // The group ended by itself between the limit and the kill.
      }
      child.stdout.destroy();
      child.stderr.destroy();
      resolve(failed(`no answer in ${options.timeoutMs / 1000} seconds`));
    }, options.timeoutMs);
    // Decoded by the stream, so a character split over two chunks survives.
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve(failed(`it did not start: ${error.message}`));
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const text = stdout.trim();
      if (code !== 0) {
        const how = code == null ? `ended by ${signal ?? '?'}` : `exit ${code}`;
        const why = stderrReason(stderr);
        resolve(failed(why == null ? how : `${how}: ${why}`));
      } else if (text === '') {
        resolve(failed('it printed nothing'));
      } else if (text.length > SUMMARY_MAX_CHARS) {
        resolve(
          failed(
            `it printed ${text.length} characters, over the limit of ${SUMMARY_MAX_CHARS}`,
          ),
        );
      } else {
        resolve({kind: 'printed', name: tool.name, text});
      }
    });
  });
}

// ─── the block ───────────────────────────────────────────────────────────────

/** The text for Claude and the header parts for Justin. Pure. */
export function composeToolSummaries(
  runs: readonly SummaryRun[],
  switchProblem: string | null = null,
): ToolSummariesBlock {
  const failures = runs.filter((run) => run.kind === 'failed');
  return {
    forClaude: [
      TOOL_SUMMARIES_HEADING,
      ...runs.map((run) =>
        run.kind === 'printed'
          ? run.text
          : `${run.name} is one of them, but its summary failed: ${run.reason}.`,
      ),
    ].join('\n\n'),
    problems: [
      ...failures.map(
        (run) => `⚠️ tool summary FAILED: ${run.name} (${run.reason})`,
      ),
      ...(switchProblem == null
        ? []
        : [
            `⚠️ tool summaries: the off switch could not be read, so they are on (${oneLine(switchProblem)})`,
          ]),
    ],
  };
}

/**
 * The block for this repo, or null when it lists no tools or they are switched
 * off. Never throws.
 */
export async function collectToolSummaries(args: {
  env: EnvLike;
  projectRoot: string;
  timeoutMs?: number;
}): Promise<ToolSummariesBlock | null> {
  const unreadable = (reason: string): ToolSummariesBlock => ({
    forClaude: `This repo's list of tool summaries could not be read: ${oneLine(reason)}.`,
    problems: [`⚠️ tool summaries: could not be read (${oneLine(reason)})`],
  });
  try {
    const list = readToolList(args);
    switch (list.kind) {
      case 'listed':
        return composeToolSummaries(
          await Promise.all(
            list.tools.map(
              async (tool) =>
                await runSummary(tool, {
                  cwd: args.projectRoot,
                  env: args.env,
                  timeoutMs: args.timeoutMs ?? SUMMARY_TIMEOUT_MS,
                }),
            ),
          ),
          list.switchProblem,
        );
      case 'none':
      case 'off':
        return null;
      case 'unreadable':
        return unreadable(list.reason);
    }
  } catch (error) {
    return unreadable(errorText(error));
  }
}
