/**
 * A question asked as a pop-up in a session's own tab is sent back when it
 * only asks for a permission no session needs, and, in `inbox` mode, sent to
 * `thread ask` otherwise (home-base-8etk4.4).
 *
 * Every question here is made up: this package is copied to a GitHub repo at
 * every publish.
 */

import type {Sandbox} from './sandbox';

import {afterEach, describe, expect, spyOn, test} from 'bun:test';
import {mkdirSync, readFileSync, writeFileSync} from 'fs';
import {join} from 'path';

import {stepClaudeSettings} from '../src/base-setup';
import {brList, runBr} from '../src/beads/br';
import {handlersByKnob} from '../src/hook-knobs';
import {CLAUDE_CODE_HOOK_TEXT_CAP} from '../src/hook-output';
import {setQuiet} from '../src/setup-helpers';
import {parseAsk, QUESTION_MAX} from '../src/thread/ask-format';
import {permissionAskedFor} from '../src/thread/ask-permission-check';
import {ANYWAY_PLACEHOLDER} from '../src/thread/ask-permission-refusal';
import {
  parsePopup,
  popupCheck,
  type PopupCheckConfig,
  type PopupCheckDeps,
} from '../src/thread/popup-check';
import {resolvePopupCheckConfig} from '../src/thread/popup-check-knob';
import {
  askOf,
  fitQuestion,
  PRIORITY_PLACEHOLDER,
} from '../src/thread/popup-refusal';
import {ensureSessionBead} from '../src/thread/session-bead';
import {stepThreadHooks} from '../src/thread-hooks-setup';
import {initRepo} from './git-fixtures';
import {needBr} from './pinned-br';
import {createSandbox} from './sandbox';

const SESSION = '5e551011-aaaa-4bbb-8ccc-0123456789ab';
const NOW = new Date('2026-10-11T12:00:00.000Z');
const MERGE = 'May I merge the lantern branch into main?';
const COLOUR = 'Which colour should the lantern be?';

const sandboxes: Sandbox[] = [];
afterEach(() => {
  for (const sb of sandboxes.splice(0)) sb.cleanup();
});

interface Asked {
  header?: string;
  multiSelect?: boolean;
  options?: {description?: string; label: string; preview?: string}[];
  question: string;
}

const YES_NO = [
  {description: 'I do it now.', label: 'Yes (Recommended)'},
  {description: 'It stays as it is.', label: 'No'},
];

function asked(...given: (Asked | string)[]): {questions: Asked[]} {
  return {
    questions: given.map((one) => ({
      header: 'Lantern',
      multiSelect: false,
      options: YES_NO,
      ...(typeof one === 'string' ? {question: one} : one),
    })),
  };
}

function payload(
  toolInput: unknown,
  extra: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    cwd: '/nowhere',
    hook_event_name: 'PreToolUse',
    permission_mode: 'auto',
    session_id: SESSION,
    tool_input: toolInput,
    tool_name: 'AskUserQuestion',
    transcript_path: '/nowhere/transcript.jsonl',
    ...extra,
  });
}

const ON: PopupCheckConfig = {
  askCheckOn: true,
  mode: 'permission',
  sessionBeads: true,
  unknown: null,
};

function deps(
  config: Partial<PopupCheckConfig> = {},
  typedAgoMs: null | number = null,
): PopupCheckDeps {
  return {
    config: () => Promise.resolve({...ON, ...config}),
    typed: () =>
      Promise.resolve({
        atMs: typedAgoMs == null ? null : NOW.getTime() - typedAgoMs,
        kind: 'read',
      }),
  };
}

async function check(
  toolInput: unknown,
  given: PopupCheckDeps = deps(),
  extra: Record<string, unknown> = {},
) {
  return await popupCheck(
    {cwd: '/nowhere', env: {}, now: NOW, stdin: payload(toolInput, extra)},
    given,
  );
}

async function sentBackText(
  toolInput: unknown,
  given?: PopupCheckDeps,
): Promise<string> {
  const decision = await check(toolInput, given);
  if (decision.kind !== 'sentBack') {
    throw new Error(`${decision.kind}: ${decision.why}`);
  }
  return decision.text;
}

