/**
 * The justin-loop e2e's fixed fixture folders (home-base-0aepv): emptying (D2),
 * the trust check (D3) and the one-run lock (D4), in
 * scripts/e2e-justin-loop-fixture.ts.
 *
 * Every test works under its own temporary root and a fake `.claude.json`
 * reached through CLAUDE_CONFIG_DIR. None touches
 * ~/.cache/justin-sdk/e2e-justin-loop or ~/.claude.json.
 */

import {afterEach, beforeEach, describe, expect, test} from 'bun:test';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {
  type AgentRowLite,
  type AgentsRead,
} from '../scripts/e2e-justin-loop-agents';
import {
  acquireRunLock,
  FIXTURE_MARKER,
  fixtureRootFor,
  LOCK_FILE,
  MARKER_TEXT,
  prepareScenarioDir,
  withFixtures,
} from '../scripts/e2e-justin-loop-fixture';

const MODULE = join(
  import.meta.dirname,
  '..',
  'scripts',
  'e2e-justin-loop-fixture.ts',
);
const SCRIPT = join(import.meta.dirname, '..', 'scripts', 'e2e-justin-loop.ts');

const TRUST_STEPS = [
  'cd ',
  '    claude',
  '    choose "Yes, I trust this folder"',
  '    type /exit',
];

let base: string;
/** The fixture root under test: never the real one. */
let root: string;
/** Holds the fake .claude.json; passed as CLAUDE_CONFIG_DIR and HOME. */
let configDir: string;
/** Something outside the fixture that a symlink points at. */
let outside: string;
/** What withFixtures logged in this test. */
let logged: string[];

function log(line: string): void {
  logged.push(line);
}

beforeEach(() => {
  logged = [];
  base = realpathSync(mkdtempSync(join(tmpdir(), 'e2e-fixture-test-')));
  root = join(base, 'root');
  configDir = join(base, 'config');
  outside = join(base, 'outside');
  mkdirSync(root);
  mkdirSync(configDir);
  mkdirSync(outside);
  writeFileSync(join(outside, 'precious.txt'), 'keep me');
});

afterEach(() => {
  rmSync(base, {force: true, recursive: true});
});

function env(): Record<string, string> {
  return {CLAUDE_CONFIG_DIR: configDir, HOME: configDir};
}

/** A live `claude agents` listing with no session in it (33.17). */
function noSessions(): AgentsRead {
  return {ok: true, rows: []};
}

/** Write the fake .claude.json, trusting exactly `trusted`. */
function writeClaudeJson(trusted: string[]): void {
  const projects = Object.fromEntries(
    trusted.map((path) => [path, {hasTrustDialogAccepted: true}]),
  );
  writeFileSync(join(configDir, '.claude.json'), JSON.stringify({projects}));
}

/** The layout the conductor created by hand on 2026-12-08. */
function markedScenario(scenario: 'a' | 'b'): string {
  const dir = join(root, scenario);
  mkdirSync(join(dir, 'repo'), {recursive: true});
  writeFileSync(join(dir, FIXTURE_MARKER), 'hand-written marker\n');
  return dir;
}

/** Every path under `dir`, relative, sorted; symlinks are listed, not followed. */
function tree(dir: string): string[] {
  const out: string[] = [];
  const walk = (at: string, prefix: string) => {
    for (const name of readdirSync(at).sort()) {
      const path = join(at, name);
      out.push(`${prefix}${name}`);
      if (lstatSync(path).isDirectory()) walk(path, `${prefix}${name}/`);
    }
  };
  walk(dir, '');
  return out;
}

/** A pid that existed and is gone: a child that has exited and been reaped. */
function deadPid(): number {
  const child = Bun.spawnSync(['true']);
  expect(child.exitCode).toBe(0);
  return child.pid;
}

describe('fixtureRootFor', () => {
  test('is under XDG_CACHE_HOME when set, else under HOME/.cache', () => {
    expect(fixtureRootFor({HOME: '/h', XDG_CACHE_HOME: '/x'})).toBe(
      '/x/justin-sdk/e2e-justin-loop',
    );
    expect(fixtureRootFor({HOME: '/h'})).toBe(
      '/h/.cache/justin-sdk/e2e-justin-loop',
    );
    expect(fixtureRootFor({HOME: '/h', XDG_CACHE_HOME: ''})).toBe(
      '/h/.cache/justin-sdk/e2e-justin-loop',
    );
  });
});

