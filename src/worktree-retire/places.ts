/** Where worktree-retire keeps what it writes: XDG folders, never a repo. */

import {homedir} from 'os';
import {join} from 'path';

type Env = Record<string, string | undefined>;

export function homeFor(env: Env): string {
  const fromEnv = env.HOME;
  return fromEnv != null && fromEnv !== '' ? fromEnv : homedir();
}

function xdg(env: Env, name: string, fallback: string): string {
  const value = env[name];
  return value != null && value !== '' ? value : join(homeFor(env), fallback);
}

/** `$XDG_STATE_HOME/worktree-retire` (default `~/.local/state/…`). */
export function stateDir(env: Env): string {
  return join(xdg(env, 'XDG_STATE_HOME', '.local/state'), 'worktree-retire');
}

/** `$XDG_DATA_HOME/beads-backups` (default `~/.local/share/…`), beside beads-backup's. */
export function beadsBackupsDir(env: Env): string {
  return join(xdg(env, 'XDG_DATA_HOME', '.local/share'), 'beads-backups');
}
