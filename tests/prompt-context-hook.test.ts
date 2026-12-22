/**
 * `prompt-context hook` (home-base-5igc3.113.6): off by default at the cost of
 * one file read; on, only a mayor session in a repo that names a command gets
 * its output, capped at Claude Code's 10,000 characters.
 */

import type {PromptContextDeps} from '../src/prompt-context/hook';

import {afterAll, beforeAll, describe, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {
  capOutput,
  HOOK_OUTPUT_CAP,
  runPromptContext,
  switchOn,
} from '../src/prompt-context/hook';

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'prompt-context-'));
});
afterAll(() => rmSync(dir, {force: true, recursive: true}));

/** A config home whose switch file holds `content`, or none when null. */
function configHome(name: string, content: string | null): string {
  const home = join(dir, name);
  mkdirSync(join(home, 'project-state'), {recursive: true});
  if (content != null) {
    writeFileSync(join(home, 'project-state', 'config.json'), content);
  }
  return home;
}

interface Calls {
  emitted: string[];
  reads: string[];
}

function deps(
  home: string,
  over: Partial<PromptContextDeps> = {},
): {calls: Calls; deps: PromptContextDeps} {
  const calls: Calls = {emitted: [], reads: []};
  return {
    calls,
    deps: {
      emit: async (text) => {
        calls.emitted.push(text);
        await Promise.resolve();
      },
      env: {CLAUDE_PROJECT_DIR: '/hb', XDG_CONFIG_HOME: home},
      isMayor: async () => {
        calls.reads.push('isMayor');
        return await Promise.resolve(true);
      },
      repoCommand: () => {
        calls.reads.push('repoCommand');
        return ['bun', 'run', 'some-tool', '--from-prompt'];
      },
      run: async () => {
        calls.reads.push('run');
        return await Promise.resolve({
          error: null,
          stdout: 'READ FIRST for prompts\n',
          timedOut: false,
        });
      },
      stdin: () => {
        calls.reads.push('stdin');
        return JSON.stringify({
          prompt: 'Work on the prompts repo',
          session_id: 's-1',
        });
      },
      ...over,
    },
  };
}

describe('off by default: one file read, nothing printed', () => {
  test('[NC-switch-off] absent, false or unreadable: no other read, nothing emitted', async () => {
    for (const [name, content] of [
      ['absent', null],
      ['false', '{"everyMayorMessage": false}'],
      ['unreadable', '{not json'],
      ['truthy-string', '{"everyMayorMessage": "true"}'],
    ] as const) {
      const {calls, deps: d} = deps(configHome(name, content));
      expect(await runPromptContext(d)).toBe(0);
      expect({calls, name}).toEqual({
        calls: {emitted: [], reads: []},
        name,
      });
    }
  });

  test('on: the switch reads true only for a literal true', () => {
    expect(
      switchOn({
        XDG_CONFIG_HOME: configHome('on', '{"everyMayorMessage": true}'),
      }),
    ).toBe(true);
    expect(switchOn({XDG_CONFIG_HOME: configHome('off', '{}')})).toBe(false);
  });
});

describe('on', () => {
  const on = (): string => configHome('on2', '{"everyMayorMessage": true}');

  test('a mayor prompt in a repo that names a command gets its output', async () => {
    const {calls, deps: d} = deps(on());
    await runPromptContext(d);
    expect(calls.emitted).toEqual(['READ FIRST for prompts']);
  });

  test('a session that is not a mayor gets nothing, and nothing runs', async () => {
    const {calls, deps: d} = deps(on(), {
      isMayor: async () => await Promise.resolve(false),
    });
    await runPromptContext(d);
    expect(calls.emitted).toEqual([]);
    expect(calls.reads).not.toContain('run');
  });

  test('a repo that names no command gets nothing', async () => {
    const {calls, deps: d} = deps(on(), {repoCommand: () => null});
    await runPromptContext(d);
    expect(calls.emitted).toEqual([]);
  });

  test('a command that prints nothing (no repo named) emits nothing', async () => {
    const {calls, deps: d} = deps(on(), {
      run: async () =>
        await Promise.resolve({error: null, stdout: '\n', timedOut: false}),
    });
    await runPromptContext(d);
    expect(calls.emitted).toEqual([]);
  });

  test('[NC-by-hand] a command stopped at the limit says so, with the command for the rest', async () => {
    const {calls, deps: d} = deps(on(), {
      run: async () =>
        await Promise.resolve({error: null, stdout: '', timedOut: true}),
    });
    await runPromptContext(d);
    expect(calls.emitted[0]).toContain('was not finished in time');
    expect(calls.emitted[0]).toContain(
      'Run bun run justin-sdk repo-status status <repo> for the full state.',
    );
  });

  test('output past 10,000 characters is cut, saying so and naming the command', async () => {
    const long = 'x'.repeat(25_000);
    const {calls, deps: d} = deps(on(), {
      run: async () =>
        await Promise.resolve({error: null, stdout: long, timedOut: false}),
    });
    await runPromptContext(d);
    const [text] = calls.emitted;
    expect(text?.length).toBeLessThanOrEqual(HOOK_OUTPUT_CAP);
    expect(text).toContain('[cut at 10000 characters');
    expect(text).toContain(
      'Run bun run justin-sdk repo-status status <repo> for all of it.',
    );
    expect(capOutput('short', 'c')).toBe('short');
  });
});
