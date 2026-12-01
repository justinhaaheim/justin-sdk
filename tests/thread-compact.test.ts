/**
 * Compaction for mayor sessions (home-base-13h2s.7.1): the scope resolver,
 * the guidance cap, the PreCompact handler, `thread compact` and `--done`,
 * session-start's addition, the wind-down directive, the dispatcher's
 * PreCompact merge, and install. The br writes are exercised through the
 * injected CompactDeps, so no real beads database is touched.
 */

import type {CompactDeps, RoleRead} from '../src/thread/compact';

import {afterEach, describe, expect, spyOn, test} from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import {tmpdir} from 'os';
import {join} from 'path';

import {mergePreCompactOutputs, runHookDispatch} from '../src/hook-dispatch';
import {handlersByKnob} from '../src/hook-knobs';
import {setQuiet} from '../src/setup-helpers';
import {
  buildCompactGuidance,
  COMPACT_GUIDANCE_CAP,
  COMPACT_QUESTION,
  compactHookLogPath,
  compactScope,
  compactSessionStartAddition,
  preparedStatePath,
  readCompactGuidanceTemplate,
  runCompactGuidanceHook,
  runThreadCompact,
} from '../src/thread/compact';
import {MAYOR_ROLE_LABEL} from '../src/thread/session-bead';
import {
  stepThreadHooks,
  THREAD_COMPACT_GUIDANCE_HOOK_COMMAND,
} from '../src/thread-hooks-setup';
import {
  COMPACT_WRAP_UP_DIRECTIVE,
  HANDOFF_WRAP_UP_DIRECTIVE,
  resolveHandoffCompact,
  WRAP_UP_DIRECTIVE,
  wrapUpDirectiveFor,
} from '../src/usage-check';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0)
    rmSync(dirs.pop() ?? '', {force: true, recursive: true});
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'compact-test-'));
  dirs.push(dir);
  return dir;
}

const SID = '11111111-2222-4333-8444-555555555555';
const MAYOR: RoleRead = {kind: 'read', labels: [MAYOR_ROLE_LABEL, 'x']};
const NOT_MAYOR: RoleRead = {kind: 'read', labels: ['session-role:conductor']};

/** An env with the session's launch variables blanked (CLAUDE.md Gotchas). */
function testEnv(stateDir: string): Record<string, string | undefined> {
  return {
    CLAUDE_CODE_SESSION_ID: SID,
    JUSTIN_SDK_COMPACT_TRIAL: '',
    JUSTIN_SDK_COMPACT_TRIAL_OF: '',
    JUSTIN_SDK_CONTINUES: '',
    JUSTIN_THREADS_STATE_DIR: stateDir,
  };
}

// ---------------------------------------------------------------------------

describe('compactScope', () => {
  const base = {env: {}, knob: () => true, role: () => MAYOR};

  test('mayor with the knob on', () => {
    expect(compactScope(base).kind).toBe('mayor');
  });

  test('the knob off is off, and the role is never read', () => {
    let roleRead = false;
    const scope = compactScope({
      ...base,
      knob: () => false,
      role: () => {
        roleRead = true;
        return MAYOR;
      },
    });
    expect(scope.kind).toBe('off');
    expect(scope.reason).toContain('componentConfig.thread.handoff.compact');
    expect(roleRead).toBe(false);
  });

  test('a non-mayor session is off', () => {
    expect(compactScope({...base, role: () => NOT_MAYOR}).kind).toBe('off');
  });

  test('a role that cannot be read is off, never mayor, and says so', () => {
    const scope = compactScope({
      ...base,
      role: () => ({kind: 'unreadable', reason: 'br is locked'}),
    });
    expect(scope.kind).toBe('off');
    expect(scope.reason).toContain('br is locked');
    const thrown = compactScope({
      ...base,
      role: () => {
        throw new Error('boom');
      },
    });
    expect(thrown.kind).toBe('off');
  });

  test('a subagent payload is off, whatever else says', () => {
    expect(compactScope({...base, agentId: 'agent-1'}).kind).toBe('off');
    expect(
      compactScope({
        ...base,
        agentId: 'agent-1',
        env: {JUSTIN_SDK_COMPACT_TRIAL: 'uuid'},
      }).kind,
    ).toBe('off');
  });

  test('the trial variables are in scope whatever the knob and role say', () => {
    const scope = compactScope({
      env: {
        JUSTIN_SDK_COMPACT_TRIAL: 'uuid',
        JUSTIN_SDK_COMPACT_TRIAL_OF: 'sid',
      },
      knob: () => false,
      role: () => NOT_MAYOR,
    });
    expect(scope).toMatchObject({kind: 'trial', trial: 'uuid', trialOf: 'sid'});
  });
});

