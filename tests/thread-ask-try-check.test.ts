/**
 * `thread ask` sends back a P0 that only asks Justin to try finished work
 * (home-base-5igc3.139.1): the switch, the refusal, `--anyway` and the order of
 * the three checks. Which questions it is about is
 * thread-ask-try-matcher.test.ts.
 *
 * Every question here is made up. Real br in a scratch repo, with its own
 * config, threads state and data folders, so no real question is touched.
 */

import type {Sandbox} from './sandbox';

import {afterEach, describe, expect, spyOn, test} from 'bun:test';
import {mkdirSync, writeFileSync} from 'fs';
import {join} from 'path';

import {brList, runBr} from '../src/beads/br';
import {PLAIN_STYLE} from '../src/cli-style';
import {
  type AskInput,
  describeAskOutcome,
  fileAsk,
  runThreadAsk,
  type ThreadAskOutcome,
} from '../src/thread/ask';
import {parseAsk} from '../src/thread/ask-format';
import {ANYWAY_PLACEHOLDER} from '../src/thread/ask-permission-refusal';
import {COMPACT_QUESTION} from '../src/thread/compact';
import {resolveThreadConfig} from '../src/thread/config';
import {ensureSessionBead} from '../src/thread/session-bead';
import {resolveTryCheckConfig} from '../src/thread/try-check-knob';
import {initRepo} from './git-fixtures';
import {needBr} from './pinned-br';
import {createSandbox} from './sandbox';

const SESSION = '5e551011-aaaa-4bbb-8ccc-0123456789ad';
const TRY = 'Try the new lantern app on your iPhone and tell me what happened';
const CLI = join(import.meta.dirname, '..', 'src', 'cli.ts');
const ON = {tryCheck: {enabled: true}};

const sandboxes: Sandbox[] = [];
const spies: {mockRestore: () => void}[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  for (const sb of sandboxes.splice(0)) sb.cleanup();
});

interface World {
  env: Record<string, string | undefined>;
  repo: string;
  userConfig: string;
}

/** A scratch repo; `user` and `project` are the thread blocks of the configs. */
function world(
  user: Record<string, unknown> = {},
  project: Record<string, unknown> = {},
): World {
  needBr();
  const sb = createSandbox();
  sandboxes.push(sb);
  const xdg = join(sb.path, 'xdg');
  mkdirSync(join(xdg, 'justin-sdk'), {recursive: true});
  const userConfig = join(xdg, 'justin-sdk', 'config.json');
  writeFileSync(userConfig, JSON.stringify({componentConfig: {thread: user}}));
  const repo = initRepo(sb, 'ask-repo', {
    'justin-sdk.config.json': JSON.stringify({
      componentConfig: {
        thread: {enabled: true, sessionBeads: true, ...project},
      },
    }),
    'package.json': JSON.stringify({
      name: 'ask-repo',
      scripts: {'justin-sdk': `${process.execPath} ${CLI}`},
    }),
  });
  const init = runBr(repo, ['init', '--prefix', 't', '-q']);
  if (!init.ok) throw new Error(`br init failed: ${init.reason ?? '?'}`);
  const env = {
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CLAUDE_CODE_SESSION_ID: SESSION,
    CMUX_SURFACE_ID: undefined,
    CMUX_WORKSPACE_ID: undefined,
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state'),
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'no-transcripts'),
    NO_COLOR: '1',
    XDG_CONFIG_HOME: xdg,
    XDG_DATA_HOME: join(sb.path, 'data'),
  };
  const filed = ensureSessionBead({
    cwd: repo,
    env,
    firstPrompt: {at: '2026-10-11T09:00:00.000Z', text: 'Build the lantern'},
    now: new Date('2026-10-11T09:00:01.000Z'),
    sessionId: SESSION,
  });
  if (filed.kind !== 'created') throw new Error(filed.detail);
  return {env, repo, userConfig};
}

const ASK: AskInput = {
  approve: false,
  context: ['It is built and tested.'],
  default: null,
  do: true,
  header: 'Lantern',
  options: [],
  priority: '0',
  question: TRY,
  recommend: null,
};

function options(w: World, extra: Partial<Parameters<typeof fileAsk>[0]> = {}) {
  return {
    ...ASK,
    cwd: w.repo,
    env: w.env,
    sessionId: null,
    style: PLAIN_STYLE,
    to: null,
    ...extra,
  };
}

function questions(w: World) {
  const listed = brList({cwd: w.repo}, {all: true, types: ['question']});
  if (listed.kind !== 'ok') throw new Error('br list failed');
  return listed.issues;
}

function filedOf(outcome: ThreadAskOutcome) {
  if (outcome.kind !== 'filed') throw new Error(outcome.kind);
  return outcome;
}

function captureErrors(): string[] {
  const lines: string[] = [];
  spies.push(
    spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      lines.push(args.join(' '));
    }),
    spyOn(console, 'log').mockImplementation(() => undefined),
  );
  return lines;
}

