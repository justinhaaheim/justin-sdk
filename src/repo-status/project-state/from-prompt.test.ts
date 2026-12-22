/**
 * `repo-status status --from-prompt` (home-base-5igc3.113.6): which repos a prompt
 * names, the switch, the budget and the cap. Stand-ins only: no repo is read.
 */

import type {FromPromptDeps} from './from-prompt';

import {afterAll, beforeAll, describe, expect, test} from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {
  FROM_PROMPT_BUDGET_MS,
  fromPrompt,
  MAX_PROMPT_REPOS,
  realReadFirst,
  reposNamedIn,
} from './from-prompt';

const NAMES = [
  'garden-planner',
  'prompts',
  'home-base',
  'atlas',
  'sample-api-tool',
];

let dir: string;
let dev: string;
let on: string;
let off: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'project-state-fp-'));
  dev = join(dir, 'Dev');
  for (const name of NAMES)
    mkdirSync(join(dev, name, '.git'), {recursive: true});
  mkdirSync(join(dev, 'not-a-repo'), {recursive: true});
  on = join(dir, 'on');
  off = join(dir, 'off');
  mkdirSync(join(on, 'project-state'), {recursive: true});
  writeFileSync(
    join(on, 'project-state', 'config.json'),
    '{"everyMayorMessage": true}',
  );
});
afterAll(() => rmSync(dir, {force: true, recursive: true}));

describe('reposNamedIn', () => {
  test('[NC-repo-words] "Garden Planner", "garden-planner" and "the prompts repo" are recognised', () => {
    expect(reposNamedIn('Can you fix Garden Planner?', NAMES)).toEqual([
      'garden-planner',
    ]);
    expect(reposNamedIn('in garden-planner, the plot list', NAMES)).toEqual([
      'garden-planner',
    ]);
    expect(
      reposNamedIn('Edit the prompts repo, then home base', NAMES),
    ).toEqual(['prompts', 'home-base']);
    expect(reposNamedIn('GARDEN  PLANNER', NAMES)).toEqual(['garden-planner']);
  });

  test('a word inside another word, or none named, finds nothing', () => {
    expect(reposNamedIn('lifelong promptsy', NAMES)).toEqual([]);
    expect(reposNamedIn('Hello there', NAMES)).toEqual([]);
  });
});

function deps(
  env: string,
  prompt: string,
  result: Awaited<ReturnType<FromPromptDeps['readFirst']>>,
): {asked: string[][]; deps: FromPromptDeps} {
  const asked: string[][] = [];
  return {
    asked,
    deps: {
      command: 'bun run repo-tool',
      devRoot: dev,
      env: {XDG_CONFIG_HOME: env},
      prompt,
      readFirst: async (repos) => {
        asked.push([...repos]);
        return await Promise.resolve(result);
      },
      tool: 'repo-tool',
    },
  };
}

const OK = {error: null, stdout: 'READ FIRST text\n', timedOut: false};

describe('fromPrompt', () => {
  test('switch off: nothing printed, nothing read', async () => {
    const {asked, deps: d} = deps(off, 'garden planner please', OK);
    expect(await fromPrompt(d)).toBe('');
    expect(asked).toEqual([]);
  });

  test('switch on and a repo named: its READ FIRST', async () => {
    const {asked, deps: d} = deps(on, 'garden planner please', OK);
    expect(await fromPrompt(d)).toBe('READ FIRST text');
    expect(asked).toEqual([['garden-planner']]);
  });

  test('switch on and no repo named: nothing', async () => {
    const {asked, deps: d} = deps(on, 'what is on my plate today?', OK);
    expect(await fromPrompt(d)).toBe('');
    expect(asked).toEqual([]);
  });

  test('past the budget it says so, with the command for the rest', async () => {
    const {deps: d} = deps(on, 'the prompts repo', {
      error: null,
      stdout: '',
      timedOut: true,
    });
    expect(await fromPrompt(d)).toBe(
      `repo-tool: READ FIRST for prompts was not finished in time (${FROM_PROMPT_BUDGET_MS / 1000} s): run bun run repo-tool prompts`,
    );
  });

  test('more repos than the limit: the rest are named with their command', async () => {
    const {asked, deps: d} = deps(
      on,
      'atlas, prompts, home-base and garden planner',
      OK,
    );
    const text = await fromPrompt(d);
    expect(asked[0]).toHaveLength(MAX_PROMPT_REPOS);
    expect(text).toContain(
      'Also named, not read (at most 3 per message): garden-planner. Run bun run repo-tool garden-planner',
    );
  });

  test('output past 10,000 characters is cut, saying so', async () => {
    const {deps: d} = deps(on, 'prompts', {
      error: null,
      stdout: 'y'.repeat(30_000),
      timedOut: false,
    });
    const text = await fromPrompt(d);
    expect(text.length).toBeLessThanOrEqual(10_000);
    expect(text).toContain('Run bun run repo-tool prompts for all of it.');
  });
});

describe('realReadFirst', () => {
  test('[NC-kill-group] at the budget it stops the child and everything the child started', async () => {
    const started = join(dir, 'grandchild-started');
    const late = join(dir, 'grandchild-lived');
    const script = `(touch '${started}'; sleep 1; touch '${late}') & wait`;
    const result = await realReadFirst(
      ['/bin/sh', '-c', script],
      process.env,
      400,
    );
    expect(result).toEqual({error: null, stdout: '', timedOut: true});
    expect(existsSync(started)).toBe(true);
    await Bun.sleep(1200);
    expect(existsSync(late)).toBe(false);
  });

  test('a child that fails is an error with its exit code, never an empty answer', async () => {
    expect(
      await realReadFirst(['/bin/sh', '-c', 'exit 3'], process.env, 5000),
    ).toEqual({error: 'exit 3', stdout: '', timedOut: false});
  });
});
