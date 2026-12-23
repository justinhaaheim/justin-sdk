/**
 * `thread ask` sends back a question that asks Justin to approve a change and
 * names none (home-base-5igc3.127.3): the refusal, `--no-change`, the switch
 * and the order of the two checks. Which questions it is about is
 * thread-ask-change-matcher.test.ts.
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
  validateAsk,
} from '../src/thread/ask';
import {
  CHANGE_PLACEHOLDER,
  DOCUMENT_PLACEHOLDER,
  NO_CHANGE_PLACEHOLDER,
} from '../src/thread/ask-change-refusal';
import {parseAsk} from '../src/thread/ask-format';
import {FLAGS_NEVER_PRINTED} from '../src/thread/ask-permission-refusal';
import {resolveChangeCheckConfig} from '../src/thread/change-check-knob';
import {resolveThreadConfig} from '../src/thread/config';
import {ensureSessionBead} from '../src/thread/session-bead';
import {git, initRepo} from './git-fixtures';
import {needBr} from './pinned-br';
import {createSandbox} from './sandbox';

const SESSION = '5e551011-aaaa-4bbb-8ccc-0123456789ac';
const RULE = 'May I put the new shed rule live, with its skill edits?';
const CLI = join(import.meta.dirname, '..', 'src', 'cli.ts');

const sandboxes: Sandbox[] = [];
const spies: {mockRestore: () => void}[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  for (const sb of sandboxes.splice(0)) sb.cleanup();
});

interface World {
  /** A commit with one changed file, for `--change`. */
  commit: string;
  env: Record<string, string | undefined>;
  repo: string;
  userConfig: string;
}

/** A scratch repo; `user` is the thread block of the user config. */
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
  writeFileSync(join(repo, 'rule.md'), 'Shut the shed door at night.\n');
  git(repo, ['add', 'rule.md']);
  git(repo, ['commit', '-q', '-m', 'the shed rule']);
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
    firstPrompt: {at: '2026-10-11T09:00:00.000Z', text: 'Build the shed'},
    now: new Date('2026-10-11T09:00:01.000Z'),
    sessionId: SESSION,
  });
  if (filed.kind !== 'created') throw new Error(filed.detail);
  return {
    commit: git(repo, ['rev-parse', 'HEAD']).trim(),
    env,
    repo,
    userConfig,
  };
}

const ASK: AskInput = {
  approve: true,
  context: ['The rule is short.'],
  default: 'I leave it on its branch.',
  do: false,
  header: 'Shed rule',
  options: [],
  priority: '2',
  question: RULE,
  recommend: null,
};

const P0: Partial<AskInput> = {default: null, priority: '0'};