describe('moving the session back to the main checkout is leaving the worktree (H8)', () => {
  const asks = (question: string) =>
    permissionAskedFor({context: [], form: 'pick', priority: 0, question});

  test('is caught, also behind sentences that explain it', () => {
    for (const question of [
      'I built the lantern in its own worktree, and it cannot reach main from there. May I move the session back to the main checkout? The branch stays on disk.',
      'May I return to the main checkout to merge the lantern?',
      'OK to switch back to the main checkout now?',
      'Move this session to the main checkout?',
    ]) {
      expect([question, asks(question)]).toEqual([question, 'leaveWorktree']);
    }
  });

  test('is not caught when something else moves, or more is asked', () => {
    for (const question of [
      'May I move the uncommitted files back to the main checkout?',
      'May I move the lantern folder to the main checkout?',
      'May I move the session back to the main checkout and restart the server?',
      'May I move the session back to the main checkout and delete the worktree?',
      'Should I move the session back to the main checkout or keep building here?',
      'May I move the session back to the main checkout of the other repo?',
      'Which session should move back to the main checkout?',
    ]) {
      expect([question, asks(question)]).toEqual([question, null]);
    }
  });
});

describe('the switch', () => {
  const resolve = (
    ...layers: Parameters<typeof resolvePopupCheckConfig>[0]
  ) => {
    const problems: string[] = [];
    return {problems, ...resolvePopupCheckConfig(layers, problems)};
  };

  test('is off when nobody set it, and either file can set it', () => {
    expect(resolve()).toMatchObject({mode: 'off', unknown: null});
    expect(
      resolve(
        {name: 'user', section: {mode: 'inbox'}},
        {name: 'project', section: undefined},
      ),
    ).toMatchObject({mode: 'inbox', modeSource: 'user', unknown: null});
    expect(
      resolve(
        {name: 'user', section: {mode: 'inbox'}},
        {name: 'project', section: {mode: 'off'}},
      ),
    ).toMatchObject({mode: 'off', modeSource: 'project'});
  });

  test('a bad value or an unreadable file is unknown, until a later file settles it', () => {
    for (const layer of [
      {name: 'user', section: {mode: true}},
      {name: 'user', section: 'inbox'},
      {name: 'user', unreadable: 'the user config is not JSON'},
    ] as const) {
      const alone = resolve(layer);
      expect(alone.mode).toBe('off');
      expect(alone.unknown).not.toBeNull();
      expect(
        resolve(layer, {name: 'project', section: {mode: 'permission'}}),
      ).toMatchObject({mode: 'permission', unknown: null});
    }
    expect(resolve({name: 'user', section: {mode: 'on'}}).problems[0]).toMatch(
      /popupCheck\.mode in the user config is "on", which is not one of off, permission, inbox/,
    );
  });
});

describe('what opens in every mode (H4)', () => {
  const modes = ['permission', 'inbox'] as const;

  test('off, plan mode, a subagent, no session beads, another tool', async () => {
    expect((await check(asked(MERGE), deps({mode: 'off'}))).kind).toBe('opens');
    for (const mode of modes) {
      const on = deps({mode});
      expect((await check(asked(MERGE), on)).kind).toBe('sentBack');
      for (const extra of [
        {permission_mode: 'plan'},
        {agent_id: 'a1'},
        {tool_name: 'Bash'},
      ]) {
        expect((await check(asked(MERGE), on, extra)).kind).toBe('opens');
      }
      const without = deps({mode, sessionBeads: false});
      expect((await check(asked(MERGE), without)).kind).toBe('opens');
    }
  });

  test('reads no config for a pop-up it lets through anyway', async () => {
    const throws: PopupCheckDeps = {
      config: () => Promise.reject(new Error('the config was read')),
      typed: () => Promise.reject(new Error('the transcript was read')),
    };
    const plan = await check(asked(MERGE), throws, {permission_mode: 'plan'});
    expect(plan.kind).toBe('opens');
  });
});

