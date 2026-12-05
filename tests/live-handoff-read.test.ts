/**
 * The pure readers behind the live handoff test's S1 model and effort checks
 * (home-base-en116) and scenario V (home-base-eckbt). The live script itself
 * is spend-gated and never runs here; these fixtures are shaped like the real
 * records each reader is given.
 */

import {describe, expect, test} from 'bun:test';

import {
  captureRunsOf,
  claudeProcessLine,
  finalHandoffCall,
  hasSuccessorFlags,
  launchNoteOf,
  newestMainReply,
  outputField,
  privateMarkFields,
  privateStartIds,
  threadsExportSessionIds,
} from '../scripts/live-handoff-read';

const SUCCESSOR = '0b6f6c2e-1d0a-4c55-9a39-5c9f3b1b2a10';
const PREDECESSOR = '7e1f2d3c-4b5a-4968-8778-695a4b3c2d1e';

describe('newestMainReply', () => {
  const reply = (model: string, extra: Record<string, unknown> = {}) => ({
    message: {content: [{text: 'ok', type: 'text'}], model},
    timestamp: '2026-12-05T10:00:00.000Z',
    type: 'assistant',
    ...extra,
  });

  test('the newest main reply wins; subagent, synthetic and user records are skipped', () => {
    const records = [
      reply('claude-opus-5-5', {effort: 'xhigh'}),
      reply('claude-haiku-4-5-20251001', {
        effort: 'medium',
        timestamp: '2026-12-05T10:05:00.000Z',
      }),
      reply('claude-sonnet-5-5', {isSidechain: true}),
      reply('<synthetic>'),
      {message: {content: 'next prompt'}, type: 'user'},
    ];
    expect(newestMainReply(records)).toEqual({
      at: '2026-12-05T10:05:00.000Z',
      effort: 'medium',
      model: 'claude-haiku-4-5-20251001',
    });
  });

  test('a reply with no effort says null, never a default level', () => {
    expect(newestMainReply([reply('claude-haiku-4-5-20251001')])?.effort).toBe(
      null,
    );
  });

  test('no qualifying reply is null', () => {
    expect(newestMainReply([reply('<synthetic>'), {type: 'user'}])).toBe(null);
  });
});

describe('finalHandoffCall', () => {
  const HANDOFF = './node_modules/.bin/justin-sdk thread handoff --note "x"';
  const call = (at: string, text: null | string, command = HANDOFF) => ({
    at,
    command,
    name: 'Bash',
    result: text == null ? null : {text},
  });
  const deferred =
    'Exit code 4\nhandoff deferred: beadsLocked: the handoff chain could not be read';

  test('a retry after exit 4 is the call that counts (run 20261205T114705Z, V)', () => {
    const calls = [
      call(
        '2026-12-05T11:50:00.000Z',
        'Session marked private',
        'bun run justin-sdk thread private',
      ),
      call('2026-12-05T11:50:26.638Z', deferred),
      call('2026-12-05T11:50:40.000Z', '  🤝 Successor started\n'),
    ];
    const found = finalHandoffCall(calls, '2026-12-05T11:49:00.000Z');
    expect(found?.attempts).toBe(2);
    expect(found?.call.result?.text).toContain('Successor started');
    expect(found?.final).toBe(true);
  });

  test('an exit 4 below the retry limit is not final; the 4th one is', () => {
    const one = [call('2026-12-05T11:50:00.000Z', deferred)];
    expect(finalHandoffCall(one, '')?.final).toBe(false);
    const four = [1, 2, 3, 4].map((n) =>
      call(`2026-12-05T11:5${n}:00.000Z`, deferred),
    );
    expect(finalHandoffCall(four, '')).toMatchObject({
      attempts: 4,
      final: true,
    });
  });

  test('a call with no result yet is not final; exit 3 is final at once', () => {
    expect(
      finalHandoffCall([call('2026-12-05T11:50:00.000Z', null)], '')?.final,
    ).toBe(false);
    expect(
      finalHandoffCall(
        [call('2026-12-05T11:50:00.000Z', 'Exit code 3\nhandoff refused')],
        '',
      )?.final,
    ).toBe(true);
  });

  test('calls before the prompt are not counted', () => {
    const calls = [
      call('2026-12-05T11:40:00.000Z', deferred),
      call('2026-12-05T11:50:00.000Z', 'Successor started'),
    ];
    expect(finalHandoffCall(calls, '2026-12-05T11:45:00.000Z')?.attempts).toBe(
      1,
    );
    expect(finalHandoffCall(calls, '2026-12-05T11:55:00.000Z')).toBe(null);
  });
});

describe('launchNoteOf', () => {
  test('reads the model and effort of the newest launch line', () => {
    const notes = [
      '- 2026-12-05 10:00: successor launch started: from tab A into pane B of workspace C, successor "old", model claude-opus-5-5, effort xhigh',
      '- 2026-12-05 11:00: something else',
      `- 2026-12-05 12:00: successor launch started: from tab A into pane B of workspace C, successor "[TEST] lh S1, keep", model claude-haiku-4-5-20251001, effort claude's default`,
    ].join('\n');
    const note = launchNoteOf(notes);
    expect(note?.model).toBe('claude-haiku-4-5-20251001');
    expect(note?.effort).toBe("claude's default");
  });

  test('a launch line from before home-base-en116 (no model words) is null', () => {
    expect(
      launchNoteOf(
        '- 2026-11-01 10:00: successor launch started: from tab A into pane B of workspace C, successor "x"',
      ),
    ).toBe(null);
  });
});