describe('buildCompactGuidance', () => {
  const template = readCompactGuidanceTemplate();

  test('the template is the eight-heading guidance', () => {
    expect(template.ok).toBe(true);
    if (!template.ok) return;
    expect(template.text).toContain('8. Identifiers.');
    expect(buildCompactGuidance({note: null, template: template.text})).toBe(
      template.text.trimEnd(),
    );
  });

  test('F1: a plain heading (no draft marker) and questions from other sessions under heading 3', () => {
    if (!template.ok) throw new Error(template.reason);
    const firstLine = template.text.split('\n')[0] ?? '';
    expect(firstLine.startsWith('# ')).toBe(true);
    expect(firstLine.toLowerCase()).not.toContain('draft');
    const three =
      /\n3\. Open questions\.([^\n]*)/.exec(template.text)?.[1] ?? '';
    expect(three).toContain('filed by another session');
    expect(three).toContain('discussed, relayed or waited on');
  });

  test("G3: item 4 says who made each decision, and a rule the session made up is never Justin's", () => {
    if (!template.ok) throw new Error(template.reason);
    // home-base-13h2s.7.4: the shared evaluation's costliest pair-B loss was a
    // rule the mayor made up that travelled as Justin's standing rule.
    const four = /\n(4\. [^\n]*)/.exec(template.text)?.[1] ?? '';
    expect(four).toBe(
      "4. Decisions and rules. Each decision made in this conversation, with the reason, and who made it: Justin (quote him) or the session. A rule the session made up for itself is the session's rule, never Justin's: label it so, and never list it under 1. Each approach that was considered and rejected, with why.",
    );
  });

  test('the note follows the guidance', () => {
    if (!template.ok) throw new Error(template.reason);
    const text = buildCompactGuidance({
      note: 'keep Q431',
      template: template.text,
    });
    expect(text.endsWith('keep Q431')).toBe(true);
  });

  test('the cap: a long note is cut, the text says so, and the total stays under 9,000', () => {
    if (!template.ok) throw new Error(template.reason);
    const text = buildCompactGuidance({
      note: 'n'.repeat(20_000),
      template: template.text,
    });
    expect(text.length).toBeLessThanOrEqual(COMPACT_GUIDANCE_CAP);
    expect(text).toContain('The note was cut');
  });

  test('the cap holds for a template that alone passes it', () => {
    const text = buildCompactGuidance({
      note: 'x',
      template: 't'.repeat(12_000),
    });
    expect(text.length).toBeLessThanOrEqual(COMPACT_GUIDANCE_CAP);
    expect(text).toContain('The guidance was cut');
  });
});

// ---------------------------------------------------------------------------

function payload(extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    custom_instructions: null,
    cwd: '/nowhere',
    hook_event_name: 'PreCompact',
    session_id: SID,
    transcript_path: '/nowhere/x.jsonl',
    trigger: 'manual',
    ...extra,
  });
}

