/**
 * `componentConfig["worktree-retire"]`, read from the USER config file and from
 * nowhere else (home-base-qxz04.31, SWITCH): a repo's own config that sets one
 * of these keys has no effect, because a repo must not turn deletion on, nor
 * declare its own files deletable.
 *
 * `remove` lets `finish` remove; `sweep`, together with `remove`, lets `sweep`.
 * Both are false when absent. A config that cannot be read is an error here, and
 * `removalSwitch` reads that as off, and says so.
 */

import type {Measured} from '../worktree-salvage/status';

import {existsSync} from 'fs';
import {dirname, join, resolve} from 'path';

import {
  describeConfigOutcome,
  readUserConfig,
  userConfigPath,
} from '../sdk-config';

export interface RetireSettings {
  /** Folders that may go unsaved, by repo folder name (C9). */
  generated: Record<string, string[]>;
  /** `<repo>/<name>` to why it stays (C17). */
  keep: Record<string, string>;
  remove: boolean;
  sweep: boolean;
}

/**
 * The git repository that `path` lies in AS WRITTEN; null when in none. bun loads
 * the `.env` of the folder it starts in, so a repo's own file can set
 * XDG_CONFIG_HOME and pass off a file of the repo as the user's (B1). Not the
 * real path: Justin's config can be a link into his dotfiles repo.
 */
export function repoHolding(path: string): string | null {
  for (let at = resolve(path); ; at = dirname(at)) {
    if (existsSync(join(at, '.git'))) return at;
    if (dirname(at) === at) return null;
  }
}

export function readRetireSettings(
  env: Record<string, string | undefined>,
): Measured<RetireSettings> {
  const path = userConfigPath(env);
  const repo = repoHolding(path);
  if (repo != null) {
    return {
      error: `the user config ${path} is inside a git repository (${repo}), so it is not the user's`,
      ok: false,
    };
  }
  const outcome = readUserConfig(env);
  if (outcome.status !== 'ok' && outcome.status !== 'absent') {
    return {error: describeConfigOutcome(outcome), ok: false};
  }
  const own =
    outcome.status === 'ok'
      ? outcome.config.componentConfig?.['worktree-retire']
      : undefined;
  return {
    ok: true,
    value: {
      generated: own?.generated ?? {},
      keep: own?.keep ?? {},
      remove: own?.remove === true,
      sweep: own?.sweep === true,
    },
  };
}

/** Whether this command may remove anything, and if not, why. */
export function removalSwitch(
  env: Record<string, string | undefined>,
  command: 'finish' | 'sweep',
): {off: string | null} {
  const settings = readRetireSettings(env);
  if (!settings.ok) {
    return {
      off: `the user config could not be read, which counts as switched off: ${settings.error}`,
    };
  }
  const {remove, sweep} = settings.value;
  const missing = [
    ...(remove ? [] : ['remove']),
    ...(command === 'sweep' && !sweep ? ['sweep'] : []),
  ];
  return {
    off:
      missing.length === 0
        ? null
        : `switched off: ${missing.join(' and ')} ${missing.length === 1 ? 'is' : 'are'} not true in componentConfig["worktree-retire"] of the user config`,
  };
}
