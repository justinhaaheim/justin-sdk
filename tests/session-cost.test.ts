import {afterEach, describe, expect, spyOn, test} from 'bun:test';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as readline from 'node:readline';

import * as lineReader from '../src/line-reader';
import {
  canonicalModel,
  type CostPart,
  type CostRequest,
  estimateCost,
  estimateTranscriptCost,
  type ModelPrice,
  pricePart,
  priceTableHash,
  readTranscriptRequests,
  requestFromRecord,
} from '../src/session-cost';

const cleanup: string[] = [];
afterEach(() => {
  for (const dir of cleanup.splice(0))
    rmSync(dir, {force: true, recursive: true});
});

/** Round prices so each token type has its own power of ten. */
const TEST_TABLE: Record<string, ModelPrice> = {
  'model-a': {
    fastMultiplier: 2,
    highTier: null,
    rates: {
      cacheRead: 100,
      cacheWrite1h: 10_000,
      cacheWrite5m: 1000,
      input: 1,
      output: 10,
    },
  },
  'model-b': {
    fastMultiplier: null,
    highTier: {
      aboveTokens: 100,
      rates: {
        cacheRead: 0,
        cacheWrite1h: 0,
        cacheWrite5m: 0,
        input: 5_000_000,
        output: 0,
      },
    },
    rates: {
      cacheRead: 0,
      cacheWrite1h: 0,
      cacheWrite5m: 0,
      input: 1_000_000,
      output: 0,
    },
  },
};

interface UsageInput {
  cache_creation?: {
    ephemeral_1h_input_tokens: number;
    ephemeral_5m_input_tokens: number;
  };
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
  input_tokens?: number;
  iterations?: Record<string, unknown>[];
  output_tokens?: number;
  speed?: string;
}

function assistant(
  usage: UsageInput,
  options: {id?: string; model?: string; requestId?: string} = {},
): Record<string, unknown> {
  return {
    message: {
      id: options.id ?? 'msg_1',
      model: options.model ?? 'model-a',
      usage,
    },
    requestId: options.requestId ?? 'req_1',
    timestamp: '2026-10-30T01:00:00.000Z',
    type: 'assistant',
  };
}

function only(request: CostRequest | null): CostRequest {
  if (request == null) throw new Error('expected a request');
  return request;
}

const TOKEN_KINDS = [
  'cacheRead',
  'cacheWrite1h',
  'cacheWrite5m',
  'input',
  'output',
] as const;

/**
 * What the REAL table charges for one million tokens of each kind on `model`,
 * read through pricePart so the test pins what a session is billed, not the
 * table's literal. Throws when the model has no price.
 */
function listPricePerMillion(
  model: string,
  speed: string | null = null,
): Record<(typeof TOKEN_KINDS)[number], number> {
  const zero: CostPart = {
    cacheRead: 0,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    input: 0,
    model,
    output: 0,
    speed,
    unsplitCacheWrite: 0,
  };
  const prices = TOKEN_KINDS.map((kind) => {
    // The count comes after the spread, so sorting the keys cannot undo it.
    const price = pricePart({...zero, [kind]: 1_000_000});
    if (price.kind !== 'known') throw new Error(price.reason);
    // Round off float noise, so a price compares as the number published.
    return [kind, Math.round(price.usd * 1e9) / 1e9] as const;
  });
  return Object.fromEntries(prices) as Record<
    (typeof TOKEN_KINDS)[number],
    number
  >;
}

