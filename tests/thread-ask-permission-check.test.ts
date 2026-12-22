/**
 * `thread ask` sends back a P0 that only asks permission to merge, push,
 * publish or leave a worktree (home-base-8etk4.1).
 *
 * Every question here is made up. The real ones are replayed by home-base
 * `bun run replay:ask-check`, which holds ids only: this package is copied to a
 * GitHub repo at every publish.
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
  validateAsk,
} from '../src/thread/ask';
import {parseAsk} from '../src/thread/ask-format';
import {
  type PermissionAction,
  permissionAskedFor,
} from '../src/thread/ask-permission-check';
import {ANYWAY_PLACEHOLDER} from '../src/thread/ask-permission-refusal';
import {resolvePermissionCheckConfig} from '../src/thread/permission-check-knob';
import {ensureSessionBead} from '../src/thread/session-bead';
import {initRepo} from './git-fixtures';
import {needBr} from './pinned-br';
import {createSandbox} from './sandbox';

const SESSION = '5e551011-aaaa-4bbb-8ccc-0123456789ab';
const MERGE = 'May I merge the lantern branch into main?';

const sandboxes: Sandbox[] = [];
const spies: {mockRestore: () => void}[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  for (const sb of sandboxes.splice(0)) sb.cleanup();
});

function asks(
  question: string,
  extra: Partial<Parameters<typeof permissionAskedFor>[0]> = {},
): PermissionAction | null {
  return permissionAskedFor({
    context: [],
    form: 'approve',
    priority: 0,
    question,
    ...extra,
  });
}

describe('permissionAskedFor', () => {
  const caught: [string, PermissionAction][] = [
    [MERGE, 'merge'],
    ['Can I merge this into garden main now? It adds a menu.', 'merge'],
    ['OK to merge worktree-lantern into main?', 'merge'],
    ['The lantern work is done: may I merge it to main?', 'merge'],
    ['Approve merging the lantern branch?', 'merge'],
    ['Merge the lantern branch into main, or wait for tomorrow?', 'merge'],
    ['Should I push the lantern branch to GitHub?', 'push'],
    ['Do you want me to push these commits?', 'push'],
    ['Push the fix to your phone?', 'publish'],
    ['Should I publish the lantern fix as an over-the-air update?', 'publish'],
    ['Publish version 1.4 of the SDK now?', 'publish'],
    [
      'Publish the update to your phone, or test it on the simulator first?',
      'publish',
    ],
    ['May I leave this worktree?', 'leaveWorktree'],
    [
      "May I leave this session's worktree to merge the lantern work into main?",
      'leaveWorktree',
    ],
  ];
  for (const [question, action] of caught) {
    test(`${action}: ${question}`, () => {
      expect(asks(question)).toBe(action);
    });
  }

  const through: [string, string][] = [
    ['another verb', 'Run the first orders now? The script is merged to main'],
    ['a which question', 'Which lantern branches may I merge into main?'],
    ['a how question', 'How should I publish the lantern update?'],
    ['a second real choice', 'Merge the branch into main, or rebuild it?'],
    ['a second question', `${MERGE} Which name should the menu have?`],
    ['a check skipped', 'Publish the update without the release check?'],
    ['untested work', 'Merge the untested lantern branch into main?'],
    ['work destroyed', 'Merge the branch into main and delete the old one?'],
    ['a forced push', 'May I force-push the lantern branch to origin?'],
    ['history rewritten', 'Drop two commits before I push the branch?'],
    ['money', 'Publish the update with a $20 build?'],
    ['a pull request', 'May I merge the pull request into main?'],
    ["someone else's repo", 'May I push the branch to the upstream repo?'],
    ['a public audience', 'Publish the update to the App Store?'],
    ['a web page', 'Publish the update to the garden website?'],
    ['private content', 'May I push my private notes to GitHub?'],
    ['a second action', 'Merge the branch into main and turn it on?'],
    ['a merge of data', 'May I merge the two contact lists?'],
    ['the main list', 'Merge these notes into the main list?'],
    ['a noun', 'Push notifications on your phone: keep them?'],
    ['a merge conflict', 'Merge conflict in main: which side wins?'],
    ['keeping a worktree', 'Leave the old worktree in place?'],
    ['an unclear leave', 'Should I leave the worktree?'],
    ['Claude as the object', 'Can the mayor merge the branch into main?'],
    ['his own hands', 'Merge the branch into main yourself?'],
    ['the sandbox', 'May I merge the branch to main outside the sandbox?'],
  ];
  for (const [why, question] of through) {
    test(`gets through, ${why}: ${question}`, () => {
      expect(asks(question)).toBeNull();
    });
  }

  test('only a P0, and never form do', () => {
    for (const priority of [1, 2, 3, 4]) {
      expect(asks(MERGE, {priority})).toBeNull();
    }
    expect(asks(MERGE, {form: 'do'})).toBeNull();
    expect(asks(MERGE, {form: 'pick'})).toBe('merge');
  });

  test('a context line can stop it from firing, never make it fire', () => {
    for (const line of [
      'You said not to merge this until Friday.',
      'It needs a force-push to origin.',
      'The main checkout holds uncommitted work of another session.',
      'Two tests are still failing.',
      'The sandbox refused the merge.',
      'Claude Code denied it: the step was blocked by a permission check.',
    ]) {
      expect(asks(MERGE, {context: ['All of it is built.', line]})).toBeNull();
    }
    // The worktree guard's refusal is what leaving the worktree settles.
    expect(
      asks('May I leave this worktree?', {
        context: ["Claude Code's guard refuses git in the main checkout."],
      }),
    ).toBe('leaveWorktree');
    expect(
      asks('Which colour should the lantern have?', {
        context: ['May I merge the lantern branch into main?'],
      }),
    ).toBeNull();
  });
});

describe('the switch', () => {
  const resolve = (
    layers: Parameters<typeof resolvePermissionCheckConfig>[0],
  ) => {
    const problems: string[] = [];
    return {...resolvePermissionCheckConfig(layers, problems), problems};
  };

  test('off by default, and either file can turn it on or off', () => {
    expect(resolve([])).toEqual({
      enabled: false,
      enabledSource: 'default',
      problems: [],
      unknown: null,
    });
    const on = {enabled: true};
    const off = {enabled: false};
    const both = (user: unknown, project: unknown) =>
      resolve([
        {name: 'user', section: user},
        {name: 'project', section: project},
      ]);
    expect(both(on, undefined).enabled).toBe(true);
    expect(both(undefined, on).enabled).toBe(true);
    expect(both(on, off).enabled).toBe(false);
  });

  test('a file that cannot be read, or a bad value, is unknown until a later file settles it', () => {
    const unreadable = {name: 'user' as const, unreadable: 'user file: bad'};
    expect(resolve([unreadable]).unknown).toBe('user file: bad');
    expect(
      resolve([unreadable, {name: 'project', section: {enabled: true}}]),
    ).toMatchObject({enabled: true, unknown: null});
    const bad = resolve([{name: 'user', section: {enabled: 'yes'}}]);
    expect(bad.enabled).toBe(false);
    expect(bad.unknown).toContain('not true or false');
    expect(bad.problems).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// thread ask, on a scratch beads database
// ---------------------------------------------------------------------------

interface World {
  env: Record<string, string | undefined>;
  repo: string;
  userConfig: string;
}

/** A scratch repo whose own config turns session beads on. */
function world(permissionCheck?: unknown): World {
  needBr();
  const sb = createSandbox();
  sandboxes.push(sb);
  const xdg = join(sb.path, 'xdg');
  mkdirSync(join(xdg, 'justin-sdk'), {recursive: true});
  const userConfig = join(xdg, 'justin-sdk', 'config.json');
  writeFileSync(
    userConfig,
    JSON.stringify({
      componentConfig: {
        thread: permissionCheck === undefined ? {} : {permissionCheck},
      },
    }),
  );
  const cli = join(import.meta.dirname, '..', 'src', 'cli.ts');
  const repo = initRepo(sb, 'ask-repo', {
    'justin-sdk.config.json': JSON.stringify({
      componentConfig: {
        thread: {
          // The next check would send these questions back for the change they
          // name in no flag: thread-ask-change-check.test.ts has the two together.
          changeCheck: {enabled: false},
          enabled: true,
          sessionBeads: true,
        },
      },
    }),
    'package.json': JSON.stringify({
      name: 'ask-repo',
      scripts: {'justin-sdk': `${process.execPath} ${cli}`},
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

const P0: AskInput = {
  approve: true,
  context: ["The lantern's menu is built and tested."],
  default: null,
  do: false,
  header: 'Merge',
  options: [],
  priority: '0',
  question: MERGE,
  recommend: null,
};

function options(w: World, extra: Partial<Parameters<typeof fileAsk>[0]> = {}) {
  return {
    ...P0,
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

describe('thread ask with the check off', () => {
  test('files the question exactly as before, whatever --anyway says', async () => {
    for (const knob of [undefined, {enabled: false}]) {
      const w = world(knob);
      const errors = captureErrors();
      expect(await runThreadAsk(options(w))).toBe(0);
      expect(await runThreadAsk(options(w, {anyway: 'It is new.'}))).toBe(0);
      expect(errors).toEqual([]);
      const [first, second] = questions(w);
      expect(questions(w)).toHaveLength(2);
      expect(first?.description).toBe(second?.description ?? '');
      expect(first?.description).not.toContain('It is new.');
      for (const issue of [first, second]) {
        expect(issue?.labels).not.toContain('asked-anyway');
      }
      for (const spy of spies.splice(0)) spy.mockRestore();
    }
  });
});

describe('thread ask with the check on', () => {
  test('sends the question back: exit 2, nothing filed, why, what to do, and how to file it', async () => {
    const w = world({enabled: true});
    const outcome = await fileAsk(options(w));
    expect(outcome.kind).toBe('permissionNotNeeded');
    expect(questions(w)).toHaveLength(0);
    const {exitCode, lines} = describeAskOutcome(outcome, PLAIN_STYLE);
    const text = lines.join('\n');
    expect(exitCode).toBe(2);
    expect(text).toContain('nothing was filed');
    expect(text).toContain('This is not a question that sessions should be');
    expect(text).toContain('ExitWorktree tool with action "keep"');
    expect(text).toContain('Merge main into your branch.');
    expect(text).toContain('Run the tests.');
    expect(text).toContain('Never force.');
    expect(text).toContain("--anyway 'why this case is different'");
    expect(text).toContain("replace 'why this case is different' in this");
    expect(text).toContain('Unreplaced, it is refused.');
  });

  test('leaves every other question alone', async () => {
    const w = world({enabled: true});
    const kinds = [
      await fileAsk(options(w, {question: 'Which colour is it?'})),
      await fileAsk(options(w, {approve: false, do: true})),
      await fileAsk(
        options(w, {
          default: 'I merge it.',
          defaultWaits: false,
          priority: '2',
        }),
      ),
    ].map((outcome) => outcome.kind);
    expect(kinds).toEqual(['filed', 'filed', 'filed']);
  });

  test('the printed command, pasted into a shell, files the question once its reason is replaced, and nothing before', async () => {
    const w = world({enabled: true});
    // Everything a shell could break: quotes, $, backticks, a leading dash.
    const context = [
      "It's built; run `bun run lantern` with $HOME set.",
      '- "quoted" * and !bang',
    ];
    const outcome = await fileAsk(
      options(w, {
        approve: false,
        context,
        options: ['Yes: I merge it', "Not yet: it stays on 'lantern'"],
        recommend: 'a',
      }),
    );
    if (outcome.kind !== 'permissionNotNeeded') throw new Error(outcome.kind);
    const printed = describeAskOutcome(outcome, PLAIN_STYLE)
      .lines.join('\n')
      .split('\n')
      .find((line) => line.trimStart().startsWith('bun run justin-sdk'));
    if (printed == null) throw new Error('no command was printed');
    const env = Object.fromEntries(
      Object.entries({...process.env, ...w.env}).filter(
        (entry): entry is [string, string] => entry[1] != null,
      ),
    );
    const paste = (command: string) =>
      Bun.spawnSync(['/bin/zsh', '-f', '-c', command], {
        cwd: w.repo,
        env,
        stdin: 'ignore',
      });
    const unedited = paste(printed);
    expect(unedited.exitCode).toBe(2);
    expect(unedited.stderr.toString()).toContain('still holds the placeholder');
    expect(questions(w)).toHaveLength(0);

    const reason = 'you asked to see the lantern first';
    const run = paste(printed.replace(ANYWAY_PLACEHOLDER, reason));
    expect(run.stderr.toString()).not.toContain('refused');
    expect(run.exitCode).toBe(0);
    const [filed] = questions(w);
    expect(filed?.title).toBe(MERGE);
    expect(filed?.labels).toContain('asked-anyway');
    const parsed = parseAsk(filed?.description ?? null);
    if (!parsed.ok) throw new Error(parsed.reason);
    expect(parsed.ask).toMatchObject({
      form: 'pick',
      header: 'Merge',
      recommended: 0,
    });
    expect(parsed.ask.context[0]).toContain(reason);
    expect(parsed.ask.context.slice(1)).toEqual(context);
    expect(parsed.ask.options.map((option) => option.label)).toEqual([
      'Yes',
      'Not yet',
    ]);
  });

  test('--anyway puts the reason first in the context, and changes nothing on a question the check lets through', async () => {
    const w = world({enabled: true});
    const anyway = 'You asked to see it first.';
    const filed = await fileAsk(options(w, {anyway}));
    if (filed.kind !== 'filed') throw new Error(filed.kind);
    expect(filed.fields.context[0]).toContain(anyway);
    expect(describeAskOutcome(filed, PLAIN_STYLE).lines.join('\n')).toContain(
      anyway,
    );
    const other = await fileAsk(
      options(w, {anyway, question: 'Which colour is it?'}),
    );
    if (other.kind !== 'filed') throw new Error(other.kind);
    expect(other.description).not.toContain(anyway);
    const labelled = questions(w).filter((issue) =>
      (issue.labels ?? []).includes('asked-anyway'),
    );
    expect(labelled.map((issue) => issue.id)).toEqual([filed.id]);
  });
});

describe('--anyway is refused in one line when empty, repeated or the placeholder', () => {
  test('whether the check is on or off', () => {
    const empty = validateAsk({...P0, anyway: '  '});
    expect(empty).toMatchObject({ok: false});
    expect(empty.ok ? '' : empty.reason).toContain('--anyway is empty');
    const twice = validateAsk({...P0, repeatedFlags: ['anyway']});
    expect(twice.ok ? '' : twice.reason).toContain(
      '--anyway was given more than once',
    );
    // The help spells it in angle brackets, and a session may tidy it up.
    for (const anyway of [
      ANYWAY_PLACEHOLDER,
      `<${ANYWAY_PLACEHOLDER}>`,
      '  Why this case is  different. ',
    ]) {
      const unedited = validateAsk({...P0, anyway});
      const reason = unedited.ok ? '' : unedited.reason;
      expect(reason).toContain('still holds the placeholder');
      expect(reason).toContain('replace it with your reason');
      expect(reason).not.toContain('\n');
    }
    const real = `${ANYWAY_PLACEHOLDER}: you asked to see it first`;
    expect(validateAsk({...P0, anyway: real})).toMatchObject({
      anyway: real,
      ok: true,
    });
  });

  test('on the command line, and --help names the flag and the switch', () => {
    const w = world();
    const cli = join(import.meta.dirname, '..', 'src', 'cli.ts');
    const env = Object.fromEntries(
      Object.entries({...process.env, ...w.env}).filter(
        (entry): entry is [string, string] => entry[1] != null,
      ),
    );
    const thread = (args: string[]) =>
      Bun.spawnSync([process.execPath, cli, 'thread', 'ask', ...args], {
        cwd: w.repo,
        env,
        stdin: 'ignore',
      });
    const twice = [MERGE, '-p', '0', '--anyway', 'a', '--anyway', 'b'];
    const refused = thread(twice);
    expect(refused.exitCode).toBe(2);
    expect(refused.stderr.toString()).toContain(
      '--anyway was given more than once',
    );
    expect(questions(w)).toHaveLength(0);
    // Collapsed: yargs wraps piped help at a width set by the checkout's path.
    const help = thread(['--help']).stdout.toString().replace(/\s+/g, ' ');
    expect(help).toContain('--anyway');
    expect(help).toContain('thread.permissionCheck.enabled');
  });
});

describe('the check fails open', () => {
  test('an unreadable user config files the question and says so on stderr', async () => {
    const w = world({enabled: true});
    writeFileSync(w.userConfig, '{ not json');
    const errors = captureErrors();
    expect(await runThreadAsk(options(w))).toBe(0);
    expect(questions(w)).toHaveLength(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('the permission check did not run');
    expect(errors[0]).toContain('not valid JSON');
    expect(errors[0]).not.toContain('\n');
  });

  test('a throw inside the check files the question and says so on stderr', async () => {
    const w = world({enabled: true});
    const errors = captureErrors();
    const code = await runThreadAsk(
      options(w, {
        permissionAskedFor: () => {
          throw new Error('the lantern went out');
        },
      }),
    );
    expect(code).toBe(0);
    expect(questions(w)).toHaveLength(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('did not run');
    expect(errors[0]).toContain('the lantern went out');
  });
});
