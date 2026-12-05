/**
 * The model and effort of a session, read from its own main transcript
 * (home-base-en116 D1, D2, D5). The fixtures copy the SHAPES of real Claude
 * Code 2.1.337 records (an advisor call, a `<synthetic>` record, a subagent
 * file, a mid-session /model switch), never their text. Everything lives in
 * a temp dir; no real transcript is read.
 */

import {afterEach, describe, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'fs';
import {tmpdir} from 'os';
import {join} from 'path';

import {
  inheritedEffort,
  readSessionModel,
  readSessionModelAt,
  sessionModelOfRecord,
} from '../src/thread/transcript-model';

const SID = '0a000000-1111-4222-8333-0000000000a1';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, {force: true, recursive: true});
});

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'transcript-model-'));
  dirs.push(dir);
  return dir;
}

/** A main-thread reply, shaped like a real 2.1.337 assistant record. */
function reply(
  model: string,
  at: string,
  more: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    effort: 'xhigh',
    isSidechain: false,
    madeBy: 'model',
    message: {
      content: [{text: 'ok', type: 'text'}],
      id: `msg_${at}`,
      model,
      role: 'assistant',
      usage: {
        input_tokens: 10,
        iterations: [{input_tokens: 10, output_tokens: 5, type: 'message'}],
        output_tokens: 5,
      },
    },
    perTurnEffort: 'xhigh',
    sessionId: SID,
    timestamp: at,
    type: 'assistant',
    ...more,
  };
}

/** An advisor call: the main model in message.model, the advisor's elsewhere. */
function advisorReply(at: string): Record<string, unknown> {
  const record = reply('claude-opus-5-5', at, {
    advisorModel: 'claude-fable-5-2',
  });
  const message = record.message as Record<string, unknown>;
  message.usage = {
    input_tokens: 10,
    iterations: [
      {input_tokens: 5, type: 'message'},
      {input_tokens: 3, model: 'claude-fable-5-2', type: 'advisor_message'},
      {input_tokens: 2, type: 'message'},
    ],
    output_tokens: 5,
  };
  message.content = [{type: 'advisor_tool_result'}];
  return record;
}

const user = (at: string, text: string) => ({
  isSidechain: false,
  message: {content: text, role: 'user'},
  sessionId: SID,
  timestamp: at,
  type: 'user',
});

const synthetic = (at: string) => ({
  isSidechain: false,
  madeBy: 'other',
  message: {
    content: [{text: 'No response requested.', type: 'text'}],
    model: '<synthetic>',
    role: 'assistant',
  },
  sessionId: SID,
  timestamp: at,
  type: 'assistant',
});

function lines(records: readonly unknown[], tail = ''): string {
  return `${records.map((record) => JSON.stringify(record)).join('\n')}\n${tail}`;
}

/**
 * A project dir holding the main transcript and a subagent file. The real
 * shape: sonnet first, then /model to opus (the switch), an advisor call,
 * a subagent on haiku in its own file, and a <synthetic> record last, with a
 * line still being written after it.
 */
function realShapedSession(root: string): string {
  const project = join(root, '-Users-someone-Dev-repo');
  mkdirSync(join(project, SID, 'subagents'), {recursive: true});
  const main = join(project, `${SID}.jsonl`);
  writeFileSync(
    main,
    lines(
      [
        user('2030-01-01T09:00:00.000Z', 'start — with an em dash'),
        reply('claude-sonnet-5-5', '2030-01-01T09:00:05.000Z', {
          effort: 'high',
          perTurnEffort: 'high',
        }),
        user('2030-01-01T09:01:00.000Z', '<command-name>/model</command-name>'),
        reply('claude-opus-5-5', '2030-01-01T09:02:00.000Z'),
        advisorReply('2030-01-01T09:03:00.000Z'),
        // A subagent record that strayed into the main file: still skipped.
        reply('claude-haiku-5-5', '2030-01-01T09:03:30.000Z', {
          isSidechain: true,
        }),
        synthetic('2030-01-01T09:04:00.000Z'),
        {timestamp: '2030-01-01T09:04:01.000Z', type: 'last-prompt'},
      ],
      '{"type":"assistant","message":{"model":"claude-haiku',
    ),
  );
  writeFileSync(
    join(project, SID, 'subagents', 'agent-a1.jsonl'),
    lines([
      reply('claude-haiku-5-5', '2030-01-01T09:05:00.000Z', {
        isSidechain: true,
      }),
    ]),
  );
  return main;
}

describe('sessionModelOfRecord', () => {
  test('a main reply names its model and effort; everything else is null', () => {
    expect(
      sessionModelOfRecord(reply('claude-opus-5-5', '2030-01-01T09:00:00Z')),
    ).toEqual({
      at: '2030-01-01T09:00:00Z',
      effort: 'xhigh',
      model: 'claude-opus-5-5',
    });
    expect(
      sessionModelOfRecord(advisorReply('2030-01-01T09:00:00Z'))?.model,
    ).toBe('claude-opus-5-5');
    expect(sessionModelOfRecord(synthetic('2030-01-01T09:00:00Z'))).toBeNull();
    expect(
      sessionModelOfRecord(
        reply('claude-opus-5-5', '2030-01-01T09:00:00Z', {isSidechain: true}),
      ),
    ).toBeNull();
    expect(
      sessionModelOfRecord(reply('gpt-5', '2030-01-01T09:00:00Z')),
    ).toBeNull();
    expect(sessionModelOfRecord(user('2030-01-01T09:00:00Z', 'hi'))).toBeNull();
    // An effort that is not a level claude takes is not passed on.
    expect(
      sessionModelOfRecord(
        reply('claude-opus-5-5', '2030-01-01T09:00:00Z', {effort: 'turbo'}),
      )?.effort,
    ).toBeNull();
  });
});