describe('a check that cannot run opens the pop-up and says why (H6)', () => {
  test('a throw, an unknown switch, an unreadable payload or input', async () => {
    const results = [
      await check(asked(MERGE), {
        ...deps(),
        config: () => Promise.reject(new Error('no lamp oil')),
      }),
      await check(asked(MERGE), deps({unknown: 'the user config is torn'})),
      await popupCheck({env: {}, stdin: '{"tool_na'}, deps()),
      await check({questions: []}),
      await check({questions: [{options: YES_NO}]}),
      await check({questions: 'May I merge it?'}),
      await check(asked({options: [{label: 'Yes'}], question: MERGE})),
    ];
    expect(results.map((r) => r.kind)).toEqual(results.map(() => 'notRun'));
    expect(results[0]?.why).toBe('no lamp oil');
    expect(results[1]?.why).toBe('the user config is torn');
  });

  test('questions too long to send back whole', async () => {
    const long = asked({
      options: [
        {description: 'x'.repeat(CLAUDE_CODE_HOOK_TEXT_CAP), label: 'A'},
        {label: 'B'},
      ],
      question: COLOUR,
    });
    expect((await check(long, deps({mode: 'inbox'}))).kind).toBe('notRun');
  });
});

describe('mode permission', () => {
  test('sends back a pop-up that only asks permission, in the words of thread ask', async () => {
    const text = await sentBackText(asked(MERGE));
    expect(text).toContain('it did not open, and nothing was filed');
    expect(text).toContain('It only asks Justin for permission to merge');
    expect(text).toContain('"This is not a question that sessions should');
    expect(text).toContain('ExitWorktree');
    expect(text).toContain("thread ask 'May I merge the lantern branch");
    expect(text).toContain("--option 'Yes: I do it now.'");
    expect(text).toContain("--recommend 'a'");
    expect(text).toContain(`--anyway '${ANYWAY_PLACEHOLDER}'`);
    expect(text).toContain('Justin sees your reason.');
  });

  test('says that thread ask drops the reason while its own check is off', async () => {
    const text = await sentBackText(asked(MERGE), deps({askCheckOn: false}));
    expect(text).not.toContain('Justin sees your reason.');
    expect(text).toContain('Give your reason in a --context too');
  });

  test('opens any other pop-up, one with a single other question included', async () => {
    expect((await check(asked(COLOUR))).kind).toBe('opens');
    expect((await check(asked(MERGE, COLOUR))).kind).toBe('opens');
  });

  test('several permission questions: every action, each step once, one command each', async () => {
    const text = await sentBackText(
      asked('May I publish the lantern update?', MERGE, 'May I push to main?'),
    );
    expect(text).toContain('permission to merge and to push and to publish');
    expect(text.match(/^ +\d\. /gmu)).toHaveLength(8);
    expect(text.match(/Never force/gu)).toHaveLength(1);
    expect(text.match(/bun run justin-sdk thread ask/gu)).toHaveLength(3);
    expect(text).toContain('in each command below');
  });

  test('does not ask whether he is at the tab', async () => {
    const decision = await check(asked(MERGE), deps({}, 1000));
    expect(decision.kind).toBe('sentBack');
  });
});

