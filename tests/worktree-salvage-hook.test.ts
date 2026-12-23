/**
 * `justin-sdk worktree-salvage hook` and `hook-json` through the real CLI, as
 * Claude Code runs them: a subprocess with the PreToolUse payload on stdin.
 * Each case asserts stdout, stderr and the exit code.
 */

import {afterEach, describe, expect, test} from 'bun:test';
import {chmodSync, existsSync, readFileSync} from 'fs';
import {join, resolve} from 'path';

import {
  BLOCKED_HEADLINE,
  INSTEAD as INSTEAD_LINE,
  PROJECT_SALVAGE_HOOK_COMMAND,
  USER_LEVEL_SALVAGE_HOOK_COMMAND,
} from '../src/worktree-salvage/hook';
import {addLinkedWorktree, initPrimary, write} from './git-fixtures';
import {createSandbox, type Sandbox} from './sandbox';

const CLI = resolve(import.meta.dirname, '..', 'src', 'cli.ts');

const sandboxes: Sandbox[] = [];
function track(): Sandbox {
  const sb = createSandbox();
  sandboxes.push(sb);
  return sb;
}
afterEach(() => {
  while (sandboxes.length > 0) sandboxes.pop()?.cleanup();
});

interface Run {
  code: number;
  stderr: string;
  stdout: string;
}

function run(sb: Sandbox, args: string[], stdin = ''): Run {
  const result = Bun.spawnSync(['bun', CLI, 'worktree-salvage', ...args], {
    cwd: sb.path,
    env: {
      ...process.env,
      NO_COLOR: '1',
      XDG_CONFIG_HOME: join(sb.path, 'config'),
      XDG_DATA_HOME: join(sb.path, 'data'),
    },
    stdin: Buffer.from(stdin),
  });
  return {
    code: result.exitCode,
    stderr: result.stderr.toString(),
    stdout: result.stdout.toString(),
  };
}

function payload(
  cwd: string,
  toolName: string,
  toolInput: Record<string, unknown>,
): string {
  return JSON.stringify({
    cwd,
    hook_event_name: 'PreToolUse',
    session_id: 'test-session',
    tool_input: toolInput,
    tool_name: toolName,
    transcript_path: '/nonexistent/transcript.jsonl',
  });
}

const REMOVE = {action: 'remove', discard_changes: true};
const INSTEAD = 'worktree-retire finish <the worktree>';

/** What each payload must give: 0 passes, 2 blocks. */
const CASES: [string, string, 0 | 2][] = [
  ['keep', payload('/nowhere', 'ExitWorktree', {action: 'keep'}), 0],
  ['another tool', payload('/nowhere', 'Bash', {command: 'ls'}), 0],
  ['[NC-hook-remove] remove', payload('/x', 'ExitWorktree', REMOVE), 2],
  ...[false, null, 'true', undefined].map((said): [string, string, 2] => [
    `[NC-hook-remove] remove, discard_changes ${String(said)}`,
    payload('/x', 'ExitWorktree', {action: 'remove', discard_changes: said}),
    2,
  ]),
  ['[NC-hook-unknown] no action', payload('/x', 'ExitWorktree', {}), 2],
  [
    '[NC-hook-unknown] another action',
    payload('/x', 'ExitWorktree', {action: 'Keep'}),
    2,
  ],
  ['[NC-hook-no-tool] no tool name', '{"tool_input":{"action":"keep"}}', 2],
  ['[NC-hook-json] no JSON', 'not json', 2],
  ['[NC-hook-json] nothing', '', 2],
];