/** A command, in the shell a session has. */
function shell(w: World, command: string) {
  const run = Bun.spawnSync(['/bin/zsh', '-f', '-c', command], {
    cwd: w.repo,
    env: Object.fromEntries(
      Object.entries({...process.env, ...w.env}).filter(
        (entry): entry is [string, string] => entry[1] != null,
      ),
    ),
    stdin: 'ignore',
  });
  return {
    code: run.exitCode,
    stderr: run.stderr.toString(),
    stdout: run.stdout.toString(),
  };
}

const never = () => {
  throw new Error('the check was asked');
};

describe('the switch', () => {
  test('off by default, and either file turns it on or off', () => {
    const resolve = (user?: unknown, project?: unknown) =>
      resolveTryCheckConfig(
        [
          {name: 'user', section: user},
          {name: 'project', section: project},
        ],
        [],
      );
    expect(resolve()).toEqual({
      enabled: false,
      enabledSource: 'default',
      unknown: null,
    });
    expect(resolve({enabled: true}).enabled).toBe(true);
    expect(resolve(undefined, {enabled: true}).enabledSource).toBe('project');
    expect(resolve({enabled: true}, {enabled: false}).enabled).toBe(false);
    const problems: string[] = [];
    const bad = resolveTryCheckConfig(
      [{name: 'user', section: {enabled: 'yes'}}],
      problems,
    );
    expect(bad.unknown).toContain('thread.tryCheck.enabled in the user');
    expect(problems).toHaveLength(1);
  });

  test('absent or false, the question is filed as before and the check is never asked', async () => {
    const off = {enabled: false};
    // The permission check's own switch does not turn this one on (T2).
    for (const user of [
      {},
      {tryCheck: off},
      {permissionCheck: {enabled: true}},
    ]) {
      const w = world(user);
      const errors = captureErrors();
      const outcome = filedOf(
        await fileAsk(options(w, {anyway: 'a reason', tryAskedFor: never})),
      );
      expect(outcome.fields.context).toEqual([...ASK.context]);
      expect(outcome.tryCheckNotRun).toBeNull();
      expect(await runThreadAsk(options(w))).toBe(0);
      expect(errors).toEqual([]);
      for (const spy of spies.splice(0)) spy.mockRestore();
      const filed = questions(w);
      expect(filed).toHaveLength(2);
      for (const issue of filed) {
        expect(issue.labels).not.toContain('asked-anyway');
      }
    }
  });

  test('on, read from the user file and from the repo file', () => {
    for (const w of [world(ON), world({}, ON)]) {
      const config = resolveThreadConfig({cwd: w.repo, env: w.env});
      expect(config.tryCheck.enabled).toBe(true);
      expect(config.permissionCheck.enabled).toBe(false);
    }
  });
});

describe('a P0 that only asks him to try finished work', () => {
  test('exit 2, nothing filed, why, what to do instead and how to file it anyway', async () => {
    const w = world(ON);
    for (const extra of [{}, {do: false}, {approve: true, do: false}]) {
      const outcome = await fileAsk(options(w, extra));
      expect(outcome.kind).toBe('onlyToTry');
      const {exitCode, lines} = describeAskOutcome(outcome, PLAIN_STYLE);
      const text = lines.join('\n');
      expect(exitCode).toBe(2);
      expect(text).toContain('nothing was filed');
      expect(text).toContain('then nothing is blocked');
      expect(text).toContain('Ship it, if it is not shipped yet');
      expect(text).toContain('what to try and where to find it');
      expect(text).toContain('If something still cannot move without him');
      expect(text).toContain(`--anyway '${ANYWAY_PLACEHOLDER}'`);
    }
    expect(questions(w)).toHaveLength(0);
  });

  test('P1 to P4, a choice, and any other P0 are filed with no word from it', async () => {
    const w = world(ON);
    const errors = captureErrors();
    const later = {default: 'I go on.'};
    for (const extra of [
      {...later, priority: '1'},
      {...later, priority: '3'},
      {priority: '4'},
      {options: ['It works: good', 'It does not: I fix it']},
      {question: 'Sign in to the garden page, then tell me it worked'},
      {question: COMPACT_QUESTION},
    ]) {
      expect(await runThreadAsk(options(w, extra))).toBe(0);
    }
    expect(errors).toEqual([]);
    expect(questions(w)).toHaveLength(6);
  });

  test('what it says to file in place of it is accepted: --do, --priority 3 and --default', async () => {
    const w = world(ON);
    const refusal = describeAskOutcome(await fileAsk(options(w)), PLAIN_STYLE);
    const text = refusal.lines.join('\n');
    expect(text).toContain('with --do, --priority 3 and --default');
    const run = shell(
      w,
      `bun run justin-sdk thread ask '${TRY}' --do --priority 3 --default 'It stays as it is.'`,
    );
    expect(run.stderr).not.toContain('refused');
    expect(run.code).toBe(0);
    expect(questions(w).map((issue) => issue.priority)).toEqual([3]);
  });
});