describe('pricing per token type', () => {
  test('each token type is priced at its own rate, per million', () => {
    const request = only(
      requestFromRecord(
        assistant({
          cache_creation: {
            ephemeral_1h_input_tokens: 4_000_000,
            ephemeral_5m_input_tokens: 3_000_000,
          },
          cache_creation_input_tokens: 7_000_000,
          cache_read_input_tokens: 2_000_000,
          input_tokens: 1_000_000,
          output_tokens: 5_000_000,
        }),
        'k',
      ),
    );
    const estimate = estimateCost([request], TEST_TABLE);
    // input 1x1 + output 5x10 + read 2x100 + 5m 3x1000 + 1h 4x10000
    expect(estimate.usd).toBe(1 + 50 + 200 + 3000 + 40_000);
  });

  test('a cache write with no 5m/1h split is priced at the 5-minute rate and counted', () => {
    const request = only(
      requestFromRecord(
        assistant({cache_creation_input_tokens: 2_000_000, input_tokens: 0}),
        'k',
      ),
    );
    const estimate = estimateCost([request], TEST_TABLE);
    expect(estimate.usd).toBe(2000);
    expect(estimate.byModel['model-a']?.unsplitCacheWrite).toBe(2_000_000);
  });

  test('fast mode multiplies, and fast on a model with no fast price is unknown', () => {
    const fast = only(
      requestFromRecord(
        assistant({input_tokens: 1_000_000, speed: 'fast'}),
        'k',
      ),
    );
    expect(estimateCost([fast], TEST_TABLE).usd).toBe(2);
    const fastB = only(
      requestFromRecord(
        assistant({input_tokens: 1, speed: 'fast'}, {model: 'model-b'}),
        'k',
      ),
    );
    expect(estimateCost([fastB], TEST_TABLE).usd).toBeNull();
  });

  test('a prompt above the high tier threshold uses the high tier', () => {
    const small = only(
      requestFromRecord(
        assistant({input_tokens: 100}, {model: 'model-b'}),
        'k',
      ),
    );
    const large = only(
      requestFromRecord(
        assistant({input_tokens: 101}, {model: 'model-b'}),
        'k',
      ),
    );
    expect(estimateCost([small], TEST_TABLE).usd).toBe(100);
    expect(estimateCost([large], TEST_TABLE).usd).toBe(505);
  });

  test('Fable 5.2 and Mythos 5.2 list at $8 / $40, cache read $0.20, writes $10 / $16, fast 2x (home-base-smu63 D1)', () => {
    for (const model of ['claude-fable-5-2', 'claude-mythos-5-2']) {
      expect(listPricePerMillion(model)).toEqual({
        cacheRead: 0.2,
        cacheWrite1h: 16,
        cacheWrite5m: 10,
        input: 8,
        output: 40,
      });
      // Fast mode is $16 / $80: every rate times 2.
      expect(listPricePerMillion(model, 'fast')).toEqual({
        cacheRead: 0.4,
        cacheWrite1h: 32,
        cacheWrite5m: 20,
        input: 16,
        output: 80,
      });
    }
  });

  test("Sonnet 5.5 lists at Sonnet 5's prices except cache reads at $0.10 (home-base-smu63 D2)", () => {
    expect(listPricePerMillion('claude-sonnet-5-5')).toEqual({
      cacheRead: 0.1,
      cacheWrite1h: 4,
      cacheWrite5m: 2.5,
      input: 2,
      output: 10,
    });
    expect(listPricePerMillion('claude-sonnet-5')).toEqual({
      cacheRead: 0.2,
      cacheWrite1h: 4,
      cacheWrite5m: 2.5,
      input: 2,
      output: 10,
    });
  });

  test('Opus 5.6 lists at $4 / $20, cache read $0.20, writes $5 / $8, fast 2x (home-base-7wt4o)', () => {
    expect(listPricePerMillion('claude-opus-5-6')).toEqual({
      cacheRead: 0.2,
      cacheWrite1h: 8,
      cacheWrite5m: 5,
      input: 4,
      output: 20,
    });
    // Fast mode is $8 / $40: every rate times 2.
    expect(listPricePerMillion('claude-opus-5-6', 'fast')).toEqual({
      cacheRead: 0.4,
      cacheWrite1h: 16,
      cacheWrite5m: 10,
      input: 8,
      output: 40,
    });
  });

  test('Sonnet 5.6 lists at $2 / $10, cache read $0.10, writes $2.50 / $4, no fast mode (home-base-7wt4o)', () => {
    expect(listPricePerMillion('claude-sonnet-5-6')).toEqual({
      cacheRead: 0.1,
      cacheWrite1h: 4,
      cacheWrite5m: 2.5,
      input: 2,
      output: 10,
    });
    expect(() => listPricePerMillion('claude-sonnet-5-6', 'fast')).toThrow(
      'fast mode',
    );
  });

  test('the price table hash changes with a new model and with a corrected price (home-base-7wt4o)', () => {
    const price = TEST_TABLE['model-a'];
    if (price == null) throw new Error('expected model-a');
    const hash = priceTableHash(TEST_TABLE);
    expect(priceTableHash({...TEST_TABLE})).toBe(hash);
    expect(priceTableHash({...TEST_TABLE, 'model-new': price})).not.toBe(hash);
    expect(
      priceTableHash({
        ...TEST_TABLE,
        'model-a': {
          ...price,
          rates: {...price.rates, cacheRead: price.rates.cacheRead / 2},
        },
      }),
    ).not.toBe(hash);
    expect(priceTableHash()).toMatch(/^[0-9a-f]{16}$/);
  });

  test('the real table reproduces a measured Claude Code cost-state exactly', () => {
    // A haiku-5-5 cost-state measured 2026-10-30 (every request under 100K
    // prompt tokens): 534 input, 1,184 output, 712,046 cache read, 57,224
    // 1-hour cache write = $0.01921066. Priced here as one sub-100K part per
    // token type, since the aggregate itself would cross the tier.
    const parts = [
      {input: 534},
      {output: 1184},
      ...Array.from({length: 7}, () => ({cacheRead: 99_999})),
      {cacheRead: 712_046 - 7 * 99_999},
      {cacheWrite1h: 57_224},
    ].map((tokens) => ({
      cacheRead: 0,
      cacheWrite1h: 0,
      cacheWrite5m: 0,
      input: 0,
      model: 'claude-haiku-5-5',
      output: 0,
      speed: 'standard',
      unsplitCacheWrite: 0,
      ...tokens,
    }));
    const usd = parts
      .map((part) => pricePart(part))
      .reduce(
        (sum, price) => sum + (price.kind === 'known' ? price.usd : NaN),
        0,
      );
    expect(usd).toBeCloseTo(0.01921066, 8);
  });
});

