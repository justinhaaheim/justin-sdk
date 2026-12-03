/**
 * home-base-ej8ag.5: each compaction counts as the next iteration. The pure
 * pieces (compaction-count.ts), session-start's append
 * (recordCompactionStart, I1 and I2) and the hook JSON's sessionTitle (I6).
 * The reconcile against a real br is in thread-handoff-number.test.ts.
 */

import {afterEach, describe, expect, test} from 'bun:test';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'fs';
import {join} from 'path';

import {
  hookOutputJson,
  mergeHandlerOutputs,
  renderHookOutput,
} from '../src/hook-output';
import {compactionSessionTitle} from '../src/thread/capture';
import {recordCompactionStart} from '../src/thread/compact';
import {
  appendCompactionStart,
  BOUNDARY_LEEWAY_MS,
  compactionSkippedPath,
  compactionStartsPath,
  countedCompactions,
  effectiveCompactionCount,
  iterationLabelChange,
  mainCompactionsSince,
  newestStartIsRecent,
  readCompactionStarts,
  UNBACKED_RETRY_MS,
} from '../src/thread/compaction-count';
import {effectiveCompactions} from '../src/thread/session-handoff';
import {
  appendTranscriptLine,
  boundaryLine,
  mainCompaction,
  mainTranscriptPath,
  plainTranscript,
  subagentCompaction,
  subagentTranscriptPath,
} from './compaction-fixture';
import {createSandbox, type Sandbox} from './sandbox';

const SID = '55555555-6666-4777-8888-999999999999';
const sandboxes: Sandbox[] = [];
afterEach(() => {
  for (const sb of sandboxes.splice(0)) sb.cleanup();
});

/** Compaction times, a minute apart, from the real case's day. */
const T0 = new Date('2026-12-02T07:20:28.241Z');
const T1 = new Date(T0.getTime() + 60 * 60 * 1000);
const T2 = new Date(T1.getTime() + 60 * 60 * 1000);

function env(): Record<string, string | undefined> {
  const sb = createSandbox();
  sandboxes.push(sb);
  return {
    JUSTIN_SDK_COMPACT_TRIAL: '',
    JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state'),
    // I9: the main transcript is found here, never under ~/.claude/projects.
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'projects'),
  };
}

function rootOf(e: Record<string, string | undefined>): string {
  return e.JUSTIN_THREADS_TRANSCRIPTS_ROOT ?? '';
}

/** This session's main transcript in the env's transcripts root. */
function mainOf(e: Record<string, string | undefined>): string {
  return mainTranscriptPath(rootOf(e), SID);
}

describe('iterationLabelChange (I3)', () => {
  test('a first session: 0 -> 1, nothing to remove', () => {
    expect(iterationLabelChange({counted: 0, own: 0, starts: 1})).toEqual({
      add: ['handoff-number:1', 'compactions:1'],
      number: 1,
      remove: [],
    });
  });
  test('a numbered session: 25 -> 26, the old label goes', () => {
    expect(iterationLabelChange({counted: 0, own: 25, starts: 1})).toEqual({
      add: ['handoff-number:26', 'compactions:1'],
      number: 26,
      remove: ['handoff-number:25'],
    });
  });
  test('two compactions not yet counted remove every value in between', () => {
    expect(iterationLabelChange({counted: 1, own: 26, starts: 3})).toEqual({
      add: ['handoff-number:28', 'compactions:3'],
      number: 28,
      remove: [
        'handoff-number:26',
        'handoff-number:27',
        'compactions:1',
        'compactions:2',
      ],
    });
  });
  test('L equal to K, or below it, is nothing to do', () => {
    expect(iterationLabelChange({counted: 2, own: 9, starts: 2})).toBeNull();
    expect(iterationLabelChange({counted: 2, own: 9, starts: 1})).toBeNull();
  });
});

