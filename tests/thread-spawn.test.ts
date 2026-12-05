/**
 * `thread spawn` (home-base-yukaf.7, D-SPAWN). Directories are real, in a
 * $TMPDIR sandbox; cmux is an injected fake that records every call, so no
 * test reaches the real cmux or opens anything.
 */

import type {CmuxCall} from '../src/thread/cmux';
import type {ChainReaders} from '../src/thread/handoff-chain';
import type {SpawnOptions} from '../src/thread/spawn';
import type {Sandbox} from './sandbox';

import {afterEach, describe, expect, test} from 'bun:test';
import {execFileSync} from 'child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import {basename, dirname, join} from 'path';

import {DEFAULT_COMPONENT_CONFIG, renderConfigSchema} from '../src/sdk-config';
import {chainNameText} from '../src/thread/chain-name';
import {
  chainNameClaimVerdict,
  probeChainNameClaim,
} from '../src/thread/chain-name-claim';
import {CHAIN_NAME_POOL} from '../src/thread/chain-name-pool';
import {
  captureNamesChains,
  CHAIN_NAMES_FILE,
  chainNamesPath,
} from '../src/thread/chain-names';
import {resolveThreadConfig} from '../src/thread/config';
import {SPAWN_DEFAULTS} from '../src/thread/defaults';
import {
  markSessionPrivate,
  privateMarkPath,
  privateSessionsDir,
} from '../src/thread/privacy';
import {
  TYPED_COMMAND_BYTE_LIMIT,
  typedCommandBytes,
  typedCommandTooLong,
} from '../src/thread/respawn';
import {CHAIN_NAME_RESERVATION_ENV} from '../src/thread/session-bead';
import {
  SPAWN_NOT_CONFIRMED_INSTRUCTIONS,
  SPAWN_PERMISSION_MODE,
  spawnCommand,
  spawnKickoffPath,
  spawnSession,
  writeKickoffFile,
} from '../src/thread/spawn';
import {
  beadIdsIn,
  type checkKickoffHolders,
  type KickoffHolders,
  prefixOfBeadId,
} from '../src/thread/spawn-holders';
import {resolveSpawnConfig} from '../src/thread/spawn-knob';
import {childWrites} from './private-child-proof';
import {createSandbox} from './sandbox';

const SOCK = '/tmp/spawn-test/cmux.sock';
const TRICKY = `it's "$HOME" and \`date\``;

const sandboxes: Sandbox[] = [];
afterEach(() => {
  for (const sb of sandboxes.splice(0)) sb.cleanup();
});

/** A config file body that sets componentConfig.thread.spawn.allowed. */
function spawnConfig(allowed: unknown): Record<string, unknown> {
  return {componentConfig: {thread: {spawn: {allowed}}}};
}

interface World {
  env: Record<string, string | undefined>;
  file: string;
  home: string;
  plain: string;
  root: string;
  tagged: string;
  worktree: string;
}

/**
 * home-base-11ya7.9: `spawnAllowed` writes componentConfig.thread.spawn.allowed
 * into the USER file (default true, so every test outside the access block
 * runs where spawning is allowed); null writes no user file at all.
 */
function world(setup: {spawnAllowed?: boolean | null} = {}): World {
  const sb = createSandbox();
  sandboxes.push(sb);
  const root = sb.path;
  const spawnAllowed =
    setup.spawnAllowed === undefined ? true : setup.spawnAllowed;
  if (spawnAllowed != null) {
    mkdirSync(join(root, 'xdg', 'justin-sdk'), {recursive: true});
    writeFileSync(
      join(root, 'xdg', 'justin-sdk', 'config.json'),
      JSON.stringify(spawnConfig(spawnAllowed)),
    );
  }
  const home = join(root, 'home');
  mkdirSync(join(home, 'Dev', 'notes'), {recursive: true});
  const tagged = join(root, 'tagged-repo');
  const worktree = join(tagged, '.claude', 'worktrees', 'wt-one');
  mkdirSync(worktree, {recursive: true});
  writeFileSync(
    join(tagged, 'justin-sdk.config.json'),
    JSON.stringify({projectTag: 'SPWN'}),
  );
  const plain = join(root, 'plain-repo');
  mkdirSync(plain);
  const file = join(root, 'a-file.txt');
  writeFileSync(file, 'not a directory\n');
  const env: Record<string, string | undefined> = {
    CMUX_SOCKET_PATH: SOCK,
    HOME: home,
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    // home-base-ys9t7.9.1 B3: spawn records the name it set; never in the
    // real ~/.local/state/justin-threads.
    JUSTIN_THREADS_STATE_DIR: join(root, 'state'),
    XDG_CONFIG_HOME: join(root, 'xdg'),
  };
  return {env, file, home, plain, root, tagged, worktree};
}

const NEW_WS = 'DDDDDDDD-0000-4000-8000-00000000000D';
const NEW_SURF = 'EEEEEEEE-0000-4000-8000-00000000000E';
const NEW_TAB = 'surface:90';

/**
 * Real Claude Code screens, captured by the handoff's M1 measurement
 * (home-base-mbnjv.2) and shared with tests/thread-handoff-successor.test.ts.
 */
const SCREENS = join(import.meta.dir, 'fixtures', 'handoff-successor');
const screenText = (name: string) => readFileSync(join(SCREENS, name), 'utf8');
const CLAUDE_UP = screenText('claude-up-working.txt');
const TRUST_DIALOG = screenText('trust-dialog.txt');
const ZSH_BEFORE_CLAUDE = screenText('zsh-before-claude.txt');

/** The new workspace as `cmux tree` lists it: one pane, one tab. */
function treeJson(
  surfaces: {id: string; ref: string}[] = [{id: NEW_SURF, ref: NEW_TAB}],
  workspaceId = NEW_WS,
): string {
  const panes =
    surfaces.length === 0 ? [] : [{id: 'P-9', ref: 'pane:90', surfaces}];
  const workspace = {id: workspaceId, panes, ref: 'workspace:9'};
  return JSON.stringify({
    windows: [{id: 'W-1', ref: 'window:1', workspaces: [workspace]}],
  });
}

/**
 * A fake cmux: records every call; ping and new-workspace answer as cmux does.
 * `tree --all` (the name record's read, B3) and `tree --workspace` (the tab
 * lookup, home-base-edf4y) answer treeJson() unless `screen` overrides them;
 * `read-screen` answers the next of `screen.screens` (the last repeats), or
 * `screen.read` when set. `screen.allTrees` answers successive `tree --all`
 * reads in turn, the last repeating (home-base-9fp8c.7).
 */
function fakeCmux(
  answers: Partial<Record<string, CmuxCall>> = {},
  screen: {
    allTree?: CmuxCall;
    allTrees?: CmuxCall[];
    read?: CmuxCall;
    screens?: string[];
    tabTree?: CmuxCall;
  } = {},
) {
  const calls: string[][] = [];
  const screens = screen.screens ?? [CLAUDE_UP];
  let reads = 0;
  let allReads = 0;
  const run = (args: readonly string[]): Promise<CmuxCall> => {
    calls.push([...args]);
    const preset = answers[args[0] ?? ''];
    if (preset != null) return Promise.resolve(preset);
    if (args.includes('tree') && args.includes('--all')) {
      const queued = screen.allTrees;
      const next =
        queued == null
          ? undefined
          : queued[Math.min(allReads, queued.length - 1)];
      allReads += 1;
      return Promise.resolve(
        next ?? screen.allTree ?? {kind: 'ok', stdout: treeJson()},
      );
    }
    if (args.includes('tree')) {
      return Promise.resolve(
        screen.tabTree ?? {kind: 'ok', stdout: treeJson()},
      );
    }
    if (args[0] === 'read-screen') {
      if (screen.read != null) return Promise.resolve(screen.read);
      const text = screens[Math.min(reads, screens.length - 1)] ?? '';
      reads += 1;
      return Promise.resolve({kind: 'ok', stdout: text});
    }
    const stdout = args[0] === 'ping' ? 'PONG\n' : 'OK workspace:9\n';
    return Promise.resolve({kind: 'ok', stdout});
  };
  return {calls, run};
}

/** A fake clock: sleep advances it, so a timeout costs no real time. */
function fakeTime() {
  let now = 0;
  return {
    clock: () => now,
    sleep: (ms: number) => {
      now += ms;
      return Promise.resolve();
    },
  };
}

function options(w: World, more: Partial<SpawnOptions>): SpawnOptions {
  return {
    cwd: w.root,
    dir: w.tagged,
    dryRun: false,
    env: w.env,
    kickoff: null,
    model: null,
    name: null,
    remoteControl: false,
    ...more,
  };
}

/** The value after `flag` in the new-workspace call. */
function argAfter(call: string[] | undefined, flag: string): string | null {
  if (call == null) return null;
  const at = call.indexOf(flag);
  return at === -1 ? null : (call[at + 1] ?? null);
}

/**
 * The kickoff file a typed command reads back as claude's prompt
 * (home-base-8vywn), or null when it reads none. Test paths need no quoting.
 */
function kickoffFileOf(command: string): string | null {
  return /"\$\(command cat -- (\S+)\)"$/u.exec(command)?.[1] ?? null;
}

/**
 * Every word zsh parses from `command`, with claude swapped for printf. The
 * leading NAME=value assignments (D8) stay; a command with no claude where
 * expected throws rather than run, so no test ever starts a real claude.
 */
function zshWords(command: string): string[] {
  const leading = /^((?:[A-Z_]+=\S+ )*)claude /u;
  if (!leading.test(command)) {
    throw new Error(`no claude after the assignments in: ${command}`);
  }
  const probe = command.replace(leading, `$1printf '%s\\n' `);
  const printed = execFileSync('zsh', ['-f', '-c', probe], {encoding: 'utf8'});
  return printed.split('\n').slice(0, -1);
}