describe('mode inbox', () => {
  test('sends any other pop-up to thread ask, the priority left open', async () => {
    const text = await sentBackText(asked(COLOUR), deps({mode: 'inbox'}));
    expect(text).toContain('Questions for Justin go to his inbox');
    expect(text).toContain(`--priority ${PRIORITY_PLACEHOLDER}`);
    expect(text).not.toContain('--anyway');
    expect(text).not.toContain('preview');
  });

  test('sends a permission question back as one, also when he is at the tab or that is not known', async () => {
    const inbox = deps({mode: 'inbox'});
    for (const given of [
      inbox,
      deps({mode: 'inbox'}, 1000),
      {...inbox, typed: () => Promise.reject(new Error('it was read'))},
    ]) {
      const text = await sentBackText(asked(MERGE), given);
      expect(text).toContain('that needs no permission');
    }
    // With another question beside it, it is not one: the pop-up opens.
    const mixed = await check(
      asked(MERGE, COLOUR),
      deps({mode: 'inbox'}, 1000),
    );
    expect(mixed.kind).toBe('opens');
  });

  test('says that a preview is not carried', async () => {
    const text = await sentBackText(
      asked({
        options: [{label: 'Red', preview: '<b>'}, {label: 'Blue'}],
        question: COLOUR,
      }),
      deps({mode: 'inbox'}),
    );
    expect(text).toContain('An option had a preview');
  });

  test('opens when Justin typed in the last 10 minutes, and when that is not known', async () => {
    const minute = 60_000;
    const kindAfter = async (agoMs: number) =>
      (await check(asked(COLOUR), deps({mode: 'inbox'}, agoMs))).kind;
    expect(await kindAfter(9 * minute)).toBe('opens');
    expect(await kindAfter(11 * minute)).toBe('sentBack');
    const unknown = await check(asked(COLOUR), {
      ...deps({mode: 'inbox'}),
      typed: () => Promise.resolve({kind: 'unknown', reason: 'torn file'}),
    });
    expect(unknown).toMatchObject({kind: 'notRun'});
    expect(unknown.why).toContain('torn file');
  });

  test('reads "typed" from the real transcript: a tool’s line is not his', async () => {
    const sb = createSandbox();
    sandboxes.push(sb);
    const at = (agoMs: number) => new Date(NOW.getTime() - agoMs).toISOString();
    const line = (content: string, agoMs: number) =>
      `${JSON.stringify({
        message: {content, role: 'user'},
        timestamp: at(agoMs),
        type: 'user',
      })}\n`;
    const run = async (name: string, body: string) => {
      const path = join(sb.path, name);
      writeFileSync(path, body);
      const {typed: _typed, ...rest} = deps({mode: 'inbox'});
      const decision = await popupCheck(
        {
          env: {},
          now: NOW,
          stdin: payload(asked(COLOUR), {transcript_path: path}),
        },
        rest,
      );
      return decision.kind;
    };
    const old = line('Build the lantern', 3_600_000);
    expect(await run('typed', old + line('Make it red', 60_000))).toBe('opens');
    const notice = '<task-notification>done</task-notification>';
    expect(await run('tool', old + line(notice, 60_000))).toBe('sentBack');
  });
});

describe('the ask a pop-up becomes', () => {
  test('a long question keeps its asking sentence as the line, and loses nothing', () => {
    const before = `The lantern hangs in the hall. ${'It is lit at dusk. '.repeat(12)}`;
    const long = `${before}Shall it be red? It needs one coat.`;
    const fitted = fitQuestion(long);
    expect(fitted.title).toBe('Shall it be red?');
    expect(fitted.rest).toEqual([`${before}It needs one coat.`]);

    const endless = `Shall it be ${'very '.repeat(60)}red?`;
    const cut = fitQuestion(endless);
    expect(cut.title.length).toBeLessThanOrEqual(QUESTION_MAX);
    expect(cut.title.endsWith('very…')).toBe(true);
    expect(cut.rest).toEqual([endless]);
  });

  test('a header too long, several choices and two recommended options are all kept', () => {
    const [popup] =
      parsePopup(
        asked({
          header: 'Lantern colours',
          multiSelect: true,
          options: [
            {label: '(Recommended) Red'},
            {description: 'calm', label: 'Blue (Recommended)'},
          ],
          question: COLOUR,
        }),
      ) ?? [];
    if (popup == null) throw new Error('not parsed');
    expect(askOf(popup)).toMatchObject({
      context: [
        'Topic: Lantern colours',
        'More than one option can be chosen.',
      ],
      header: null,
      options: ['Red (Recommended)', 'Blue (Recommended): calm'],
      recommend: null,
    });
  });
});

// ---------------------------------------------------------------------------
// The whole path: the dispatcher entry, and the printed command in a shell
// ---------------------------------------------------------------------------

interface World {
  env: Record<string, string>;
  repo: string;
}