describe('the counts are never guessed (rule 7)', () => {
  test('compactions: absent is 0; two labels or a non-number is unknown', () => {
    expect(countedCompactions([])).toEqual({count: 0, kind: 'read'});
    expect(countedCompactions(['compactions:3'])).toEqual({
      count: 3,
      kind: 'read',
    });
    expect(countedCompactions(['compactions:1', 'compactions:2']).kind).toBe(
      'unreadable',
    );
    expect(countedCompactions(['compactions:']).kind).toBe('unreadable');
  });
  test('the starts file: missing is 0, a bad line is unreadable', () => {
    const e = env();
    const path = compactionStartsPath(e, SID);
    expect(readCompactionStarts(path)).toEqual({
      count: 0,
      firstAt: null,
      kind: 'read',
      lastAt: null,
    });
    mkdirSync(join(e.JUSTIN_THREADS_STATE_DIR ?? '', 'compactions'), {
      recursive: true,
    });
    writeFileSync(path, '{"at":"2030-01-01T00:00:00.000Z"}\nnot json\n');
    expect(readCompactionStarts(path).kind).toBe('unreadable');
  });
});

describe('recordCompactionStart (I1, I2)', () => {
  const payload = {session_id: SID, source: 'compact'};

  test('each compaction appends one line', async () => {
    const e = env();
    for (const n of [1, 2]) {
      const out = await recordCompactionStart({
        cwd: '/nowhere',
        env: e,
        now: new Date(`2030-01-0${n}T00:00:00.000Z`),
        payload,
        readKnob: () => true,
      });
      expect(out).toEqual({forJustin: null, kind: 'appended'});
    }
    expect(readCompactionStarts(compactionStartsPath(e, SID))).toEqual({
      count: 2,
      firstAt: '2030-01-01T00:00:00.000Z',
      kind: 'read',
      lastAt: '2030-01-02T00:00:00.000Z',
    });
  });

  test('switch off, a trial copy, another source or no usable id: nothing written', async () => {
    const e = env();
    const cases = [
      {env: e, payload, readKnob: () => false},
      {
        env: {...e, JUSTIN_SDK_COMPACT_TRIAL: 'trial-uuid'},
        payload,
        readKnob: () => true,
      },
      {env: e, payload: {...payload, source: 'resume'}, readKnob: () => true},
      {env: e, payload: {...payload, session_id: '../x'}, readKnob: () => true},
    ];
    for (const one of cases) {
      const out = await recordCompactionStart({cwd: '/nowhere', ...one});
      expect(out.kind).toBe('off');
    }
    expect(existsSync(compactionStartsPath(e, SID))).toBe(false);
  });

  test('a failed append is one line for Justin, never a throw', async () => {
    const e = env();
    // The state dir is a file, so the compactions folder cannot be made.
    const dir = e.JUSTIN_THREADS_STATE_DIR ?? '';
    mkdirSync(join(dir, '..'), {recursive: true});
    writeFileSync(dir, 'not a directory');
    const out = await recordCompactionStart({
      cwd: '/nowhere',
      env: e,
      payload,
      readKnob: () => true,
    });
    expect(out.kind).toBe('failed');
    expect(out.forJustin).toStartWith(
      '⚠️ compaction: this compaction was not counted',
    );
    expect(readFileSync(dir, 'utf8')).toBe('not a directory');
  });

  const linesOf = (path: string): unknown[] =>
    readFileSync(path, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as unknown);

  test('I9: a payload with agent_id appends nothing to the starts file and records what it saw', async () => {
    const e = env();
    // agent_id alone: the path is the parent's main one, so only agent_id
    // tells the subagent apart (a payload shape nobody has measured yet).
    const out = await recordCompactionStart({
      cwd: '/nowhere',
      env: e,
      now: T0,
      payload: {
        ...payload,
        agent_id: 'a3c06a90dc54021ff',
        agent_type: 'player',
        transcript_path: mainOf(e),
      },
      readKnob: () => true,
    });
    expect(out).toEqual({forJustin: null, kind: 'skipped'});
    expect(existsSync(compactionStartsPath(e, SID))).toBe(false);
    expect(linesOf(compactionSkippedPath(e, SID))).toEqual([
      {
        agentId: 'a3c06a90dc54021ff',
        agentType: 'player',
        at: T0.toISOString(),
        payloadKeys: [
          'agent_id',
          'agent_type',
          'session_id',
          'source',
          'transcript_path',
        ],
        transcriptPath: mainOf(e),
      },
    ]);
  });

  test('I9: a transcript path under /subagents/ is skipped the same way, with no agent_id', async () => {
    const e = env();
    const subPath = subagentTranscriptPath(rootOf(e), SID, 'a3c06a90dc54021ff');
    const out = await recordCompactionStart({
      cwd: '/nowhere',
      env: e,
      now: T0,
      payload: {...payload, transcript_path: subPath},
      readKnob: () => true,
    });
    expect(out.kind).toBe('skipped');
    expect(existsSync(compactionStartsPath(e, SID))).toBe(false);
    expect(linesOf(compactionSkippedPath(e, SID))).toEqual([
      {
        at: T0.toISOString(),
        payloadKeys: ['session_id', 'source', 'transcript_path'],
        transcriptPath: subPath,
      },
    ]);
  });

  test('I9: an empty agent_id and a main transcript count, and the starts line says what it saw', async () => {
    const e = env();
    const out = await recordCompactionStart({
      cwd: '/nowhere',
      env: e,
      now: T0,
      payload: {...payload, agent_id: '', transcript_path: mainOf(e)},
      readKnob: () => true,
    });
    expect(out).toEqual({forJustin: null, kind: 'appended'});
    expect(existsSync(compactionSkippedPath(e, SID))).toBe(false);
    expect(linesOf(compactionStartsPath(e, SID))).toEqual([
      {
        agentId: '',
        at: T0.toISOString(),
        payloadKeys: ['agent_id', 'session_id', 'source', 'transcript_path'],
        transcriptPath: mainOf(e),
      },
    ]);
    expect(readCompactionStarts(compactionStartsPath(e, SID))).toEqual({
      count: 1,
      firstAt: T0.toISOString(),
      kind: 'read',
      lastAt: T0.toISOString(),
    });
  });
});

