/**
 * One worktree at a time per repo: the lock finish-one.ts holds from its first
 * reading until its record is complete (home-base-qxz04.31.2).
 *
 * It is a SQLite write lock on an empty database, not a file with a pid in it.
 * The operating system drops it the moment the process ends, however it ends,
 * so a killed run leaves nothing to judge stale, and two processes can never
 * both decide that a dead one's lock is theirs. A Mac that sleeps keeps it,
 * because the process is still there.
 *
 * Per repo, so runs in two repos do not wait for each other. Never waits:
 * a second finish in the same repo refuses at once.
 */

import {Database} from 'bun:sqlite';
import {createHash} from 'crypto';
import {mkdirSync} from 'fs';
import {basename, join} from 'path';

export type RunLock =
  | {kind: 'busy'}
  | {kind: 'failed'; reason: string}
  | {kind: 'held'; release: () => void};

export function takeRunLock(stateDir: string, repoRoot: string): RunLock {
  const dir = join(stateDir, 'locks');
  const id = createHash('sha256').update(repoRoot).digest('hex').slice(0, 12);
  let database: Database | null = null;
  try {
    mkdirSync(dir, {recursive: true});
    database = new Database(join(dir, `${basename(repoRoot)}-${id}.sqlite`));
    database.run('PRAGMA busy_timeout = 0');
    // Not EXCLUSIVE: that first shares the file and then wants it alone, so two
    // that start together can each refuse the other, and neither works.
    database.run('BEGIN IMMEDIATE');
  } catch (error) {
    database?.close();
    const code = (error as {code?: unknown}).code;
    return typeof code === 'string' && code.startsWith('SQLITE_BUSY')
      ? {kind: 'busy'}
      : {kind: 'failed', reason: String(error)};
  }
  const held = database;
  return {
    kind: 'held',
    release: () => {
      held.close();
    },
  };
}