describe('thread spawn: who may run it (home-base-11ya7.9)', () => {
  const KNOB = 'componentConfig.thread.spawn.allowed';

  /** Write the project file at the directory spawn runs from (w.root). */
  function projectFile(w: World, body: Record<string, unknown>): void {
    writeFileSync(join(w.root, 'justin-sdk.config.json'), JSON.stringify(body));
  }

  test('the default is false: no config anywhere resolves to off, from the default', () => {
    const w = world({spawnAllowed: null});
    const config = resolveThreadConfig({cwd: w.root, env: w.env});
    expect(config.problems).toEqual([]);
    expect(config.spawn).toEqual({
      allowed: false,
      allowedSource: 'default',
      holdersGate: false,
    });
    expect(SPAWN_DEFAULTS.allowed).toBe(false);
    expect(DEFAULT_COMPONENT_CONFIG.thread.spawn).toBe(SPAWN_DEFAULTS);
  });

  test('knob off: a real run refuses with exit 2, never reaches cmux, and says what to do instead', async () => {
    const w = world({spawnAllowed: null});
    const cmux = fakeCmux();
    const result = await spawnSession(options(w, {kickoff: 'go'}), cmux);
    expect(result.exitCode).toBe(2);
    expect(cmux.calls).toEqual([]);
    const text = result.lines.join('\n');
    expect(text).toContain(
      `thread spawn: refused: ${KNOB} is not set (default false) for ${w.root}. Nothing was opened.`,
    );
    expect(text).toContain(
      'Only the home-base mayor starts sessions in other projects. Here, file the work as a bead and tell Justin in your report.',
    );
    expect(text).toContain('do not retry from another directory');
    expect(text).not.toContain('Config problems');
  });

  test('knob off: --dry-run refuses the same way and prints no plan', async () => {
    const w = world({spawnAllowed: null});
    const cmux = fakeCmux();
    const result = await spawnSession(options(w, {dryRun: true}), cmux);
    expect(result.exitCode).toBe(2);
    expect(cmux.calls).toEqual([]);
    const text = result.lines.join('\n');
    expect(text).toContain(`thread spawn: refused: ${KNOB}`);
    expect(text).not.toContain('Dry run');
    expect(text).not.toContain('cmux argv');
  });

  test('knob off: it refuses before any other check, so a missing directory gets the knob refusal', async () => {
    const w = world({spawnAllowed: null});
    const missing = join(w.root, 'no-such-dir');
    const result = await spawnSession(
      options(w, {dir: missing, dryRun: true}),
      fakeCmux(),
    );
    expect(result.exitCode).toBe(2);
    expect(result.lines.join('\n')).toContain(KNOB);
    expect(result.lines.join('\n')).not.toContain('does not exist');
  });

  test('knob on in the project file: a dry run and a real run both go ahead', async () => {
    const w = world({spawnAllowed: null});
    projectFile(w, spawnConfig(true));
    expect(resolveThreadConfig({cwd: w.root, env: w.env}).spawn).toEqual({
      allowed: true,
      allowedSource: 'project',
      holdersGate: false,
    });
    const dry = await spawnSession(options(w, {dryRun: true}), fakeCmux());
    expect(dry.exitCode).toBe(0);
    expect(dry.lines.join('\n')).toContain('Dry run: nothing opened');
    const cmux = fakeCmux();
    const real = await spawnSession(options(w, {}), cmux);
    expect(real.exitCode).toBe(0);
    expect(cmux.calls.map((args) => args[0])).toEqual([
      'ping',
      'new-workspace',
      '--json',
      // home-base-edf4y: the new tab's lookup, then its screen.
      '--json',
      'read-screen',
    ]);
  });

  test('the project file overrides the user file, both ways', async () => {
    // The user file alone decides when the project file says nothing.
    const userOnly = world({spawnAllowed: true});
    expect(
      resolveThreadConfig({cwd: userOnly.root, env: userOnly.env}).spawn,
    ).toEqual({allowed: true, allowedSource: 'user', holdersGate: false});

    // User true, project false: refused, and the refusal names the project.
    const off = world({spawnAllowed: true});
    projectFile(off, spawnConfig(false));
    expect(resolveThreadConfig({cwd: off.root, env: off.env}).spawn).toEqual({
      allowed: false,
      allowedSource: 'project',
      holdersGate: false,
    });
    const cmux = fakeCmux();
    const refused = await spawnSession(options(off, {}), cmux);
    expect(refused.exitCode).toBe(2);
    expect(refused.lines.join('\n')).toContain(
      `${KNOB} is false in the project config for ${off.root}`,
    );
    expect(cmux.calls).toEqual([]);

    // User false, project true: allowed.
    const on = world({spawnAllowed: false});
    projectFile(on, spawnConfig(true));
    expect(resolveThreadConfig({cwd: on.root, env: on.env}).spawn).toEqual({
      allowed: true,
      allowedSource: 'project',
      holdersGate: false,
    });
    const allowed = await spawnSession(options(on, {dryRun: true}), fakeCmux());
    expect(allowed.exitCode).toBe(0);
  });

  test('a value that is not true or false is named in the refusal, and the knob stays off', async () => {
    const w = world({spawnAllowed: null});
    projectFile(w, spawnConfig('yes'));
    const result = await spawnSession(options(w, {dryRun: true}), fakeCmux());
    expect(result.exitCode).toBe(2);
    const text = result.lines.join('\n');
    expect(text).toContain('Config problems:');
    expect(text).toContain(`- ${w.root}`);
    expect(text).toContain('componentConfig.thread.spawn.allowed');
  });

  test('the field walk names and skips a value zod never saw (second line)', () => {
    const problems: string[] = [];
    const spawn = resolveSpawnConfig(
      [
        {name: 'user', section: {allowed: true}},
        {name: 'project', section: {allowed: 'yes'}},
      ],
      problems,
    );
    expect(spawn).toEqual({
      allowed: true,
      allowedSource: 'user',
      holdersGate: false,
    });
    expect(problems).toEqual([
      'componentConfig.thread.spawn.allowed in the project config is "yes", which is not true or false — ignoring it and using true.',
    ]);
    const notObject: string[] = [];
    expect(
      resolveSpawnConfig([{name: 'project', section: true}], notObject),
    ).toEqual({allowed: false, allowedSource: 'default', holdersGate: false});
    expect(notObject).toEqual([
      'componentConfig.thread.spawn in the project config is true, which is not an object — ignoring it.',
    ]);
  });

  test('`config schema` prints the knob with its default and a description', () => {
    const w = world({spawnAllowed: null});
    const line = renderConfigSchema({env: w.env, projectRoot: w.root})
      .split('\n')
      .find((entry) => entry.trimStart().startsWith(`${KNOB} `));
    expect(line).toBeDefined();
    expect(line).toContain('default false');
    // A description follows the last ` · `.
    expect((line ?? '').split('  ·  ').length).toBeGreaterThan(1);
  });
});

describe('thread spawn: the workspace name', () => {
  test('defaults to "[TAG] new session <dir name>", the tag from the repo config', async () => {
    const w = world();
    const cmux = fakeCmux();
    const result = await spawnSession(options(w, {}), cmux);
    expect(result.exitCode).toBe(0);
    const made = cmux.calls[1];
    expect(made?.[0]).toBe('new-workspace');
    expect(argAfter(made, '--name')).toBe('[SPWN] new session tagged-repo');
  });

  test('--name replaces the title after the tag', async () => {
    const w = world();
    const cmux = fakeCmux();
    await spawnSession(options(w, {name: '  fix   the inbox '}), cmux);
    expect(argAfter(cmux.calls[1], '--name')).toBe('[SPWN] fix the inbox');
  });

  test('a repo with no projectTag is tagged with its folder name in capitals', async () => {
    const w = world();
    const cmux = fakeCmux();
    await spawnSession(options(w, {dir: w.plain}), cmux);
    expect(argAfter(cmux.calls[1], '--name')).toBe(
      '[PLAIN-REPO] new session plain-repo',
    );
  });

  test('a worktree takes its primary checkout’s tag and its own folder name', async () => {
    const w = world();
    const cmux = fakeCmux();
    await spawnSession(options(w, {dir: w.worktree}), cmux);
    expect(argAfter(cmux.calls[1], '--name')).toBe('[SPWN] new session wt-one');
  });
});

describe('thread spawn: the directory', () => {
  test('--cwd is the absolute directory', async () => {
    const w = world();
    const cmux = fakeCmux();
    await spawnSession(options(w, {}), cmux);
    expect(argAfter(cmux.calls[1], '--cwd')).toBe(w.tagged);
  });

  test('a leading ~ is the home directory', async () => {
    const w = world();
    const cmux = fakeCmux();
    const result = await spawnSession(options(w, {dir: '~/Dev/notes'}), cmux);
    expect(result.exitCode).toBe(0);
    expect(argAfter(cmux.calls[1], '--cwd')).toBe(join(w.home, 'Dev/notes'));
  });

  test('a relative path is read from the current directory', async () => {
    const w = world();
    const cmux = fakeCmux();
    await spawnSession(options(w, {dir: 'plain-repo'}), cmux);
    expect(argAfter(cmux.calls[1], '--cwd')).toBe(w.plain);
  });

  test('the full new-workspace call: name, cwd, command, and no focus switch', async () => {
    const w = world();
    const cmux = fakeCmux();
    await spawnSession(options(w, {}), cmux);
    expect(cmux.calls).toEqual([
      ['ping'],
      [
        'new-workspace',
        '--name',
        '[SPWN] new session tagged-repo',
        '--cwd',
        w.tagged,
        '--command',
        `claude --permission-mode auto --name '[SPWN] new session tagged-repo'`,
        '--focus',
        'false',
      ],
      ['--json', '--id-format', 'both', 'tree', '--all'],
      // home-base-edf4y: the new tab, by the uuid the name record found.
      ['--json', '--id-format', 'both', 'tree', '--workspace', NEW_WS],
      ['read-screen', '--workspace', NEW_WS, '--surface', NEW_TAB],
    ]);
  });

  test('home-base-ys9t7.9.1 B3: the name it set is recorded as the tool’s', async () => {
    const w = world();
    const cmux = fakeCmux();
    const result = await spawnSession(options(w, {}), cmux);
    expect(result.exitCode).toBe(0);
    const lines = readFileSync(
      join(w.root, 'state', 'workspace-names.jsonl'),
      'utf8',
    )
      .split('\n')
      .filter((line) => line !== '');
    expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual([
      expect.objectContaining({
        beadId: '',
        hisName: null,
        nameSet: '[SPWN] new session tagged-repo',
        setBy: 'spawn',
        surfaceId: null,
        workspaceId: NEW_WS,
      }),
    ]);
    expect(result.lines.join('\n')).toContain(
      'its name is recorded as the tool',
    );
  });
});

describe('thread spawn: refusals (exit 2, cmux never called)', () => {
  test('a directory that does not exist', async () => {
    const w = world();
    const cmux = fakeCmux();
    const missing = join(w.root, 'no-such-dir');
    const result = await spawnSession(options(w, {dir: missing}), cmux);
    expect(result.exitCode).toBe(2);
    expect(result.lines.join('\n')).toContain(`${missing} does not exist`);
    expect(cmux.calls).toEqual([]);
  });

  test('a path that is a file, not a directory', async () => {
    const w = world();
    const cmux = fakeCmux();
    const result = await spawnSession(options(w, {dir: w.file}), cmux);
    expect(result.exitCode).toBe(2);
    expect(result.lines.join('\n')).toContain('is not a directory');
    expect(cmux.calls).toEqual([]);
  });

  test('no directory, a blank --name, a blank --model', async () => {
    const w = world();
    const cmux = fakeCmux();
    const cases: Partial<SpawnOptions>[] = [
      {dir: null},
      {dir: '  '},
      {name: '   '},
      {model: ' '},
    ];
    for (const more of cases) {
      const result = await spawnSession(options(w, more), cmux);
      expect(result.exitCode).toBe(2);
    }
    expect(cmux.calls).toEqual([]);
  });

  test('no cmux socket anywhere', async () => {
    const w = world();
    const cmux = fakeCmux();
    const env = {...w.env, CMUX_SOCKET_PATH: undefined};
    const result = await spawnSession(options(w, {env}), cmux);
    expect(result.exitCode).toBe(2);
    expect(result.lines.join('\n')).toContain('cmux cannot be found');
    expect(cmux.calls).toEqual([]);
  });
});

describe('thread spawn: cmux failures', () => {
  test('cmux unreachable: exit 2 with the sandbox hint, and nothing after the ping', async () => {
    const w = world();
    const cmux = fakeCmux({
      ping: {
        kind: 'failed',
        reason: 'connect ENOENT /tmp/spawn-test',
        timedOut: false,
      },
    });
    const result = await spawnSession(options(w, {}), cmux);
    expect(result.exitCode).toBe(2);
    const text = result.lines.join('\n');
    expect(text).toContain('cmux cannot be reached');
    expect(text).toContain(`"allowUnixSockets":["${SOCK}"]`);
    expect(text).toContain('retry with the sandbox disabled');
    expect(cmux.calls).toEqual([['ping']]);
  });

  test('new-workspace fails: exit 1, with what cmux said', async () => {
    const w = world();
    const cmux = fakeCmux({
      'new-workspace': {
        kind: 'failed',
        reason: 'cmux new-workspace failed: x',
        timedOut: false,
      },
    });
    const result = await spawnSession(options(w, {}), cmux);
    expect(result.exitCode).toBe(1);
    expect(result.lines.join('\n')).toContain('cmux new-workspace failed: x');
  });

  test('new-workspace prints something other than OK <ref>: exit 1', async () => {
    const w = world();
    const cmux = fakeCmux({'new-workspace': {kind: 'ok', stdout: 'ERROR\n'}});
    const result = await spawnSession(options(w, {}), cmux);
    expect(result.exitCode).toBe(1);
    expect(result.lines.join('\n')).toContain('cmux printed "ERROR"');
  });
});