function world(thread: Record<string, unknown>): World {
  needBr();
  const sb = createSandbox();
  sandboxes.push(sb);
  const xdg = join(sb.path, 'xdg');
  mkdirSync(join(xdg, 'justin-sdk'), {recursive: true});
  writeFileSync(
    join(xdg, 'justin-sdk', 'config.json'),
    JSON.stringify({componentConfig: {thread}}),
  );
  const cli = join(import.meta.dirname, '..', 'src', 'cli.ts');
  const repo = initRepo(sb, 'popup-repo', {
    'justin-sdk.config.json': JSON.stringify({
      componentConfig: {
        'file-audit': {enabled: false},
        thread: {
          budget: {mode: 'off'},
          // Asked by `thread ask` after its permission check, not here.
          changeCheck: {enabled: false},
          enabled: true,
          sessionBeads: true,
        },
      },
      components: ['thread-hooks-setup'],
    }),
    'package.json': JSON.stringify({
      name: 'popup-repo',
      scripts: {'justin-sdk': `${process.execPath} ${cli}`},
    }),
  });
  const init = runBr(repo, ['init', '--prefix', 't', '-q']);
  if (!init.ok) throw new Error(`br init failed: ${init.reason ?? '?'}`);
  const scratch = {
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CLAUDE_CODE_SESSION_ID: SESSION,
    CLAUDE_PROJECT_DIR: repo,
    CMUX_SURFACE_ID: undefined,
    CMUX_WORKSPACE_ID: undefined,
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state'),
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'no-transcripts'),
    NO_COLOR: '1',
    XDG_CONFIG_HOME: xdg,
    XDG_STATE_HOME: join(sb.path, 'xdg-state'),
  };
  const filed = ensureSessionBead({
    cwd: repo,
    env: scratch,
    firstPrompt: {at: '2026-10-11T09:00:00.000Z', text: 'Build the lantern'},
    now: new Date('2026-10-11T09:00:01.000Z'),
    sessionId: SESSION,
  });
  if (filed.kind !== 'created') throw new Error(filed.detail);
  const env = Object.fromEntries(
    Object.entries({...process.env, ...scratch}).filter(
      (entry): entry is [string, string] => entry[1] != null,
    ),
  );
  return {env, repo};
}

/** What Claude Code runs for one tool call: `justin-sdk hook PreToolUse`. */
function runDispatcher(w: World, stdin: string) {
  const run = Bun.spawnSync(
    ['bun', 'run', '--silent', 'justin-sdk', 'hook', 'PreToolUse'],
    {cwd: w.repo, env: w.env, stdin: Buffer.from(stdin)},
  );
  return {
    exitCode: run.exitCode,
    stderr: run.stderr.toString(),
    stdout: run.stdout.toString(),
  };
}

function questions(w: World) {
  const listed = brList({cwd: w.repo}, {all: true, types: ['question']});
  if (listed.kind !== 'ok') throw new Error('br list failed');
  return listed.issues;
}

function paste(w: World, command: string) {
  const run = Bun.spawnSync(['/bin/zsh', '-f', '-c', command], {
    cwd: w.repo,
    env: w.env,
    stdin: 'ignore',
  });
  return {exitCode: run.exitCode, stderr: run.stderr.toString()};
}

function printedCommands(text: string): string[] {
  return text
    .split('\n')
    .filter((line) => line.trimStart().startsWith('bun run justin-sdk'));
}

describe('through the dispatcher', () => {
  test('off: silent, exit 0', () => {
    const w = world({});
    const run = runDispatcher(w, payload(asked(MERGE), {cwd: w.repo}));
    expect(run).toEqual({exitCode: 0, stderr: '', stdout: ''});
  }, 30_000);

  test('on: exit 2 with the reason for Claude, and one line for Justin', () => {
    const w = world({popupCheck: {mode: 'permission'}});
    const run = runDispatcher(w, payload(asked(MERGE), {cwd: w.repo}));
    expect(run.exitCode).toBe(2);
    expect(run.stderr).toStartWith('The pop-up was sent back');
    const shown = JSON.parse(run.stdout) as {systemMessage: string};
    expect(shown.systemMessage).toStartWith('↩️ Pop-up sent back to Claude');
    expect(shown.systemMessage.split('\n')).toHaveLength(1);
  }, 30_000);

  test('a switch that cannot be read: the pop-up opens, and Justin is told', () => {
    const w = world({popupCheck: {mode: 'yes'}});
    const run = runDispatcher(w, payload(asked(MERGE), {cwd: w.repo}));
    expect(run.exitCode).toBe(0);
    const shown = JSON.parse(run.stdout) as {systemMessage: string};
    expect(shown.systemMessage).toContain('the check of this pop-up did not');
    expect(shown.systemMessage).toContain('popupCheck.mode: Invalid option');
  }, 30_000);
});

