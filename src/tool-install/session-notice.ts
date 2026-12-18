/**
 * The first-prompt installs section (home-base-5igc3.100 D9, dispatch
 * home-base-5igc3.100.4): when this repo's `.mcp.json` runs a tool install
 * (`<data>/<name>/current`, D1) and that install is behind its remote or could
 * not be checked, the session's repo-state block says so, one line per
 * install. No tool code is involved: a stdio MCP server's stdout is protocol
 * and its stderr is unseen, so a warning printed by the tool at launch would
 * reach nobody (the parent's rejected list).
 *
 * WHICH INSTALLS. Only `<projectRoot>/.mcp.json`, never `~/.claude.json` (it
 * can be megabytes and this runs on every first prompt). An install is named
 * when any string value anywhere in that JSON contains `<data>/<name>/current`
 * followed by the end of the string or `/`. ynab's is
 * `"args": ["run", "--cwd", "<data>/ynab-mcp-deluxe/current", "start:justin-solo"]`.
 *
 * WHEN IT SPEAKS (D9 as narrowed by the fix round home-base-5igc3.100.7, F3).
 * This line reaches every session in the repo, and "an alert must be rare
 * enough to act on" (home-base CLAUDE.md), so it speaks for a named install
 * only when one of these holds (`installLine`):
 *   (a) behind, at any age: how far, since when, `justin-sdk tool upgrade`;
 *   (b) behind as of the last good check: the record measured this very HEAD
 *       and carries a `behindSince`, but it is stale, failed or dated ahead, so
 *       the line says "as of" that check, whatever its age or result;
 *   (c) a structural problem: a broken install, an install folder that could
 *       not be examined, a HEAD this reader cannot resolve, an unreadable
 *       record, a record for another name, a named path that is missing or not
 *       an install, a `.mcp.json` or installs folder that cannot be read;
 *   (d) no successful check for UNCHECKED_SPEAKS_AFTER_MS (24 hours) or more:
 *       a checked record whose `checkedAt` is that old, or no record while the
 *       install's `.installed.json` `installedAt` is that old.
 *
 * WHEN IT IS QUIET, DELIBERATELY. A current install, and these unknown states:
 * a stale record under 24 hours that said up to date (the Mac slept through
 * the :57 tick), a failed fetch whose record carries no `behindSince`, a HEAD
 * that moved since the last check (an upgrade rewrites the record, and a pull
 * by hand is measured within the hour), a record dated in the future that
 * says nothing behind, and a new install not checked yet. Until this fix
 * every one of them spoke, so after a night's sleep every session in
 * ~/Dev/life read "the last check is 9 hours old".
 *
 * This silence is a claim about where the evidence is, not that all is well
 * (critical rule 7). The unchecked states are reported elsewhere, at once:
 * the hourly `tool-fetch` chore exits 1 when a fetch fails, which turns the
 * chores board red; home-base vitals' `installs` check reports every unknown
 * status as `installs:<name>:unchecked`, which the mayor's Vitals line shows;
 * and `justin-sdk tool list` shows "could not check" with the reason.
 *
 * Nothing at all is said when there is no `.mcp.json`, when it is not JSON
 * (doctor and Claude Code already complain), or when it names nothing under
 * `<data>`.
 *
 * HOT PATH. `repo-state --hook` runs this on the first prompt of every session
 * in every enrolled repo. It imports node builtins and the light reader only
 * (no zod, no yargs, no subprocess, no network); a repo whose `.mcp.json`
 * names nothing under `<data>` costs one file read and a string search, and
 * the installs folder is listed only when something is named.
 * tests/health-notices-cli.test.ts ("the CLI hot path") holds its import
 * graph to fs, os and path.
 */

import {lstatSync, readFileSync} from 'fs';
import {join} from 'path';

import {PROJECT_CONFIG_FILENAME, xdgConfigHome} from '../health-notices';
import {
  CURRENT_DIR_NAME,
  type InstallsWithStatus,
  type ListedInstall,
  listInstallsWithStatus,
  type ToolInstallPaths,
  toolInstallPaths,
} from './tool-installs';