describe('thread spawn: "Opened" only once claude is seen running (home-base-edf4y)', () => {
  const NAME = '[SPWN] new session tagged-repo';
  const READ = ['read-screen', '--workspace', NEW_WS, '--surface', NEW_TAB];
  const isRead = (args: readonly string[]) =>
    args.includes('tree') || args[0] === 'read-screen' || args[0] === 'ping';

  /** spawnSession with a fake clock and the limits cut to 500 ms and 2 s. */
  async function spawnWith(w: World, cmux: ReturnType<typeof fakeCmux>) {
    const time = fakeTime();
    return await spawnSession(options(w, {}), {
      ...cmux,
      clock: time.clock,
      screenPollMs: 500,
      screenTimeoutMs: 2000,
      sleep: time.sleep,
    });
  }

  test('a zsh screen, then claude’s input box: exit 0, "Opened", and a line saying the box was seen', async () => {
    const w = world();
    const cmux = fakeCmux({}, {screens: [ZSH_BEFORE_CLAUDE, CLAUDE_UP]});
    const result = await spawnWith(w, cmux);
    expect(result.exitCode).toBe(0);
    const text = result.lines.join('\n');
    expect(text).toContain('Opened a new session');
    expect(text).toContain(
      `running: its input box was seen in the new tab (${NEW_TAB})`,
    );
    expect(cmux.calls).toContainEqual([
      '--json',
      '--id-format',
      'both',
      'tree',
      '--workspace',
      NEW_WS,
    ]);
    // The new workspace's own tab, never a read-screen without --surface
    // (that reads the caller's tab).
    expect(cmux.calls.filter((args) => args[0] === 'read-screen')).toEqual([
      READ,
      READ,
    ]);
  });

  test('claude never shows: exit 1 naming the workspace, the last screen, and not to run spawn again', async () => {
    const w = world();
    const cmux = fakeCmux({}, {screens: [ZSH_BEFORE_CLAUDE]});
    const result = await spawnWith(w, cmux);
    expect(result.exitCode).toBe(1);
    expect(result.lines.slice(0, 2)).toEqual([
      `thread spawn: failed: a workspace WAS opened: workspace:9 (${NEW_WS}) "${NAME}".`,
      'Claude was not seen running in it within 2 s: no Claude Code input box on the screen.',
    ]);
    const text = result.lines.join('\n');
    expect(text).toContain('The last screen:');
    expect(text).toContain('│ Last login:');
    expect(text).not.toContain('Opened a new session');
    expect(text).not.toContain('did not confirm a new workspace');
    expect(result.lines.slice(-2)).toEqual([
      ...SPAWN_NOT_CONFIRMED_INSTRUCTIONS,
    ]);
    // 0, 500, 1000, 1500, 2000 ms: five reads, then the time is up.
    const reads = cmux.calls.filter((args) => args[0] === 'read-screen');
    expect(reads).toHaveLength(5);
  });

  test('a dialog: exit 1 at once, the dialog named and quoted, nothing answered or typed', async () => {
    const w = world();
    const cmux = fakeCmux({}, {screens: [ZSH_BEFORE_CLAUDE, TRUST_DIALOG]});
    const result = await spawnWith(w, cmux);
    expect(result.exitCode).toBe(1);
    expect(result.lines[0]).toBe(
      `thread spawn: failed: a workspace WAS opened: workspace:9 (${NEW_WS}) "${NAME}".`,
    );
    expect(result.lines[1]).toBe(
      'Claude was not seen running in it: the new tab is waiting on the folder-trust dialog. Nothing was answered and no key was sent: Justin answers it on the Mac.',
    );
    const text = result.lines.join('\n');
    expect(text).toContain('The screen:');
    expect(text).toContain(
      '│  Quick safety check: Is this a project you created',
    );
    expect(result.lines.slice(-2)).toEqual([
      ...SPAWN_NOT_CONFIRMED_INSTRUCTIONS,
    ]);
    // At once: the second read showed the dialog, so there is no third.
    expect(cmux.calls.filter((args) => args[0] === 'read-screen')).toEqual([
      READ,
      READ,
    ]);
    // new-workspace is the only call that is not a read: no send, no send-key.
    expect(
      cmux.calls.filter((args) => !isRead(args)).map((args) => args[0]),
    ).toEqual(['new-workspace']);
  });

  test('the screen cannot be read: exit 1 says why, and quotes no screen', async () => {
    const w = world();
    const read: CmuxCall = {
      kind: 'failed',
      reason: 'Error: surface not found',
      timedOut: false,
    };
    const cmux = fakeCmux({}, {read});
    const result = await spawnWith(w, cmux);
    expect(result.exitCode).toBe(1);
    expect(result.lines[1]).toBe(
      'Claude was not seen running in it within 2 s: the screen could not be read: Error: surface not found.',
    );
    expect(result.lines.join('\n')).not.toContain('The last screen:');
    expect(result.lines.slice(-2)).toEqual([
      ...SPAWN_NOT_CONFIRMED_INSTRUCTIONS,
    ]);
  });

  test('the new tab cannot be found: exit 1 says why, and no screen is read', async () => {
    const two = [
      {id: NEW_SURF, ref: NEW_TAB},
      {id: 'FFFFFFFF-0000-4000-8000-00000000000F', ref: 'surface:91'},
    ];
    const cases: [CmuxCall, string][] = [
      [
        {kind: 'ok', stdout: treeJson(two)},
        `workspace ${NEW_WS} holds 2 tabs, not one, so which one runs claude is not known`,
      ],
      [{kind: 'ok', stdout: treeJson([])}, `workspace ${NEW_WS} holds no tab`],
      [
        {kind: 'ok', stdout: treeJson(undefined, 'OTHER-WS')},
        `no open cmux workspace is ${NEW_WS}`,
      ],
      [
        {kind: 'failed', reason: 'Error: Command timed out', timedOut: true},
        'Error: Command timed out',
      ],
    ];
    for (const [tabTree, reason] of cases) {
      const w = world();
      const cmux = fakeCmux({}, {tabTree});
      const result = await spawnWith(w, cmux);
      expect(result.exitCode).toBe(1);
      expect(result.lines[1]).toBe(
        `Claude was not seen running in it: its tab could not be found to read its screen: ${reason}.`,
      );
      expect(result.lines.slice(-2)).toEqual([
        ...SPAWN_NOT_CONFIRMED_INSTRUCTIONS,
      ]);
      expect(cmux.calls.filter((args) => args[0] === 'read-screen')).toEqual(
        [],
      );
    }
  });

  test('a name record that failed: the tab is looked up by cmux’s ref, and a failure names the ref', async () => {
    const allTree: CmuxCall = {
      kind: 'failed',
      reason: 'Error: Command timed out',
      timedOut: true,
    };
    const started = fakeCmux({}, {allTree});
    const w = world();
    const ok = await spawnWith(w, started);
    expect(ok.exitCode).toBe(0);
    expect(started.calls).toContainEqual([
      '--json',
      '--id-format',
      'both',
      'tree',
      '--workspace',
      'workspace:9',
    ]);
    // The read uses the uuid the lookup found.
    expect(started.calls.at(-1)).toEqual(READ);
    const never = fakeCmux({}, {allTree, screens: [ZSH_BEFORE_CLAUDE]});
    const failed = await spawnWith(world(), never);
    expect(failed.exitCode).toBe(1);
    expect(failed.lines[0]).toBe(
      `thread spawn: failed: a workspace WAS opened: workspace:9 "${NAME}".`,
    );
  });

  describe('home-base-9fp8c.7: cmux lists the new ref late', () => {
    const NOT_YET: CmuxCall = {
      kind: 'ok',
      stdout: JSON.stringify({
        windows: [{id: 'W-1', ref: 'window:1', workspaces: []}],
      }),
    };
    const allReads = (cmux: ReturnType<typeof fakeCmux>) =>
      cmux.calls.filter(
        (args) => args.includes('tree') && args.includes('--all'),
      ).length;

    test('listed on the third read: the name is recorded, and the tab is read by its uuid', async () => {
      const cmux = fakeCmux(
        {},
        {allTrees: [NOT_YET, NOT_YET, {kind: 'ok', stdout: treeJson()}]},
      );
      const result = await spawnWith(world(), cmux);
      expect(result.exitCode).toBe(0);
      expect(result.lines.join('\n')).toContain(
        `its name is recorded as the tool's in workspace-names.jsonl (${NEW_WS})`,
      );
      expect(allReads(cmux)).toBe(3);
      expect(cmux.calls.at(-1)).toEqual(READ);
    });

    test('never listed: the warning names the 5 s it waited, and claude is still looked for by the ref', async () => {
      const cmux = fakeCmux({}, {allTrees: [NOT_YET]});
      const result = await spawnWith(world(), cmux);
      expect(result.exitCode).toBe(0);
      expect(result.lines.join('\n')).toContain(
        `its name was NOT recorded as the tool's, so a later sync may keep it as if Justin had typed it: cmux reported the new workspace as workspace:9, which no open workspace has as its ref (still not listed after waiting 5 s)`,
      );
      expect(allReads(cmux)).toBe(8);
      expect(cmux.calls).toContainEqual([
        '--json',
        '--id-format',
        'both',
        'tree',
        '--workspace',
        'workspace:9',
      ]);
    });
  });

  test('cmux not confirming a workspace is the other exit 1: no screen read, no "WAS opened"', async () => {
    const w = world();
    const cmux = fakeCmux({
      'new-workspace': {kind: 'ok', stdout: 'ERROR\n'},
    });
    const result = await spawnWith(w, cmux);
    expect(result.exitCode).toBe(1);
    expect(result.lines[0]).toStartWith(
      'thread spawn: failed: cmux did not confirm a new workspace',
    );
    expect(result.lines.join('\n')).not.toContain('WAS opened');
    expect(cmux.calls.filter((args) => args[0] === 'read-screen')).toEqual([]);
  });
});

