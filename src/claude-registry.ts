/**
 * Claude Code's registry of its live processes (F1 in the design of
 * home-base-5igc3.103), read by `triage live` (home-base-5igc3.103.2), by
 * session pause (home-base-5igc3.103.3, D-P2) and by the inbox
 * (home-base-5igc3.123.1 A5): one reader. It lived in home-base's src/quiet
 * until the inbox needed it; the SDK never imports home-base's src/.
 *
 * `<claude config dir>/sessions/<pid>.json` holds `pid`, `sessionId`,
 * `procStart` (equal to `ps -o lstart=` under TZ=UTC and LC_ALL=C, runs of
 * spaces collapsed), `startedAt` (ms), `status`, `statusUpdatedAt` and
 * `kind`; `waitingFor` (`"input needed"`, measured 2026-12-21 on a session
 * stopped at an AskUserQuestion pop-up, whose `status` was `"waiting"`).
 * Beside each json sits `<pid>.<hash>.key`: a secret. Names are
 * filtered on `.json` before anything is read, and nothing else is ever
 * opened, copied or printed.
 */
import {readdirSync, readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

/** Runs of whitespace as one space, trimmed: how `procStart` and `ps -o lstart=` are compared. */
export function collapse(text: string): string {
  return text.trim().split(/\s+/u).join(' ');
}

export type Env = Record<string, string | undefined>;

/** Claude Code's registry of its live processes: `<config dir>/sessions`. */
export function registryDir(env: Env): string {
  const config = env.CLAUDE_CONFIG_DIR;
  return join(
    config != null && config !== ''
      ? config
      : join(env.HOME ?? homedir(), '.claude'),
    'sessions',
  );
}

export type RegistryEntry = {
  /** The folder the session works in (home-base-qxz04.31 C12); null when the entry has none. */
  cwd: string | null;
  /** The json file's name (its pid), for the reasons; never a `.key` name. */
  file: string;
  kind: string | null;
  pid: number;
  procStart: string;
  sessionId: string;
  startedAtMs: number;
  status: string | null;
  statusUpdatedAtMs: number | null;
  /** What the session waits for (`"input needed"`); null when the entry has none. */
  waitingFor: string | null;
};

export type RegistryRead =
  | {
      entries: RegistryEntry[];
      /** How many `.json` files were looked at (gone ones included). */
      files: number;
      kind: 'read';
      /** One line per `.json` file that could not be read or parsed. */
      problems: string[];
    }
  | {kind: 'unreadable'; reason: string};

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error != null && 'code' in error
    ? String((error as {code: unknown}).code)
    : undefined;
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** One entry's fields, or why the file is not an entry. */
export function parseRegistryEntry(
  file: string,
  text: string,
): RegistryEntry | {why: string} {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return {why: `${file} is not JSON`};
  }
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    return {why: `${file} is not an object`};
  }
  const v = value as Record<string, unknown>;
  const {
    cwd,
    kind,
    pid,
    procStart,
    sessionId,
    startedAt,
    status,
    statusUpdatedAt,
    waitingFor,
  } = v;
  if (
    typeof pid !== 'number' ||
    !Number.isSafeInteger(pid) ||
    pid <= 0 ||
    typeof sessionId !== 'string' ||
    sessionId === '' ||
    typeof procStart !== 'string' ||
    procStart.trim() === '' ||
    typeof startedAt !== 'number' ||
    !Number.isFinite(startedAt)
  ) {
    return {
      why: `${file} lacks a readable pid, sessionId, procStart or startedAt`,
    };
  }
  return {
    cwd: typeof cwd === 'string' && cwd !== '' ? cwd : null,
    file,
    kind: typeof kind === 'string' ? kind : null,
    pid,
    procStart: collapse(procStart),
    sessionId,
    startedAtMs: startedAt,
    status: typeof status === 'string' ? status : null,
    statusUpdatedAtMs:
      typeof statusUpdatedAt === 'number' && Number.isFinite(statusUpdatedAt)
        ? statusUpdatedAt
        : null,
    waitingFor: typeof waitingFor === 'string' ? waitingFor : null,
  };
}

/**
 * Every `.json` entry of the registry. A file gone between the listing and
 * the read was a process that exited. A file that does not parse is read once
 * more (Claude Code may be rewriting it) and then counted as a problem.
 */
export function readRegistry(dir: string): RegistryRead {
  let names: string[];
  try {
    // Only `.json` names are kept; a `.key` file is never opened.
    names = readdirSync(dir).filter((name) => name.endsWith('.json'));
  } catch (error) {
    return {
      kind: 'unreadable',
      reason:
        errorCode(error) === 'ENOENT'
          ? `Claude Code's session registry ${dir} does not exist`
          : `Claude Code's session registry ${dir} could not be listed: ${errorText(error)}`,
    };
  }
  const entries: RegistryEntry[] = [];
  const problems: string[] = [];
  for (const name of names) {
    let parsed: RegistryEntry | {why: string} | null = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let text: string;
      try {
        text = readFileSync(join(dir, name), 'utf8');
      } catch (error) {
        parsed =
          errorCode(error) === 'ENOENT'
            ? null
            : {why: `${name} could not be read: ${errorText(error)}`};
        break;
      }
      parsed = parseRegistryEntry(name, text);
      if (!('why' in parsed)) break;
    }
    if (parsed == null) continue;
    if ('why' in parsed) problems.push(parsed.why);
    else entries.push(parsed);
  }
  return {entries, files: names.length, kind: 'read', problems};
}
