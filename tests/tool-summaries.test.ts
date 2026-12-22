/**
 * The tool summaries (home-base-5igc3.115): `repo-status --help=summary`, and
 * the block session-start builds from every tool a repo lists.
 *
 *  - D2: `--help=<value>` is answered without running the tool. "Exits 0 and
 *    prints something" proves nothing, because the ledger did that too, so a
 *    fake git first in PATH records every call and the log must stay empty.
 *  - D3, D4: the list is the repo's, the off switch is the user's.
 *  - D5: a tool that fails is named, with the reason, in Claude's text and in
 *    Justin's header, and the session still starts.
 *  - D6: every start but a resume. D7: the size limits.
 *
 * Stand-in tools (small sh scripts) prove the list works for more than one.
 *
 * NEGATIVE CONTROLS: `bun run test:tool-summaries:controls` breaks each rule
 * and requires the [NC-…] tests it names to fail.
 */

import type {HookPayload} from '../src/first-prompt';

import {afterEach, describe, expect, test} from 'bun:test';
import {spawnSync} from 'child_process';
import {chmodSync, mkdirSync, readFileSync, writeFileSync} from 'fs';
import {delimiter, dirname, join, resolve} from 'path';

import {REPO_STATE_HOOK_COMMAND} from '../src/base-setup';
import {
  refreshCriticalRulesArtifact,
  refreshSucceeded,
} from '../src/critical-rules-setup';
import {CLAUDE_CODE_HOOK_TEXT_CAP, MIRROR_MAX_LINES} from '../src/hook-output';
import {REPO_STATUS_SUMMARY} from '../src/repo-status/summary';
import {renderConfigSchema} from '../src/sdk-config';
import {
  composeSessionStart,
  runSessionStart,
  SESSION_START_INJECTION_BUDGET,
} from '../src/session-start';
import {setQuiet} from '../src/setup-helpers';
import {afterCompactionContext} from '../src/thread/compact';
import {
  collectToolSummaries,
  composeToolSummaries,
  type ListedTool,
  readToolList,
  runSummary,
  SUMMARY_MAX_CHARS,
  TOOL_SUMMARIES_HEADING,
  type ToolSummariesBlock,
} from '../src/tool-summaries';
import {captureWriteStdout} from './capture-stdout';
import {git} from './git-fixtures';
import {createSandbox, type Sandbox} from './sandbox';

const SDK = resolve(import.meta.dirname, '..');
const HOME_BASE = resolve(SDK, '..', '..');
const CLI = join(SDK, 'src', 'cli.ts');
const STANDALONE = join(SDK, 'src', 'repo-status', 'repo-status.ts');
const SID = '55555555-6666-4777-8888-999999999999';
const HEADER = 'justin-sdk session-start · ';
const RUN_TIMEOUT_MS = 60_000;

const sandboxes: Sandbox[] = [];
afterEach(() => {
  while (sandboxes.length > 0) sandboxes.pop()?.cleanup();
  setQuiet(false);
});

function sandbox(): string {
  const sb = createSandbox();
  sandboxes.push(sb);
  return sb.path;
}

function writeAt(path: string, content: string): string {
  mkdirSync(dirname(path), {recursive: true});
  writeFileSync(path, content);
  return path;
}

function initRepoAt(root: string, files: Record<string, string>): string {
  mkdirSync(root, {recursive: true});
  git(root, ['init', '-q', '-b', 'main', '.']);
  git(root, ['config', 'user.email', 'test@example.com']);
  git(root, ['config', 'user.name', 'Test']);
  for (const [rel, content] of Object.entries(files)) {
    writeAt(join(root, rel), content);
  }
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'init']);
  return root;
}

// ─── repo-status --help=<value> ──────────────────────────────────────────────

interface ToolRun {
  /** Every git call the run made, one argv per line. */
  gitCalls: string[];
  status: null | number;
  stderr: string;
  stdout: string;
}

