/**
 * home-base-5igc3.97.8: a session's own request never vanishes from thread
 * status or the [thread] line when an export bd itself wrote (Justin's own
 * `bd`, life's daily loop) replaced the SDK's and lacks it, and the line asks
 * bd only when the export is not one the SDK stamped.
 *
 * The stale state is built as it happens (measured in that bead's notes): the
 * export as it was BEFORE the request is renamed back over the one the SDK
 * wrote after it. Before the fix, thread status said "No requests filed." and
 * the line "requests: none yet". A real bd 1.1.0 (home-base's devDependency, or
 * JUSTIN_SDK_BD_BIN); skipped, loudly, when absent. Fake bds that record their
 * calls show when bd runs at all.
 */

import type {Sandbox} from './sandbox';

import {afterEach, describe, expect, spyOn, test} from 'bun:test';
import {spawnSync} from 'child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'fs';
import {tmpdir} from 'os';
import {join} from 'path';

import {stampDirOf} from '../src/beads/bd-export-stamp';
import {brCreate} from '../src/beads/br';
import {
  checkOwnBeadsExported,
  PROMPT_BD_TIMEOUT_ENV_VAR,
  PROMPT_BD_TIMEOUT_MS,
} from '../src/thread/bd-own-export';
import {ensureSessionBead} from '../src/thread/session-bead';
import {sessionContextLine} from '../src/thread/session-line';
import {runThreadStatus} from '../src/thread/session-report';
import {captureWriteStdout} from './capture-stdout';
import {initRepo} from './git-fixtures';
import {createSandbox} from './sandbox';

const SESSION = '5e551011-bbbb-4ccc-8ddd-0123456789ab';
const REQUEST_TITLE = 'Own request the export lost';

const sandboxes: Sandbox[] = [];
afterEach(() => {
  for (const sb of sandboxes.splice(0)) sb.cleanup();
});

const bdBin =
  process.env.JUSTIN_SDK_BD_BIN ??
  join(
    import.meta.dir,
    '..',
    '..',
    '..',
    'node_modules',
    '@beads',
    'bd',
    'bin',
    'bd',
  );
const bdVersion = existsSync(bdBin)
  ? spawnSync(bdBin, ['--version'], {cwd: tmpdir(), encoding: 'utf8'}).stdout
  : '';
const realBd = bdVersion.includes('bd version 1.1.0');
if (!realBd) {
  console.warn(
    `⚠️  SKIPPING the bd stale-export tests: no bd 1.1.0 at ${bdBin}. Run \`bun run bd:binary\` at home-base's root (sandbox off), or set JUSTIN_SDK_BD_BIN.`,
  );
}

type Env = Record<string, string | undefined>;

function world(sb: Sandbox): Env {
  const xdg = join(sb.path, 'xdg');
  mkdirSync(join(xdg, 'justin-sdk'), {recursive: true});
  writeFileSync(
    join(xdg, 'justin-sdk', 'config.json'),
    JSON.stringify({
      componentConfig: {thread: {enabled: true, sessionBeads: true}},
    }),
  );
  return {
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CLAUDE_CODE_SESSION_ID: SESSION,
    CMUX_SURFACE_ID: undefined,
    CMUX_WORKSPACE_ID: undefined,
    JUSTIN_SDK_BD_BIN: bdBin,
    JUSTIN_SDK_CHAIN_NAME_RESERVATION: '',
    JUSTIN_SDK_CONTINUES: '',
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_SDK_SPAWNED_BY_SESSION: '',
    JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state'),
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'no-transcripts'),
    XDG_CONFIG_HOME: xdg,
  };
}

interface Repo {
  env: Env;
  exportPath: string;
  requestId: string;
  root: string;
  sb: Sandbox;
}

/**
 * A bd repo whose session bead and request were filed by the SDK: the export
 * is the SDK's own, stamped. `before` is the export as it was before the
 * request.
 */