describe('prepareScenarioDir (D2)', () => {
  test('empties a marked folder, keeping the marker and repo/ itself (same inode)', () => {
    const dir = markedScenario('a');
    const repo = join(dir, 'repo');
    // What a previous run leaves behind.
    mkdirSync(join(dir, 'bin'));
    writeFileSync(join(dir, 'bin', 'claude'), '#!/bin/sh\n');
    mkdirSync(join(dir, 'state'));
    writeFileSync(join(dir, 'state', 'runs.jsonl'), '{}\n');
    writeFileSync(join(dir, '.hidden'), 'x');
    mkdirSync(join(repo, '.git', 'objects'), {recursive: true});
    mkdirSync(join(repo, '.beads'));
    writeFileSync(join(repo, '.beads', 'issues.jsonl'), '{}\n');
    writeFileSync(join(repo, 'README.md'), '# fixture\n');
    const repoIno = statSync(repo).ino;
    const markerIno = statSync(join(dir, FIXTURE_MARKER)).ino;

    const result = prepareScenarioDir(root, 'a');

    expect(result.ok).toBe(true);
    expect(tree(dir)).toEqual([FIXTURE_MARKER, 'repo']);
    expect(statSync(repo).ino).toBe(repoIno);
    expect(statSync(join(dir, FIXTURE_MARKER)).ino).toBe(markerIno);
    expect(readFileSync(join(dir, FIXTURE_MARKER), 'utf8')).toBe(
      'hand-written marker\n',
    );
    if (result.ok) expect(result.dirs).toEqual({dir, repo});
  });

  test('accepts the hand-made layout (marker and an empty repo/) as it is', () => {
    const dir = markedScenario('b');
    const repoIno = statSync(join(dir, 'repo')).ino;

    const result = prepareScenarioDir(root, 'b');

    expect(result.ok).toBe(true);
    expect(tree(dir)).toEqual([FIXTURE_MARKER, 'repo']);
    expect(statSync(join(dir, 'repo')).ino).toBe(repoIno);
  });

  test('refuses a folder with content and no marker, naming it and its entries, deleting nothing', () => {
    const dir = join(root, 'a');
    mkdirSync(join(dir, 'repo', 'src'), {recursive: true});
    writeFileSync(join(dir, 'repo', 'src', 'work.ts'), 'real work');
    writeFileSync(join(dir, 'notes.txt'), 'mine');
    const before = tree(dir);

    const result = prepareScenarioDir(root, 'a');

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain(dir);
      expect(result.message).toContain('notes.txt');
      expect(result.message).toContain('repo');
      expect(result.message).toContain('nothing was deleted');
    }
    expect(tree(dir)).toEqual(before);
  });

  test('creates a missing scenario folder with its marker and an empty repo/', () => {
    const dir = join(root, 'b');
    expect(existsSync(dir)).toBe(false);

    const result = prepareScenarioDir(root, 'b');

    expect(result.ok).toBe(true);
    expect(tree(dir)).toEqual([FIXTURE_MARKER, 'repo']);
    expect(readFileSync(join(dir, FIXTURE_MARKER), 'utf8')).toBe(MARKER_TEXT);
  });

  test('removes symlinks inside repo/ as links: their targets survive, nested ones too', () => {
    const dir = markedScenario('a');
    const repo = join(dir, 'repo');
    symlinkSync(outside, join(repo, 'dir-link'));
    symlinkSync(join(outside, 'precious.txt'), join(repo, 'file-link'));
    mkdirSync(join(repo, 'sub', 'deeper'), {recursive: true});
    symlinkSync(outside, join(repo, 'sub', 'deeper', 'nested-link'));
    symlinkSync(outside, join(dir, 'state-link'));

    const result = prepareScenarioDir(root, 'a');

    expect(result.ok).toBe(true);
    expect(tree(dir)).toEqual([FIXTURE_MARKER, 'repo']);
    expect(tree(outside)).toEqual(['precious.txt']);
    expect(readFileSync(join(outside, 'precious.txt'), 'utf8')).toBe('keep me');
  });

  test('refuses a scenario folder that is a symlink, and leaves its target alone', () => {
    writeFileSync(join(outside, FIXTURE_MARKER), 'a marker in the wrong place');
    symlinkSync(outside, join(root, 'a'));

    const result = prepareScenarioDir(root, 'a');

    expect(result.ok).toBe(false);
    expect(tree(outside)).toEqual([FIXTURE_MARKER, 'precious.txt']);
  });

  test('refuses a repo/ that is a symlink, and leaves its target alone', () => {
    const dir = join(root, 'a');
    mkdirSync(dir);
    writeFileSync(join(dir, FIXTURE_MARKER), 'marker\n');
    symlinkSync(outside, join(dir, 'repo'));
    writeFileSync(join(dir, 'leftover'), 'x');

    const result = prepareScenarioDir(root, 'a');

    expect(result.ok).toBe(false);
    expect(tree(outside)).toEqual(['precious.txt']);
    expect(tree(dir)).toEqual([FIXTURE_MARKER, 'leftover', 'repo']);
  });
});