type EnvLike = Readonly<Record<string, string | undefined>>;

/**
 * `componentConfig["tool-installs"].sessionNotice` when absent: on. Justin
 * asked for the warning, and it shows only for installs the repo runs.
 */
export const TOOL_INSTALLS_SESSION_NOTICE_DEFAULT = true;

/**
 * Case (d): no successful check for this long, and the line speaks. The same
 * 24 hours as vitals' BEHIND_WARN_AFTER_MS (home-base src/vitals), which the
 * SDK cannot import.
 */
export const UNCHECKED_SPEAKS_AFTER_MS = 24 * 60 * 60 * 1000;

/** The command a behind install needs (D4); vitals says the same. */
export function toolUpgradeCommand(name: string): string {
  return `justin-sdk tool upgrade ${name}`;
}

const MCP_FILENAME = '.mcp.json';

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string | null {
  const code = (error as {code?: unknown} | null)?.code;
  return typeof code === 'string' ? code : null;
}

// ─── the off switch ──────────────────────────────────────────────────────────

/** One file's `componentConfig["tool-installs"].sessionNotice`, or null. */
function knobIn(path: string): boolean | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    // Absent or unreadable: neither silences the notice. The cautious
    // direction for a warning is to give it.
    return null;
  }
  const value = (
    (
      (parsed as {componentConfig?: unknown} | null)?.componentConfig as
        | Record<string, unknown>
        | undefined
    )?.['tool-installs'] as {sessionNotice?: unknown} | undefined
  )?.sessionNotice;
  return typeof value === 'boolean' ? value : null;
}

/**
 * Is the installs section on here? `false` in the USER file
 * (`$XDG_CONFIG_HOME/justin-sdk/config.json`) turns it off in every repo;
 * `false` in the repo's justin-sdk.config.json turns it off in that repo.
 * Anything else, a file that cannot be read included, leaves it on.
 *
 * Read by hand, like quiet's `quietSessionNoticeEnabled` and first-prompt's
 * `jobHealthSessionNoticeOn`, NOT through sdk-config's typed reader: that
 * brings zod onto the hot path of every prompt hook. The key's schema entry
 * in sdk-config.ts is for `config schema` and doctor.
 */
export function toolInstallsSessionNoticeOn(args: {
  env: EnvLike;
  projectRoot: string;
}): boolean {
  const userFile = join(
    xdgConfigHome({...args.env}),
    'justin-sdk',
    'config.json',
  );
  if (knobIn(userFile) === false) return false;
  if (knobIn(join(args.projectRoot, PROJECT_CONFIG_FILENAME)) === false) {
    return false;
  }
  return TOOL_INSTALLS_SESSION_NOTICE_DEFAULT;
}

// ─── which installs the .mcp.json names ──────────────────────────────────────

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

/** Every string value anywhere in a parsed JSON value (keys are not values). */
function stringValues(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) stringValues(item, out);
  } else if (value != null && typeof value === 'object') {
    for (const item of Object.values(value as Record<string, unknown>)) {
      stringValues(item, out);
    }
  }
}

/**
 * The install names a parsed `.mcp.json` runs: each `<name>` of a string value
 * that contains `<dataDir>/<name>/current` followed by the end of the string or
 * `/`. Sorted, without repeats. `.` and `..` are never names. Pure.
 */