describe('message.id dedupe', () => {
  test('records of one request count once, keeping the one with the most output', () => {
    const requests = new Map<string, CostRequest>();
    const records = [
      assistant({input_tokens: 1_000_000, output_tokens: 1_000_000}),
      assistant({input_tokens: 1_000_000, output_tokens: 3_000_000}),
      assistant({input_tokens: 1_000_000, output_tokens: 2_000_000}),
    ];
    const dir = mkdtempSync(join(tmpdir(), 'session-cost-'));
    cleanup.push(dir);
    const path = join(dir, 'main.jsonl');
    writeFileSync(path, records.map((r) => JSON.stringify(r)).join('\n'));
    return readTranscriptRequests(path, requests).then(() => {
      const estimate = estimateCost(requests.values(), TEST_TABLE);
      expect(estimate.requests).toBe(1);
      // input 1 + output 3 x 10, never the sum of the three records
      expect(estimate.usd).toBe(31);
    });
  });

  test('onAssistant sees every assistant record, and onRecord only the others', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'session-cost-'));
    cleanup.push(dir);
    const path = join(dir, 'main.jsonl');
    const lines = [
      JSON.stringify(assistant({input_tokens: 1, output_tokens: 1})),
      JSON.stringify({totalCostUSD: 1, type: 'cost-state'}),
      JSON.stringify(assistant({input_tokens: 1, output_tokens: 2})),
    ];
    writeFileSync(path, lines.join('\n'));
    const assistantLines: number[] = [];
    const otherTypes: unknown[] = [];
    const requests = new Map<string, CostRequest>();
    await readTranscriptRequests(path, requests, {
      alsoParse: ['"type":"cost-state"'],
      onAssistant: (_record, line) => assistantLines.push(line),
      onRecord: (record) => otherTypes.push(record.type),
    });
    expect(assistantLines).toEqual([1, 3]);
    expect(otherTypes).toEqual(['cost-state']);
    expect(requests.size).toBe(1);
  });

  test('records with no requestId fall back to message.id', () => {
    const record = assistant({input_tokens: 1});
    delete record.requestId;
    expect(only(requestFromRecord(record, 'fallback')).key).toBe('msg_1');
  });
});