describe('thread spawn: the command and --remote-control', () => {
  test('without --remote-control: plain claude, and no phone instructions', async () => {
    const w = world();
    const cmux = fakeCmux();
    const result = await spawnSession(options(w, {}), cmux);
    const command = argAfter(cmux.calls[1], '--command') ?? '';
    expect(command).toBe(
      `claude --permission-mode auto --name '[SPWN] new session tagged-repo'`,
    );
    expect(command).not.toContain('--remote-control');
    expect(result.lines.join('\n')).not.toContain('Connect from your phone');
  });

  test('with --remote-control: claude --remote-control <the workspace name>, and how to connect', async () => {
    const w = world();
    const cmux = fakeCmux();
    const opts = options(w, {remoteControl: true});
    const result = await spawnSession(opts, cmux);
    const command = argAfter(cmux.calls[1], '--command') ?? '';
    expect(zshWords(command)).toEqual([
      '--permission-mode',
      'auto',
      '--remote-control',
      '[SPWN] new session tagged-repo',
      '--name',
      '[SPWN] new session tagged-repo',
    ]);
    const text = result.lines.join('\n');
    expect(text).toContain('Connect from your phone');
    expect(text).toContain('tap Code');
    expect(text).toContain('"[SPWN] new session tagged-repo"');
    expect(text).toContain('Workspace id:');
    expect(text).toContain('workspace:9');
  });

  test('zsh receives a name with quotes, $, backticks and an apostrophe, and the model, literally', async () => {
    const w = world();
    const cmux = fakeCmux();
    const opts = options(w, {
      model: 'haiku',
      name: TRICKY,
      remoteControl: true,
    });
    await spawnSession(opts, cmux);
    const name = argAfter(cmux.calls[1], '--name');
    expect(name).toBe(`[SPWN] ${TRICKY}`);
    const command = argAfter(cmux.calls[1], '--command') ?? '';
    expect(zshWords(command)).toEqual([
      '--permission-mode',
      'auto',
      '--model',
      'haiku',
      '--remote-control',
      `[SPWN] ${TRICKY}`,
      '--name',
      `[SPWN] ${TRICKY}`,
    ]);
  });

  test('home-base-en116 D5: --effort is typed after --model, as claude --effort <level>', async () => {
    const w = world();
    const cmux = fakeCmux();
    await spawnSession(
      options(w, {effort: 'xhigh', model: 'opus', remoteControl: true}),
      cmux,
    );
    const command = argAfter(cmux.calls[1], '--command') ?? '';
    expect(zshWords(command)).toEqual([
      '--permission-mode',
      'auto',
      '--model',
      'opus',
      '--effort',
      'xhigh',
      '--remote-control',
      '[SPWN] new session tagged-repo',
      '--name',
      '[SPWN] new session tagged-repo',
    ]);
  });

  test('home-base-en116 D5: an --effort claude does not take is refused, cmux never called', async () => {
    const w = world();
    const cmux = fakeCmux();
    const result = await spawnSession(options(w, {effort: 'turbo'}), cmux);
    expect(result.exitCode).toBe(2);
    expect(result.lines.join('\n')).toContain(
      'thread spawn: refused: --effort "turbo" is not a level claude takes: low, medium, high, xhigh or max',
    );
    expect(cmux.calls).toEqual([]);
  });

  test('home-base-en116 D7: with no --model or --effort a spawn types neither, even beside a transcript that names both', async () => {
    const w = world();
    const sid = '0a000000-1111-4222-8333-0000000000a1';
    const projects = join(w.root, 'projects', 'p');
    mkdirSync(projects, {recursive: true});
    writeFileSync(
      join(projects, `${sid}.jsonl`),
      `${JSON.stringify({effort: 'max', message: {model: 'claude-opus-5-5'}, timestamp: '2030-01-01T09:00:00Z', type: 'assistant'})}\n`,
    );
    w.env.CLAUDE_CODE_SESSION_ID = sid;
    w.env.CLAUDE_EFFORT = 'max';
    w.env.JUSTIN_THREADS_TRANSCRIPTS_ROOT = join(w.root, 'projects');
    const cmux = fakeCmux();
    await spawnSession(options(w, {}), cmux);
    const command = argAfter(cmux.calls[1], '--command') ?? '';
    expect(command).toContain(`claude --permission-mode auto --name`);
    expect(command).not.toContain('--model');
    expect(command).not.toContain('--effort');
  });
});