export function installsNamedIn(mcpJson: unknown, dataDir: string): string[] {
  const base = dataDir.replace(/\/+$/u, '');
  if (base === '') return [];
  const pattern = new RegExp(
    `${escapeRegExp(base)}/([^/]+)/${escapeRegExp(CURRENT_DIR_NAME)}(?=/|$)`,
    'gu',
  );
  const strings: string[] = [];
  stringValues(mcpJson, strings);
  const names = new Set<string>();
  for (const text of strings) {
    if (!text.includes(base)) continue;
    for (const match of text.matchAll(pattern)) {
      const name = match[1];
      if (name != null && name !== '.' && name !== '..') names.add(name);
    }
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

// ─── the lines ───────────────────────────────────────────────────────────────

/** `YYYY-MM-DD HH:MM` in `timeZone` (default: this machine's). */
export function localStamp(instant: string, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
    minute: '2-digit',
    month: '2-digit',
    timeZone,
    year: 'numeric',
  }).formatToParts(new Date(instant));
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((one) => one.type === type)?.value ?? '??';
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}`;
}

function commits(n: number): string {
  return n === 1 ? '1 commit' : `${n} commits`;
}

const RUNS = "which this repo's .mcp.json runs";

/** An instant as `YYYY-MM-DD HH:MM`, or quoted as it is when it is not one. */
function shownTime(instant: string, timeZone?: string): string {
  return Number.isNaN(Date.parse(instant))
    ? JSON.stringify(instant)
    : localStamp(instant, timeZone);
}

/** True when `instant` is UNCHECKED_SPEAKS_AFTER_MS or more before `now`. */
function oldEnoughToSpeak(instant: string, now: Date): boolean {
  return now.getTime() - Date.parse(instant) >= UNCHECKED_SPEAKS_AFTER_MS;
}

function unknownLine(name: string, why: string): string {
  return `⚠️ Tool install ${name}, ${RUNS}, could not be checked: ${why}.`;
}

/**
 * The line for one named install, or null when it stays quiet. The cases are
 * the module header's: (a) behind; (b) behind as of the last good check; (c) a
 * structural problem; (d) no successful check for 24 hours or more. Anything
 * else is quiet on purpose, and reported by vitals and the chore instead.
 * Pure: the caller passes `now`.
 */
export function installLine(
  install: ListedInstall,
  now: Date,
  timeZone?: string,
): string | null {
  // (c): a folder that is not a whole install, or could not be examined.
  if (install.kind !== 'install') {
    return unknownLine(install.name, install.status.why);
  }
  const {head, marker, name, record, status} = install;
  if (status.kind === 'current') return null;
  if (status.kind === 'behind') {
    // (a)
    return `⚠️ Tool install ${name}, ${RUNS}, is ${commits(status.behind)} behind its remote since ${shownTime(status.since, timeZone)}: run \`${toolUpgradeCommand(name)}\`.`;
  }
  // (c): the record cannot be read, or is another install's. The reader's
  // reason names either: it checks both before anything else.
  if (record.kind === 'unreadable') return unknownLine(name, status.why);
  if (record.kind === 'read' && record.record.name !== name) {
    return unknownLine(name, status.why);
  }
  // (c): a HEAD this reader cannot resolve can never be checked.
  if (head.kind === 'unreadable') {
    return unknownLine(name, `HEAD could not be read: ${head.error}`);
  }
  if (record.kind === 'absent') {
    // (d), or quiet: a new install not checked yet.
    return oldEnoughToSpeak(marker.installedAt, now)
      ? unknownLine(name, status.why)
      : null;
  }
  const last = record.record;
  if (last.headSha === head.sha && last.behindSince != null) {
    // (b): behind as of the last good check of this very HEAD.
    const since = shownTime(last.behindSince, timeZone);
    const at = shownTime(last.checkedAt, timeZone);
    const upgrade = `run \`${toolUpgradeCommand(name)}\``;
    return last.result === 'checked'
      ? `⚠️ Tool install ${name}, ${RUNS}, was ${commits(last.behind)} behind its remote since ${since}, as of its last check at ${at}: ${upgrade}.`
      : `⚠️ Tool install ${name}, ${RUNS}, was behind its remote since ${since}, as of its last good check; the check at ${at} failed (${last.error}): ${upgrade}.`;
  }
  if (last.result === 'checked' && oldEnoughToSpeak(last.checkedAt, now)) {
    // (d): the last successful check is 24 hours old or more.
    return unknownLine(name, status.why);
  }
  // Quiet: stale under 24 hours and up to date, a failed fetch with no
  // behindSince, a HEAD that moved, a record dated ahead with nothing behind.
  return null;
}

