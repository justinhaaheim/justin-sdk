/** Reading the repos and flags of `repo-status status`. */

import type {EnvLike} from '../../thread/paths';

import {existsSync} from 'node:fs';
import {homedir} from 'node:os';
import {isAbsolute, join, resolve} from 'node:path';

export type Parsed<T> = {message: string; ok: false} | {ok: true; value: T};

/** A path, or a bare name under ~/Dev; a bare name that is no git repo is refused. */
export function resolveRepo(input: string): Parsed<string> {
  if (input.startsWith('~')) {
    return {ok: true, value: join(homedir(), input.slice(1))};
  }
  if (isAbsolute(input) || input.startsWith('.')) {
    return {ok: true, value: resolve(input)};
  }
  const path = join(homedir(), 'Dev', input);
  return existsSync(join(path, '.git'))
    ? {ok: true, value: path}
    : {
        message: `"${input}" is not a git repository under ~/Dev (${path})`,
        ok: false,
      };
}

/** Each `--beads-at <repo>=<rev>`, for one of the repos of this run. */
export function parseBeadsAt(
  values: readonly string[],
  repos: readonly {path: string}[],
): Parsed<{path: string; rev: string}[]> {
  const out: {path: string; rev: string}[] = [];
  for (const value of values) {
    const at = value.lastIndexOf('=');
    if (at <= 0 || at === value.length - 1) {
      return {
        message: `--beads-at needs <repo>=<rev>, got "${value}"`,
        ok: false,
      };
    }
    const path = resolveRepo(value.slice(0, at));
    if (!path.ok) return path;
    if (!repos.some((r) => r.path === path.value)) {
      return {
        message: `--beads-at names ${path.value}, which is not one of the repos given`,
        ok: false,
      };
    }
    out.push({path: path.value, rev: value.slice(at + 1)});
  }
  return {ok: true, value: out};
}

/**
 * Did the caller ask for no writes, with GIT_OPTIONAL_LOCKS=0 (M3)? Any value
 * git itself reads as false counts; unset does not. Read it once, before the
 * tool sets the variable for its own git commands (M3b).
 */
export function callerForbidsWrites(env: EnvLike): boolean {
  const value = env.GIT_OPTIONAL_LOCKS;
  if (value == null) return false;
  return (
    ['false', 'no', 'off'].includes(value.toLowerCase()) || Number(value) === 0
  );
}