describe('thread spawn: always auto mode (home-base-v8z8d.3)', () => {
  const NAME = '[SPWN] x';
  const FILE = '/k/kickoff.md';

  test('every flag combination: --permission-mode auto comes before --name and before the kickoff', () => {
    for (const remoteControl of [false, true]) {
      for (const model of [null, 'haiku']) {
        for (const kickoffFile of [null, FILE]) {
          const command = spawnCommand({
            kickoffFile,
            model,
            name: NAME,
            remoteControl,
          });
          const label = JSON.stringify({kickoffFile, model, remoteControl});
          const words = zshWords(command.replace(/ "\$\(command cat.*$/u, ''));
          const mode = words.indexOf('--permission-mode');
          expect({label, mode}).toEqual({label, mode: 0});
          expect(words[mode + 1]).toBe(SPAWN_PERMISSION_MODE);
          expect(SPAWN_PERMISSION_MODE).toBe('auto');
          expect(mode).toBeLessThan(words.indexOf('--name'));
          // The kickoff is claude's positional prompt: still the last word.
          if (kickoffFile != null) {
            expect(command.endsWith(`"$(command cat -- ${FILE})"`)).toBe(true);
            expect(command.indexOf('--permission-mode')).toBeLessThan(
              command.indexOf('"$(command cat'),
            );
          }
        }
      }
    }
  });

  test('no knob: a repo or user config asking for another mode changes nothing', async () => {
    const w = world();
    const manual = {
      componentConfig: {
        thread: {
          handoff: {permissionMode: 'manual'},
          spawn: {allowed: true, permissionMode: 'manual'},
        },
      },
    };
    writeFileSync(
      join(w.root, 'xdg', 'justin-sdk', 'config.json'),
      JSON.stringify(manual),
    );
    writeFileSync(
      join(w.root, 'justin-sdk.config.json'),
      JSON.stringify(manual),
    );
    writeFileSync(
      join(w.tagged, 'justin-sdk.config.json'),
      JSON.stringify({...manual, projectTag: 'SPWN'}),
    );
    const cmux = fakeCmux();
    const result = await spawnSession(options(w, {}), cmux);
    expect(result.exitCode).toBe(0);
    const command = argAfter(cmux.calls[1], '--command') ?? '';
    expect(zshWords(command).slice(0, 2)).toEqual([
      '--permission-mode',
      'auto',
    ]);
    expect(command).not.toContain('manual');
  });
});

describe('thread spawn: the parent link in the environment (home-base-ys9t7.5.4 item 3, D8)', () => {
  const PARENT = '3dbc86df-1bf7-4c21-b99f-cef99208bdbd';

  /** The JUSTIN_SDK_ variables the program zsh starts sees, NAME=value. */
  function envSeen(command: string): string[] {
    const leading = /^((?:[A-Z_]+=\S+ )*)claude( |$)/u;
    if (!leading.test(command)) throw new Error(`no claude in: ${command}`);
    const probe = command.replace(/^((?:[A-Z_]+=\S+ )*)claude.*$/su, `$1env`);
    const printed = execFileSync('zsh', ['-f', '-c', probe], {
      encoding: 'utf8',
      env: {PATH: process.env.PATH},
    });
    return printed
      .split('\n')
      .filter((line) => line.startsWith('JUSTIN_SDK_'))
      .sort();
  }

  test('inside a session with a kickoff: claude starts with the parent session and the kickoff marker', async () => {
    const w = world();
    const cmux = fakeCmux();
    const kickoff = '/conductor Work on x-1';
    const env = {...w.env, CLAUDE_CODE_SESSION_ID: PARENT};
    const result = await spawnSession(options(w, {env, kickoff}), cmux);
    expect(result.exitCode).toBe(0);
    const command = argAfter(cmux.calls[1], '--command') ?? '';
    // home-base-8vywn: the kickoff is read from its file, never typed; with
    // no XDG_STATE_HOME the file is under HOME's .local/state.
    const file = kickoffFileOf(command) ?? '';
    expect(file.startsWith(join(w.home, '.local', 'state', 'justin-sdk'))).toBe(
      true,
    );
    expect(command).toBe(
      `JUSTIN_SDK_SPAWNED_BY_SESSION=${PARENT} JUSTIN_SDK_SPAWN_KICKOFF=1 claude --permission-mode auto --name '[SPWN] new session tagged-repo' "$(command cat -- ${file})"`,
    );
    // The kickoff stays claude's prompt, untouched: a slash command still
    // starts with "/".
    expect(zshWords(command)).toEqual([
      '--permission-mode',
      'auto',
      '--name',
      '[SPWN] new session tagged-repo',
      kickoff,
    ]);
    expect(envSeen(command)).toEqual([
      `JUSTIN_SDK_SPAWNED_BY_SESSION=${PARENT}`,
      'JUSTIN_SDK_SPAWN_KICKOFF=1',
    ]);
  });

  test('inside a session, no kickoff: the parent only (Justin types the first prompt)', async () => {
    const w = world();
    const cmux = fakeCmux();
    const env = {...w.env, CLAUDE_CODE_SESSION_ID: PARENT};
    await spawnSession(options(w, {env}), cmux);
    const command = argAfter(cmux.calls[1], '--command') ?? '';
    expect(command).toBe(
      `JUSTIN_SDK_SPAWNED_BY_SESSION=${PARENT} claude --permission-mode auto --name '[SPWN] new session tagged-repo'`,
    );
    expect(envSeen(command)).toEqual([
      `JUSTIN_SDK_SPAWNED_BY_SESSION=${PARENT}`,
    ]);
  });

  test('outside a session, with a kickoff: the kickoff marker only, so the child is its own unattended group', async () => {
    const w = world();
    const cmux = fakeCmux();
    await spawnSession(options(w, {kickoff: 'go'}), cmux);
    const command = argAfter(cmux.calls[1], '--command') ?? '';
    const file = kickoffFileOf(command) ?? '';
    expect(command).toBe(
      `JUSTIN_SDK_SPAWN_KICKOFF=1 claude --permission-mode auto --name '[SPWN] new session tagged-repo' "$(command cat -- ${file})"`,
    );
    expect(zshWords(command)).toEqual([
      '--permission-mode',
      'auto',
      '--name',
      '[SPWN] new session tagged-repo',
      'go',
    ]);
    expect(envSeen(command)).toEqual(['JUSTIN_SDK_SPAWN_KICKOFF=1']);
  });
});

describe('thread spawn --dry-run', () => {
  test('prints the name, directory and command, and never touches cmux', async () => {
    const w = world();
    const cmux = fakeCmux();
    const opts = options(w, {dryRun: true, remoteControl: true});
    const result = await spawnSession(opts, cmux);
    expect(result.exitCode).toBe(0);
    expect(cmux.calls).toEqual([]);
    const text = result.lines.join('\n');
    expect(text).toContain('Dry run: nothing opened');
    expect(text).toContain('[SPWN] new session tagged-repo');
    expect(text).toContain(w.tagged);
    expect(text).toContain(
      `claude --permission-mode auto --remote-control '[SPWN] new session tagged-repo'`,
    );
    expect(text).toContain(SOCK);
  });

  test('a --kickoff becomes claude’s positional prompt, after every flag, and is shown', async () => {
    const w = world();
    const cmux = fakeCmux();
    const kickoff = `/conductor Work on x-1: it's "quoted". Run br show x-1 first.`;
    const opts = options(w, {kickoff, remoteControl: true});
    const result = await spawnSession(opts, cmux);
    expect(result.exitCode).toBe(0);
    const text = result.lines.join('\n');
    expect(text).toContain('Kickoff');
    expect(text).toContain(kickoff);
    const command = argAfter(cmux.calls[1], '--command') ?? '';
    expect(zshWords(command)).toEqual([
      '--permission-mode',
      'auto',
      '--remote-control',
      '[SPWN] new session tagged-repo',
      '--name',
      '[SPWN] new session tagged-repo',
      kickoff,
    ]);
  });

  test('refuses an empty --kickoff', async () => {
    const w = world();
    const cmux = fakeCmux();
    const result = await spawnSession(
      options(w, {dryRun: true, kickoff: '   '}),
      cmux,
    );
    expect(result.exitCode).toBe(2);
    expect(result.lines.join('\n')).toContain('--kickoff');
    expect(cmux.calls).toEqual([]);
  });

  test('still refuses a missing directory', async () => {
    const w = world();
    const cmux = fakeCmux();
    const opts = options(w, {dir: join(w.root, 'gone'), dryRun: true});
    const result = await spawnSession(opts, cmux);
    expect(result.exitCode).toBe(2);
    expect(cmux.calls).toEqual([]);
  });
});

describe('thread spawn: the window (home-base-yukaf.14 F8)', () => {
  test('CMUX_WINDOW_ID, when set, is passed as --window and printed', async () => {
    const w = world();
    const cmux = fakeCmux();
    const env = {...w.env, CMUX_WINDOW_ID: 'window:3'};
    const result = await spawnSession(options(w, {env}), cmux);
    expect(result.exitCode).toBe(0);
    expect(argAfter(cmux.calls[1], '--window')).toBe('window:3');
    expect(result.lines.join('\n')).toMatch(/Window:\s+window:3/u);
  });

  test("without it, no --window: the output names cmux's default and the caller's workspace", async () => {
    const w = world();
    const cmux = fakeCmux();
    const env = {...w.env, CMUX_WORKSPACE_ID: 'WS-CALLER'};
    const result = await spawnSession(options(w, {env}), cmux);
    expect(cmux.calls[1]).not.toContain('--window');
    expect(result.lines.join('\n')).toContain(
      "cmux's default: the window of the workspace this runs in (WS-CALLER)",
    );
    // A dry run shows the same in the planned argv.
    const dry = await spawnSession(
      options(w, {dryRun: true, env: {...w.env, CMUX_WINDOW_ID: 'window:7'}}),
      fakeCmux(),
    );
    expect(dry.lines.join('\n')).toContain('"--window","window:7"');
  });
});

describe('thread spawn: a folder Claude Code has not trusted (home-base-yukaf.14 F9)', () => {
  const trustFile = (w: World, projects: Record<string, unknown>): void => {
    writeFileSync(join(w.home, '.claude.json'), JSON.stringify({projects}));
  };
  const WARNING = 'This folder has not been trusted yet';

  test('a trusted folder prints no warning; the file is only read', async () => {
    const w = world();
    trustFile(w, {[w.tagged]: {hasTrustDialogAccepted: true}});
    const before = readFileSync(join(w.home, '.claude.json'), 'utf8');
    const result = await spawnSession(options(w, {}), fakeCmux());
    expect(result.lines.join('\n')).not.toContain(WARNING);
    expect(readFileSync(join(w.home, '.claude.json'), 'utf8')).toBe(before);
  });

  test('an untrusted, unlisted or never-configured folder warns, and the spawn still runs', async () => {
    for (const projects of [
      {DIR: {hasTrustDialogAccepted: false}},
      {DIR: {}},
      {'/somewhere/else': {hasTrustDialogAccepted: true}},
    ]) {
      const w = world();
      trustFile(
        w,
        Object.fromEntries(
          Object.entries(projects).map(([key, value]) => [
            key === 'DIR' ? w.tagged : key,
            value,
          ]),
        ),
      );
      const cmux = fakeCmux();
      const result = await spawnSession(options(w, {}), cmux);
      expect(result.exitCode).toBe(0);
      expect(cmux.calls[1]?.[0]).toBe('new-workspace');
      expect(result.lines.join('\n')).toContain(WARNING);
      expect(result.lines.join('\n')).toContain(
        'a trust prompt you must answer on the Mac',
      );
    }
    // No ~/.claude.json at all: nothing is trusted yet.
    const fresh = world();
    const result = await spawnSession(
      options(fresh, {dryRun: true}),
      fakeCmux(),
    );
    expect(result.lines.join('\n')).toContain(WARNING);
  });

  test('an unreadable ~/.claude.json says it could not check (rule 7), never that it is trusted', async () => {
    const w = world();
    writeFileSync(join(w.home, '.claude.json'), '{not json');
    const result = await spawnSession(options(w, {}), fakeCmux());
    expect(result.lines.join('\n')).toContain(
      'Could not check whether Claude Code trusts this folder',
    );
    // CLAUDE_CONFIG_DIR moves the file, as it does for Claude Code.
    const moved = world();
    mkdirSync(join(moved.root, 'cfg'));
    writeFileSync(
      join(moved.root, 'cfg', '.claude.json'),
      JSON.stringify({
        projects: {[moved.tagged]: {hasTrustDialogAccepted: true}},
      }),
    );
    const env = {...moved.env, CLAUDE_CONFIG_DIR: join(moved.root, 'cfg')};
    const trusted = await spawnSession(options(moved, {env}), fakeCmux());
    expect(trusted.lines.join('\n')).not.toContain(WARNING);
  });
});

describe('thread spawn: the kickoff goes through a file, never the typed line (home-base-8vywn)', () => {
  const PARENT = '3dbc86df-1bf7-4c21-b99f-cef99208bdbd';
  const NOW = new Date('2026-11-03T21:04:05.678Z');

  /**
   * At least 3,000 bytes holding everything a shell or a typed line could
   * mangle: newlines (one blank line, one CRLF), double quotes, apostrophes,
   * backticks, $ and $( ), history !, backslashes, %, a tab, and multibyte
   * characters. It starts and ends with a word, as a trimmed kickoff does.
   */
  function longKickoff(): string {
    const line = `it's "quoted", \`date\`, $HOME, $(whoami), !!, a \\n backslash, 'single', 100%s, é, 🎵 and a tab\there.`;
    const lines = ['/conductor Work on x-1.', '', 'Line one.\r'];
    for (let i = 0; Buffer.byteLength(lines.join('\n')) < 3000; i += 1) {
      lines.push(`${i}: ${line}`);
    }
    lines.push('End.');
    return lines.join('\n');
  }

  /** The value printed after "<label>:" (fields are padded to align). */
  function fieldValue(lines: readonly string[], label: string): string | null {
    const prefix = `${label}:`;
    for (const block of lines) {
      for (const raw of block.split('\n')) {
        const line = raw.trim();
        if (line.startsWith(prefix)) return line.slice(prefix.length).trim();
      }
    }
    return null;
  }

  function stateWorld() {
    const w = world();
    const xdgState = join(w.root, 'xdg-state');
    const env = {...w.env, CLAUDE_CODE_SESSION_ID: PARENT};
    return {env: {...env, XDG_STATE_HOME: xdgState}, w, xdgState};
  }

  test('a 3,000-byte kickoff: the typed command stays under the limit, and the file under XDG_STATE_HOME holds the kickoff byte for byte', async () => {
    const kickoff = longKickoff();
    expect(Buffer.byteLength(kickoff)).toBeGreaterThanOrEqual(3000);
    const {env, w, xdgState} = stateWorld();
    const cmux = fakeCmux();
    const opts = options(w, {
      env,
      kickoff,
      model: 'claude-opus-5-5',
      now: NOW,
      remoteControl: true,
    });
    const result = await spawnSession(opts, cmux);
    expect(result.exitCode).toBe(0);
    const command = argAfter(cmux.calls[1], '--command') ?? '';
    expect(typedCommandBytes(command)).toBeLessThan(TYPED_COMMAND_BYTE_LIMIT);
    expect(command).not.toContain('Work on x-1');
    const file = kickoffFileOf(command) ?? '';
    const dir = join(xdgState, 'justin-sdk', 'spawn-kickoffs');
    expect(dirname(file)).toBe(dir);
    expect(basename(file)).toMatch(/^20261103T210405Z-[0-9a-f]{8}\.md$/u);
    expect(readFileSync(file)).toEqual(Buffer.from(kickoff, 'utf8'));
    expect(fieldValue(result.lines, 'Kickoff file')).toBe(file);
    expect(fieldValue(result.lines, 'Command size')).toBe(
      `${typedCommandBytes(command)} bytes typed (1000 or more is refused)`,
    );
  });

  test('zsh runs the exact typed command, and claude receives the kickoff byte for byte', async () => {
    const kickoff = longKickoff();
    const {env, w} = stateWorld();
    const cmux = fakeCmux();
    const opts = options(w, {
      env,
      kickoff,
      model: 'haiku',
      remoteControl: true,
    });
    expect((await spawnSession(opts, cmux)).exitCode).toBe(0);
    const command = argAfter(cmux.calls[1], '--command') ?? '';
    // Only the stub can run: claude is the first word after the assignments,
    // and PATH holds the stub's directory and the system's, nothing else.
    expect(command).toMatch(/^(?:[A-Z_]+=\S+ )*claude /u);
    const bin = join(w.root, 'stub-bin');
    mkdirSync(bin);
    const out = join(w.root, 'stub-out');
    const stub = join(bin, 'claude');
    writeFileSync(
      stub,
      [
        '#!/bin/sh',
        '# Stands in for claude: records argc, the last argument, and the JUSTIN_SDK_ variables.',
        'printf "%s" "$#" > "$STUB_OUT.argc"',
        'for last in "$@"; do :; done',
        'printf "%s" "$last" > "$STUB_OUT.prompt"',
        'env | grep "^JUSTIN_SDK_" | sort > "$STUB_OUT.env"',
        '',
      ].join('\n'),
    );
    chmodSync(stub, 0o755);
    execFileSync('zsh', ['-f', '-c', command], {
      cwd: w.root,
      env: {HOME: w.home, PATH: `${bin}:/usr/bin:/bin`, STUB_OUT: out},
    });
    expect(readFileSync(`${out}.prompt`)).toEqual(Buffer.from(kickoff, 'utf8'));
    // --permission-mode auto --model haiku --remote-control <name> --name
    // <name> <prompt>
    expect(readFileSync(`${out}.argc`, 'utf8')).toBe('9');
    expect(readFileSync(`${out}.env`, 'utf8')).toBe(
      `JUSTIN_SDK_SPAWNED_BY_SESSION=${PARENT}\nJUSTIN_SDK_SPAWN_KICKOFF=1\n`,
    );
  });

  test('a command that would still reach the limit is refused with exit 2: no cmux call, no file, dry run too', async () => {
    for (const dryRun of [false, true]) {
      const {env, w, xdgState} = stateWorld();
      const cmux = fakeCmux();
      const model = 'm'.repeat(TYPED_COMMAND_BYTE_LIMIT);
      const opts = options(w, {dryRun, env, kickoff: 'go', model});
      const result = await spawnSession(opts, cmux);
      expect(result.exitCode).toBe(2);
      const text = result.lines.join('\n');
      expect(text).toContain('thread spawn: refused:');
      expect(text).toContain('Nothing was written or opened');
      expect(cmux.calls).toEqual([]);
      expect(existsSync(join(xdgState, 'justin-sdk'))).toBe(false);
    }
  });

  test('the limit is exact: 999 typed bytes open, 1,000 are refused', async () => {
    // No kickoff and no parent session: the command is `claude --permission-mode
    // auto --model <m> --name <name>`, the model plus the rest.
    const at = async (bytes: number) => {
      const w = world();
      const cmux = fakeCmux();
      const rest = `claude --permission-mode auto --model  --name '[SPWN] new session tagged-repo'`;
      const model = 'm'.repeat(bytes - rest.length);
      const result = await spawnSession(options(w, {model}), cmux);
      const command = argAfter(cmux.calls[1], '--command');
      return {command, exitCode: result.exitCode};
    };
    const under = await at(TYPED_COMMAND_BYTE_LIMIT - 1);
    expect(under.exitCode).toBe(0);
    expect(typedCommandBytes(under.command ?? '')).toBe(999);
    const over = await at(TYPED_COMMAND_BYTE_LIMIT);
    expect(over.exitCode).toBe(2);
    expect(over.command).toBeNull();
    // Bytes, not characters: 500 two-byte characters are 1,000 bytes.
    expect(typedCommandTooLong('é'.repeat(500))).toContain('1000 bytes');
    expect(typedCommandTooLong(`${'é'.repeat(499)}a`)).toBeNull();
  });

  test('--dry-run prints the kickoff file and the typed size, and writes nothing', async () => {
    const {env, w, xdgState} = stateWorld();
    const cmux = fakeCmux();
    const opts = options(w, {dryRun: true, env, kickoff: longKickoff()});
    const result = await spawnSession(opts, cmux);
    expect(result.exitCode).toBe(0);
    expect(cmux.calls).toEqual([]);
    const command = fieldValue(result.lines, 'Command') ?? '';
    const file = kickoffFileOf(command) ?? '';
    expect(dirname(file)).toBe(join(xdgState, 'justin-sdk', 'spawn-kickoffs'));
    expect(fieldValue(result.lines, 'Kickoff file')).toBe(
      `${file} (not written: dry run)`,
    );
    expect(fieldValue(result.lines, 'Command size')).toBe(
      `${typedCommandBytes(command)} bytes typed (1000 or more is refused)`,
    );
    expect(existsSync(join(xdgState, 'justin-sdk'))).toBe(false);
  });

  test('cmux unreachable: the kickoff file is not written (the sandboxed first try leaves no file)', async () => {
    const {env, w, xdgState} = stateWorld();
    const cmux = fakeCmux({
      ping: {kind: 'failed', reason: 'EPERM', timedOut: false},
    });
    const result = await spawnSession(options(w, {env, kickoff: 'go'}), cmux);
    expect(result.exitCode).toBe(2);
    expect(result.lines.join('\n')).toContain('cmux cannot be reached');
    expect(existsSync(join(xdgState, 'justin-sdk'))).toBe(false);
  });

  test('a kickoff file that cannot be written: exit 2, and no workspace is opened', async () => {
    const {env, w, xdgState} = stateWorld();
    // A FILE where the state directory should be: mkdir under it fails.
    writeFileSync(xdgState, 'not a directory\n');
    const cmux = fakeCmux();
    const result = await spawnSession(options(w, {env, kickoff: 'go'}), cmux);
    expect(result.exitCode).toBe(2);
    expect(result.lines.join('\n')).toContain('could not be written');
    expect(cmux.calls).toEqual([['ping']]);
  });

  test('a kickoff holding a NUL byte is refused: no program argument can carry it', async () => {
    const {env, w, xdgState} = stateWorld();
    const cmux = fakeCmux();
    const opts = options(w, {env, kickoff: 'before\0after'});
    const result = await spawnSession(opts, cmux);
    expect(result.exitCode).toBe(2);
    expect(result.lines.join('\n')).toContain('NUL byte');
    expect(cmux.calls).toEqual([]);
    expect(existsSync(join(xdgState, 'justin-sdk'))).toBe(false);
  });

  test('a kickoff file is never overwritten: each one is a record', () => {
    const w = world();
    const path = spawnKickoffPath({XDG_STATE_HOME: w.root}, NOW, 'abcd1234');
    expect(path).toBe(
      join(
        w.root,
        'justin-sdk',
        'spawn-kickoffs',
        '20261103T210405Z-abcd1234.md',
      ),
    );
    expect(writeKickoffFile(path, 'first')).toBeNull();
    expect(writeKickoffFile(path, 'second')).toContain('EEXIST');
    expect(readFileSync(path, 'utf8')).toBe('first');
  });
});

describe('the already-held check (home-base-5uu56.2.4, knob holdersGate, default off)', () => {
  const KICKOFF = 'Build bac-fn0a and its acceptance criteria.';

  function gateOn(w: World): void {
    writeFileSync(
      join(w.root, 'xdg', 'justin-sdk', 'config.json'),
      JSON.stringify({
        componentConfig: {thread: {spawn: {allowed: true, holdersGate: true}}},
      }),
    );
  }

  function fakeHolders(result: KickoffHolders): {
    calls: number;
    check: typeof checkKickoffHolders;
  } {
    const fake = {
      calls: 0,
      check: (() => {
        fake.calls += 1;
        return Promise.resolve(result);
      }) as typeof checkKickoffHolders,
    };
    return fake;
  }

  const HELD: KickoffHolders = {kind: 'held', lines: ['  bac-fn0a · held']};

  test('knob off (the default): the check never runs', async () => {
    const w = world();
    const holders = fakeHolders(HELD);
    const result = await spawnSession(
      options(w, {dryRun: true, kickoff: KICKOFF}),
      {...fakeCmux(), holders: holders.check},
    );
    expect(result.exitCode).toBe(0);
    expect(holders.calls).toBe(0);
  });

  test('knob on and the work is held: exit 3, and nothing reaches cmux', async () => {
    const w = world();
    gateOn(w);
    const holders = fakeHolders(HELD);
    const cmux = fakeCmux();
    const result = await spawnSession(options(w, {kickoff: KICKOFF}), {
      ...cmux,
      holders: holders.check,
    });
    expect(result.exitCode).toBe(3);
    expect(result.lines.join('\n')).toContain(
      'an unfinished session already holds',
    );
    expect(result.lines.join('\n')).toContain('bac-fn0a · held');
    expect(cmux.calls).toEqual([]);
  });

  test('knob on, nothing held: it goes ahead', async () => {
    const w = world();
    gateOn(w);
    const holders = fakeHolders({kind: 'clear'});
    const result = await spawnSession(
      options(w, {dryRun: true, kickoff: KICKOFF}),
      {...fakeCmux(), holders: holders.check},
    );
    expect(result.exitCode).toBe(0);
    expect(holders.calls).toBe(1);
  });

  test('knob on, could not check: refused, never read as clear (rule 7)', async () => {
    const w = world();
    gateOn(w);
    const holders = fakeHolders({kind: 'unchecked', reason: 'DB locked'});
    const result = await spawnSession(
      options(w, {dryRun: true, kickoff: KICKOFF}),
      {...fakeCmux(), holders: holders.check},
    );
    expect(result.exitCode).toBe(3);
    expect(result.lines.join('\n')).toContain(
      'could not be checked (DB locked)',
    );
  });

  test('--anyway skips the check', async () => {
    const w = world();
    gateOn(w);
    const holders = fakeHolders(HELD);
    const result = await spawnSession(
      options(w, {anyway: true, dryRun: true, kickoff: KICKOFF}),
      {...fakeCmux(), holders: holders.check},
    );
    expect(result.exitCode).toBe(0);
    expect(holders.calls).toBe(0);
  });

  test('only the target repo’s own ids are taken for beads', () => {
    expect(
      beadIdsIn(
        'Build bac-fn0a, then bac-gmp8.7; not abac-x, not bac-, and bac-fn0a again. home-base-vzwbj is another repo.',
        'bac',
      ),
    ).toEqual(['bac-fn0a', 'bac-gmp8.7']);
    expect(
      beadIdsIn('see home-base-5uu56.2 and home-base-vzwbj', 'home-base'),
    ).toEqual(['home-base-5uu56.2', 'home-base-vzwbj']);
    expect(prefixOfBeadId('home-base-5uu56.2')).toBe('home-base');
    expect(prefixOfBeadId('bac-fn0a')).toBe('bac');
    expect(prefixOfBeadId('nodash')).toBeNull();
  });
});

// home-base-9fp8c.2 (D3 of home-base-9fp8c): the chain name from launch.
describe('thread spawn: the chain name from launch (home-base-9fp8c.2)', () => {
  /**
   * home-base-9fp8c.5: the SDK the new session's capture would run, as a
   * symlink at node_modules/@justinhaaheim/justin-sdk, the way home-base
   * links its workspace member. `current` is this very package; `old` is a
   * copy of its defining file without the variable (only a comment names
   * it); `unreadable` has a directory where that file should be; `prepool`
   * (home-base-13h2s.9) claims reservations but its chain-names.ts names no
   * Final Fantasy registry file (only a comment does).
   */
  function installSdk(
    w: World,
    sdk: 'current' | 'none' | 'old' | 'prepool' | 'unreadable',
  ): void {
    if (sdk === 'none') return;
    const scope = join(w.tagged, 'node_modules', '@justinhaaheim');
    mkdirSync(scope, {recursive: true});
    let target = join(import.meta.dir, '..');
    if (sdk === 'prepool') {
      target = join(w.root, 'prepool-sdk');
      const thread = join(target, 'src', 'thread');
      mkdirSync(thread, {recursive: true});
      const real = (name: string) =>
        readFileSync(
          join(import.meta.dir, '..', 'src', 'thread', name),
          'utf8',
        );
      writeFileSync(join(thread, 'session-bead.ts'), real('session-bead.ts'));
      const old = real('chain-names.ts')
        .split('\n')
        .filter((line) => !line.includes(`'${CHAIN_NAMES_FILE}'`))
        .join('\n');
      writeFileSync(
        join(thread, 'chain-names.ts'),
        `${old}\n// ${CHAIN_NAMES_FILE} in a comment does not count\n`,
      );
    } else if (sdk !== 'current') {
      target = join(w.root, `${sdk}-sdk`);
      const file = join(target, 'src', 'thread', 'session-bead.ts');
      if (sdk === 'unreadable') {
        mkdirSync(file, {recursive: true});
      } else {
        mkdirSync(dirname(file), {recursive: true});
        const real = readFileSync(
          join(import.meta.dir, '..', 'src', 'thread', 'session-bead.ts'),
          'utf8',
        );
        const old = real
          .split('\n')
          .filter(
            (line) => !line.includes("'JUSTIN_SDK_CHAIN_NAME_RESERVATION'"),
          )
          .join('\n');
        writeFileSync(
          file,
          `${old}\n// JUSTIN_SDK_CHAIN_NAME_RESERVATION in a comment does not count\n`,
        );
      }
    }
    symlinkSync(target, join(scope, 'justin-sdk'));
  }
  /**
   * The target repo's capture names chains: sessionBeads and nameWorkspaces
   * on, chainNames as given (absent: its default, true), and an SDK installed
   * (default: this one, which can claim).
   */
  function claimingRepo(
    w: World,
    chainNames?: boolean,
    sdk: 'current' | 'none' | 'old' | 'prepool' | 'unreadable' = 'current',
  ): void {
    const thread = {
      nameWorkspaces: true,
      sessionBeads: true,
      ...(chainNames == null ? {} : {chainNames}),
    };
    writeFileSync(
      join(w.tagged, 'justin-sdk.config.json'),
      JSON.stringify({componentConfig: {thread}, projectTag: 'SPWN'}),
    );
    installSdk(w, sdk);
  }
  const registryLines = (w: World): Record<string, unknown>[] => {
    const path = chainNamesPath(w.env);
    if (!existsSync(path)) return [];
    return readFileSync(path, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  };
  const newWorkspace = (calls: string[][]) =>
    calls.find((call) => call[0] === 'new-workspace');
  const reservationOf = (command: string): null | string =>
    new RegExp(`${CHAIN_NAME_RESERVATION_ENV}=(\\S+) `, 'u').exec(
      command,
    )?.[1] ?? null;
  const flat = (lines: readonly string[]) =>
    lines.join('\n').replaceAll(/\s+/gu, ' ');
  const DEFAULT_NAME = '[SPWN] new session tagged-repo';

  test('AC1: without --continues a name is reserved, and the workspace, --name and --remote-control all start "[TAG][<name>] "', async () => {
    const w = world();
    claimingRepo(w);
    const cmux = fakeCmux();
    const result = await spawnSession(options(w, {remoteControl: true}), cmux);
    expect(result.exitCode).toBe(0);
    const lines = registryLines(w);
    expect(lines).toHaveLength(1);
    const root = String(lines[0]?.root);
    expect(root).toMatch(/^reservation:\d{8}T\d{6}Z-[0-9a-f]{8}$/u);
    const name = String(lines[0]?.name);
    const full = `[SPWN][${name}] new session tagged-repo`;
    const made = newWorkspace(cmux.calls);
    expect(argAfter(made, '--name')).toBe(full);
    const command = argAfter(made, '--command') ?? '';
    expect(zshWords(command)).toEqual([
      '--permission-mode',
      'auto',
      '--remote-control',
      full,
      '--name',
      full,
    ]);
    // The id typed before claude is the one the registry holds.
    expect(reservationOf(command)).toBe(root.slice('reservation:'.length));
    expect(flat(result.lines)).toContain(
      `${name}, reserved in ${chainNamesPath(w.env)} as ${root.slice('reservation:'.length)}`,
    );
  });

  test('AC1: with --continues nothing is reserved, and the name carries the predecessor`s marks as before', async () => {
    const w = world();
    claimingRepo(w);
    const cmux = fakeCmux();
    const result = await spawnSession(options(w, {continues: 't-prev'}), {
      numberReaders: {
        readLog: () => ({kind: 'missing', path: '/x'}),
        showBead: () => ({kind: 'found', labels: ['handoff-number:2']}),
      },
      run: cmux.run,
    });
    expect(result.exitCode).toBe(0);
    expect(existsSync(chainNamesPath(w.env))).toBe(false);
    const made = newWorkspace(cmux.calls);
    expect(argAfter(made, '--name')).toBe('[SPWN][#3] new session tagged-repo');
    expect(reservationOf(argAfter(made, '--command') ?? '')).toBeNull();
    expect(flat(result.lines)).not.toContain('Chain name');
  });

  test('AC1: chainNames off, or a repo whose capture does not name chains: nothing is reserved, and the names are as before', async () => {
    for (const setUp of [
      (w: World) => claimingRepo(w, false),
      // world()'s own repo: sessionBeads and nameWorkspaces at their default, off.
      () => undefined,
    ]) {
      const w = world();
      setUp(w);
      const cmux = fakeCmux();
      const result = await spawnSession(
        options(w, {remoteControl: true}),
        cmux,
      );
      expect(result.exitCode).toBe(0);
      expect(existsSync(chainNamesPath(w.env))).toBe(false);
      const made = newWorkspace(cmux.calls);
      expect(argAfter(made, '--name')).toBe(DEFAULT_NAME);
      const command = argAfter(made, '--command') ?? '';
      expect(reservationOf(command)).toBeNull();
      expect(zshWords(command)).toContain(DEFAULT_NAME);
    }
  });

  test('AC4: a registry that cannot be read, or whose lock stays held: the session opens without a mark, and the output says why', async () => {
    const unreadable = world();
    claimingRepo(unreadable);
    // A directory where the file should be: every read fails with EISDIR.
    mkdirSync(chainNamesPath(unreadable.env), {recursive: true});
    const held = world();
    claimingRepo(held);
    const dir = held.env.JUSTIN_THREADS_STATE_DIR ?? '';
    mkdirSync(dir, {recursive: true});
    // Held by this very process, which is alive, so it is never stolen.
    writeFileSync(join(dir, 'chain-names.lock'), String(process.pid));
    for (const [w, why] of [
      [unreadable, 'could not be read'],
      [held, 'stayed held'],
    ] as const) {
      const cmux = fakeCmux();
      const result = await spawnSession(
        options(w, {remoteControl: true}),
        cmux,
      );
      expect(result.exitCode).toBe(0);
      const made = newWorkspace(cmux.calls);
      expect(argAfter(made, '--name')).toBe(DEFAULT_NAME);
      expect(reservationOf(argAfter(made, '--command') ?? '')).toBeNull();
      const text = flat(result.lines);
      expect(text).toContain(
        'no chain name was reserved, so the session opens without one:',
      );
      expect(text).toContain(why);
    }
  });

  // home-base-9fp8c.5, folded in: the SDK that will run the capture must be
  // able to claim, or nothing is reserved.
  test('an SDK that predates the claim, no installed SDK, or one that cannot be read: nothing reserved, the names as before, and the reason printed', async () => {
    for (const [sdk, why] of [
      ['old', 'cannot claim a reserved name (it predates home-base-9fp8c.2)'],
      ['none', 'no justin-sdk is installed at'],
      ['unreadable', 'could not be read, so whether the SDK at'],
    ] as const) {
      const w = world();
      claimingRepo(w, undefined, sdk);
      const cmux = fakeCmux();
      const result = await spawnSession(
        options(w, {remoteControl: true}),
        cmux,
      );
      expect(result.exitCode).toBe(0);
      expect(existsSync(chainNamesPath(w.env))).toBe(false);
      const made = newWorkspace(cmux.calls);
      expect(argAfter(made, '--name')).toBe(DEFAULT_NAME);
      const command = argAfter(made, '--command') ?? '';
      expect(reservationOf(command)).toBeNull();
      expect(zshWords(command)).toContain(DEFAULT_NAME);
      const text = flat(result.lines);
      expect(text).toContain(
        'Chain name: no chain name was reserved, so the session opens without one:',
      );
      expect(text).toContain(why);
      // The dry run gives the same verdict.
      const dry = await spawnSession(
        options(w, {dryRun: true, remoteControl: true}),
        fakeCmux(),
      );
      expect(flat(dry.lines)).toContain(
        'a real run reserves no chain name, so the session opens without one:',
      );
      expect(flat(dry.lines)).toContain(why);
      expect(flat(dry.lines)).toContain(`Workspace: ${DEFAULT_NAME}`);
    }
  });

  // home-base-9fp8c.6: a real spawn into a repo on v0.76.8 printed nothing.
  // This SDK's resolver read that repo's knobs as off, while its own older
  // capture named the chain anyway. The probe now comes first.
  test('a target whose knobs read off here but whose SDK predates the claim: cannot, with the old-SDK reason, and the Chain name line printed', async () => {
    const w = world();
    // sessionBeads on, nameWorkspaces absent: this resolver reads it as off.
    writeFileSync(
      join(w.tagged, 'justin-sdk.config.json'),
      JSON.stringify({
        componentConfig: {thread: {sessionBeads: true}},
        projectTag: 'SPWN',
      }),
    );
    installSdk(w, 'old');
    expect(captureNamesChains(w.tagged, w.env)).toBe(false);
    const why = 'cannot claim a reserved name (it predates home-base-9fp8c.2)';
    const verdict = chainNameClaimVerdict(w.tagged, w.env);
    expect(verdict.kind).toBe('cannot');
    expect(verdict.kind === 'cannot' ? verdict.reason : '').toContain(why);
    const cmux = fakeCmux();
    const result = await spawnSession(options(w, {remoteControl: true}), cmux);
    expect(result.exitCode).toBe(0);
    expect(existsSync(chainNamesPath(w.env))).toBe(false);
    const made = newWorkspace(cmux.calls);
    expect(argAfter(made, '--name')).toBe(DEFAULT_NAME);
    expect(reservationOf(argAfter(made, '--command') ?? '')).toBeNull();
    const text = flat(result.lines);
    expect(text).toContain(
      'Chain name: no chain name was reserved, so the session opens without one:',
    );
    expect(text).toContain(why);
    // The same SDK able to claim, with these knobs: off, and no line, as before.
    const off = world();
    writeFileSync(
      join(off.tagged, 'justin-sdk.config.json'),
      JSON.stringify({
        componentConfig: {thread: {sessionBeads: true}},
        projectTag: 'SPWN',
      }),
    );
    installSdk(off, 'current');
    expect(chainNameClaimVerdict(off.tagged, off.env)).toEqual({kind: 'off'});
    const quiet = await spawnSession(
      options(off, {remoteControl: true}),
      fakeCmux(),
    );
    expect(quiet.exitCode).toBe(0);
    expect(flat(quiet.lines)).not.toContain('Chain name');
  });

  // home-base-13h2s.9: such an SDK reads only chain-names.jsonl, so it would
  // never find a name reserved in the Final Fantasy file.
  test('an SDK that claims reservations but predates the Final Fantasy file: cannot, and nothing is reserved', async () => {
    const w = world();
    claimingRepo(w, undefined, 'prepool');
    const why = `does not read ${CHAIN_NAMES_FILE}, where the name would be reserved`;
    const verdict = chainNameClaimVerdict(w.tagged, w.env);
    expect(verdict.kind).toBe('cannot');
    expect(verdict.kind === 'cannot' ? verdict.reason : '').toContain(why);
    const cmux = fakeCmux();
    const result = await spawnSession(options(w, {remoteControl: true}), cmux);
    expect(result.exitCode).toBe(0);
    expect(existsSync(chainNamesPath(w.env))).toBe(false);
    expect(
      reservationOf(argAfter(newWorkspace(cmux.calls), '--command') ?? ''),
    ).toBeNull();
    expect(flat(result.lines)).toContain(why);
  });

  test('an SDK that can claim: the probe follows the symlink to it, and the dry run names it', async () => {
    const w = world();
    claimingRepo(w);
    expect(probeChainNameClaim(w.tagged)).toEqual({
      kind: 'can',
      sdk: realpathSync(join(import.meta.dir, '..')),
    });
    const dry = await spawnSession(
      options(w, {dryRun: true, remoteControl: true}),
      fakeCmux(),
    );
    expect(flat(dry.lines)).toContain(
      `the SDK at ${realpathSync(join(import.meta.dir, '..'))} can claim one`,
    );
  });

  test('AC5: --dry-run reserves nothing, and shows where the name goes', async () => {
    const w = world();
    claimingRepo(w);
    const cmux = fakeCmux();
    const result = await spawnSession(
      options(w, {dryRun: true, remoteControl: true}),
      cmux,
    );
    expect(result.exitCode).toBe(0);
    expect(cmux.calls).toEqual([]);
    expect(existsSync(chainNamesPath(w.env))).toBe(false);
    expect(
      existsSync(
        join(w.env.JUSTIN_THREADS_STATE_DIR ?? '', 'chain-names.lock'),
      ),
    ).toBe(false);
    const text = flat(result.lines);
    expect(text).toContain('[SPWN][<chain name>] new session tagged-repo');
    expect(text).toContain('this dry run reserved nothing');
  });

  test('AC5: the dry run measures the typed command with the longest chain name, so a real run never types more', async () => {
    const w = world();
    claimingRepo(w);
    const sizeOf = (lines: readonly string[]): number =>
      Number(/at most (\d+) bytes typed/u.exec(flat(lines))?.[1] ?? Number.NaN);
    const dry = (model: string) =>
      spawnSession(
        options(w, {dryRun: true, model, remoteControl: true}),
        fakeCmux(),
      );
    const first = sizeOf((await dry('m')).lines);
    expect(first).toBeGreaterThan(0);
    // Each model letter is one byte, so this makes the longest command one
    // byte under the limit, and one more letter reaches it.
    const fits = 'm'.repeat(TYPED_COMMAND_BYTE_LIMIT - first);
    expect(sizeOf((await dry(fits)).lines)).toBe(TYPED_COMMAND_BYTE_LIMIT - 1);
    const over = await dry(`${fits}m`);
    expect(over.exitCode).toBe(2);
    expect(flat(over.lines)).toContain(
      'with the longest chain name it could reserve',
    );
    expect(existsSync(chainNamesPath(w.env))).toBe(false);

    // A real run with the model that fits, forced to reserve a long name: the
    // longest pool name at generation 38 (XXXVIII), every other name of
    // generations 1 to 38 already taken. It types no more than the dry run
    // passed. A check with a shorter stand-in name would have passed a
    // command this name pushes over the limit.
    const longestBase = [...CHAIN_NAME_POOL].sort(
      (a, b) => b.length - a.length,
    )[0];
    const taken: string[] = [];
    for (let generation = 1; generation <= 38; generation += 1) {
      for (const base of CHAIN_NAME_POOL) {
        if (generation === 38 && base === longestBase) continue;
        const text = chainNameText({base, generation});
        taken.push(
          JSON.stringify({
            assignedAt: '',
            name: text,
            root: `t-${taken.length}`,
          }),
        );
      }
    }
    mkdirSync(w.env.JUSTIN_THREADS_STATE_DIR ?? '', {recursive: true});
    writeFileSync(chainNamesPath(w.env), `${taken.join('\n')}\n`);
    const cmux = fakeCmux();
    const real = await spawnSession(
      options(w, {model: fits, remoteControl: true}),
      cmux,
    );
    expect(flat(real.lines)).toContain(`${longestBase} XXXVIII, reserved in`);
    expect(real.exitCode).toBe(0);
    const command = argAfter(newWorkspace(cmux.calls), '--command') ?? '';
    expect(reservationOf(command)).not.toBeNull();
    expect(typedCommandBytes(command)).toBeLessThan(TYPED_COMMAND_BYTE_LIMIT);
    // The one that does not fit is refused before anything is reserved.
    const refused = await spawnSession(
      options(w, {model: `${fits}m`, remoteControl: true}),
      fakeCmux(),
    );
    expect(refused.exitCode).toBe(2);
    expect(registryLines(w)).toHaveLength(taken.length + 1);
  });
});

describe('thread spawn: a private session starts a private session (home-base-eckbt)', () => {
  const PARENT = 'aaaaaaaa-1111-4111-8111-0000000000e1';
  const CHILD = 'cccccccc-3333-4333-8333-0000000000e2';
  const KICKOFF = 'Carry on with the confidential subject from the parent';

  /** A world whose launching session is PARENT, marked private or not. */
  function launcher(marked: boolean): World & {stateDir: string} {
    const w = world();
    w.env.CLAUDE_CODE_SESSION_ID = PARENT;
    const stateDir = w.env.JUSTIN_THREADS_STATE_DIR ?? '';
    if (marked) expect(markSessionPrivate(PARENT, w.env).kind).toBe('marked');
    return {...w, stateDir};
  }

  /** The fake cmux, noting whether the child's mark existed when typed. */
  function watchedCmux(w: World) {
    const cmux = fakeCmux();
    const seen: {markWhenTyped: boolean | null} = {markWhenTyped: null};
    const run: typeof cmux.run = (args) => {
      if (args[0] === 'new-workspace') {
        seen.markWhenTyped = existsSync(privateMarkPath(CHILD, w.env));
      }
      return cmux.run(args);
    };
    return {calls: cmux.calls, newSessionId: () => CHILD, run, seen};
  }

  function typedCommand(calls: readonly string[][]): string {
    const call = calls.find((args) => args[0] === 'new-workspace');
    return argAfter(call, '--command') ?? '';
  }

  test('the child is marked private, naming its parent, BEFORE its command is typed, and starts as --session-id', async () => {
    const w = launcher(true);
    const cmux = watchedCmux(w);
    const result = await spawnSession(options(w, {kickoff: KICKOFF}), cmux);
    expect(result.exitCode).toBe(0);
    expect(cmux.seen.markWhenTyped).toBe(true);
    const command = typedCommand(cmux.calls);
    expect(zshWords(command)).toEqual([
      '--permission-mode',
      'auto',
      '--session-id',
      CHILD,
      '--name',
      '[SPWN] new session tagged-repo',
      KICKOFF,
    ]);
    const mark = JSON.parse(
      readFileSync(privateMarkPath(CHILD, w.env), 'utf8'),
    ) as Record<string, unknown>;
    expect(mark).toMatchObject({inheritedFrom: PARENT, sessionId: CHILD});
    const text = result.lines.join('\n');
    expect(text).toContain('Private');
    expect(text).toContain(`(${PARENT}) is private`);
  });

  test('AC2: the child capture and the backfill find it private, and the threads repo gets none of the parent text', async () => {
    const w = launcher(true);
    const cmux = watchedCmux(w);
    const result = await spawnSession(options(w, {kickoff: KICKOFF}), cmux);
    expect(result.exitCode).toBe(0);
    const proof = await childWrites({
      cwd: w.tagged,
      firstPrompt: KICKOFF,
      sessionId: CHILD,
      stateDir: w.stateDir,
    });
    expect(proof.capture).toBe('private');
    expect(proof.skippedPrivate).toBe(1);
    expect(proof.created).toBe(0);
    expect(proof.writes).toEqual([]);
    expect(proof.log).not.toContain(KICKOFF);
  });

  test('CONTROL: a public parent types the command it typed before, and its child (unmarked) IS written', async () => {
    const w = launcher(false);
    const cmux = watchedCmux(w);
    const result = await spawnSession(options(w, {kickoff: KICKOFF}), cmux);
    expect(result.exitCode).toBe(0);
    const command = typedCommand(cmux.calls);
    const file = kickoffFileOf(command) ?? '';
    // AC4: byte for byte the pre-eckbt command (see the D8 tests above).
    expect(command).toBe(
      `JUSTIN_SDK_SPAWNED_BY_SESSION=${PARENT} JUSTIN_SDK_SPAWN_KICKOFF=1 claude --permission-mode auto --name '[SPWN] new session tagged-repo' "$(command cat -- ${file})"`,
    );
    expect(result.lines.join('\n')).not.toContain('Private');
    expect(existsSync(privateMarkPath(CHILD, w.env))).toBe(false);
    // The proof can see a leak: an unmarked child's capture writes its text.
    const proof = await childWrites({
      cwd: w.tagged,
      firstPrompt: KICKOFF,
      sessionId: CHILD,
      stateDir: w.stateDir,
    });
    expect(proof.capture).toBe('applied');
    expect(proof.writes.length).toBeGreaterThan(0);
  });

  test('AC4: a spawn from no session marks nothing and types no --session-id', async () => {
    const w = world();
    const cmux = watchedCmux(w);
    const result = await spawnSession(options(w, {kickoff: KICKOFF}), cmux);
    expect(result.exitCode).toBe(0);
    expect(typedCommand(cmux.calls)).not.toContain('--session-id');
    expect(existsSync(privateSessionsDir(w.env))).toBe(false);
  });

  test('AC3: a child mark that cannot be written refuses, and nothing is typed or opened', async () => {
    const w = launcher(false);
    // A FILE where the marks directory goes: the parent cannot be told
    // (unknown is private), and the child's mark cannot be written.
    mkdirSync(w.stateDir, {recursive: true});
    writeFileSync(privateSessionsDir(w.env), 'not a directory\n');
    const cmux = watchedCmux(w);
    const result = await spawnSession(options(w, {kickoff: KICKOFF}), cmux);
    expect(result.exitCode).toBe(2);
    expect(result.lines.join('\n')).toContain('could not be written');
    expect(result.lines.join('\n')).toContain('Nothing was opened');
    expect(cmux.calls.map((args) => args[0])).toEqual(['ping']);
    expect(cmux.seen.markWhenTyped).toBeNull();
  });

  test('--dry-run says the child would be private and why, and marks nothing', async () => {
    const w = launcher(true);
    const cmux = watchedCmux(w);
    const result = await spawnSession(
      options(w, {dryRun: true, kickoff: KICKOFF}),
      cmux,
    );
    expect(result.exitCode).toBe(0);
    const text = result.lines.join('\n');
    expect(text).toContain('This dry run marked nothing');
    expect(text).toContain(`--session-id ${CHILD}`);
    expect(existsSync(privateMarkPath(CHILD, w.env))).toBe(false);
    expect(cmux.calls).toEqual([]);
  });

  test('a private launch that would pass the typed-line limit is refused; the --session-id is never dropped', async () => {
    const w = launcher(false);
    const probe = await spawnSession(
      options(w, {dryRun: true, model: 'm'}),
      fakeCmux(),
    );
    const bytes = Number(
      /(\d+) bytes typed/u.exec(probe.lines.join('\n'))?.[1],
    );
    expect(bytes).toBeGreaterThan(0);
    // A model that brings the public command to 990 bytes: under the limit
    // alone, over it with ' --session-id <uuid>' (50 bytes).
    const model = 'm'.repeat(1 + (990 - bytes));
    const publicRun = await spawnSession(
      options(w, {dryRun: true, model}),
      fakeCmux(),
    );
    expect(publicRun.exitCode).toBe(0);
    expect(markSessionPrivate(PARENT, w.env).kind).toBe('marked');
    const privateRun = await spawnSession(
      options(w, {dryRun: true, model}),
      watchedCmux(w),
    );
    expect(privateRun.exitCode).toBe(2);
    expect(privateRun.lines.join('\n')).toContain('never dropped to fit');
  });
});

describe('thread spawn --continues: the continued session is a privacy source (home-base-eckbt.1)', () => {
  const SPAWNER = 'bbbbbbbb-2222-4222-8222-0000000000e3';
  const CONTINUED = 'aaaaaaaa-1111-4111-8111-0000000000e4';
  const CHILD = 'cccccccc-3333-4333-8333-0000000000e5';
  const BEAD = 'proj-x1';

  /** Readers for --continues: the bead's labels, or a read that fails. */
  function readers(
    read: Awaited<ReturnType<ChainReaders['showBead']>>,
  ): ChainReaders {
    return {
      readLog: () => ({kind: 'missing', path: '/nonexistent/log.jsonl'}),
      showBead: () => read,
    };
  }

  /** A public spawner (SPAWNER, unmarked) in a temp world. */
  function spawner(): World {
    const w = world();
    w.env.CLAUDE_CODE_SESSION_ID = SPAWNER;
    return w;
  }

  function typedCommand(calls: readonly string[][]): string {
    const call = calls.find((args) => args[0] === 'new-workspace');
    return argAfter(call, '--command') ?? '';
  }

  test('AC1: a public spawner continuing a private session starts a session marked private, inheriting from the continued one', async () => {
    const w = spawner();
    expect(markSessionPrivate(CONTINUED, w.env).kind).toBe('marked');
    const cmux = fakeCmux();
    const result = await spawnSession(options(w, {continues: BEAD}), {
      ...cmux,
      newSessionId: () => CHILD,
      numberReaders: readers({kind: 'found', labels: [`sid:${CONTINUED}`]}),
    });
    expect(result.exitCode).toBe(0);
    expect(typedCommand(cmux.calls)).toContain(`--session-id ${CHILD}`);
    expect(
      JSON.parse(readFileSync(privateMarkPath(CHILD, w.env), 'utf8')),
    ).toMatchObject({inheritedFrom: CONTINUED, sessionId: CHILD});
  });

  test('AC2: a continued bead that cannot be read, or names no session, makes the new session private and says why', async () => {
    for (const [read, why] of [
      [{kind: 'notFound', reason: 'no such bead'}, 'could not be read'],
      [{kind: 'found', labels: ['session']}, 'names no session'],
    ] as const) {
      const w = spawner();
      const cmux = fakeCmux();
      const result = await spawnSession(options(w, {continues: BEAD}), {
        ...cmux,
        newSessionId: () => CHILD,
        numberReaders: readers(read),
      });
      expect(result.exitCode).toBe(0);
      expect(typedCommand(cmux.calls)).toContain(`--session-id ${CHILD}`);
      expect(existsSync(privateMarkPath(CHILD, w.env))).toBe(true);
      expect(result.lines.join('\n')).toContain(why);
    }
  });

  test('AC3: a public spawner continuing a public session types the command it typed before', async () => {
    const w = spawner();
    const cmux = fakeCmux();
    const result = await spawnSession(options(w, {continues: BEAD}), {
      ...cmux,
      newSessionId: () => CHILD,
      numberReaders: readers({kind: 'found', labels: [`sid:${CONTINUED}`]}),
    });
    expect(result.exitCode).toBe(0);
    expect(typedCommand(cmux.calls)).toBe(
      `JUSTIN_SDK_CONTINUES=${BEAD} JUSTIN_SDK_SPAWNED_BY_SESSION=${SPAWNER} claude --permission-mode auto --name '[SPWN][#?] new session tagged-repo'`,
    );
    expect(existsSync(privateSessionsDir(w.env))).toBe(false);
  });
});