function options(w: World, extra: Partial<Parameters<typeof fileAsk>[0]> = {}) {
  return {
    ...ASK,
    cwd: w.repo,
    env: w.env,
    lookUpPullRequest: () => ({kind: 'none' as const}),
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

function contextOf(outcome: ThreadAskOutcome): readonly string[] {
  if (outcome.kind !== 'filed') throw new Error(outcome.kind);
  return outcome.fields.context;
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

function shellEnv(w: World): Record<string, string> {
  return Object.fromEntries(
    Object.entries({...process.env, ...w.env}).filter(
      (entry): entry is [string, string] => entry[1] != null,
    ),
  );
}

/** A printed command, pasted into the shell a session has. */
function paste(w: World, command: string) {
  const run = Bun.spawnSync(['/bin/zsh', '-f', '-c', command], {
    cwd: w.repo,
    env: shellEnv(w),
    stdin: 'ignore',
  });
  return {code: run.exitCode, stderr: run.stderr.toString()};
}

/** `thread ask` by its command line. */
function commandLine(w: World, args: string[]) {
  const run = Bun.spawnSync([process.execPath, CLI, 'thread', 'ask', ...args], {
    cwd: w.repo,
    env: shellEnv(w),
    stdin: 'ignore',
  });
  return {
    code: run.exitCode,
    stderr: run.stderr.toString(),
    stdout: run.stdout.toString(),
  };
}

/** The commands a refusal prints, as they stand on the screen. */
function printedCommands(outcome: ThreadAskOutcome): {
  noChange: string;
  withChange: string;
} {
  const [withChange, noChange, ...rest] = describeAskOutcome(
    outcome,
    PLAIN_STYLE,
  )
    .lines.join('\n')
    .split('\n')
    .filter((line) => line.trimStart().startsWith('bun run justin-sdk'));
  if (withChange == null || noChange == null || rest.length > 0) {
    throw new Error('not two commands');
  }
  return {noChange, withChange};
}

describe('the switch', () => {
  test('on by default, and either file turns it off or on', () => {
    const resolve = (user?: unknown, project?: unknown) =>
      resolveChangeCheckConfig(
        [
          {name: 'user', section: user},
          {name: 'project', section: project},
        ],
        [],
      );
    expect(resolve()).toEqual({
      enabled: true,
      enabledSource: 'default',
      unknown: null,
    });
    expect(resolve({enabled: false}).enabled).toBe(false);
    expect(resolve(undefined, {enabled: false}).enabledSource).toBe('project');
    expect(resolve({enabled: false}, {enabled: true}).enabled).toBe(true);
    const problems: string[] = [];
    const bad = resolveChangeCheckConfig(
      [{name: 'user', section: {enabled: 'no'}}],
      problems,
    );
    expect(bad.unknown).toContain('thread.changeCheck.enabled in the user');
    expect(problems).toHaveLength(1);
  });

  test('read from the user file and from the repo file, and off files the question as it is', async () => {
    const off = {changeCheck: {enabled: false}};
    for (const w of [world(off), world({}, off)]) {
      expect(
        resolveThreadConfig({cwd: w.repo, env: w.env}).changeCheck.enabled,
      ).toBe(false);
      const errors = captureErrors();
      expect(await runThreadAsk(options(w))).toBe(0);
      expect(errors).toEqual([]);
      for (const spy of spies.splice(0)) spy.mockRestore();
      expect(questions(w)).toHaveLength(1);
    }
  });
});

describe('a question that asks to approve a change and names none', () => {
  test('exit 2, nothing filed, why, how to add the change and how to file it with none', async () => {
    const w = world();
    const outcome = await fileAsk(options(w));
    expect(outcome.kind).toBe('changeNotNamed');
    expect(questions(w)).toHaveLength(0);
    const {exitCode, lines} = describeAskOutcome(outcome, PLAIN_STYLE);
    const text = lines.join('\n');
    expect(exitCode).toBe(2);
    expect(text).toContain('nothing was filed');
    expect(text).toContain("there's no way to see what the actual code");
    expect(text).toContain(`--change '${CHANGE_PLACEHOLDER}'`);
    expect(text).toContain(`--document '${DOCUMENT_PLACEHOLDER}'`);
    expect(text).toContain(`--no-change '${NO_CHANGE_PLACEHOLDER}'`);
    expect(text.match(/Unreplaced, it is refused\./gu)).toHaveLength(2);
  });

  test('at any priority and in any form but do', async () => {
    const w = world();
    const pick = {approve: false, options: ['Yes: now', 'No: it stays']};
    const kinds = [
      await fileAsk(options(w, P0)),
      await fileAsk(options(w, {default: null, priority: '4'})),
      await fileAsk(options(w, {...pick, priority: '3'})),
      await fileAsk(options(w, {approve: false, priority: '1'})),
      await fileAsk(options(w, {approve: false, do: true})),
    ].map((outcome) => outcome.kind);
    expect(kinds).toEqual([
      'changeNotNamed',
      'changeNotNamed',
      'changeNotNamed',
      'changeNotNamed',
      'filed',
    ]);
  });

  test('a change, a document or a command files it, with no word from the check', async () => {
    const w = world({runApproved: {enabled: true}});
    const errors = captureErrors();
    const document = join(w.repo, 'rule.md');
    for (const extra of [
      {changes: [w.commit]},
      {documents: [document]},
      {run: 'bun run shed'},
    ]) {
      expect(await runThreadAsk(options(w, extra))).toBe(0);
    }
    expect(errors).toEqual([]);
    const filed = questions(w).map((issue) => issue.description ?? '');
    expect(filed).toHaveLength(3);
    expect(filed.join('\n')).not.toContain('No change to show');
  });

  test('an approval of something with no diff is filed as before', async () => {
    const w = world();
    for (const question of [
      'Close the twelve idle shed tabs?',
      'Start a session to repaint the garden shed?',
      'Delete the old shed photos?',
      'Build the shed door as designed?',
    ]) {
      const outcome = await fileAsk(options(w, {question}));
      expect(contextOf(outcome)).toEqual(ASK.context);
    }
  });
});

describe('the permission check speaks first, and alone', () => {
  const merge = 'May I merge the shed branch into main?';

  test('its refusal alone, then the change check once --anyway answers it', async () => {
    const w = world({permissionCheck: {enabled: true}});
    const ask = {...P0, question: merge};
    const first = await fileAsk(options(w, ask));
    expect(first.kind).toBe('permissionNotNeeded');
    expect(
      describeAskOutcome(first, PLAIN_STYLE).lines.join('\n'),
    ).not.toContain('--change');

    const anyway = 'You asked to see it first.';
    const second = await fileAsk(options(w, {...ask, anyway}));
    expect(second.kind).toBe('changeNotNamed');
    const {noChange, withChange} = printedCommands(second);
    expect(noChange).toContain(`--anyway '${anyway}'`);
    expect(withChange).toContain(`--anyway '${anyway}'`);
    expect(questions(w)).toHaveLength(0);

    const third = await fileAsk(
      options(w, {...ask, anyway, noChange: 'It is a rename.'}),
    );
    const context = contextOf(third);
    expect(context[0]).toContain(anyway);
    expect(context.at(-1)).toBe('No change to show: It is a rename.');
  });

  test("the permission refusal's own command keeps --no-change", async () => {
    const w = world({permissionCheck: {enabled: true}});
    const outcome = await fileAsk(
      options(w, {...P0, noChange: 'It is a rename.', question: merge}),
    );
    if (outcome.kind !== 'permissionNotNeeded') throw new Error(outcome.kind);
    expect(outcome.command).toContain("--no-change 'It is a rename.'");
  });
});

describe('--no-change', () => {
  test('is the last context line of every question it is given on', async () => {
    const w = world();
    const off = world({changeCheck: {enabled: false}});
    const noChange = 'It is a setting\n  of the shed app.';
    const line = 'No change to show: It is a setting of the shed app.';
    for (const outcome of [
      await fileAsk(options(w, {noChange})),
      await fileAsk(options(w, {noChange, question: 'Which colour is it?'})),
      await fileAsk(options(w, {approve: false, do: true, noChange})),
      await fileAsk(options(off, {noChange})),
    ]) {
      expect(contextOf(outcome)).toEqual([...ASK.context, line]);
      expect(
        describeAskOutcome(outcome, PLAIN_STYLE).lines.join('\n'),
      ).toContain(line);
    }
  });

  test('is refused in one line when repeated, empty, the placeholder, or beside a change', () => {
    const reasonOf = (extra: Partial<AskInput>): string => {
      const checked = validateAsk({...ASK, ...extra});
      const reason = checked.ok ? '' : checked.reason;
      expect(reason).not.toContain('\n');
      return reason;
    };
    expect(reasonOf({repeatedFlags: ['no-change']})).toContain(
      '--no-change was given more than once',
    );
    expect(reasonOf({noChange: '  '})).toContain('--no-change is empty');
    for (const noChange of [
      NO_CHANGE_PLACEHOLDER,
      `<${NO_CHANGE_PLACEHOLDER}>`,
      '  Why there is no  change to show. ',
    ]) {
      expect(reasonOf({noChange})).toContain('still holds the placeholder');
    }
    const noChange = 'It is a rename.';
    for (const extra of [{changes: ['shed']}, {documents: ['rule.md']}]) {
      expect(reasonOf({...extra, noChange})).toContain('drop one of them');
    }
    expect(validateAsk({...ASK, noChange})).toMatchObject({noChange, ok: true});
  });

  test('on the command line its reason is never read as a word of the question', () => {
    const w = world();
    const base = [RULE, '-p', '2', '--default', 'I wait.'];
    const filed = commandLine(w, [...base, '--no-change', 'It is a rename.']);
    expect(filed.stderr).not.toContain('refused');
    expect(filed.code).toBe(0);
    expect(questions(w).map((issue) => issue.title)).toEqual([RULE]);
    const twice = commandLine(w, [
      ...base,
      '--no-change',
      'a',
      '--no-change',
      'b',
    ]);
    expect(twice.code).toBe(2);
    expect(twice.stderr).toContain('--no-change was given more than once');
    const empty = commandLine(w, [...base, '--no-change', '']);
    expect(empty.code).toBe(2);
    expect(empty.stderr).toContain('--no-change is empty');
    expect(questions(w)).toHaveLength(1);
  });
});

describe('the printed commands', () => {
  // Everything a shell could break: quotes, $, backticks, a leading dash.
  const awkward = [
    "It's short; run `bun run shed` with $HOME set.",
    '- "quoted" * and !bang',
  ];

  test('carry every flag thread ask has, or it is left out on purpose', async () => {
    const w = world({permissionCheck: {enabled: true}});
    const help = commandLine(w, ['--help']).stdout;
    const flags = [...help.matchAll(/^ {2,}(?:-\w, )?--(?<name>[\w-]+)/gmu)]
      .map((match) => match.groups?.name ?? '')
      .filter((name) => name !== 'help' && name !== 'version');
    // The help was read: these are the oldest and the newest of them.
    expect(flags).toContain('priority');
    expect(flags).toContain('no-change');

    // Every flag, whether or not one ask could be given them all.
    const {askCommand} = await import('../src/thread/ask-permission-refusal');
    const printed = askCommand(
      {
        about: 'the shed session',
        approve: true,
        changes: ['shed'],
        context: ['It is short.'],
        default: 'I wait.',
        defaultWaits: true,
        do: true,
        documents: ['rule.md'],
        header: 'Shed',
        noChange: 'It is a rename.',
        options: ['Yes: now'],
        pr: 'https://github.com/garden/shed/pull/1',
        question: RULE,
        recommend: 'a',
        riskyDefault: true,
        run: 'bun run shed',
        sessionId: SESSION,
        timeout: '3d',
        to: 't-1',
      },
      {anyway: 'It differs.', priority: '2'},
    );
    const missing = flags.filter(
      (name) =>
        !new RegExp(`--${name}(?![\\w-])`, 'u').test(printed) &&
        FLAGS_NEVER_PRINTED[name] == null,
    );
    expect(missing).toEqual([]);
    for (const name of Object.keys(FLAGS_NEVER_PRINTED)) {
      expect(flags).toContain(name);
      expect(printed).not.toMatch(new RegExp(`--${name}(?![\\w-])`, 'u'));
    }
  });

  test('pasted into a shell: nothing with the placeholder in, the whole question with it replaced', async () => {
    const w = world();
    const request = runBr(w.repo, [
      'create',
      'Paint the shed',
      '--labels',
      'request',
      '--silent',
    ]);
    if (!request.ok) throw new Error(request.reason ?? 'br create failed');
    const to = request.stdout.trim();
    const typed: Partial<AskInput> = {
      about: SESSION,
      anyway: '- "it" differs',
      context: awkward,
      default: "I don't put `it` live; $PWD stays.",
      defaultWaits: true,
      header: "Shed's $1",
      options: ['Yes: I put it live', "Not yet: it stays on 'shed'"],
      recommend: 'b',
      timeout: '3d',
    };
    const outcome = await fileAsk(
      options(w, {...typed, sessionId: SESSION, to}),
    );
    const {noChange, withChange} = printedCommands(outcome);

    for (const command of [noChange, withChange]) {
      const unedited = paste(w, command);
      expect(unedited.stderr).toContain('still holds the placeholder');
      expect(unedited.code).toBe(2);
    }
    const document = paste(
      w,
      withChange.replace(
        `--change '${CHANGE_PLACEHOLDER}'`,
        `--document '${DOCUMENT_PLACEHOLDER}'`,
      ),
    );
    expect(document.stderr).toContain('--document still holds the placeholder');
    expect(document.code).toBe(2);
    expect(questions(w)).toHaveLength(0);

    const why = 'the rule is only in this question';
    const pastes = [
      noChange.replace(NO_CHANGE_PLACEHOLDER, why),
      withChange.replace(CHANGE_PLACEHOLDER, w.commit),
    ];
    for (const [index, command] of pastes.entries()) {
      const run = paste(w, command);
      expect(run.stderr).not.toContain('refused');
      expect(run.code).toBe(0);
      expect(questions(w)).toHaveLength(index + 1);
    }
    const filed = questions(w).map((issue) => {
      const parsed = parseAsk(issue.description ?? null);
      if (!parsed.ok) throw new Error(parsed.reason);
      return {ask: parsed.ask, issue};
    });
    for (const {ask, issue} of filed) {
      expect(issue.title).toBe(RULE);
      expect(issue.priority).toBe(2);
      for (const label of ['default-waits', 'timeout:72h', `to:${to}`]) {
        expect(issue.labels).toContain(label);
      }
      expect((issue.labels ?? []).join(' ')).toContain('about-session:');
      expect(ask).toMatchObject({
        default: {kind: 'text', text: typed.default},
        form: 'approve',
        header: typed.header,
        recommended: 1,
      });
      expect(ask.options.map((option) => option.label)).toEqual([
        'Yes',
        'Not yet',
      ]);
    }
    const contexts = filed.map(({ask}) => ask.context);
    expect(contexts).toContainEqual([...awkward, `No change to show: ${why}`]);
    const withLine = contexts.find(
      (lines) => lines[0]?.startsWith('Change: ') === true,
    );
    expect(withLine?.slice(1)).toEqual(awkward);
  });

  test('--risky-default, which no ask can hold beside --timeout, is kept too', async () => {
    const w = world();
    const outcome = await fileAsk(options(w, {riskyDefault: true}));
    const {noChange} = printedCommands(outcome);
    const run = paste(w, noChange.replace(NO_CHANGE_PLACEHOLDER, 'a rename'));
    expect(run.code).toBe(0);
    expect(questions(w)[0]?.labels).toContain('risky-default');
  });
});

describe('the check fails open', () => {
  test('a config that cannot be read files the question and says so in one line', async () => {
    const w = world();
    writeFileSync(w.userConfig, '{ not json');
    const errors = captureErrors();
    expect(await runThreadAsk(options(w))).toBe(0);
    expect(questions(w)).toHaveLength(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('the change check did not run');
    expect(errors[0]).toContain('not valid JSON');
    expect(errors[0]).not.toContain('\n');

    // On a P0 the permission check could not run either: still one line.
    expect(await runThreadAsk(options(w, P0))).toBe(0);
    expect(errors).toHaveLength(2);
    expect(errors[1]).toContain('the permission check did not run');
    expect(errors[1]).toContain('nor did the change check');
  });

  test('a throw in the check does the same, and a do question never reaches it', async () => {
    const w = world();
    const errors = captureErrors();
    const changeAskedFor = () => {
      throw new Error('the lantern went out');
    };
    expect(await runThreadAsk(options(w, {changeAskedFor}))).toBe(0);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('did not run');
    expect(errors[0]).toContain('the lantern went out');
    // What `thread handoff` by compaction files (compact.ts).
    const own = {approve: false, changeAskedFor, do: true};
    expect(await runThreadAsk(options(w, {...P0, ...own}))).toBe(0);
    expect(errors).toHaveLength(1);
    expect(questions(w)).toHaveLength(2);
  });
});

test('--help names the flag, the switch and what the check does', () => {
  // Collapsed: yargs wraps piped help at a width set by the checkout's path.
  const help = commandLine(world(), ['--help']).stdout.replace(/\s+/g, ' ');
  expect(help).toContain('--no-change');
  expect(help).toContain('thread.changeCheck.enabled');
  expect(help).toContain('CHANGE CHECK (ON BY DEFAULT');
});
