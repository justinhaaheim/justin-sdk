/**
 * `componentConfig.thread.sessionLine` (home-base-jj6lf.6; epic
 * home-base-jj6lf D2, D4): the per-prompt `[thread]` line, `full` (default,
 * byte for byte the line before the knob) or `short`.
 *
 * The capture hook's own use of the knob is tested in
 * thread-session-beads.test.ts ("capture with sessionBeads ON"), with its
 * fake br.
 */

import {afterEach, describe, expect, test} from 'bun:test';
import {mkdirSync} from 'fs';
import {join} from 'path';

import {renderConfigSchema} from '../src/sdk-config';
import {resolveThreadConfig} from '../src/thread/config';
import {
  composeSessionContext,
  composeSessionLine,
  RULES_CLAUSE,
  type SessionLineParts,
} from '../src/thread/session-line';
import {createSandbox, type Sandbox} from './sandbox';

const sandboxes: Sandbox[] = [];
afterEach(() => {
  while (sandboxes.length > 0) sandboxes.pop()?.cleanup();
});

function configWorld(options: {
  project?: Record<string, unknown> | null;
  user?: Record<string, unknown> | null;
}): {cwd: string; env: Record<string, string>} {
  const sb = createSandbox();
  sandboxes.push(sb);
  const cwd = join(sb.path, 'repo');
  mkdirSync(cwd, {recursive: true});
  if (options.project != null) {
    sb.writeFile(
      'repo/justin-sdk.config.json',
      JSON.stringify(options.project),
    );
  }
  if (options.user != null) {
    sb.writeFile('config/justin-sdk/config.json', JSON.stringify(options.user));
  }
  return {cwd, env: {XDG_CONFIG_HOME: join(sb.path, 'config')}};
}

const thread = (knobs: Record<string, unknown>) => ({
  componentConfig: {thread: knobs},
});

/** A session line with every part on: answers, a problem, extras, rules. */
const EVERYTHING: SessionLineParts = {
  answers: [{answer: 'yes', id: 'home-base-q1', question: 'Ship it?'}],
  answersProblem: null,
  beadId: 'home-base-abcde',
  extras: ['⚠️ handoff pickup not done: x'],
  handedOff: {kind: 'awaiting'},
  kind: 'session',
  requests: {done: 22, kind: 'counted', open: 79},
  title: 'All my coding sessions are found',
  titleProblem: null,
};

const REQUEST =
  'new work → bun run justin-sdk thread request "…" · before you yield: bun run justin-sdk thread status';

describe('the full form is the line before the knob, byte for byte', () => {
  test('a session line with every clause', () => {
    const expected = `[thread] session home-base-abcde "All my coding sessions are found" · requests: 79 open, 22 done · new answers from Justin: 1 · ⚠️ handoff pickup not done: x · ${REQUEST} · ${RULES_CLAUSE}`;
    expect(composeSessionLine(EVERYTHING, {rulesInstalled: true})).toBe(
      expected,
    );
    expect(
      composeSessionLine(EVERYTHING, {form: 'full', rulesInstalled: true}),
    ).toBe(expected);
  });

  test('every kind, with and without the rules file, is the same with no form and with full', () => {
    const kinds: SessionLineParts[] = [
      EVERYTHING,
      {kind: 'notFiledYet'},
      {kind: 'indexUnreadable', reason: 'EACCES'},
      {kind: 'workspaceUnknown', reason: 'br --version failed'},
      {
        beadId: 't-1',
        kind: 'session',
        requests: {kind: 'unknown', reason: 'export unreadable'},
        title: null,
        titleProblem: 'beads export unreadable',
      },
    ];
    for (const parts of kinds) {
      for (const rulesInstalled of [false, true]) {
        expect(
          composeSessionContext(parts, {form: 'full', rulesInstalled}),
        ).toBe(composeSessionContext(parts, {rulesInstalled}));
      }
    }
  });
});