/** repo-status, both ways it is reached, with a git that records its calls. */
function runRepoStatus(
  form: 'mounted' | 'standalone',
  args: string[],
): ToolRun {
  const box = sandbox();
  const log = writeAt(join(box, 'git.log'), '');
  const fake = writeAt(
    join(box, 'bin', 'git'),
    `#!/bin/sh\necho "$*" >> "${log}"\nexit 1\n`,
  );
  chmodSync(fake, 0o755);
  const command =
    form === 'mounted' ? [CLI, 'repo-status', ...args] : [STANDALONE, ...args];
  const child = spawnSync(process.execPath, command, {
    cwd: box,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${dirname(fake)}${delimiter}${process.env.PATH ?? ''}`,
    },
  });
  return {
    gitCalls: readFileSync(log, 'utf8')
      .split('\n')
      .filter((line) => line !== ''),
    status: child.status,
    stderr: child.stderr,
    stdout: child.stdout,
  };
}

const FORMS = ['mounted', 'standalone'] as const;

describe('repo-status --help=<value> (D2)', () => {
  for (const form of FORMS) {
    test(`the git recorder sees a real ${form} run`, () => {
      expect(runRepoStatus(form, ['status']).gitCalls.length).toBeGreaterThan(
        0,
      );
    });

    test(`[NC-${form}] ${form}: prints the summary, exits 0 and runs no git`, () => {
      for (const args of [['--help=summary'], ['status', '--help=summary']]) {
        const run = runRepoStatus(form, args);
        expect(run.gitCalls).toEqual([]);
        expect(run.stdout).toBe(`${REPO_STATUS_SUMMARY}\n`);
        expect(run.status).toBe(0);
      }
    });

    test(`[NC-refuse] ${form}: any other value exits 2, names summary and runs no git`, () => {
      for (const args of [
        ['--help=other'],
        ['--help='],
        ['status', '--help=true'],
        ['--help=summary', '--help=other'],
      ]) {
        const run = runRepoStatus(form, args);
        expect(run.gitCalls).toEqual([]);
        expect(run.stdout).toBe('');
        expect(run.stderr).toContain('--help=summary');
        expect(run.status).toBe(2);
      }
    });
  }

  test('[NC-real-limit] the summary is within the limit and starts with the tool and has its command', () => {
    expect(REPO_STATUS_SUMMARY.length).toBeLessThanOrEqual(SUMMARY_MAX_CHARS);
    expect(REPO_STATUS_SUMMARY).toStartWith('repo-status ');
    expect(REPO_STATUS_SUMMARY).toContain(
      'Start with: bun run justin-sdk repo-status status <repo> --read-first-only --about <file or word>\n',
    );
  });
});

/**
 * The written part of a help page, above the table of commands and options, as
 * one line. The table is left out: yargs lays it out for the width of the
 * header, which holds the checkout's path, and at some widths that changes the
 * order of its words, not only the spaces.
 */
function writtenHelp(help: string, cwd: string): string {
  const from = help.indexOf('TYPICAL USAGE');
  const to = help.indexOf('\nCommands:', from);
  if (from === -1 || to === -1) throw new Error('the help has a new layout');
  return help
    .slice(from, to)
    .replaceAll(cwd, '<cwd>')
    .replaceAll(/\s+/g, ' ')
    .trim();
}

const SUMMARY_HELP_LINE =
  'repo-status --help=summary what this is and when to use it, briefly ';

describe('plain repo-status --help', () => {
  // The snapshots are the text from BEFORE the summary existed (compared by
  // hand with the output of commit d5eac778). A later change to this help on
  // purpose: run this file with --update-snapshots.
  for (const form of FORMS) {
    test(`[NC-help] ${form}: the earlier text plus one line`, () => {
      const box = sandbox();
      const command =
        form === 'mounted'
          ? [CLI, 'repo-status', '--help']
          : [STANDALONE, '--help'];
      const child = spawnSync(process.execPath, command, {
        cwd: box,
        encoding: 'utf8',
      });
      expect(child.status).toBe(0);
      const text = writtenHelp(child.stdout, box);
      expect(text.split(SUMMARY_HELP_LINE)).toHaveLength(2);
      expect(text.replace(SUMMARY_HELP_LINE, '')).toMatchSnapshot();
    });
  }
});

// ─── stand-in tools ──────────────────────────────────────────────────────────

/** A stand-in tool: an sh script, called the way the setting names one. */
function standIn(dir: string, name: string, body: string): ListedTool {
  const path = writeAt(join(dir, `${name}.sh`), `${body}\n`);
  return {command: ['/bin/sh', path], name};
}

/** Answers only the exact call session-start must make. */
function goodTool(dir: string, name: string, text: string): ListedTool {
  return standIn(
    dir,
    name,
    `[ "$*" = "--help=summary" ] || exit 9\ncat <<'END'\n${text}\nEND`,
  );
}

/**
 * Hangs the way `bun run <script>` would: the tool is a grandchild that keeps
 * the pipe open. It writes its pid, so a test can tell it is gone.
 */
function hangingTool(dir: string): ListedTool {
  return standIn(
    dir,
    'hanger',
    `/bin/sh -c 'echo $$ > "${join(dir, 'hanger.pid')}"; sleep 20; :' &\nwait`,
  );
}

function pidIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('runSummary: a tool that fails says how (D5)', () => {
  const runIn = async (
    dir: string,
    tool: ListedTool,
    timeoutMs = 10_000,
  ): ReturnType<typeof runSummary> =>
    await runSummary(tool, {cwd: dir, env: process.env, timeoutMs});

  test('a good tool is called with exactly --help=summary, and its text is kept', async () => {
    const dir = sandbox();
    expect(await runIn(dir, goodTool(dir, 'alpha', 'alpha shows A.'))).toEqual({
      kind: 'printed',
      name: 'alpha',
      text: 'alpha shows A.',
    });
  });

  test('[NC-exit] a non-zero exit, with its first stderr line and not the `$` echo of bun run', async () => {
    const dir = sandbox();
    const tool = standIn(
      dir,
      'crasher',
      `echo 'half an answer'\necho '$ bun crasher.ts' >&2\necho 'no such flag' >&2\nexit 3`,
    );
    expect(await runIn(dir, tool)).toEqual({
      kind: 'failed',
      name: 'crasher',
      reason: 'exit 3: no such flag',
    });
  });

  test('[NC-hang] a hang is cut at the limit, and its whole process group with it', async () => {
    const dir = sandbox();
    const started = Date.now();
    const run = await runIn(dir, hangingTool(dir), 1_000);
    expect(run).toEqual({
      kind: 'failed',
      name: 'hanger',
      reason: 'no answer in 1 seconds',
    });
    expect(Date.now() - started).toBeLessThan(5_000);
    const pid = Number(readFileSync(join(dir, 'hanger.pid'), 'utf8').trim());
    expect(pid).toBeGreaterThan(1);
    // The kill is sent, not awaited: give the system a moment to end it.
    for (let i = 0; i < 40 && pidIsAlive(pid); i += 1) await Bun.sleep(50);
    expect(pidIsAlive(pid)).toBe(false);
  });

  test('[NC-empty] printing nothing, or only blank lines, is a failure', async () => {
    const dir = sandbox();
    expect(await runIn(dir, standIn(dir, 'mute', 'echo; echo'))).toEqual({
      kind: 'failed',
      name: 'mute',
      reason: 'it printed nothing',
    });
  });

  test('[NC-long] 600 characters pass and 601 do not', async () => {
    const dir = sandbox();
    const at = 'x'.repeat(SUMMARY_MAX_CHARS);
    expect((await runIn(dir, goodTool(dir, 'at', at))).kind).toBe('printed');
    expect(await runIn(dir, goodTool(dir, 'over', `${at}x`))).toEqual({
      kind: 'failed',
      name: 'over',
      reason: 'it printed 601 characters, over the limit of 600',
    });
  });

  test('a command that does not exist', async () => {
    const dir = sandbox();
    const run = await runIn(dir, {
      command: [join(dir, 'absent')],
      name: 'gone',
    });
    expect(run).toMatchObject({kind: 'failed', name: 'gone'});
    expect(run.kind === 'failed' ? run.reason : '').toContain('did not start');
  });
});

// ─── the setting ─────────────────────────────────────────────────────────────

const TWO_TOOLS: ListedTool[] = [
  {command: ['a'], name: 'alpha'},
  {command: ['b', 'c'], name: 'beta'},
];

describe('readToolList: the repo lists, the user can switch off (D3, D4)', () => {
  /** A project config and a user config; a string is written as it is. */
  function configs(
    project: unknown,
    user: unknown = null,
  ): Parameters<typeof readToolList>[0] {
    const box = sandbox();
    const textOf = (value: unknown): string =>
      typeof value === 'string'
        ? value
        : JSON.stringify({componentConfig: {'tool-summaries': value}});
    if (project != null) {
      writeAt(join(box, 'repo', 'justin-sdk.config.json'), textOf(project));
    }
    if (user != null) {
      writeAt(join(box, 'config', 'justin-sdk', 'config.json'), textOf(user));
    }
    return {
      env: {XDG_CONFIG_HOME: join(box, 'config')},
      projectRoot: join(box, 'repo'),
    };
  }

  test('the listed tools, in order', () => {
    expect(readToolList(configs({tools: TWO_TOOLS}))).toEqual({
      kind: 'listed',
      switchProblem: null,
      tools: TWO_TOOLS,
    });
  });

  test('no file, no key, no list and an empty list are all "none"', () => {
    for (const project of [null, '{}', {enabled: true}, {tools: []}]) {
      expect(readToolList(configs(project))).toEqual({kind: 'none'});
    }
  });

  test('[NC-off] the user-level false wins, over a list and over a project true', () => {
    for (const project of [
      {tools: TWO_TOOLS},
      {enabled: true, tools: TWO_TOOLS},
    ]) {
      expect(readToolList(configs(project, {enabled: false}))).toEqual({
        kind: 'off',
      });
    }
  });

  test('a project false is off there, and a user true does not undo it', () => {
    expect(
      readToolList(
        configs({enabled: false, tools: TWO_TOOLS}, {enabled: true}),
      ),
    ).toEqual({kind: 'off'});
  });

  test('a list in the user file is not read: the list is the repo’s', () => {
    expect(readToolList(configs(null, {tools: TWO_TOOLS}))).toEqual({
      kind: 'none',
    });
  });

  test('[NC-unreadable] a list that cannot be read is said, never "none"', () => {
    for (const project of [
      '{not json',
      {tools: 'repo-status'},
      {tools: [{name: 'alpha'}]},
      {tools: [{command: [], name: 'alpha'}]},
      {tools: [{command: ['a'], name: ''}]},
      ['repo-status'],
    ]) {
      const read = readToolList(configs(project));
      expect(read.kind).toBe('unreadable');
      expect(read.kind === 'unreadable' ? read.reason : '').toContain(
        'justin-sdk.config.json',
      );
    }
  });

  test('[NC-switch] an off switch that cannot be read leaves the block on and is said', () => {
    for (const user of ['{not json', {enabled: 'false'}]) {
      const read = readToolList(configs({tools: TWO_TOOLS}, user));
      expect(read).toMatchObject({kind: 'listed', tools: TWO_TOOLS});
      expect(read.kind === 'listed' ? read.switchProblem : null).toContain(
        'config.json',
      );
    }
  });

  test('config schema documents both keys, with their defaults', () => {
    const lines = renderConfigSchema({projectRoot: sandbox()}).split('\n');
    const line = (key: string): string =>
      lines.find((each) =>
        each.trimStart().startsWith(`componentConfig.tool-summaries.${key} `),
      ) ?? '';
    expect(line('enabled')).toContain('default true');
    expect(line('tools')).toContain('default []');
  });
});

// ─── session-start ───────────────────────────────────────────────────────────

const PROJECT_SETTINGS = JSON.stringify({
  hooks: {
    UserPromptSubmit: [
      {hooks: [{command: REPO_STATE_HOOK_COMMAND, type: 'command'}]},
    ],
  },
});

const PLAIN_RULES = {
  'src/rules/alpha.md': '# Alpha\n\nALPHA_RULE',
  'src/rules/index.md': '@./alpha.md',
};

function promptsFixture(files: Record<string, string> = PLAIN_RULES): string {
  return initRepoAt(join(sandbox(), 'prompts'), files);
}

/**
 * An enrolled repo whose first prompt is armed. With `ownRules` it carries its
 * own rules artifact, like home-base, so no rule text goes to Claude.
 */
function enrolledRepo(options: {
  ownRules: boolean;
  prompts: string;
  tools: ListedTool[] | null;
}): string {
  const config = {
    componentConfig:
      options.tools == null ? {} : {'tool-summaries': {tools: options.tools}},
    components: options.ownRules
      ? ['base-setup', 'critical-rules-setup']
      : ['base-setup'],
  };
  const repo = initRepoAt(join(sandbox(), 'repo'), {
    '.claude/settings.json': PROJECT_SETTINGS,
    'justin-sdk.config.json': JSON.stringify(config),
    'package.json': JSON.stringify({
      dependencies: {'react-native': '*'},
      name: 'fixture',
    }),
  });
  if (options.ownRules) {
    setQuiet(true);
    const outcome = refreshCriticalRulesArtifact(repo, {
      promptsDir: options.prompts,
    });
    if (!refreshSucceeded(outcome)) throw new Error(outcome.message);
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-qm', 'add rules artifact']);
  }
  return repo;
}

interface Started {
  forClaude: string;
  /** The first line of what Justin sees. */
  header: string;
  stdout: string;
  systemMessage: string;
}

/** The environment of one session-start run: every state dir in a sandbox. */
function startEnv(
  repo: string,
  prompts: string,
  userConfig: unknown,
): Record<string, string> {
  const box = sandbox();
  // A stamped user-level rules file, so only the conditional rules are Claude's.
  writeAt(
    join(box, 'home', '.claude', 'rules', 'justin-sdk', 'critical-rules.md'),
    '<!-- justin-sdk rules · v0.0.1 · commit 000000000000 · content 000000000000 -->\n\n# Critical Rules\n',
  );
  if (userConfig != null) {
    writeAt(
      join(box, 'config', 'justin-sdk', 'config.json'),
      JSON.stringify(userConfig),
    );
  }
  return {
    CLAUDE_CODE_REMOTE: '',
    CLAUDE_PROJECT_DIR: repo,
    HOME: join(box, 'home'),
    JSDK_PRIME_PRETTIER: '0',
    JSDK_PROMPTS_DIR: prompts,
    JUSTIN_SDK_COMPACT_TRIAL: '',
    JUSTIN_SDK_COMPACT_TRIAL_OF: '',
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_THREADS_STATE_DIR: join(box, 'threads'),
    XDG_CONFIG_HOME: join(box, 'config'),
    XDG_STATE_HOME: join(box, 'state'),
  };
}

function startedFrom(raw: string): Started {
  // Doctor prints how long it took; nothing else differs between runs.
  const stdout = raw.replace(/\[\d+ms\]/g, '[Nms]');
  const parsed = JSON.parse(stdout) as {
    hookSpecificOutput?: {additionalContext?: string};
    systemMessage?: string;
  };
  const systemMessage = parsed.systemMessage ?? '';
  return {
    forClaude: parsed.hookSpecificOutput?.additionalContext ?? '',
    header:
      systemMessage.split('\n').find((line) => line.startsWith(HEADER)) ?? '',
    stdout,
    systemMessage,
  };
}

function payloadFor(source: null | string): HookPayload {
  return {
    hook_event_name: 'SessionStart',
    session_id: SID,
    ...(source == null ? {} : {source}),
  };
}

/** One in-process session-start run. */
async function start(
  repo: string,
  prompts: string,
  options: {
    addition?: string;
    payload?: HookPayload | null;
    userConfig?: unknown;
  } = {},
): Promise<Started> {
  const vars = startEnv(repo, prompts, options.userConfig ?? null);
  const saved = Object.fromEntries(
    Object.keys(vars).map((key) => [key, process.env[key]]),
  );
  Object.assign(process.env, vars);
  const out: string[] = [];
  const capture = captureWriteStdout((text) => out.push(text));
  try {
    await runSessionStart({
      compactAddition: () =>
        Promise.resolve({
          forClaude: options.addition ?? null,
          forJustin: null,
        }),
      compactionStart: () => Promise.resolve({forJustin: null}),
      cwd: repo,
      payload:
        options.payload === undefined ? payloadFor('startup') : options.payload,
    });
  } finally {
    capture.mockRestore();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  return startedFrom(out.join(''));
}

/** The real CLI, as the hook runs it. */
function startCli(
  repo: string,
  prompts: string,
): {started: Started; status: null | number} {
  const child = spawnSync(process.execPath, [CLI, 'session-start'], {
    cwd: repo,
    encoding: 'utf8',
    env: {...process.env, ...startEnv(repo, prompts, null)},
    input: JSON.stringify(payloadFor('startup')),
  });
  return {started: startedFrom(child.stdout), status: child.status};
}

function twoGoodTools(): ListedTool[] {
  const dir = sandbox();
  return [
    goodTool(dir, 'alpha', 'alpha shows A.\nStart with: alpha now'),
    goodTool(dir, 'beta', 'beta shows B.'),
  ];
}

const TWO_GOOD_BLOCK = `${TOOL_SUMMARIES_HEADING}\n\nalpha shows A.\nStart with: alpha now\n\nbeta shows B.`;

describe('session-start with a list of tools', () => {
  test(
    'Claude gets each tool’s own text in the listed order, and Justin the same text',
    async () => {
      const prompts = promptsFixture();
      const repo = enrolledRepo({
        ownRules: true,
        prompts,
        tools: twoGoodTools(),
      });
      const started = await start(repo, prompts);
      expect(started.forClaude).toBe(TWO_GOOD_BLOCK);
      expect(started.systemMessage).toContain(TWO_GOOD_BLOCK);
      // Nothing failed, so the header says nothing about the tools.
      expect(started.header).not.toContain('tool summar');
    },
    RUN_TIMEOUT_MS,
  );

  test(
    '[NC-header] [NC-claude] through the real CLI: every way to fail is named in both texts, and it exits 0',
    () => {
      const dir = sandbox();
      const prompts = promptsFixture();
      const tools = [
        goodTool(dir, 'alpha', 'alpha shows A.'),
        standIn(dir, 'crasher', `echo 'no such flag' >&2\nexit 3`),
        hangingTool(dir),
        standIn(dir, 'mute', ':'),
        goodTool(dir, 'chatty', 'y'.repeat(700)),
        {command: [join(dir, 'absent')], name: 'gone'},
      ];
      const {started, status} = startCli(
        enrolledRepo({ownRules: true, prompts, tools}),
        prompts,
      );
      expect(status).toBe(0);
      const failures = [
        ['crasher', 'exit 3: no such flag'],
        ['hanger', 'no answer in 5 seconds'],
        ['mute', 'it printed nothing'],
        ['chatty', 'it printed 700 characters, over the limit of 600'],
        ['gone', 'it did not start'],
      ] as const;
      for (const [name, reason] of failures) {
        expect(started.forClaude).toContain(
          `${name} is one of them, but its summary failed: ${reason}`,
        );
        expect(started.header).toContain(
          `⚠️ tool summary FAILED: ${name} (${reason}`,
        );
      }
      // The good one is untouched, and doctor still reported.
      expect(started.forClaude).toContain('\n\nalpha shows A.\n\n');
      expect(started.forClaude).not.toContain('yyy');
      expect(started.systemMessage).toContain('Ran ');
    },
    RUN_TIMEOUT_MS,
  );

  test(
    '[NC-starts] [NC-resume] every start but a resume gets the block (D6)',
    async () => {
      const prompts = promptsFixture();
      const repo = enrolledRepo({
        ownRules: true,
        prompts,
        tools: twoGoodTools(),
      });
      for (const payload of [
        payloadFor('startup'),
        payloadFor('clear'),
        payloadFor('compact'),
        payloadFor('something-new'),
        payloadFor(null),
        null,
      ]) {
        expect((await start(repo, prompts, {payload})).forClaude).toContain(
          TWO_GOOD_BLOCK,
        );
      }
      const resumed = await start(repo, prompts, {
        payload: payloadFor('resume'),
      });
      expect(resumed.forClaude).toBe('');
      expect(resumed.systemMessage).not.toContain('alpha shows A.');
    },
    RUN_TIMEOUT_MS,
  );

  test(
    '[NC-off] the user-level false prints exactly what a repo with no list prints',
    async () => {
      const prompts = promptsFixture();
      const tools = twoGoodTools();
      const listed = enrolledRepo({ownRules: true, prompts, tools});
      const off = await start(listed, prompts, {
        userConfig: {componentConfig: {'tool-summaries': {enabled: false}}},
      });
      const plain = enrolledRepo({ownRules: true, prompts, tools: null});
      const none = await start(plain, prompts);
      expect(none.forClaude).toBe('');
      expect(none.stdout).not.toContain('tool summar');
      expect(off.stdout.replaceAll(listed, plain)).toBe(none.stdout);
      expect((await start(listed, prompts)).forClaude).toBe(TWO_GOOD_BLOCK);
    },
    RUN_TIMEOUT_MS,
  );

  test(
    '[NC-said] a broken list is said to Claude and to Justin, and the session starts',
    async () => {
      const prompts = promptsFixture();
      const repo = enrolledRepo({
        ownRules: true,
        prompts,
        tools: [{name: 'alpha'} as unknown as ListedTool],
      });
      const started = await start(repo, prompts);
      expect(started.forClaude).toContain('tool summaries could not be read');
      expect(started.header).toContain('⚠️ tool summaries: could not be read');
    },
    RUN_TIMEOUT_MS,
  );
});

// ─── size ────────────────────────────────────────────────────────────────────

describe('the size of the output (D7)', () => {
  test(
    '[NC-cap] rules, two full summaries and the compaction addition stay under the hook cap',
    async () => {
      const count = 60;
      const names = Array.from({length: count}, (_, i) => `rn-${i + 10}`);
      const prompts = promptsFixture({
        ...PLAIN_RULES,
        'src/rules/index.md': ['alpha', ...names]
          .map((name) => `@./${name}.md`)
          .join('\n\n'),
        ...Object.fromEntries(
          names.map((name) => [
            `src/rules/${name}.md`,
            `---\nincludeIf: [isReactNative]\n---\n\n# ${name}\n\n${'r'.repeat(180)}`,
          ]),
        ),
      });
      const dir = sandbox();
      const full = 's'.repeat(SUMMARY_MAX_CHARS);
      const tools = ['alpha', 'beta'].map((name) => goodTool(dir, name, full));
      const block = composeToolSummaries(
        ['alpha', 'beta'].map((name) => ({kind: 'printed', name, text: full})),
      ).forClaude;
      // The real addition's text, for a transcript in a deeply nested project.
      const addition = afterCompactionContext({
        number: 12,
        transcriptPath: `/Users/someone/.claude/projects/${'-a-long-project-folder'.repeat(10)}/${SID}.jsonl`,
        when: 'Monday 2026-12-21 at 4:45pm Pacific Time',
      });

      const without = await start(
        enrolledRepo({ownRules: false, prompts, tools: null}),
        prompts,
      );
      const {forClaude, header} = await start(
        enrolledRepo({ownRules: false, prompts, tools}),
        prompts,
        {addition, payload: payloadFor('compact')},
      );

      // What makes this test mean something: the rules alone already fill the
      // budget, so the block fits only because rule modules gave way to it.
      expect(without.forClaude.length).toBeGreaterThan(
        SESSION_START_INJECTION_BUDGET - block.length,
      );
      expect(
        without.forClaude.length + block.length + addition.length,
      ).toBeGreaterThan(CLAUDE_CODE_HOOK_TEXT_CAP);
      expect(forClaude).toContain(block);
      expect(forClaude).toEndWith(addition);
      expect(forClaude).toContain('📋 Justin');
      expect(header).toContain('left out to stay under');
      expect(forClaude.length).toBeLessThanOrEqual(CLAUDE_CODE_HOOK_TEXT_CAP);
    },
    RUN_TIMEOUT_MS,
  );

  test(
    '[NC-full-text] the command for the rest of a cut mirror is true of what was cut',
    () => {
      const prompts = promptsFixture();
      const env = startEnv('unused', prompts, null);
      const saved = {
        home: process.env.HOME,
        prettier: process.env.JSDK_PRIME_PRETTIER,
        prompts: process.env.JSDK_PROMPTS_DIR,
      };
      process.env.HOME = env.HOME;
      process.env.JSDK_PRIME_PRETTIER = '0';
      process.env.JSDK_PROMPTS_DIR = prompts;
      try {
        const toolSummaries: ToolSummariesBlock = {
          forClaude: 'one\n'.repeat(MIRROR_MAX_LINES + 5),
          problems: [],
        };
        const compose = (ownRules: boolean, armed: boolean): string | null =>
          composeSessionStart(enrolledRepo({ownRules, prompts, tools: null}), {
            firstPrompt: armed ? {ok: true} : {error: 'test', ok: false},
            toolSummaries,
            userLevel: false,
          }).fullTextCommand;
        // Only the summaries: no command prints them all, and a rules command
        // would send Justin to text Claude never got.
        expect(compose(true, true)).toBeNull();
        expect(compose(true, false)).toContain('repo-state');
        expect(compose(false, true)).toContain('prime --partition conditional');
      } finally {
        for (const [key, value] of [
          ['HOME', saved.home],
          ['JSDK_PRIME_PRETTIER', saved.prettier],
          ['JSDK_PROMPTS_DIR', saved.prompts],
        ] as const) {
          if (value == null) delete process.env[key];
          else process.env[key] = value;
        }
      }
    },
    RUN_TIMEOUT_MS,
  );
});

// ─── home-base's own setting ─────────────────────────────────────────────────

describe('home-base’s justin-sdk.config.json', () => {
  test(
    '[NC-home-base] a new session gets what repo-status itself prints, and no more than 1,200 characters',
    async () => {
      const block = await collectToolSummaries({
        env: {...process.env, XDG_CONFIG_HOME: join(sandbox(), 'config')},
        projectRoot: HOME_BASE,
      });
      expect(block).toEqual({
        forClaude: `${TOOL_SUMMARIES_HEADING}\n\n${REPO_STATUS_SUMMARY}`,
        problems: [],
      });

      const {started, status} = startCli(HOME_BASE, promptsFixture());
      expect(status).toBe(0);
      expect(started.forClaude).toBe(block?.forClaude ?? 'no block');
      expect(started.forClaude.length).toBeLessThan(1_200);
      expect(started.systemMessage.length).toBeLessThan(
        CLAUDE_CODE_HOOK_TEXT_CAP,
      );
    },
    RUN_TIMEOUT_MS,
  );
});
