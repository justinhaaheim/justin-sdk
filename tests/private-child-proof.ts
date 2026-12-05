/**
 * home-base-eckbt AC2: what the threads repo would get from a session a
 * launcher started. It runs that session's capture and the hourly backfill
 * against a FAKE bd (tests/fake-bd.ts) in $TMPDIR, with the launcher's own
 * threads state dir, so the private mark the launcher wrote (or did not
 * write) is the one they read. Nothing here touches the real ~/Dev/threads,
 * ~/.local/state/justin-threads or ~/.config.
 *
 * The first prompt is the launcher's text (a kickoff), the words the leak of
 * 2026-11-16 carried. The proof of "no write" is the fake's own command log.
 */

import {mkdirSync, mkdtempSync, writeFileSync} from 'fs';
import {tmpdir} from 'os';
import {join} from 'path';

import {messageLogPath} from '../src/thread/archive';
import {backfillThreads} from '../src/thread/backfill';
import {applyCapture} from '../src/thread/capture';
import {appendMessageLine} from '../src/thread/message-log';
import {projectDirSlug} from '../src/thread/transcript-messages';
import {createFakeBd} from './fake-bd';

/** The bd subcommands that change something, as the fake logs them. */
const WRITE_PREFIXES = ['create', 'update', 'close', 'reopen', 'comments add'];

export interface ChildWrites {
  /** The capture's outcome for the child: `private`, `applied`, … */
  capture: string;
  /** Threads the backfill created. */
  created: number;
  /** Every bd command, reads included, joined: for "no text of it" checks. */
  log: string;
  /** Sessions the backfill skipped as private. */
  skippedPrivate: number;
  /** Every write command the fake bd saw, in order. */
  writes: string[];
}

export async function childWrites(input: {
  /** The child's working directory, as its capture and transcript record. */
  cwd: string;
  /** The child's first prompt: the launcher's text. */
  firstPrompt: string;
  sessionId: string;
  /** The launcher's threads state dir (JUSTIN_THREADS_STATE_DIR). */
  stateDir: string;
}): Promise<ChildWrites> {
  const fake = createFakeBd();
  const root = mkdtempSync(join(tmpdir(), 'private-child-'));
  const xdg = join(root, 'xdg');
  const projects = join(root, 'projects');
  mkdirSync(join(xdg, 'justin-sdk'), {recursive: true});
  // No private repo: only the mark can make the child private.
  writeFileSync(
    join(xdg, 'justin-sdk', 'config.json'),
    JSON.stringify({componentConfig: {thread: {autoCommit: false}}}),
  );
  const env: Record<string, string | undefined> = {
    ...fake.env,
    // The runner's own launch variables would read as the child's (the
    // SDK CLAUDE.md gotcha): blanked, and the child's id set explicitly.
    CLAUDE_CODE_SESSION_ID: input.sessionId,
    HOME: join(root, 'home'),
    JUSTIN_SDK_CHAIN_NAME_RESERVATION: '',
    JUSTIN_SDK_CONTINUES: '',
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_SDK_SPAWNED_BY_SESSION: '',
    JUSTIN_THREADS_REPO_DIR: fake.dir,
    JUSTIN_THREADS_STATE_DIR: input.stateDir,
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: projects,
    XDG_CONFIG_HOME: xdg,
    XDG_STATE_HOME: join(root, 'xdg-state'),
  };
  // Real time: the backfill's window is judged against the transcript file's
  // own modification time, which is now.
  const at = new Date();

  // The capture hook appends the first prompt, then applies.
  const appended = appendMessageLine(messageLogPath(input.sessionId, env), {
    at: at.toISOString(),
    cwd: input.cwd,
    event: 'UserPromptSubmit',
    role: 'user',
    text: input.firstPrompt,
  });
  if (appended.kind === 'failed') throw new Error(appended.error);
  const captured = await applyCapture({
    autoCommit: false,
    cwd: input.cwd,
    env,
    sessionId: input.sessionId,
  });
  if (captured.kind !== 'ran') throw new Error(`deferred: ${captured.kind}`);

  // The hourly backfill reads the child's transcript.
  const dir = join(projects, projectDirSlug(input.cwd));
  mkdirSync(dir, {recursive: true});
  const record = (type: 'assistant' | 'user', text: string) => ({
    cwd: input.cwd,
    gitBranch: 'main',
    message:
      type === 'user'
        ? {content: text, role: 'user'}
        : {content: [{text, type: 'text'}], role: 'assistant'},
    sessionId: input.sessionId,
    timestamp: at.toISOString(),
    type,
  });
  writeFileSync(
    join(dir, `${input.sessionId}.jsonl`),
    `${[record('user', input.firstPrompt), record('assistant', 'on it')]
      .map((line) => JSON.stringify(line))
      .join('\n')}\n`,
  );
  const summary = await backfillThreads({
    days: 30,
    env,
    now: new Date(at.getTime() + 60_000),
  });
  if (summary.failures.length > 0) {
    throw new Error(`backfill failed: ${summary.failures.join('; ')}`);
  }
  const {log} = fake.read();
  return {
    capture: captured.last.kind,
    created: summary.created,
    log: log.join('\n'),
    skippedPrivate: summary.skippedPrivate,
    writes: log.filter((line) =>
      WRITE_PREFIXES.some((prefix) => line.startsWith(prefix)),
    ),
  };
}