describe('the short form', () => {
  test('drops the bead id, the title and the rules path, and keeps the counts and both commands', () => {
    const line = composeSessionLine(
      {
        beadId: 'home-base-abcde',
        kind: 'session',
        requests: {done: 22, kind: 'counted', open: 79},
        title: 'All my coding sessions are found',
        titleProblem: null,
      },
      {form: 'short', rulesInstalled: true},
    );
    expect(line).toBe(
      `[thread] session requests: 79 open, 22 done · ${REQUEST}`,
    );
    // The bead's target: about 110 to 150 characters without extras.
    expect(line.length).toBeGreaterThanOrEqual(110);
    expect(line.length).toBeLessThanOrEqual(150);
    expect(line).not.toContain('home-base-abcde');
    expect(line).not.toContain('All my coding');
    expect(line).not.toContain(RULES_CLAUSE);
  });

  test('still opens with "[thread] session", which context-audit reads as the same line, and names no bead', () => {
    const line = composeSessionLine(EVERYTHING, {form: 'short'});
    expect(line.startsWith('[thread] session ')).toBe(true);
    // home-base src/context-audit/filing.ts THREAD_SESSION_BEAD, copied: the
    // short line must not be read as naming a bead called "requests".
    const bead =
      /\[thread\] session ([a-z][a-z0-9]*(?:-[a-z0-9]+)*-[a-z0-9]{3,}(?:\.\d+)*)(?=[\s"·]|$)/u.exec(
        line,
      );
    expect(bead).toBeNull();
  });

  test('keeps every extra part: answers and their bullets, the handoff warning, pickup notes', () => {
    const context = composeSessionContext(EVERYTHING, {
      form: 'short',
      rulesInstalled: true,
    });
    expect(context).toBe(
      [
        '⚠️ HANDED OFF: this session already ran thread handoff, and no successor has linked yet. Before doing any work, tell Justin and ask whether to go on here or there: work done here does not reach the other session, and he may be talking to the wrong one.',
        `[thread] session requests: 79 open, 22 done · new answers from Justin: 1 · ⚠️ handoff pickup not done: x · ${REQUEST}`,
        '- Ship it? (home-base-q1) → Justin: yes',
      ].join('\n'),
    );
  });

  test('keeps an unreadable count and an unreadable-answers note', () => {
    const line = composeSessionLine(
      {
        answersProblem: 'beads export unreadable',
        beadId: 't-1',
        kind: 'session',
        requests: {kind: 'unknown', reason: 'could not read x'},
        title: null,
        titleProblem: 'beads export unreadable',
      },
      {form: 'short', rulesInstalled: true},
    );
    expect(line).toBe(
      `[thread] session requests: unknown (could not read x) · answers: unknown (beads export unreadable) · ${REQUEST}`,
    );
  });

  test('the problem kinds keep their head and drop only the rules path', () => {
    for (const parts of [
      {kind: 'notFiledYet'},
      {kind: 'indexUnreadable', reason: 'EACCES'},
      {kind: 'workspaceUnknown', reason: 'br --version failed'},
    ] satisfies SessionLineParts[]) {
      const full = composeSessionLine(parts, {rulesInstalled: true});
      const short = composeSessionLine(parts, {
        form: 'short',
        rulesInstalled: true,
      });
      expect(short).toBe(full.replace(` · ${RULES_CLAUSE}`, ''));
      expect(short).not.toBe(full);
    }
  });
});

describe('componentConfig.thread.sessionLine resolves like the other thread knobs', () => {
  test('default full when no file says anything', () => {
    const {cwd, env} = configWorld({});
    const resolved = resolveThreadConfig({cwd, env});
    expect(resolved.sessionLine).toBe('full');
    expect(resolved.sessionLineSource).toBe('default');
  });

  test('the user file can set short, and the project file wins over it', () => {
    const user = configWorld({user: thread({sessionLine: 'short'})});
    expect(resolveThreadConfig(user).sessionLine).toBe('short');
    expect(resolveThreadConfig(user).sessionLineSource).toBe('user');

    const both = configWorld({
      project: thread({sessionLine: 'full'}),
      user: thread({sessionLine: 'short'}),
    });
    expect(resolveThreadConfig(both).sessionLine).toBe('full');
    expect(resolveThreadConfig(both).sessionLineSource).toBe('project');
  });

  test('a misspelled value is named as a problem and the line stays full', () => {
    const {cwd, env} = configWorld({user: thread({sessionLine: 'shrot'})});
    const resolved = resolveThreadConfig({cwd, env});
    expect(resolved.sessionLine).toBe('full');
    expect(resolved.problems.join('\n')).toContain('sessionLine');
  });

  test('`justin-sdk config schema` names the key with its default', () => {
    const rendered = renderConfigSchema({
      env: {XDG_CONFIG_HOME: '/xdg'},
      projectRoot: '/repo',
    });
    const lines = rendered
      .split('\n')
      .filter((line) => line.includes('componentConfig.thread.sessionLine'));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join('\n')).toContain('full');
  });
});