describe('I9: only the main transcript counts (home-base-ej8ag.5.2, pure)', () => {
  const at = (ms: number) => ({
    at: new Date(T0.getTime() + ms).toISOString(),
    trigger: 'auto',
  });

  test('a boundary before the first starts line minus 60 s is not counted; one inside the 60 s is', () => {
    const boundaries = [
      at(-BOUNDARY_LEEWAY_MS - 1),
      at(-BOUNDARY_LEEWAY_MS),
      at(-1000),
      at(5 * 60 * 1000),
    ];
    expect(mainCompactionsSince(boundaries, T0.toISOString())).toEqual({
      count: 3,
      kind: 'read',
    });
    expect(
      mainCompactionsSince([at(-2 * BOUNDARY_LEEWAY_MS)], T0.toISOString()),
    ).toEqual({count: 0, kind: 'read'});
  });

  test('a boundary with no readable time, or a starts time that is not one, is unknown', () => {
    expect(
      mainCompactionsSince([{at: null, trigger: 'auto'}], T0.toISOString())
        .kind,
    ).toBe('unreadable');
    expect(mainCompactionsSince([at(0)], 'not a time').kind).toBe('unreadable');
  });

  test('E is min(L, C), and the rest of L is unbacked', () => {
    expect(effectiveCompactionCount({main: 0, starts: 1})).toEqual({
      count: 0,
      unbacked: 1,
    });
    expect(effectiveCompactionCount({main: 1, starts: 2})).toEqual({
      count: 1,
      unbacked: 1,
    });
    expect(effectiveCompactionCount({main: 5, starts: 2})).toEqual({
      count: 2,
      unbacked: 0,
    });
  });
});

describe('hookOutputJson: sessionTitle (I6)', () => {
  test('a title alone is a hookSpecificOutput with no additionalContext', () => {
    expect(
      hookOutputJson({event: 'SessionStart', forClaude: '', sessionTitle: 'T'}),
    ).toEqual({
      hookSpecificOutput: {hookEventName: 'SessionStart', sessionTitle: 'T'},
    });
  });
  test('a title rides beside the context and the message', () => {
    expect(
      hookOutputJson({
        event: 'SessionStart',
        forClaude: 'ctx',
        forJustin: 'hi',
        sessionTitle: 'T',
      }),
    ).toMatchObject({
      hookSpecificOutput: {
        additionalContext: 'ctx',
        hookEventName: 'SessionStart',
        sessionTitle: 'T',
      },
    });
  });
  test('no title, or a blank one, leaves the output as it was', () => {
    for (const sessionTitle of [undefined, null, '  ']) {
      expect(
        hookOutputJson({
          event: 'SessionStart',
          forClaude: '',
          forJustin: 'hi',
          sessionTitle,
        }),
      ).toEqual({systemMessage: 'hi'});
    }
    expect(hookOutputJson({event: 'SessionStart', forClaude: ''})).toBeNull();
  });
});