describe('thread compact-guidance --hook (PreCompact)', () => {
  test('knob off: prints nothing, exits 0, writes nothing', async () => {
    const state = tempDir();
    const result = await runCompactGuidanceHook({
      env: testEnv(state),
      readKnob: () => false,
      readRole: () => MAYOR,
      stdin: payload(),
    });
    expect(result).toEqual({exitCode: 0, stderr: '', stdout: ''});
    expect(existsSync(compactHookLogPath(testEnv(state), SID))).toBe(false);
  });

  test('knob on, NOT a mayor: prints nothing', async () => {
    const state = tempDir();
    const result = await runCompactGuidanceHook({
      env: testEnv(state),
      readKnob: () => true,
      readRole: () => NOT_MAYOR,
      stdin: payload(),
    });
    expect(result.stdout).toBe('');
    expect(result.exitCode).toBe(0);
  });

  test('knob on, mayor: plain guidance plus the saved note, and one log line', async () => {
    const state = tempDir();
    const env = testEnv(state);
    mkdirSync(join(state, 'compactions'), {recursive: true});
    writeFileSync(
      preparedStatePath(env, SID),
      JSON.stringify({
        askId: 'hb-1',
        note: 'resume at step 3',
        preparedAt: 'x',
      }),
    );
    const result = await runCompactGuidanceHook({
      env,
      now: new Date('2026-11-30T12:00:00Z'),
      readKnob: () => true,
      readRole: () => MAYOR,
      stdin: payload({custom_instructions: 'focus'}),
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.startsWith('{')).toBe(false);
    expect(result.stdout).toContain('1. Justin');
    expect(result.stdout).toContain('resume at step 3');
    expect(result.stdout.length).toBeLessThanOrEqual(COMPACT_GUIDANCE_CAP + 1);
    const lines = readFileSync(compactHookLogPath(env, SID), 'utf8')
      .trim()
      .split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toEqual({
      at: '2026-11-30T12:00:00.000Z',
      hadCustomInstructions: true,
      trigger: 'manual',
    });
  });

  test('a subagent payload prints nothing', async () => {
    const result = await runCompactGuidanceHook({
      env: testEnv(tempDir()),
      readKnob: () => true,
      readRole: () => MAYOR,
      stdin: payload({agent_id: 'a1'}),
    });
    expect(result.stdout).toBe('');
  });

  test('a handler that throws exits 0 with no stdout', async () => {
    const throwing = new Proxy(
      {},
      {
        get() {
          throw new Error('env exploded');
        },
      },
    );
    const result = await runCompactGuidanceHook({
      env: throwing,
      readKnob: () => true,
      readRole: () => MAYOR,
      stdin: payload(),
    });
    expect(result).toEqual({exitCode: 0, stderr: '', stdout: ''});
  });
});

describe('the dispatcher on PreCompact', () => {
  const run = (exitCode: number, stdout: string) => ({
    exitCode,
    id: 'thread compact-guidance --hook',
    spawnError: null,
    stderr: '',
    stdout,
    timedOut: false,
    timeoutMs: 25_000,
  });

  test('joins plain text and exits 0', () => {
    expect(mergePreCompactOutputs([run(0, 'guidance text\n')])).toEqual({
      exitCode: 0,
      stderr: '',
      stdout: 'guidance text\n',
    });
  });

  test('a handler that exits 2 never blocks the compaction', () => {
    const merged = mergePreCompactOutputs([run(2, 'partial')]);
    expect(merged.exitCode).toBe(0);
    expect(merged.stdout).toBe('');
    expect(merged.stderr).toContain('exited 2');
  });

  test('a repo it cannot plan for prints nothing on stdout', async () => {
    const merged = await runHookDispatch({
      env: {CLAUDE_PROJECT_DIR: tempDir()},
      event: 'PreCompact',
      stdin: payload(),
    });
    expect(merged.exitCode).toBe(0);
    expect(merged.stdout).toBe('');
    expect(merged.stderr).toContain('no handlers ran');
  });
});

// ---------------------------------------------------------------------------

interface Calls {
  answers: string[];
  notes: string[];
  questions: number;
}

function fakeDeps(input: {
  knob: boolean;
  role: 'mayor' | 'none' | 'other';
  transcript?: string;
}): {calls: Calls; deps: CompactDeps} {
  const calls: Calls = {answers: [], notes: [], questions: 0};
  const deps: CompactDeps = {
    answerQuestion: ({askId}) => {
      calls.answers.push(askId);
      return Promise.resolve({ok: true});
    },
    appendBeadNote: ({text}) => {
      calls.notes.push(text);
      return Promise.resolve({ok: true});
    },
    buildBlock: ({note}) =>
      Promise.resolve({
        ok: true,
        text: `🤝 **HANDOFF** block (note: ${note ?? 'none'})`,
      }),
    fileQuestion: () => {
      calls.questions += 1;
      return Promise.resolve({id: 'hb-q1', ok: true, shortId: 'Q431'});
    },
    findTranscriptPath: () =>
      input.transcript == null
        ? {kind: 'missing', reason: 'none'}
        : {kind: 'found', path: input.transcript},
    knob: () => Promise.resolve(input.knob),
    lookUpSession: () =>
      input.role === 'none'
        ? {kind: 'none', reason: 'no bead'}
        : {
            beadId: 'hb-s1',
            checkoutPath: null,
            db: '/x/beads.db',
            kind: 'found',
            labels: input.role === 'mayor' ? [MAYOR_ROLE_LABEL] : [],
            notes: null,
            sessionId: SID,
          },
  };
  return {calls, deps};
}

function transcriptWith(triggers: string[]): string {
  const path = join(tempDir(), `${SID}.jsonl`);
  const records = [
    {message: {content: 'talk about compact_boundary'}, type: 'user'},
    ...triggers.map((trigger, i) => ({
      compactMetadata: {postTokens: 1, preTokens: 2, trigger},
      subtype: 'compact_boundary',
      timestamp: `2026-11-30T0${i}:00:00Z`,
      type: 'system',
    })),
  ];
  writeFileSync(path, `${records.map((r) => JSON.stringify(r)).join('\n')}\n`);
  return path;
}

describe('thread compact (D3) and --done (D5)', () => {
  for (const done of [false, true]) {
    test(`knob off: ${done ? '--done' : 'prepare'} exits 2 and writes nothing`, async () => {
      const state = tempDir();
      const {calls, deps} = fakeDeps({knob: false, role: 'mayor'});
      const result = await runThreadCompact({
        deps,
        done,
        env: testEnv(state),
        note: 'x',
        sessionId: SID,
      });
      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain('componentConfig.thread.handoff.compact');
      expect(calls).toEqual({answers: [], notes: [], questions: 0});
      expect(existsSync(join(state, 'compactions'))).toBe(false);
    });

    test(`knob on, NOT a mayor: ${done ? '--done' : 'prepare'} exits 2 and writes nothing`, async () => {
      const {calls, deps} = fakeDeps({knob: true, role: 'other'});
      const result = await runThreadCompact({
        deps,
        done,
        env: testEnv(tempDir()),
        note: 'x',
        sessionId: SID,
      });
      expect(result.exitCode).toBe(2);
      expect(calls).toEqual({answers: [], notes: [], questions: 0});
    });
  }

  test('no session bead: exit 2', async () => {
    const {deps} = fakeDeps({knob: true, role: 'none'});
    const result = await runThreadCompact({
      deps,
      done: false,
      env: testEnv(tempDir()),
      note: 'x',
      sessionId: SID,
    });
    expect(result.exitCode).toBe(2);
  });

  for (const done of [false, true]) {
    test(`F4: in a trial copy, ${done ? '--done' : 'prepare'} refuses by naming the trial, and writes nothing`, async () => {
      const state = tempDir();
      const {calls, deps} = fakeDeps({knob: true, role: 'mayor'});
      let knobRead = false;
      const result = await runThreadCompact({
        deps: {
          ...deps,
          knob: () => {
            knobRead = true;
            return Promise.resolve(true);
          },
        },
        done,
        env: {
          ...testEnv(state),
          JUSTIN_SDK_COMPACT_TRIAL: 'trial-uuid',
          JUSTIN_SDK_COMPACT_TRIAL_OF: 'original-sid',
        },
        note: 'x',
        sessionId: SID,
      });
      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain(
        'a compaction trial copy does not run thread compact',
      );
      expect(result.stderr).not.toContain('no session bead');
      expect(calls).toEqual({answers: [], notes: [], questions: 0});
      expect(knobRead).toBe(false);
      expect(existsSync(join(state, 'compactions'))).toBe(false);
    });
  }

  test('knob on, mayor: --note files the P0 question, notes, saves, prints guidance and block', async () => {
    const state = tempDir();
    const env = testEnv(state);
    const {calls, deps} = fakeDeps({knob: true, role: 'mayor'});
    const result = await runThreadCompact({
      deps,
      done: false,
      env,
      note: 'x',
      now: new Date('2026-11-30T12:00:00Z'),
      sessionId: SID,
    });
    expect(result.exitCode).toBe(0);
    expect(calls.questions).toBe(1);
    expect(calls.notes).toEqual(['compaction prepared — x']);
    expect(
      JSON.parse(readFileSync(preparedStatePath(env, SID), 'utf8')),
    ).toEqual({
      askId: 'hb-q1',
      note: 'x',
      preparedAt: '2026-11-30T12:00:00.000Z',
    });
    expect(result.stdout).toContain('Q431');
    expect(result.stdout).toContain('8. Identifiers.');
    expect(result.stdout).toContain('🤝 **HANDOFF** block (note: x)');
    // G5 (home-base-13h2s.7.5): the closing forbids new work, never the
    // end-of-turn report, which needs `thread status`, a tool call.
    expect(result.stdout.endsWith('\n')).toBe(true);
    expect(result.stdout.trimEnd().split('\n\n').at(-1)).toBe(
      '**Now:** start no new work: no subagent, no background shell, no new task. Finish this turn as usual, with your report. In your final message, tell Justin to type `/compact` in this tab, with no text after it, and then to send any message so the session continues.',
    );
    expect(result.stdout).not.toContain('no tool call');
  });

  test('knob on, mayor: --done answers, notes #N (trigger), prints the block and removes the state', async () => {
    const state = tempDir();
    const env = testEnv(state);
    mkdirSync(join(state, 'compactions'), {recursive: true});
    writeFileSync(
      preparedStatePath(env, SID),
      JSON.stringify({askId: 'hb-q1', note: 'x', preparedAt: 'y'}),
    );
    const {calls, deps} = fakeDeps({
      knob: true,
      role: 'mayor',
      transcript: transcriptWith(['auto', 'manual']),
    });
    const result = await runThreadCompact({
      deps,
      done: true,
      env,
      note: null,
      sessionId: SID,
    });
    expect(result.stderr).toBe('');
    expect(result.exitCode).toBe(0);
    expect(calls.answers).toEqual(['hb-q1']);
    expect(calls.notes).toEqual(['continued by compaction #2 (manual)']);
    expect(result.stdout).toContain('🤝 **HANDOFF** block (note: x)');
    expect(result.stdout).toContain('**Saved note:** x');
    expect(existsSync(preparedStatePath(env, SID))).toBe(false);
  });

  test('--done with nothing prepared still records and says no question was pending', async () => {
    const {calls, deps} = fakeDeps({
      knob: true,
      role: 'mayor',
      transcript: transcriptWith(['auto']),
    });
    const result = await runThreadCompact({
      deps,
      done: true,
      env: testEnv(tempDir()),
      note: null,
      sessionId: SID,
    });
    expect(result.exitCode).toBe(0);
    expect(calls.answers).toEqual([]);
    expect(calls.notes).toEqual(['continued by compaction #1 (auto)']);
    expect(result.stdout).toContain('No question was pending');
  });

  test('the question is the one the bead names', () => {
    expect(COMPACT_QUESTION).toBe('Type /compact in this tab (no text needed)');
  });
});

// ---------------------------------------------------------------------------

describe('session-start after a compaction (D5)', () => {
  const start = (
    readKnob: () => boolean,
    readRole: () => RoleRead,
    source = 'compact',
  ) =>
    compactSessionStartAddition({
      cwd: '/nowhere',
      env: testEnv(tempDir()),
      payload: {
        session_id: SID,
        source,
        transcript_path: transcriptWith(['manual']),
      },
      readKnob,
      readRole,
      timeZone: 'UTC',
    });

  test('knob off: adds nothing', async () => {
    expect(
      await start(
        () => false,
        () => MAYOR,
      ),
    ).toEqual({
      forClaude: null,
      forJustin: null,
    });
  });

  test('knob on, not a mayor: adds nothing', async () => {
    expect(
      (
        await start(
          () => true,
          () => NOT_MAYOR,
        )
      ).forClaude,
    ).toBeNull();
  });

  test('another source adds nothing', async () => {
    expect(
      (
        await start(
          () => true,
          () => MAYOR,
          'startup',
        )
      ).forClaude,
    ).toBeNull();
  });

  test('knob on, mayor: the factual context with N and the transcript', async () => {
    const added = await start(
      () => true,
      () => MAYOR,
    );
    expect(added.forClaude).toContain(
      'This session continued by compaction #1 at',
    );
    expect(added.forClaude).toContain('thread compact --done');
    expect(added.forClaude).toContain('thread messages <words>');
  });
});

describe('the wind-down directive (D6)', () => {
  test('knob off (compactMayor false or absent): the handoff directive, unchanged', () => {
    expect(wrapUpDirectiveFor({handoffSuccessor: true, scope: 'session'})).toBe(
      HANDOFF_WRAP_UP_DIRECTIVE,
    );
    expect(
      wrapUpDirectiveFor({
        compactMayor: false,
        handoffSuccessor: true,
        scope: 'session',
      }),
    ).toBe(HANDOFF_WRAP_UP_DIRECTIVE);
  });

  test('a top-level mayor in scope gets the compaction directive; a subagent never', () => {
    expect(
      wrapUpDirectiveFor({
        compactMayor: true,
        handoffSuccessor: true,
        scope: 'session',
      }),
    ).toBe(COMPACT_WRAP_UP_DIRECTIVE);
    expect(
      wrapUpDirectiveFor({
        compactMayor: true,
        handoffSuccessor: true,
        scope: 'subagent',
      }),
    ).toBe(WRAP_UP_DIRECTIVE);
    expect(COMPACT_WRAP_UP_DIRECTIVE).toContain(
      'bun run justin-sdk thread compact --note',
    );
  });

  test('the knob walk: default off, project over user', () => {
    const file = (compact: unknown) => ({
      componentConfig: {thread: {handoff: {compact}}},
    });
    expect(resolveHandoffCompact(null, null)).toBe(false);
    expect(resolveHandoffCompact(null, file(true))).toBe(true);
    expect(resolveHandoffCompact(file(false), file(true))).toBe(false);
    expect(resolveHandoffCompact(file('yes'), null)).toBe(false);
  });
});

// ---------------------------------------------------------------------------

describe('install follows componentConfig.thread.handoff.compact', () => {
  function repo(options: {compact: boolean | null; dispatch: boolean}) {
    const root = tempDir();
    const config: Record<string, unknown> = {
      components: ['thread-hooks-setup'],
    };
    if (options.compact != null) {
      config.componentConfig = {thread: {handoff: {compact: options.compact}}};
    }
    if (!options.dispatch) config.hooks = {dispatch: false};
    writeFileSync(join(root, 'justin-sdk.config.json'), JSON.stringify(config));
    return {
      env: {HOME: join(root, 'home'), XDG_CONFIG_HOME: join(root, 'xdg')},
      root,
    };
  }

  function install(root: string, env: Record<string, string>): string {
    setQuiet(true);
    const spy = spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      expect(stepThreadHooks(root, handlersByKnob(root, env))).toBe(true);
    } finally {
      spy.mockRestore();
      setQuiet(false);
    }
    return readFileSync(join(root, '.claude', 'settings.json'), 'utf8');
  }

  for (const dispatch of [false, true]) {
    for (const compact of [null, false]) {
      test(`knob ${compact ?? 'absent'}, dispatch ${dispatch}: no PreCompact entry, and a second install is byte-identical`, () => {
        const {env, root} = repo({compact, dispatch});
        const first = install(root, env);
        expect(first).not.toContain('PreCompact');
        expect(install(root, env)).toBe(first);
      });
    }
  }

  test('knob on, per-handler mode: its own PreCompact entry, no matcher', () => {
    const {env, root} = repo({compact: true, dispatch: false});
    const settings = JSON.parse(install(root, env)) as {
      hooks: Record<
        string,
        {hooks: {command: string; type?: string}[]; matcher?: string}[]
      >;
    };
    expect(settings.hooks.PreCompact).toEqual([
      {
        hooks: [
          {command: THREAD_COMPACT_GUIDANCE_HOOK_COMMAND, type: 'command'},
        ],
      },
    ]);
  });

  test('knob on, dispatch mode: the PreCompact dispatcher entry, no matcher', () => {
    const {env, root} = repo({compact: true, dispatch: true});
    const settings = JSON.parse(install(root, env)) as {
      hooks: Record<
        string,
        {hooks: {command: string; type?: string}[]; matcher?: string}[]
      >;
    };
    const entries = settings.hooks.PreCompact ?? [];
    expect(entries).toHaveLength(1);
    expect(entries[0]?.matcher).toBeUndefined();
    expect(entries[0]?.hooks[0]?.command).toContain(
      'justin-sdk hook PreCompact',
    );
  });
});