describe('worktree-salvage hook: it refuses every removal (home-base-qxz04.31.7, R1)', () => {
  for (const [name, stdin, code] of CASES) {
    test(`${name}: exit ${code}`, () => {
      const result = run(track(), ['hook'], stdin);
      expect(result.code).toBe(code);
      expect(result.stdout).toBe('');
      if (code === 0) expect(result.stderr).toBe('');
      else expect(result.stderr).toContain(INSTEAD);
    });
  }

  test('a clean, a dirty and an ignored-only worktree are refused alike, and nothing is saved', () => {
    const sb = track();
    const primary = initPrimary(sb, {'.gitignore': 'tmp/\n', 'a.txt': 'a\n'});
    const wt = addLinkedWorktree(primary, join(sb.path, 'linked'), 'linked');
    for (const file of [null, 'tmp/only-here.txt', 'new.txt']) {
      if (file != null) write(wt, file, 'mine\n');
      expect(run(sb, ['hook'], payload(wt, 'ExitWorktree', REMOVE)).code).toBe(
        2,
      );
    }
    expect(existsSync(join(sb.path, 'data'))).toBe(false);
  });

  test('[NC-hook-throws] a hook that cannot run its own code exits 2, not 1', () => {
    const sb = track();
    // stdin is a folder, so reading it fails.
    const result = Bun.spawnSync(
      ['/bin/sh', '-c', `exec bun '${CLI}' worktree-salvage hook < /`],
      {cwd: sb.path},
    );
    expect(result.exitCode).toBe(2);
    expect(result.stderr.toString()).toContain('BLOCKED');
  });

  test('--help prints help, even with a remove payload on stdin', () => {
    const result = run(
      track(),
      ['hook', '--help'],
      payload('/x', 'ExitWorktree', REMOVE),
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('worktree-retire finish');
  });
});

/** The one hook of a printed settings entry. */
interface Printed {
  file: string;
  settings: {
    hooks: {PreToolUse: {hooks: Record<string, unknown>[]; matcher: string}[]};
  };
}

function hookJson(sb: Sandbox): {project: Printed; userLevel: Printed} {
  const result = run(sb, ['hook-json']);
  expect(result.code).toBe(0);
  return JSON.parse(result.stdout) as {project: Printed; userLevel: Printed};
}

function onlyHook(
  printed: Printed,
): Record<string, unknown> & {command: string} {
  const [entry, ...others] = printed.settings.hooks.PreToolUse;
  expect(others).toEqual([]);
  expect(entry?.matcher).toBe('ExitWorktree');
  expect(entry?.hooks.length).toBe(1);
  return entry?.hooks[0] as Record<string, unknown> & {command: string};
}

describe('worktree-salvage hook-json (AC 4)', () => {
  test('[NC-hook-entry] both forms block on failure, and are cut off soon', () => {
    const parsed = hookJson(track());
    for (const [printed, command] of [
      [parsed.project, PROJECT_SALVAGE_HOOK_COMMAND],
      [parsed.userLevel, USER_LEVEL_SALVAGE_HOOK_COMMAND],
    ] as const) {
      expect(onlyHook(printed)).toEqual({
        command,
        onFailure: 'block',
        timeout: 30,
        type: 'command',
      });
    }
    expect(PROJECT_SALVAGE_HOOK_COMMAND).toContain(
      '| bun run justin-sdk worktree-salvage hook || {',
    );
    expect(parsed.project.file).toBe('.claude/settings.json');
    expect(parsed.userLevel.file).toBe('~/.claude/settings.json');
  });
});

/** A PATH with the system tools and no justin-sdk-latest. */
const SYSTEM_PATH = '/usr/bin:/bin';

/**
 * Run a hook command string the way Claude Code does: under `sh -c`, with the
 * payload on stdin, in the project directory.
 */
function runSh(
  command: string,
  options: {path: string; projectDir: string; stdin: string},
): Run {
  const result = Bun.spawnSync(['/bin/sh', '-c', command], {
    cwd: options.projectDir,
    env: {CLAUDE_PROJECT_DIR: options.projectDir, PATH: options.path},
    stdin: Buffer.from(options.stdin),
  });
  return {
    code: result.exitCode,
    stderr: result.stderr.toString(),
    stdout: result.stdout.toString(),
  };
}

/** A project directory under the sandbox, enrolled (a justin-sdk.config.json) or not. */
function projectDir(sb: Sandbox, enrolled: boolean): string {
  const dir = join(sb.path, enrolled ? 'enrolled' : 'unenrolled');
  sb.mkdir(enrolled ? 'enrolled' : 'unenrolled');
  if (enrolled) sb.writeFile('enrolled/justin-sdk.config.json', '{}\n');
  return dir;
}

/**
 * A fake justin-sdk-latest in `<sandbox>/fake-bin` that writes its argv (one
 * per line) and its stdin to files, then exits `exitCode`.
 */
function fakeLauncher(
  sb: Sandbox,
  exitCode: number,
): {argvFile: string; binDir: string; stdinFile: string} {
  const binDir = join(sb.path, 'fake-bin');
  const argvFile = join(sb.path, 'launcher-argv.txt');
  const stdinFile = join(sb.path, 'launcher-stdin.txt');
  sb.writeFile(
    'fake-bin/justin-sdk-latest',
    `#!/bin/sh\nprintf '%s\\n' "$@" > '${argvFile}'\ncat > '${stdinFile}'\nexit ${exitCode}\n`,
  );
  chmodSync(join(binDir, 'justin-sdk-latest'), 0o755);
  return {argvFile, binDir, stdinFile};
}

describe('worktree-salvage hook-json: the printed user-level command under sh (home-base-us739.8)', () => {
  test('the system PATH used below really holds no justin-sdk-latest', () => {
    for (const dir of SYSTEM_PATH.split(':')) {
      expect(existsSync(join(dir, 'justin-sdk-latest'))).toBe(false);
    }
  });

  for (const enrolled of [false, true]) {
    test(`AC 1: no justin-sdk-latest on PATH, ${enrolled ? 'enrolled' : 'unenrolled'} repo: exit 2, one stderr line naming justin-sdk-latest`, () => {
      const sb = track();
      const command = onlyHook(hookJson(sb).userLevel).command;
      const dir = projectDir(sb, enrolled);
      const result = runSh(command, {
        path: SYSTEM_PATH,
        projectDir: dir,
        stdin: payload(dir, 'ExitWorktree', REMOVE),
      });
      expect(result).toEqual({
        code: 2,
        stderr: `${BLOCKED_HEADLINE}: justin-sdk-latest is not on PATH. ${INSTEAD_LINE}\n`,
        stdout: '',
      });
    });
  }

  test('AC 2: a justin-sdk-latest on PATH is invoked with `worktree-salvage hook` and the payload, even in an enrolled repo', () => {
    const sb = track();
    const command = onlyHook(hookJson(sb).userLevel).command;
    const dir = projectDir(sb, true);
    const launcher = fakeLauncher(sb, 0);
    const stdin = payload(dir, 'ExitWorktree', REMOVE);
    const result = runSh(command, {
      path: `${launcher.binDir}:${SYSTEM_PATH}`,
      projectDir: dir,
      stdin,
    });
    expect(result).toEqual({code: 0, stderr: '', stdout: ''});
    expect(existsSync(launcher.argvFile)).toBe(true);
    expect(readFileSync(launcher.argvFile, 'utf8')).toBe(
      'worktree-salvage\nhook\n',
    );
    expect(readFileSync(launcher.stdinFile, 'utf8')).toBe(stdin);
  });

  test('[NC-hook-launcher] home-base-us739.9: a launcher that fails before the hook runs blocks, and its exit code is named', () => {
    const sb = track();
    const command = onlyHook(hookJson(sb).userLevel).command;
    const dir = projectDir(sb, false);
    for (const code of [1, 127]) {
      const launcher = fakeLauncher(sb, code);
      const result = runSh(command, {
        path: `${launcher.binDir}:${SYSTEM_PATH}`,
        projectDir: dir,
        stdin: payload(dir, 'ExitWorktree', REMOVE),
      });
      expect(result.code).toBe(2);
      expect(result.stderr).toContain(
        `justin-sdk-latest worktree-salvage hook exited ${code}.`,
      );
      expect(result.stderr).toContain(INSTEAD);
    }
  });

  test("the hook's own exit 2 comes through the line, so its block still blocks", () => {
    const sb = track();
    const command = onlyHook(hookJson(sb).userLevel).command;
    const dir = projectDir(sb, true);
    const launcher = fakeLauncher(sb, 2);
    const result = runSh(command, {
      path: `${launcher.binDir}:${SYSTEM_PATH}`,
      projectDir: dir,
      stdin: payload(dir, 'ExitWorktree', REMOVE),
    });
    expect(result.code).toBe(2);
    expect(readFileSync(launcher.argvFile, 'utf8')).toBe(
      'worktree-salvage\nhook\n',
    );
  });

  test('[NC-hook-keep] keep passes in both forms while the launcher is missing or fails', () => {
    const sb = track();
    const parsed = hookJson(sb);
    const dir = projectDir(sb, true);
    const {binDir} = fakeLauncher(sb, 1);
    const keep = payload(dir, 'ExitWorktree', {action: 'keep'});
    const said = payload('"action":"keep"', 'ExitWorktree', REMOVE);
    for (const form of [parsed.project, parsed.userLevel]) {
      for (const path of [SYSTEM_PATH, `${binDir}:${SYSTEM_PATH}`]) {
        const {command} = onlyHook(form);
        const at = {path, projectDir: dir};
        expect(runSh(command, {...at, stdin: keep}).code).toBe(0);
        // The same words in a value are no keep.
        expect(runSh(command, {...at, stdin: said}).code).toBe(2);
      }
    }
  });

  test('[NC-hook-nested] an "action" of keep that is not the call’s own goes to the hook, which blocks', () => {
    const sb = track();
    const dir = projectDir(sb, true);
    const {binDir} = fakeLauncher(sb, 1);
    const nested = {...REMOVE, note: {action: 'keep'}};
    for (const input of [nested, {note: {action: 'keep'}, ...REMOVE}]) {
      const result = runSh(onlyHook(hookJson(sb).userLevel).command, {
        path: `${binDir}:${SYSTEM_PATH}`,
        projectDir: dir,
        stdin: payload(dir, 'ExitWorktree', input),
      });
      expect(result.code).toBe(2);
    }
  });
});