describe('advisor iterations', () => {
  test('an advisor entry is priced at its own model, beside the main turns', () => {
    const request = only(
      requestFromRecord(
        assistant({
          input_tokens: 3_000_000,
          iterations: [
            {input_tokens: 1_000_000, output_tokens: 0, type: 'message'},
            {
              input_tokens: 7_000_000,
              model: 'model-b',
              output_tokens: 0,
              type: 'advisor_message',
            },
            {input_tokens: 2_000_000, output_tokens: 0, type: 'message'},
          ],
          output_tokens: 0,
        }),
        'k',
      ),
    );
    const estimate = estimateCost([request], TEST_TABLE);
    expect(estimate.byModel['model-a']?.usd).toBe(3);
    expect(estimate.byModel['model-a']?.parts).toBe(2);
    // 7M input on model-b is far above its 100-token high tier: 7 x 5,000,000
    expect(estimate.byModel['model-b']?.usd).toBe(35_000_000);
  });

  test('message iterations that do not add up to the top level are ignored for the top level', () => {
    const request = only(
      requestFromRecord(
        assistant({
          input_tokens: 5_000_000,
          iterations: [{input_tokens: 1_000_000, type: 'message'}],
        }),
        'k',
      ),
    );
    expect(estimateCost([request], TEST_TABLE).usd).toBe(5);
  });
});

describe('unknown models', () => {
  test('a model with no price is unknown, never $0, and the known part is a lower bound', () => {
    const known = only(
      requestFromRecord(assistant({input_tokens: 1_000_000}), 'a'),
    );
    const unknown = only(
      requestFromRecord(
        assistant(
          {input_tokens: 1_000_000},
          {model: 'claude-new-9', requestId: 'req_2'},
        ),
        'b',
      ),
    );
    const estimate = estimateCost([known, unknown], TEST_TABLE);
    expect(estimate.usd).toBeNull();
    expect(estimate.pricedUsd).toBe(1);
    expect(estimate.unpricedParts).toBe(1);
    expect(estimate.byModel['claude-new-9']?.usd).toBeNull();
    expect(estimate.byModel['claude-new-9']?.tokens.input).toBe(1_000_000);
    expect(estimate.byModel['claude-new-9']?.unknownReason).toContain(
      'no list price',
    );
  });

  test('synthetic records and records with no usage are not requests', () => {
    expect(
      requestFromRecord(
        assistant({input_tokens: 0}, {model: '<synthetic>'}),
        'k',
      ),
    ).toBeNull();
    expect(requestFromRecord({type: 'user'}, 'k')).toBeNull();
  });

  test('model names drop the 1M marker and a date snapshot suffix', () => {
    expect(canonicalModel('claude-opus-5[1m]')).toBe('claude-opus-5');
    expect(canonicalModel('claude-haiku-4-5-20251001')).toBe(
      'claude-haiku-4-5',
    );
  });
});