describe('withFixtures: trust is checked before anything is dispatched (D3)', () => {
  test('an untrusted repo refuses, names the four steps, and never calls run', async () => {
    writeClaudeJson([join(root, 'a', 'repo')]); // a is trusted, b is not
    const dispatched: string[] = [];

    const outcome = await withFixtures(
      {env: env(), liveAgents: noSessions, log, root, scenarios: ['a', 'b']},
      (scenario) => {
        dispatched.push(scenario);
        return Promise.resolve();
      },
    );

    expect(dispatched).toEqual([]);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.message).toContain('nothing was spent');
      expect(outcome.message).toContain('scenario B');
      expect(outcome.message).not.toContain('scenario A');
      expect(outcome.message).toContain(`cd ${join(root, 'b', 'repo')}`);
      for (const step of TRUST_STEPS) expect(outcome.message).toContain(step);
    }
    expect(existsSync(join(root, LOCK_FILE))).toBe(false);
  });

  test('a trust check that cannot be made refuses too, and never calls run', async () => {
    writeFileSync(join(configDir, '.claude.json'), '{ not json');
    const dispatched: string[] = [];

    const outcome = await withFixtures(
      {env: env(), liveAgents: noSessions, log, root, scenarios: ['a']},
      (scenario) => {
        dispatched.push(scenario);
        return Promise.resolve();
      },
    );

    expect(dispatched).toEqual([]);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.message).toContain('could not check');
      for (const step of TRUST_STEPS) expect(outcome.message).toContain(step);
    }
  });

  test('trusted repos run, in order, in their prepared real-path folders', async () => {
    writeClaudeJson([join(root, 'a', 'repo'), join(root, 'b', 'repo')]);
    markedScenario('a');
    writeFileSync(join(root, 'a', 'repo', 'old-run.txt'), 'x');
    const seen: string[] = [];

    const outcome = await withFixtures(
      {env: env(), liveAgents: noSessions, log, root, scenarios: ['a', 'b']},
      (scenario, dirs) => {
        seen.push(`${scenario} ${dirs.repo} ${readdirSync(dirs.repo).length}`);
        expect(existsSync(join(root, LOCK_FILE))).toBe(true);
        return Promise.resolve(scenario);
      },
    );

    expect(outcome).toEqual({ok: true, results: ['a', 'b']});
    expect(seen).toEqual([
      `a ${join(root, 'a', 'repo')} 0`,
      `b ${join(root, 'b', 'repo')} 0`,
    ]);
    expect(existsSync(join(root, LOCK_FILE))).toBe(false);
  });
});