describe('--anyway', () => {
  test('the printed command, pasted: refused as it stands, and with a reason it files the whole question', async () => {
    const w = world(ON);
    const context = [
      "It's short; run `lantern` with $HOME set.",
      '- "quoted" * and !bang',
    ];
    // `do` and `approve` are two forms, so one paste each.
    for (const [index, form] of (['do', 'approve'] as const).entries()) {
      const outcome = await fileAsk(
        options(w, {approve: form === 'approve', context, do: form === 'do'}),
      );
      if (outcome.kind !== 'onlyToTry') throw new Error(outcome.kind);
      const printed = describeAskOutcome(outcome, PLAIN_STYLE)
        .lines.join('\n')
        .split('\n')
        .find((line) => line.trimStart().startsWith('bun run justin-sdk'));
      expect(printed?.trim()).toBe(outcome.command);

      const unedited = shell(w, outcome.command);
      expect(unedited.stderr).toContain('--anyway still holds the placeholder');
      expect(unedited.code).toBe(2);
      expect(questions(w)).toHaveLength(index);

      const run = shell(
        w,
        outcome.command.replace(ANYWAY_PLACEHOLDER, 'nothing else is left'),
      );
      expect(run.stderr).not.toContain('refused');
      expect(run.code).toBe(0);
      expect(questions(w)).toHaveLength(index + 1);
    }
    const forms = questions(w).map((issue) => {
      expect(issue.title).toBe(TRY);
      expect(issue.priority).toBe(0);
      expect(issue.labels).toContain('asked-anyway');
      const parsed = parseAsk(issue.description ?? null);
      if (!parsed.ok) throw new Error(parsed.reason);
      expect(parsed.ask.context).toEqual([
        'Trying finished work normally needs no question. Why this one is asked: nothing else is left',
        ...context,
      ]);
      expect(parsed.ask.header).toBe(ASK.header);
      return parsed.ask.form;
    });
    expect(forms.sort()).toEqual(['approve', 'do']);
  });

  test('on a question no check would refuse, it changes nothing', async () => {
    const w = world({...ON, permissionCheck: {enabled: true}});
    const outcome = filedOf(
      await fileAsk(
        options(w, {anyway: 'a reason', question: 'Water the garden'}),
      ),
    );
    expect(outcome.fields.context).toEqual([...ASK.context]);
    expect(questions(w)[0]?.labels).not.toContain('asked-anyway');
  });
});

describe('the order: permission, then this one, then the change check', () => {
  const fires = {
    changeAskedFor: () => 'merge' as const,
    permissionAskedFor: () => 'merge' as const,
    tryAskedFor: () => 'try' as const,
  };

  test('each speaks alone, and one reason answers the first two', async () => {
    const w = world({...ON, permissionCheck: {enabled: true}});
    const ask = {approve: true, do: false, ...fires};
    const passes = {permissionAskedFor: () => null};
    const kinds = [
      await fileAsk(options(w, ask)),
      await fileAsk(options(w, {...ask, ...passes})),
      await fileAsk(options(w, {...ask, anyway: 'a reason'})),
    ].map((outcome) => outcome.kind);
    expect(kinds).toEqual([
      'permissionNotNeeded',
      'onlyToTry',
      'changeNotNamed',
    ]);
    expect(questions(w)).toHaveLength(0);

    const both = filedOf(
      await fileAsk(
        options(w, {...ask, anyway: 'a reason', noChange: 'It is an app.'}),
      ),
    );
    expect(both.fields.context).toHaveLength(ASK.context.length + 2);
    expect(both.fields.context[0]).toContain('Merging, pushing');
    expect(both.fields.context[0]).toContain('a reason');
    expect(questions(w)[0]?.labels).toContain('asked-anyway');
  });
});

describe('the check fails open', () => {
  test('a config that cannot be read files the question, and one line names every check that did not run', async () => {
    const w = world(ON);
    writeFileSync(w.userConfig, '{ not json');
    const errors = captureErrors();
    expect(await runThreadAsk(options(w))).toBe(0);
    expect(questions(w)).toHaveLength(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(
      'the permission check did not run, nor did the try check, so the question was filed unchecked: ',
    );
    expect(errors[0]).toContain('not valid JSON');
    expect(errors[0]).not.toContain('\n');
  });

  test('a throw in the check does the same', async () => {
    const w = world(ON);
    const errors = captureErrors();
    expect(await runThreadAsk(options(w, {tryAskedFor: never}))).toBe(0);
    expect(questions(w)).toHaveLength(1);
    expect(errors).toEqual([
      'thread ask: the try check did not run, so the question was filed unchecked: the check was asked',
    ]);
  });
});

test('--help and the config schema say what it does, that it is off, and the off switch', () => {
  // Collapsed: yargs wraps piped help at a width set by the checkout's path.
  const read = (args: string) =>
    shell(world(), `bun run justin-sdk ${args}`).stdout.replace(/\s+/g, ' ');
  const help = read('thread ask --help');
  expect(help).toContain('TRY CHECK (OFF BY DEFAULT');
  expect(help).toContain('componentConfig.thread.tryCheck.enabled');
  expect(help).toContain('Off: the switch false, or absent');
  const schema = read('config schema');
  expect(schema).toContain('TRYING FINISHED WORK NEVER BLOCKS');
  expect(schema).toContain('Off switch: false, or absent');
});