describe('outputField', () => {
  test("reads a padded field of thread handoff's output", () => {
    const text = [
      '🤝 Successor started',
      '',
      '  Block file:     /x/handoffs/a.md',
      "  Model:          claude-haiku-4-5-20251001, this session's own model (its newest reply, 2026-12-05T10:00:00.000Z)",
      "  Effort:         ⚠️ none passed: this session's effort could not be read (x), so the successor starts on claude's own default effort",
    ].join('\n');
    expect(outputField(text, 'Model')).toStartWith(
      'claude-haiku-4-5-20251001, ',
    );
    expect(outputField(text, 'Effort')).toStartWith('⚠️ none passed');
    expect(outputField(text, 'Private')).toBe(null);
  });

  test("reads the summary's markdown field (no colour) and a coloured field", () => {
    const summary = [
      '🤝 **Handed off**',
      '',
      `- **Private:** this session is private, so the new one was marked private before it started (claude --session-id ${SUCCESSOR}).`,
    ].join('\n');
    expect(outputField(summary, 'Private')).toStartWith(
      'this session is private',
    );
    expect(
      outputField(
        '  \u001b[1mModel:\u001b[22m   claude-opus-5-5, as asked',
        'Model',
      ),
    ).toBe('claude-opus-5-5, as asked');
  });
});

describe('privateStartIds', () => {
  test('finds the id of every claude --session-id, once each', () => {
    const text = `Private:  this session is private, so the new one was marked private before it started (claude --session-id ${SUCCESSOR}).\n🔒 **Private:** start it with \`claude --session-id ${SUCCESSOR}\``;
    expect(privateStartIds(text)).toEqual([SUCCESSOR]);
  });

  test('a public handoff names none', () => {
    expect(privateStartIds('🤝 Successor started\n  Model: x')).toEqual([]);
  });
});

describe('privateMarkFields', () => {
  test('reads inheritedFrom and sessionId', () => {
    expect(
      privateMarkFields(
        JSON.stringify({
          at: '2026-12-05T10:00:00.000Z',
          inheritedFrom: PREDECESSOR,
          sessionId: SUCCESSOR,
        }),
      ),
    ).toEqual({inheritedFrom: PREDECESSOR, sessionId: SUCCESSOR});
  });

  test('a mark written by thread private itself has no inheritedFrom', () => {
    expect(
      privateMarkFields(JSON.stringify({at: 'x', sessionId: SUCCESSOR}))
        ?.inheritedFrom,
    ).toBe(null);
  });

  test('text that is not a JSON object is null', () => {
    expect(privateMarkFields('not json')).toBe(null);
  });
});

describe('captureRunsOf', () => {
  test("keeps only this session's runs, in order, and passes over a partial line", () => {
    const text = [
      JSON.stringify({at: '1', outcome: 'applied', sessionId: PREDECESSOR}),
      JSON.stringify({
        at: '2',
        outcome: 'private',
        private: 'marked',
        sessionId: SUCCESSOR,
      }),
      // Another session whose text merely mentions the id.
      JSON.stringify({at: '3', note: SUCCESSOR, outcome: 'applied'}),
      `{"at":"4","outcome":"applied","sessionId":"${SUCCESSOR}`,
    ].join('\n');
    expect(captureRunsOf(text, SUCCESSOR)).toEqual([
      {at: '2', outcome: 'private'},
    ]);
  });
});

describe('threadsExportSessionIds', () => {
  test('reads metadata.sessionId (object or string metadata) and nothing else', () => {
    const text = [
      JSON.stringify({
        description: 'some private words',
        metadata: {sessionId: PREDECESSOR},
      }),
      JSON.stringify({metadata: JSON.stringify({sessionId: 'abc'})}),
      JSON.stringify({metadata: {other: SUCCESSOR}}),
      JSON.stringify({title: SUCCESSOR}),
      'not json',
    ].join('\n');
    const read = threadsExportSessionIds(text);
    expect([...read.ids].sort()).toEqual([PREDECESSOR, 'abc'].sort());
    // An id that appears only in other fields is not a record of that session.
    expect(read.ids.has(SUCCESSOR)).toBe(false);
    expect(read.unreadable).toBe(1);
  });
});

describe('claudeProcessLine and hasSuccessorFlags', () => {
  const successor = `81234 claude --permission-mode auto --remote-control [TEST] lh V keep --name [TEST] lh V keep --session-id ${SUCCESSOR} --model claude-haiku-4-5-20251001 You are the successor`;
  const ps = [
    '  101 /bin/zsh -l',
    `  202 grep -- --session-id ${SUCCESSOR}`,
    `  303 claude --model haiku --permission-mode auto --session-id ${PREDECESSOR} --name x`,
    `  ${successor}`,
  ].join('\n');

  test('finds the claude process of that id, not a grep for it', () => {
    expect(claudeProcessLine(ps, SUCCESSOR)).toBe(successor);
    expect(claudeProcessLine(ps, 'ffffffff-ffff-4fff-8fff-ffffffffffff')).toBe(
      null,
    );
  });

  test('the successor carries --remote-control and --name before --session-id', () => {
    expect(hasSuccessorFlags(successor)).toBe(true);
    // The throwaways' own line has no --remote-control.
    expect(
      hasSuccessorFlags(
        `claude --model haiku --permission-mode auto --session-id ${PREDECESSOR} --name x`,
      ),
    ).toBe(false);
  });
});