describe('withFixtures: no Claude Code session may be open in a fixture folder (33.17)', () => {
  /** A live `claude agents` row: Justin's interactive session by default. */
  function row(over: Partial<AgentRowLite>): AgentRowLite {
    return {
      cwd: null,
      id: null,
      kind: 'interactive',
      name: '',
      pid: 4321,
      ...over,
    };
  }

  async function runWith(
    liveAgents: () => AgentsRead,
  ): Promise<{dispatched: string[]; message: string | null; ok: boolean}> {
    writeClaudeJson([join(root, 'a', 'repo'), join(root, 'b', 'repo')]);
    const dispatched: string[] = [];
    const outcome = await withFixtures(
      {env: env(), liveAgents, log, root, scenarios: ['a', 'b']},
      (scenario) => {
        dispatched.push(scenario);
        return Promise.resolve();
      },
    );
    return {
      dispatched,
      message: outcome.ok ? null : outcome.message,
      ok: outcome.ok,
    };
  }

  test('an interactive session open in a fixture repo refuses before anything is emptied, and never calls run', async () => {
    const dir = markedScenario('a');
    writeFileSync(join(dir, 'repo', 'old-run.txt'), 'x');

    const r = await runWith(() => ({
      ok: true,
      rows: [row({cwd: join(root, 'a', 'repo')})],
    }));

    expect(r.ok).toBe(false);
    expect(r.dispatched).toEqual([]);
    expect(r.message).toContain('nothing was emptied');
    expect(r.message).toContain(
      `scenario A: a Claude Code session is open in ${join(root, 'a', 'repo')}`,
    );
    expect(r.message).toContain('interactive, no id, pid 4321');
    expect(r.message).toContain('Close that session first');
    expect(r.message).not.toContain('scenario B');
    // Refused before the emptying: last run's file is still there, and the
    // second scenario's folder was never created.
    expect(tree(dir)).toEqual([FIXTURE_MARKER, 'repo', 'repo/old-run.txt']);
    expect(existsSync(join(root, 'b'))).toBe(false);
    expect(existsSync(join(root, LOCK_FILE))).toBe(false);
  });

  test('a session in a folder inside a fixture repo refuses too, of any kind', async () => {
    const r = await runWith(() => ({
      ok: true,
      rows: [
        row({
          cwd: join(root, 'b', 'repo', '.beads'),
          id: 'abc12345',
          kind: 'background',
        }),
      ],
    }));

    expect(r.ok).toBe(false);
    expect(r.dispatched).toEqual([]);
    expect(r.message).toContain('scenario B');
    expect(r.message).toContain('background, id abc12345');
  });

  test('sessions in unrelated folders do not refuse, and the run goes ahead', async () => {
    const r = await runWith(() => ({
      ok: true,
      rows: [
        row({cwd: join(base, 'elsewhere')}),
        // A near miss of the path, which a prefix match without the slash
        // would wrongly catch.
        row({cwd: join(root, 'a', 'repo-other')}),
        row({cwd: null}),
      ],
    }));

    expect(r.message).toBeNull();
    expect(r.ok).toBe(true);
    expect(r.dispatched).toEqual(['a', 'b']);
  });

  test('a listing that cannot be read refuses, naming why, and never calls run', async () => {
    const dir = markedScenario('a');
    writeFileSync(join(dir, 'repo', 'old-run.txt'), 'x');

    const r = await runWith(() => ({
      ok: false,
      reason: 'claude agents --json exited 1',
    }));

    expect(r.ok).toBe(false);
    expect(r.dispatched).toEqual([]);
    expect(r.message).toContain('could not check');
    expect(r.message).toContain('claude agents --json exited 1');
    expect(tree(dir)).toEqual([FIXTURE_MARKER, 'repo', 'repo/old-run.txt']);
  });
});