function bdRepoWithRequest(): Repo & {before: string} {
  const sb = createSandbox();
  sandboxes.push(sb);
  const env = world(sb);
  const root = initRepo(sb, 'life', {
    'justin-sdk.config.json': JSON.stringify({
      componentConfig: {thread: {sessionBeads: true, tracker: 'bd'}},
    }),
  });
  const bd = (args: string[]): string => {
    const proc = spawnSync(bdBin, args, {cwd: root, encoding: 'utf8'});
    if (proc.status !== 0) {
      throw new Error(`bd ${args.join(' ')}: ${proc.stderr}`);
    }
    return proc.stdout.trim();
  };
  bd(['init', '--prefix', 'jl', '--non-interactive', '--quiet']);
  bd(['config', 'set', 'types.custom', 'docs,question,thread,ask,session']);
  const bead = ensureSessionBead({
    cwd: root,
    env,
    firstPrompt: {at: '2026-12-18T09:00:00.000Z', text: 'Own work'},
    now: new Date('2026-12-18T09:00:01.000Z'),
    sessionId: SESSION,
  });
  if (bead.kind !== 'created') {
    throw new Error(`no session bead: ${JSON.stringify(bead)}`);
  }
  const exportPath = join(root, '.beads', 'issues.jsonl');
  const before = readFileSync(exportPath, 'utf8');
  const created = brCreate(
    {db: join(root, '.beads', 'embeddeddolt'), env},
    {labels: ['request', `sid:${SESSION}`], title: REQUEST_TITLE, type: 'task'},
  );
  if (created.kind !== 'ok') throw new Error(created.reason);
  expect(readFileSync(exportPath, 'utf8')).toContain(`"id":"${created.id}"`);
  expect(bd(['show', created.id, '--json'])).toContain(REQUEST_TITLE);
  return {before, env, exportPath, requestId: created.id, root, sb};
}

/** Put `text` over the export as bd's own export does: a temporary file, renamed. */
function replaceExport(repo: Repo, text: string): void {
  const temporary = join(repo.root, '.beads', '.issues.jsonl.bd-own');
  writeFileSync(temporary, text);
  renameSync(temporary, repo.exportPath);
}

/**
 * A bd repo whose store holds the session's request and whose export does
 * not: the export from before the request, renamed back over the SDK's.
 */
function staleExport(): Repo {
  const repo = bdRepoWithRequest();
  replaceExport(repo, repo.before);
  expect(readFileSync(repo.exportPath, 'utf8')).not.toContain(repo.requestId);
  return repo;
}

async function threadStatusText(repo: Repo, env: Env): Promise<string> {
  const chunks: string[] = [];
  const out = captureWriteStdout((text) => chunks.push(text));
  const log = spyOn(console, 'log').mockImplementation((...args) => {
    chunks.push(args.join(' '));
  });
  const error = spyOn(console, 'error').mockImplementation((...args) => {
    chunks.push(args.join(' '));
  });
  try {
    await runThreadStatus({
      cwd: repo.root,
      env,
      sessionId: null,
      style: {color: false, width: 400},
      timeZone: 'UTC',
    } as Parameters<typeof runThreadStatus>[0]);
  } finally {
    out.mockRestore();
    log.mockRestore();
    error.mockRestore();
  }
  return chunks.join('\n');
}