describe('subagent inclusion', () => {
  test("a session's subagent transcripts are added, and a request in both is counted once", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'session-cost-'));
    cleanup.push(dir);
    const main = join(dir, 'abc.jsonl');
    writeFileSync(
      main,
      `${JSON.stringify(assistant({input_tokens: 1_000_000}, {requestId: 'r1'}))}\n{"type":"assistant","message":{"usa`,
    );
    const subDir = join(dir, 'abc', 'subagents');
    mkdirSync(subDir, {recursive: true});
    writeFileSync(
      join(subDir, 'agent-x.jsonl'),
      [
        assistant({input_tokens: 2_000_000}, {requestId: 'r2'}),
        assistant({input_tokens: 1_000_000}, {requestId: 'r1'}),
      ]
        .map((r) => JSON.stringify(r))
        .join('\n'),
    );
    writeFileSync(join(subDir, 'agent-x.meta.json'), '{}');
    const withSubs = await estimateTranscriptCost(main);
    expect(withSubs.files).toHaveLength(2);
    expect(withSubs.estimate.requests).toBe(2);
    expect(withSubs.unparseableLines).toBe(1);
    const mainOnly = await estimateTranscriptCost(main, {
      includeSubagents: false,
    });
    expect(mainOnly.estimate.requests).toBe(1);
  });
});

// home-base-6xvia.1 (D4): the pricing loop prices only a window's requests.
describe('estimateTranscriptCost with sinceMs', () => {
  const START = '2026-11-28T23:00:00.000Z';
  const startMs = Date.parse(START);

  function dated(
    requestId: string,
    timestamp: null | string,
    inputTokens: number,
    model = 'claude-opus-5-5',
  ): string {
    const record: Record<string, unknown> = {
      ...assistant({input_tokens: inputTokens}, {model, requestId}),
    };
    if (timestamp == null) delete record.timestamp;
    else record.timestamp = timestamp;
    return JSON.stringify(record);
  }

  function session(): string {
    const dir = mkdtempSync(join(tmpdir(), 'session-cost-since-'));
    cleanup.push(dir);
    const main = join(dir, 'abc.jsonl');
    writeFileSync(
      main,
      [
        dated('before', '2026-11-28T22:59:59.999Z', 1_000_000),
        dated('at-start', START, 2_000_000),
        dated('after', '2026-11-29T01:00:00.000Z', 4_000_000),
        dated('undated', null, 8_000_000),
      ].join('\n'),
    );
    return main;
  }

  test('prices only requests at or after the start, and counts the undated ones', async () => {
    const cost = await estimateTranscriptCost(session(), {sinceMs: startMs});
    // 'at-start' (exactly at the start) and 'after': 2M + 4M input tokens.
    expect(cost.estimate.requests).toBe(2);
    expect(cost.estimate.byModel['claude-opus-5-5']?.tokens.input).toBe(
      6_000_000,
    );
    expect(cost.undatedRequests).toBe(1);
    expect(cost.requestsByModel).toEqual({'claude-opus-5-5': 2});
    expect(cost.sinceMs).toBe(startMs);
  });

  test('without sinceMs the whole session is priced, as before', async () => {
    const cost = await estimateTranscriptCost(session());
    expect(cost.estimate.requests).toBe(4);
    expect(cost.estimate.byModel['claude-opus-5-5']?.tokens.input).toBe(
      15_000_000,
    );
    expect(Object.keys(cost).sort()).toEqual([
      'estimate',
      'files',
      'unparseableLines',
    ]);
  });
});

/**
 * home-base-d6wh6.8 G1: node:readline stays every caller's reader, and the
 * chunked reader (line-reader.ts) is used only by a caller that names it. The
 * spies call through, so each read still happens; they count which function
 * split the lines.
 */