describe('compactionSessionTitle (home-base-ej8ag.5 I6, .5.1 F1)', () => {
  const session = (labels: string[]) => ({
    beadId: 'hb-1',
    labels,
    repo: 'home-base',
    repoTag: 'HOME',
    sessionId: SID,
    title: 'a title',
  });
  const counter = (
    result:
      | {kind: 'failed'; reason: string}
      | {db?: string; kind: 'found'; session: ReturnType<typeof session>},
  ) => {
    const calls: string[] = [];
    return {
      calls,
      lookup: (input: {session: string}) => {
        calls.push(input.session);
        return result;
      },
    };
  };
  const title = (
    e: Record<string, string | undefined>,
    lookup: unknown,
    extra: Partial<Parameters<typeof compactionSessionTitle>[0]> = {},
  ) =>
    compactionSessionTitle({
      cwd: '/nowhere',
      env: e,
      lookup: lookup as Parameters<typeof compactionSessionTitle>[0]['lookup'],
      sessionId: SID,
      ...extra,
    });

  test('no compaction counted: no name and no lookup', () => {
    const e = env();
    const {calls, lookup} = counter({kind: 'failed', reason: 'x'});
    expect(title(e, lookup)).toBeNull();
    expect(calls).toEqual([]);
  });

  test('a counted compaction names the session with the number the reconcile will write, once', () => {
    const e = env();
    mainCompaction(e, SID, mainOf(e), T0);
    const {calls, lookup} = counter({
      kind: 'found',
      session: session(['handoff-number:25', 'session-role:mayor']),
    });
    expect(title(e, lookup)).toBe('[MAYOR][HOME][#26] a title');
    expect(title(e, lookup)).toBeNull();
    expect(calls).toEqual([SID]);
  });

  test('a first session that compacted shows #1', () => {
    const e = env();
    mainCompaction(e, SID, mainOf(e), T0);
    const {lookup} = counter({
      kind: 'found',
      session: session(['handoff-number:1', 'compactions:1']),
    });
    // The capture child already counted it: the label holds the number.
    expect(title(e, lookup)).toBe('[HOME][#1] a title');
  });

  for (const [what, result] of [
    ['a bead that is not found', {kind: 'failed', reason: 'no bead'}],
    [
      'an unreadable compactions label',
      {kind: 'found', session: session(['compactions:1', 'compactions:2'])},
    ],
    [
      'an unknown number',
      {
        kind: 'found',
        session: session(['handoff-number:4', 'handoff-number:5']),
      },
    ],
    [
      'a session still on auto-title',
      {kind: 'found', session: session(['auto-title'])},
    ],
  ] as const) {
    test(`F1: ${what}: no name, and one lookup per compaction`, () => {
      const e = env();
      mainCompaction(e, SID, mainOf(e), T0);
      const {calls, lookup} = counter(result as Parameters<typeof counter>[0]);
      expect(title(e, lookup)).toBeNull();
      expect(title(e, lookup)).toBeNull();
      expect(calls).toEqual([SID]);
      // The next compaction gets its own one lookup.
      mainCompaction(e, SID, mainOf(e), T1);
      expect(title(e, lookup)).toBeNull();
      expect(calls).toEqual([SID, SID]);
    });
  }

  // home-base-ej8ag.5.2 I9: the same effective count as the reconcile.
  const numbered = () =>
    counter({
      kind: 'found',
      session: session(['handoff-number:25', 'session-role:mayor']),
    });

  test('I9: a subagent-only starts line gives no name and no lookup (the 8da4d4e9 case); the main compaction after it gets the next number', () => {
    const e = env();
    plainTranscript(mainOf(e), new Date(T0.getTime() - 3_600_000));
    subagentCompaction(e, rootOf(e), SID, 'a3c06a90dc54021ff', T0);
    const {calls, lookup} = numbered();
    expect(title(e, lookup)).toBeNull();
    expect(title(e, lookup)).toBeNull();
    expect(calls).toEqual([]);
    mainCompaction(e, SID, mainOf(e), T1);
    expect(title(e, lookup)).toBe('[MAYOR][HOME][#26] a title');
    expect(calls).toEqual([SID]);
  });

  test('I9: a main compaction then a subagent line: one name, and the subagent line neither names nor looks up', () => {
    const e = env();
    mainCompaction(e, SID, mainOf(e), T0);
    const {calls, lookup} = numbered();
    expect(title(e, lookup)).toBe('[MAYOR][HOME][#26] a title');
    subagentCompaction(e, rootOf(e), SID, 'a3c06a90dc54021ff', T1);
    expect(title(e, lookup)).toBeNull();
    expect(calls).toEqual([SID]);
    // A second main compaction: two lines of three are backed, so #27.
    mainCompaction(e, SID, mainOf(e), T2);
    expect(title(e, lookup)).toBe('[MAYOR][HOME][#27] a title');
    expect(calls).toEqual([SID, SID]);
  });

  test('I9: the transcript is read only when the starts file has more lines than the record', () => {
    const e = env();
    plainTranscript(mainOf(e), new Date(T0.getTime() - 3_600_000));
    const reads: number[] = [];
    const countCompactions: typeof effectiveCompactions = (input) => {
      reads.push(input.starts.count);
      return effectiveCompactions(input);
    };
    const {lookup} = numbered();
    const prompt = () => title(e, lookup, {countCompactions});
    // Ordinary prompts in a session that never compacted: no read.
    prompt();
    prompt();
    expect(reads).toEqual([]);
    // A subagent's line: one read, then none on the prompts after it.
    subagentCompaction(e, rootOf(e), SID, 'a3c06a90dc54021ff', T0);
    prompt();
    prompt();
    prompt();
    expect(reads).toEqual([1]);
    // A main compaction: one more read, and named.
    mainCompaction(e, SID, mainOf(e), T1);
    expect(prompt()).toBe('[MAYOR][HOME][#26] a title');
    prompt();
    expect(reads).toEqual([1, 2]);
  });

  test('I9: a main transcript that cannot be found gives no name, no lookup, and no read on the next prompt', () => {
    const e = env();
    appendCompactionStart(compactionStartsPath(e, SID), T0);
    const reads: number[] = [];
    const countCompactions: typeof effectiveCompactions = (input) => {
      reads.push(input.starts.count);
      return effectiveCompactions(input);
    };
    const {calls, lookup} = numbered();
    expect(title(e, lookup, {countCompactions})).toBeNull();
    expect(title(e, lookup, {countCompactions})).toBeNull();
    expect(calls).toEqual([]);
    expect(reads).toEqual([1]);
  });

  test('I9: a payload path to a subagent file is not read as the main transcript', () => {
    const e = env();
    plainTranscript(mainOf(e), new Date(T0.getTime() - 3_600_000));
    subagentCompaction(e, rootOf(e), SID, 'a3c06a90dc54021ff', T0);
    const {calls, lookup} = numbered();
    // Read as the main transcript, the subagent's boundary would name #26.
    expect(
      title(e, lookup, {
        transcriptPath: subagentTranscriptPath(
          rootOf(e),
          SID,
          'a3c06a90dc54021ff',
        ),
      }),
    ).toBeNull();
    expect(calls).toEqual([]);
  });

  test('I9: a payload path to the main transcript is used where the search would not find it (a moved transcript)', () => {
    const e = env();
    // Outside the search root, as after a session entered a worktree.
    const moved = join(rootOf(e), '..', 'moved', `${SID}.jsonl`);
    mainCompaction(e, SID, moved, T0);
    expect(title(e, numbered().lookup, {transcriptPath: moved})).toBe(
      '[MAYOR][HOME][#26] a title',
    );
  });

  // The session-name race: Claude Code writes the transcript in batches, so
  // the boundary can reach the file after the continue prompt's hook read it.
  const readCounter = () => {
    const reads: number[] = [];
    const countCompactions: typeof effectiveCompactions = (input) => {
      reads.push(input.starts.count);
      return effectiveCompactions(input);
    };
    return {countCompactions, reads};
  };
  const after = (ms: number) => new Date(T0.getTime() + ms);

  test('late boundary: a boundary written after the first prompt read the transcript names the session on the next prompt', () => {
    const e = env();
    plainTranscript(mainOf(e), new Date(T0.getTime() - 3_600_000));
    // session-start's line, one second after the stamp; no boundary in the
    // file yet.
    appendCompactionStart(compactionStartsPath(e, SID), after(1000));
    const {countCompactions, reads} = readCounter();
    const {calls, lookup} = numbered();
    expect(title(e, lookup, {countCompactions, now: after(1100)})).toBeNull();
    expect(calls).toEqual([]);
    // Claude Code writes the boundary, stamped before the hook ran.
    appendTranscriptLine(mainOf(e), boundaryLine(T0, {sessionId: SID}));
    expect(title(e, lookup, {countCompactions, now: after(3000)})).toBe(
      '[MAYOR][HOME][#26] a title',
    );
    expect(calls).toEqual([SID]);
    // Named and recorded: the next prompt reads nothing.
    title(e, lookup, {countCompactions, now: after(4000)});
    expect(reads).toEqual([1, 1]);
  });

  test('late boundary: an unbacked line is read again only while it is under 60 s old, then recorded as seen', () => {
    const e = env();
    plainTranscript(mainOf(e), new Date(T0.getTime() - 3_600_000));
    // A subagent's line: its boundary never reaches the main transcript.
    subagentCompaction(e, rootOf(e), SID, 'a3c06a90dc54021ff', T0);
    const {countCompactions, reads} = readCounter();
    const {calls, lookup} = numbered();
    for (const ms of [2000, 30_000, 1000 + UNBACKED_RETRY_MS + 1, 120_000]) {
      expect(title(e, lookup, {countCompactions, now: after(ms)})).toBeNull();
    }
    // Two reads inside the 60 s, one past them that records it, then none.
    expect(reads).toEqual([1, 1, 1]);
    expect(calls).toEqual([]);
  });
});