/**
 * The line for a named `<data>/<name>/current` that is not an install. When
 * the path does not exist, the server cannot start from it, and the line says
 * so; when something is there that is not an install (no `.git`, no
 * `.installed.json`, a symlink), whether it starts is not known here, so the
 * line says only that it cannot be checked.
 */
function notAnInstallLine(dataDir: string, name: string): string {
  const path = join(dataDir, name, CURRENT_DIR_NAME);
  let exists: boolean | string;
  try {
    lstatSync(path);
    exists = true;
  } catch (error) {
    const code = errorCode(error);
    exists = code === 'ENOENT' || code === 'ENOTDIR' ? false : errorText(error);
  }
  if (exists === false) {
    return `⚠️ This repo's .mcp.json runs ${path}, which does not exist: there is no tool install there, so that MCP server will not start.`;
  }
  if (exists === true) {
    return `⚠️ This repo's .mcp.json runs ${path}, which is not a tool install (no .git or no .installed.json, or a symlink), so whether it is behind its remote cannot be checked.`;
  }
  return `⚠️ This repo's .mcp.json runs ${path}, which is not a tool install, and it could not be examined (${exists}), so whether that MCP server starts is unknown.`;
}

// ─── the section ─────────────────────────────────────────────────────────────

export interface ToolInstallsSectionOptions {
  /** Resolves the data, state and config folders. Default: process.env. */
  env?: EnvLike;
  /** The lister (tests). Default: `listInstallsWithStatus`. */
  list?: (input: {now: Date; paths: ToolInstallPaths}) => InstallsWithStatus;
  now?: Date;
  /** For the "since" time. Default: this machine's. */
  timeZone?: string;
}

function composeLines(
  projectRoot: string,
  options: ToolInstallsSectionOptions,
): string[] {
  const env = options.env ?? process.env;
  if (!toolInstallsSessionNoticeOn({env, projectRoot})) return [];

  const mcpPath = join(projectRoot, MCP_FILENAME);
  let text: string;
  try {
    text = readFileSync(mcpPath, 'utf8');
  } catch (error) {
    // No .mcp.json: nothing runs, nothing to say.
    if (errorCode(error) === 'ENOENT') return [];
    return [
      `⚠️ Tool installs: could not read ${mcpPath} (${errorText(error)}), so whether this repo runs a tool install that is behind its remote is unknown.`,
    ];
  }
  let mcpJson: unknown;
  try {
    mcpJson = JSON.parse(text);
  } catch {
    // Not JSON: doctor and Claude Code already say so.
    return [];
  }

  const paths = toolInstallPaths({...env});
  const names = installsNamedIn(mcpJson, paths.dataDir);
  if (names.length === 0) return [];

  const now = options.now ?? new Date();
  const listed = (options.list ?? listInstallsWithStatus)({now, paths});
  if (listed.kind === 'unreadable') {
    return [
      `⚠️ Tool installs: this repo's .mcp.json runs ${names.join(', ')}, but ${listed.dataDir} could not be read (${listed.error}), so whether ${names.length === 1 ? 'it is behind its remote' : 'they are behind their remotes'} is unknown.`,
    ];
  }
  const lines: string[] = [];
  for (const name of names) {
    const install = listed.installs.find((one) => one.name === name);
    const line =
      install == null
        ? notAnInstallLine(paths.dataDir, name)
        : installLine(install, now, options.timeZone);
    if (line != null) lines.push(line);
  }
  return lines;
}

/**
 * The installs section of the first-prompt repo-state block: one line per
 * install this repo's `.mcp.json` runs that is behind or could not be checked,
 * or '' when there is nothing to say. Never throws: an error while composing
 * is one line naming it (critical rule 7), like `composeJobHealthSection`.
 */
export function composeToolInstallsSection(
  projectRoot: string,
  options: ToolInstallsSectionOptions = {},
): string {
  try {
    return composeLines(projectRoot, options).join('\n\n');
  } catch (error) {
    return `⚠️ Tool installs: composing this notice failed (${errorText(error)}), so whether this repo's .mcp.json runs a tool install that is behind its remote is unknown.`;
  }
}