function script(sb: Sandbox, name: string, body: string): string {
  const path = join(sb.path, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

/** A bd that fails every call, as a sandbox-refused or broken one does. */
function failingBd(sb: Sandbox): string {
  return script(
    sb,
    'failing-bd',
    'echo "Error: failed to open database: fake bd refuses" >&2\nexit 1',
  );
}

/** A bd that logs each call's arguments to `log`, then fails (`real`: runs bd). */
function recordingBd(
  sb: Sandbox,
  real: boolean,
): {bin: string; calls: () => string[]} {
  const log = join(sb.path, real ? 'calls-real.log' : 'calls-failing.log');
  const bin = script(
    sb,
    real ? 'recording-real-bd' : 'recording-failing-bd',
    `echo "$*" >> ${JSON.stringify(log)}\n${real ? `exec ${JSON.stringify(bdBin)} "$@"` : 'exit 1'}`,
  );
  return {
    bin,
    calls: () =>
      existsSync(log)
        ? readFileSync(log, 'utf8')
            .split('\n')
            .filter((entry) => entry !== '')
        : [],
  };
}

function line(repo: Repo, env: Env): string | null {
  return sessionContextLine({cwd: repo.root, env, sessionId: SESSION});
}

/**
 * The prompt limit moved to 60 s, for a test whose bd must answer: a cold bd
 * behind a shell wrapper can pass 2.5 s on a loaded Mac (seen 2026-12-18). The
 * limit itself is the silent-bd test's, which keeps the default.
 */
const PATIENT = {[PROMPT_BD_TIMEOUT_ENV_VAR]: '60000'};

describe.skipIf(!realBd)(
  'a bd export that lacks the session’s own request',
  () => {
    test('thread status counts the request, rewrites the export and stamps it, never "No requests filed."', async () => {
      const stale = staleExport();
      const printed = await threadStatusText(stale, stale.env);
      expect(printed).not.toContain('No requests filed');
      expect(printed).toContain(REQUEST_TITLE);
      expect(readFileSync(stale.exportPath, 'utf8')).toContain(
        `"id":"${stale.requestId}"`,
      );
      // Re-stamped: the next reader trusts it with no bd at all.
      const recorder = recordingBd(stale.sb, false);
      const env = {...stale.env, JUSTIN_SDK_BD_BIN: recorder.bin};
      expect(
        checkOwnBeadsExported({
          beadsDir: join(stale.root, '.beads'),
          env,
          mode: 'prompt',
          sessionId: SESSION,
        }),
      ).toEqual({how: 'stamp', kind: 'current'});
      expect(line(stale, env)).toContain('requests: 1 open, 0 done');
      expect(recorder.calls()).toEqual([]);
    }, 120_000);

    test('the [thread] line says unknown, asks bd once and leaves the repair to thread status', () => {
      const stale = staleExport();
      const recorder = recordingBd(stale.sb, true);
      const said = line(stale, {
        ...stale.env,
        ...PATIENT,
        JUSTIN_SDK_BD_BIN: recorder.bin,
      });
      expect(said).toContain('requests: unknown (');
      expect(said).toContain(`the bd store holds ${stale.requestId}`);
      expect(said).toContain('answers: unknown (beads export behind');
      expect(said).not.toContain('none yet');
      expect(recorder.calls()).toHaveLength(1);
      expect(recorder.calls()[0]).toStartWith('list --json');
      // No export from the prompt path.
      expect(readFileSync(stale.exportPath, 'utf8')).not.toContain(
        stale.requestId,
      );
    }, 120_000);

    test('when bd cannot be asked, thread status and the line say so, never zero', async () => {
      const stale = staleExport();
      const env = {...stale.env, JUSTIN_SDK_BD_BIN: failingBd(stale.sb)};
      const printed = await threadStatusText(stale, env);
      expect(printed).not.toContain('No requests filed');
      expect(printed).toContain('could not be checked against the bd store');
      const said = line(stale, env);
      expect(said).toContain('requests: unknown (');
      expect(said).not.toContain('none yet');
    }, 120_000);

    test('an export the SDK wrote is trusted by its stamp: the line runs no bd', () => {
      const repo = bdRepoWithRequest();
      const recorder = recordingBd(repo.sb, false);
      const env = {...repo.env, JUSTIN_SDK_BD_BIN: recorder.bin};
      expect(line(repo, env)).toContain('requests: 1 open, 0 done');
      expect(recorder.calls()).toEqual([]);
    }, 120_000);

    test('an export bd itself replaced: one bd call, then stamped for the session', () => {
      const repo = bdRepoWithRequest();
      const identity = statSync(repo.exportPath).ino;
      replaceExport(repo, readFileSync(repo.exportPath, 'utf8'));
      expect(statSync(repo.exportPath).ino).not.toBe(identity);
      const recorder = recordingBd(repo.sb, true);
      const env = {...repo.env, ...PATIENT, JUSTIN_SDK_BD_BIN: recorder.bin};
      expect(line(repo, env)).toContain('requests: 1 open, 0 done');
      expect(recorder.calls()).toHaveLength(1);
      expect(line(repo, env)).toContain('requests: 1 open, 0 done');
      expect(recorder.calls()).toHaveLength(1);
    }, 120_000);

    test('a bd that does not answer within the prompt limit: requests unknown, never zero', () => {
      const repo = bdRepoWithRequest();
      replaceExport(repo, readFileSync(repo.exportPath, 'utf8'));
      const env = {
        ...repo.env,
        JUSTIN_SDK_BD_BIN: script(repo.sb, 'silent-bd', 'exec sleep 30'),
      };
      const started = performance.now();
      const said = line(repo, env);
      const ms = performance.now() - started;
      expect(said).toContain('requests: unknown (');
      expect(said).toContain('2.5 s');
      expect(said).not.toContain('none yet');
      expect(ms).toBeGreaterThanOrEqual(PROMPT_BD_TIMEOUT_MS - 100);
      expect(ms).toBeLessThan(PROMPT_BD_TIMEOUT_MS + 5_000);
    }, 120_000);

    test('an SDK write whose export failed leaves no stamp that vouches for the old export', () => {
      const repo = bdRepoWithRequest();
      const before = statSync(repo.exportPath);
      const noExport = script(
        repo.sb,
        'no-export-bd',
        `if [ "$1" = export ]; then echo "fake export failure" >&2; exit 1; fi\nexec ${JSON.stringify(bdBin)} "$@"`,
      );
      const second = brCreate(
        {
          db: join(repo.root, '.beads', 'embeddeddolt'),
          env: {...repo.env, JUSTIN_SDK_BD_BIN: noExport},
        },
        {
          labels: ['request', `sid:${SESSION}`],
          title: 'Second request',
          type: 'task',
        },
      );
      expect(second.kind).toBe('failed');
      const createdId = second.kind === 'failed' ? second.createdId : null;
      expect(createdId).toBeString();
      const after = statSync(repo.exportPath);
      expect(after.ino).toBe(before.ino);
      expect(after.mtimeMs).toBe(before.mtimeMs);
      expect(
        checkOwnBeadsExported({
          beadsDir: join(repo.root, '.beads'),
          env: {...repo.env, ...PATIENT},
          mode: 'prompt',
          sessionId: SESSION,
        }),
      ).toMatchObject({ids: [createdId], kind: 'behind'});
    }, 120_000);
  },
);

describe('a br store', () => {
  test('is never checked: no process runs', () => {
    const sb = createSandbox();
    sandboxes.push(sb);
    const beadsDir = join(sb.path, 'repo', '.beads');
    mkdirSync(beadsDir, {recursive: true});
    writeFileSync(join(beadsDir, 'beads.db'), '');
    const recorder = recordingBd(sb, false);
    for (const mode of ['prompt', 'status'] as const) {
      const checked = checkOwnBeadsExported({
        beadsDir,
        env: {JUSTIN_SDK_BD_BIN: recorder.bin},
        mode,
        sessionId: SESSION,
      });
      expect(checked).toEqual({kind: 'notBd'});
    }
    expect(recorder.calls()).toEqual([]);
  });
});

describe('the stamps', () => {
  test('are off under a test runner unless the state dir is moved', () => {
    const sb = createSandbox();
    sandboxes.push(sb);
    const handle = join(sb.path, 'embeddeddolt');
    mkdirSync(handle);
    expect(stampDirOf(handle, {})).toBeNull();
    expect(
      stampDirOf(handle, {JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state')}),
    ).toStartWith(join(sb.path, 'state', 'bd-export-stamps'));
  });
});