describe('readSessionModel (AC1, AC3)', () => {
  test('the newest main reply wins: past an advisor call, a <synthetic> record, a subagent and a mid-session switch', () => {
    const root = tempRoot();
    const main = realShapedSession(root);
    const read = readSessionModel(SID, {JUSTIN_THREADS_TRANSCRIPTS_ROOT: root});
    expect(read).toEqual({
      at: '2030-01-01T09:03:00.000Z',
      effort: 'xhigh',
      kind: 'read',
      model: 'claude-opus-5-5',
      path: main,
    });
  });

  test('read in tiny slices, the answer is the same (a slice that cuts a line or a UTF-8 character)', () => {
    const root = tempRoot();
    const main = realShapedSession(root);
    for (const firstSliceBytes of [1, 7, 64, 333]) {
      const read = readSessionModelAt(main, {firstSliceBytes});
      expect(read.kind === 'read' ? read.model : read.reason).toBe(
        'claude-opus-5-5',
      );
    }
  });

  test('a switch back is followed too: the newest model, never the first', () => {
    const root = tempRoot();
    const project = join(root, 'p');
    mkdirSync(project, {recursive: true});
    writeFileSync(
      join(project, `${SID}.jsonl`),
      lines([
        reply('claude-opus-5-5', '2030-01-01T09:00:00.000Z'),
        reply('claude-sonnet-5-5', '2030-01-01T09:05:00.000Z', {
          effort: 'medium',
        }),
      ]),
    );
    const read = readSessionModel(SID, {JUSTIN_THREADS_TRANSCRIPTS_ROOT: root});
    expect(read.kind === 'read' ? [read.model, read.effort] : read).toEqual([
      'claude-sonnet-5-5',
      'medium',
    ]);
  });

  test('no transcript, no usable record, or a subagent file: unknown with the reason', () => {
    const root = tempRoot();
    const none = readSessionModel(SID, {JUSTIN_THREADS_TRANSCRIPTS_ROOT: root});
    expect(none).toEqual({
      kind: 'unknown',
      reason: `no transcript ${SID}.jsonl was found under ${root}`,
    });

    const project = join(root, 'p');
    mkdirSync(join(project, SID, 'subagents'), {recursive: true});
    const main = join(project, `${SID}.jsonl`);
    writeFileSync(
      main,
      lines([
        user('2030-01-01T09:00:00.000Z', 'hi'),
        synthetic('2030-01-01T09:00:01.000Z'),
      ]),
    );
    expect(readSessionModelAt(main)).toEqual({
      kind: 'unknown',
      reason: `no reply of the main thread in ${main} names a Claude model`,
    });

    const sub = join(project, SID, 'subagents', 'agent-a1.jsonl');
    writeFileSync(
      sub,
      lines([reply('claude-haiku-5-5', '2030-01-01T09:00:00Z')]),
    );
    expect(readSessionModelAt(sub)).toEqual({
      kind: 'unknown',
      reason: `${sub} is a subagent's transcript, not the session's own`,
    });

    const unreadable = readSessionModel(SID, {
      JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(root, 'missing-root'),
    });
    expect(unreadable.kind).toBe('unknown');
    expect(unreadable.kind === 'unknown' ? unreadable.reason : '').toStartWith(
      'its transcript could not be looked for: readdir',
    );
  });
});

describe('inheritedEffort (AC5)', () => {
  const read = {
    at: null,
    effort: 'high' as const,
    kind: 'read' as const,
    model: 'claude-opus-5-5',
    path: '/x.jsonl',
  };

  test('CLAUDE_EFFORT first, as Claude Code sets it for the current turn', () => {
    expect(inheritedEffort({CLAUDE_EFFORT: 'max'}, read)).toEqual({
      effort: 'max',
      kind: 'read',
      source: 'CLAUDE_EFFORT',
    });
  });

  test('without a usable CLAUDE_EFFORT, the newest reply’s effort', () => {
    for (const env of [{}, {CLAUDE_EFFORT: ''}, {CLAUDE_EFFORT: 'turbo'}]) {
      expect(inheritedEffort(env, read)).toEqual({
        effort: 'high',
        kind: 'read',
        source: 'its transcript',
      });
    }
  });

  test('neither: unknown, with both reasons', () => {
    expect(inheritedEffort({}, {...read, effort: null})).toEqual({
      kind: 'unknown',
      reason:
        'CLAUDE_EFFORT is not set, and its newest reply in /x.jsonl carries no effort',
    });
    expect(
      inheritedEffort(
        {CLAUDE_EFFORT: 'turbo'},
        {kind: 'unknown', reason: 'no transcript'},
      ),
    ).toEqual({
      kind: 'unknown',
      reason:
        'CLAUDE_EFFORT is "turbo", not one of low, medium, high, xhigh or max, and no transcript',
    });
  });
});