describe('the printed command, pasted into a shell', () => {
  const HARD = {
    header: 'Lantern',
    options: [
      {
        description: "it's bright; costs $HOME `now`",
        label: 'Red (Recommended)',
      },
      {description: '"quoted" * and !bang', label: '-Blue'},
    ],
    question: `The hall is dark, and it's "late". ${'We wait for $PATH. '.repeat(12)}Which colour is right?`,
  };

  test('files nothing until the priority is chosen, then the whole question', async () => {
    const w = world({popupCheck: {mode: 'inbox'}});
    const decision = await popupCheck(
      {env: w.env, now: NOW, stdin: payload(asked(HARD), {cwd: w.repo})},
      {typed: deps().typed},
    );
    if (decision.kind !== 'sentBack') throw new Error(decision.why);
    const [command] = printedCommands(decision.text);
    if (command == null) throw new Error('no command was printed');

    const unedited = paste(w, command);
    expect(unedited.exitCode).toBe(2);
    expect(unedited.stderr).toContain('priority');
    expect(questions(w)).toHaveLength(0);

    const run = paste(w, command.replace(PRIORITY_PLACEHOLDER, '0'));
    expect(run.exitCode).toBe(0);
    const [filed] = questions(w);
    expect(filed?.title).toBe('Which colour is right?');
    const parsed = parseAsk(filed?.description ?? null);
    if (!parsed.ok) throw new Error(parsed.reason);
    expect(parsed.ask).toMatchObject({
      header: 'Lantern',
      options: [
        {label: 'Red', why: HARD.options[0]?.description},
        {label: '-Blue', why: HARD.options[1]?.description},
      ],
      recommended: 0,
    });
    expect(parsed.ask.context).toEqual([
      HARD.question.replace(' Which colour is right?', ''),
    ]);
  }, 30_000);

  test('a permission question is filed once its reason is given', async () => {
    const w = world({
      permissionCheck: {enabled: true},
      popupCheck: {mode: 'permission'},
    });
    const decision = await popupCheck({
      env: w.env,
      now: NOW,
      stdin: payload(asked(MERGE), {cwd: w.repo}),
    });
    if (decision.kind !== 'sentBack') throw new Error(decision.why);
    const [command] = printedCommands(decision.text);
    if (command == null) throw new Error('no command was printed');
    expect(paste(w, command).exitCode).toBe(2);
    expect(questions(w)).toHaveLength(0);
    const reason = 'you asked to see it first';
    const run = paste(w, command.replace(ANYWAY_PLACEHOLDER, reason));
    expect(run.exitCode).toBe(0);
    expect(questions(w)[0]?.description).toContain(reason);
  }, 30_000);
});

describe('install', () => {
  function installed(dispatch: boolean) {
    const sb = createSandbox();
    sandboxes.push(sb);
    const env = {
      HOME: join(sb.path, 'home'),
      XDG_CONFIG_HOME: join(sb.path, 'xdg'),
    };
    return (mode: string): string => {
      sb.writeFile(
        'justin-sdk.config.json',
        JSON.stringify({
          componentConfig: {thread: {popupCheck: {mode}}},
          components: ['thread-hooks-setup'],
          hooks: {dispatch},
        }),
      );
      setQuiet(true);
      const spy = spyOn(console, 'log').mockImplementation(() => undefined);
      try {
        stepClaudeSettings(sb.path);
        stepThreadHooks(sb.path, handlersByKnob(sb.path, env));
      } finally {
        spy.mockRestore();
        setQuiet(false);
      }
      return readFileSync(join(sb.path, '.claude', 'settings.json'), 'utf8');
    };
  }

  test('with the dispatcher, no mode changes settings.json', () => {
    const settings = installed(true);
    const off = settings('off');
    expect([settings('permission'), settings('inbox')]).toEqual([off, off]);
  });

  test('without it, the entry is written where the switch is on, and taken back', () => {
    const settings = installed(false);
    const off = settings('off');
    expect(off).not.toContain('popup-check');
    const on = JSON.parse(settings('permission')) as {
      hooks: {PreToolUse: unknown[]};
    };
    expect(on.hooks.PreToolUse).toContainEqual({
      hooks: [
        {command: 'bun run justin-sdk thread popup-check', type: 'command'},
      ],
      matcher: 'AskUserQuestion',
    });
    expect(settings('off')).toBe(off);
  });
});