describe('newestStartIsRecent (home-base-ej8ag.5.2, the session-name race)', () => {
  test('under 60 s either side of now is recent; no time, or older, is not', () => {
    const now = T0;
    const at = (ms: number) => new Date(T0.getTime() + ms).toISOString();
    expect(newestStartIsRecent(at(-59_000), now)).toBe(true);
    expect(newestStartIsRecent(at(5_000), now)).toBe(true);
    expect(newestStartIsRecent(at(-61_000), now)).toBe(false);
    expect(newestStartIsRecent(at(120_000), now)).toBe(false);
    expect(newestStartIsRecent(null, now)).toBe(false);
    expect(newestStartIsRecent('not a time', now)).toBe(false);
  });
});

describe('mergeHandlerOutputs passes sessionTitle through (I6)', () => {
  const runOf = (id: string, stdout: string) => ({
    exitCode: 0,
    id,
    spawnError: null,
    stderr: '',
    stdout,
    timedOut: false,
    timeoutMs: 1000,
  });

  test('a handler’s name rides beside another handler’s context', () => {
    const merged = mergeHandlerOutputs('UserPromptSubmit', [
      runOf(
        'capture',
        renderHookOutput({
          event: 'UserPromptSubmit',
          forClaude: '',
          sessionTitle: '[HOME][#26] a title',
        }),
      ),
      runOf(
        'other',
        renderHookOutput({event: 'UserPromptSubmit', forClaude: 'ctx'}),
      ),
    ]);
    expect(JSON.parse(merged.stdout)).toMatchObject({
      hookSpecificOutput: {
        additionalContext: 'ctx',
        hookEventName: 'UserPromptSubmit',
        sessionTitle: '[HOME][#26] a title',
      },
    });
  });

  test('no handler names the session: no sessionTitle key', () => {
    const merged = mergeHandlerOutputs('UserPromptSubmit', [
      runOf(
        'other',
        renderHookOutput({event: 'UserPromptSubmit', forClaude: 'ctx'}),
      ),
    ]);
    expect(merged.stdout).not.toContain('sessionTitle');
  });
});