describe('which line reader a transcript read uses', () => {
  async function readersUsed(
    options?: Parameters<typeof readTranscriptRequests>[2],
  ): Promise<{chunked: number; readline: number}> {
    const dir = mkdtempSync(join(tmpdir(), 'session-cost-reader-'));
    cleanup.push(dir);
    const path = join(dir, 'main.jsonl');
    writeFileSync(path, `${JSON.stringify(assistant({input_tokens: 1}))}\n`);
    const chunked = spyOn(lineReader, 'forEachLine');
    const lines = spyOn(readline, 'createInterface');
    try {
      const requests = new Map<string, CostRequest>();
      await readTranscriptRequests(path, requests, options);
      expect(requests.size).toBe(1);
      return {
        chunked: chunked.mock.calls.length,
        readline: lines.mock.calls.length,
      };
    } finally {
      chunked.mockRestore();
      lines.mockRestore();
    }
  }

  test('no reader named reads with node:readline, as every caller did before', async () => {
    expect(await readersUsed()).toEqual({chunked: 0, readline: 1});
    expect(
      await readersUsed({
        alsoParse: ['"type":"cost-state"'],
        onRecord: () => undefined,
      }),
    ).toEqual({chunked: 0, readline: 1});
  });

  test('readline named reads with node:readline', async () => {
    expect(await readersUsed({lineReader: 'readline'})).toEqual({
      chunked: 0,
      readline: 1,
    });
  });

  test('chunked named reads with forEachLine, and never opens readline', async () => {
    expect(await readersUsed({lineReader: 'chunked'})).toEqual({
      chunked: 1,
      readline: 0,
    });
  });

  test('both readers give the same requests, callbacks, line numbers and stats', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'session-cost-readers-'));
    cleanup.push(dir);
    const path = join(dir, 'main.jsonl');
    const torn = JSON.stringify(
      assistant({output_tokens: 9}, {id: 'msg_9', requestId: 'req_9'}),
    ).slice(0, -1);
    // Longer than one 1 MB read, so the chunked reader gathers it across reads.
    const long = JSON.stringify({
      ...assistant(
        {input_tokens: 5, output_tokens: 5},
        {id: 'msg_3', requestId: 'req_3'},
      ),
      padding: 'x'.repeat(1_200_000),
    });
    // Each line with its own break: CRLF, LF, a lone CR, and none at the end.
    const pieces: [string, string][] = [
      [JSON.stringify(assistant({input_tokens: 1, output_tokens: 1})), '\r\n'],
      [JSON.stringify({totalCostUSD: 1, type: 'cost-state'}), '\n'],
      ['', '\n'],
      [JSON.stringify(assistant({input_tokens: 1, output_tokens: 3})), '\r'],
      [torn, '\n'],
      ['[{"type":"assistant"}]', '\n'],
      // A raw U+2028 inside a string: both readers break the line there
      // (home-base-d6wh6.7), so its first half is unparseable to both.
      ['{"type":"assistant","note":"a b","x":1}', '\r\n'],
      [long, '\n'],
      [
        JSON.stringify(
          assistant(
            {input_tokens: 2, output_tokens: 2},
            {id: 'msg_4', model: 'model-b', requestId: 'req_4'},
          ),
        ),
        '\n',
      ],
      [JSON.stringify({totalCostUSD: 2, type: 'cost-state'}), ''],
    ];
    writeFileSync(path, pieces.map(([line, end]) => line + end).join(''));

    async function readWith(reader: 'chunked' | 'readline') {
      const requests = new Map<string, CostRequest>();
      const assistants: [number, unknown][] = [];
      const others: [number, unknown][] = [];
      const stats = await readTranscriptRequests(path, requests, {
        alsoParse: ['"type":"cost-state"'],
        lineReader: reader,
        onAssistant: (record, line) => assistants.push([line, record.message]),
        onRecord: (record, line) => others.push([line, record]),
      });
      return {assistants, others, requests: [...requests.entries()], stats};
    }

    const viaReadline = await readWith('readline');
    // Not a vacuous match: the file exercises every branch of the read.
    expect(viaReadline.stats.unparseableLines).toBe(2);
    expect(viaReadline.requests.map(([key]) => key).sort()).toEqual([
      'req_1',
      'req_3',
      'req_4',
    ]);
    expect(viaReadline.assistants.map(([line]) => line)).toEqual([1, 4, 9, 10]);
    expect(viaReadline.others.map(([line]) => line)).toEqual([2, 11]);
    expect(await readWith('chunked')).toEqual(viaReadline);
  });
});