describe('the one-run lock (D4)', () => {
  test('a lock whose pid is alive refuses a second run, naming the pid', () => {
    writeFileSync(join(root, LOCK_FILE), `${process.pid}\n`);

    const result = acquireRunLock(root, 4242);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain(`pid ${process.pid}`);
    expect(readFileSync(join(root, LOCK_FILE), 'utf8')).toBe(
      `${process.pid}\n`,
    );
  });

  test('a live lock stops withFixtures before any folder is touched', async () => {
    writeFileSync(join(root, LOCK_FILE), `${process.pid}\n`);
    writeClaudeJson([join(root, 'a', 'repo')]);
    const dir = markedScenario('a');
    writeFileSync(join(dir, 'repo', 'old-run.txt'), 'x');
    let called = false;

    const outcome = await withFixtures(
      {env: env(), liveAgents: noSessions, log, root, scenarios: ['a', 'b']},
      () => {
        called = true;
        return Promise.resolve();
      },
    );

    expect(outcome.ok).toBe(false);
    expect(called).toBe(false);
    expect(tree(dir)).toEqual([FIXTURE_MARKER, 'repo', 'repo/old-run.txt']);
    expect(existsSync(join(root, 'b'))).toBe(false);
  });

  test('a lock whose pid is dead is named and replaced', async () => {
    const dead = deadPid();
    writeFileSync(join(root, LOCK_FILE), `${dead}\n`);
    writeClaudeJson([join(root, 'a', 'repo')]);
    let held = '';

    const outcome = await withFixtures(
      {
        env: env(),
        liveAgents: noSessions,
        log,
        pid: 4242,
        root,
        scenarios: ['a'],
      },
      () => {
        held = readFileSync(join(root, LOCK_FILE), 'utf8');
        return Promise.resolve();
      },
    );

    expect(outcome.ok).toBe(true);
    expect(held).toBe('4242\n');
    expect(logged.some((line) => line.includes(`pid ${dead}`))).toBe(true);
    expect(existsSync(join(root, LOCK_FILE))).toBe(false);
  });

  test('a lock that holds no pid refuses (a run may be creating it)', () => {
    writeFileSync(join(root, LOCK_FILE), '');

    const result = acquireRunLock(root, 4242);

    expect(result.ok).toBe(false);
    expect(readFileSync(join(root, LOCK_FILE), 'utf8')).toBe('');
  });

  test('the lock is removed when run throws', async () => {
    writeClaudeJson([join(root, 'a', 'repo')]);

    let thrown: unknown = null;
    try {
      await withFixtures(
        {env: env(), liveAgents: noSessions, log, root, scenarios: ['a']},
        () => Promise.reject(new Error('boom')),
      );
    } catch (error) {
      thrown = error;
    }

    expect(String(thrown)).toContain('boom');
    expect(existsSync(join(root, LOCK_FILE))).toBe(false);
  });

  /** A child that takes the lock, prints `ready`, then exits or waits. */
  function writeChild(): string {
    const child = join(base, 'child.ts');
    writeFileSync(
      child,
      `import {withFixtures} from ${JSON.stringify(MODULE)};
const [root, configDir, mode] = process.argv.slice(2);
await withFixtures(
  {env: {CLAUDE_CONFIG_DIR: configDir, HOME: configDir}, liveAgents: () => ({ok: true, rows: []}), log: () => {}, root, scenarios: ['a']},
  async () => {
    process.stdout.write('ready\\n');
    if (mode === 'exit') process.exit(7);
    await new Promise((resolve) => setTimeout(resolve, 60_000));
  },
);
`,
    );
    return child;
  }

  test('the lock is removed when the process calls process.exit mid-run', () => {
    writeClaudeJson([join(root, 'a', 'repo')]);

    const child = Bun.spawnSync([
      process.execPath,
      writeChild(),
      root,
      configDir,
      'exit',
    ]);

    expect(child.stdout.toString()).toBe('ready\n');
    expect(child.exitCode).toBe(7);
    expect(existsSync(join(root, LOCK_FILE))).toBe(false);
  });

  test('the lock is removed when the process gets SIGTERM mid-run', async () => {
    writeClaudeJson([join(root, 'a', 'repo')]);
    const child = Bun.spawn(
      [process.execPath, writeChild(), root, configDir, 'wait'],
      {
        stdout: 'pipe',
      },
    );
    const reader = child.stdout.getReader();
    let out = '';
    while (!out.includes('ready')) {
      const chunk = await reader.read();
      if (chunk.done) break;
      out += new TextDecoder().decode(chunk.value);
    }
    expect(out).toContain('ready');
    expect(existsSync(join(root, LOCK_FILE))).toBe(true);

    child.kill('SIGTERM');
    const code = await child.exited;

    expect(code).toBe(143);
    expect(existsSync(join(root, LOCK_FILE))).toBe(false);
  });
});

describe('the e2e script itself', () => {
  test('--replay and --help touch no fixture folder', () => {
    const cache = join(base, 'cache');
    const scriptEnv = {...process.env, XDG_CACHE_HOME: cache};

    const replay = Bun.spawnSync(
      [process.execPath, SCRIPT, `--replay=${join(base, 'no-such-recording')}`],
      {env: scriptEnv},
    );
    const help = Bun.spawnSync([process.execPath, SCRIPT, '--help'], {
      env: scriptEnv,
    });

    // The replay fails (no recording there); what matters is what it touched.
    expect(replay.stderr.toString()).toContain('not a recording');
    expect(help.exitCode).toBe(0);
    expect(help.stdout.toString()).toContain('FIXTURE FOLDERS');
    // Not `cache` itself: bun keeps its own transpiler cache in
    // $XDG_CACHE_HOME/bun (measured 2026-12-08, bun 1.4.5).
    expect(existsSync(join(cache, 'justin-sdk'))).toBe(false);
  });
});
