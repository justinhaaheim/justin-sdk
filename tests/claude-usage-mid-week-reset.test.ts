/**
 * home-base-6xvia.3 (D11): finding a mid-week usage reset in the merged
 * weekly readings of samples.jsonl and the statusline history
 * (claude-usage-week.ts findMidWeekReset). Pure: the reads are fixtures, so
 * no usage file is touched.
 */

import type {StatuslineHistoryRead} from '../src/claude-usage-live';
import type {OkSample, SamplesRead} from '../src/claude-usage-samples';

import {describe, expect, test} from 'bun:test';

import {findMidWeekReset} from '../src/claude-usage-week';

const DAY_MS = 24 * 60 * 60 * 1000;
const START_MS = Date.parse('2026-11-28T23:00:00.000Z');
const RESET_MS = START_MS + 7 * DAY_MS;
const WEEK = {resetMs: RESET_MS, startMs: START_MS};
const SAMPLES_PATH = '/usage/samples.jsonl';
const HISTORY_PATH = '/usage/statusline.jsonl';

function sample(at: string, pct: number, resetMs = RESET_MS): OkSample {
  return {
    ok: true,
    raw: '',
    sampledAt: at,
    schema: 1,
    session: null,
    week: {
      pct,
      resetsAt: new Date(resetMs).toISOString(),
      resetsAtError: null,
      resetsText: null,
    },
    weekByModel: {},
  };
}

function samples(...list: OkSample[]): SamplesRead {
  return {
    kind: 'ok',
    lastLineUnreadable: false,
    path: SAMPLES_PATH,
    samples: list,
    unreadable: [],
  };
}

function line(at: string, pct: number, resetMs = RESET_MS) {
  return {
    at,
    ccVersion: null,
    pct,
    resetsAt: resetMs / 1000,
    schema: 1 as const,
    sessionId: 's',
    window: 'seven_day' as const,
  };
}

function history(
  ...readings: ReturnType<typeof line>[]
): StatuslineHistoryRead {
  return {kind: 'ok', path: HISTORY_PATH, readings, unreadable: []};
}

const NO_SAMPLES: SamplesRead = {kind: 'missing', path: SAMPLES_PATH};
const NO_HISTORY: StatuslineHistoryRead = {kind: 'missing', path: HISTORY_PATH};

describe('a mid-week usage reset (home-base-6xvia D11)', () => {
  test('no drop gives none', () => {
    const read = findMidWeekReset({
      history: history(line('2026-11-30T10:00:00.000Z', 20)),
      samples: samples(
        sample('2026-11-30T09:00:00.000Z', 20),
        sample('2026-11-30T11:00:00.000Z', 20),
        sample('2026-12-01T09:00:00.000Z', 25),
      ),
      week: WEEK,
    });
    expect(read).toEqual({
      kind: 'none',
      missing: [],
      used: ['samples.jsonl', 'statusline.jsonl'],
    });
  });

  test('a scheduled reset (the reset moves a week) gives none', () => {
    // Both readings inside the bounds given; the reset moved by 7 days.
    const read = findMidWeekReset({
      history: NO_HISTORY,
      samples: samples(
        sample('2026-11-29T00:00:00.000Z', 73, RESET_MS - 7 * DAY_MS),
        sample('2026-11-29T01:00:00.000Z', 4),
      ),
      week: WEEK,
    });
    expect(read.kind).toBe('none');
  });

  test('a drop of 10 or more with the reset unchanged is found, bracketed from the merged sources', () => {
    // As measured on 2026-12-03: the statusline brackets the drop more
    // loosely than the samples, so the bracket is the samples' pair.
    const read = findMidWeekReset({
      history: history(
        line('2026-12-02T09:55:22.000Z', 100),
        line('2026-12-02T11:07:26.000Z', 1),
        line('2026-12-02T12:00:00.000Z', 2, RESET_MS + 60_000),
      ),
      samples: samples(
        sample('2026-12-02T08:57:00.000Z', 99),
        sample('2026-12-02T09:57:08.000Z', 100),
        sample('2026-12-02T10:57:05.000Z', 1),
      ),
      week: WEEK,
    });
    expect(read.kind).toBe('found');
    if (read.kind !== 'found') throw new Error('expected found');
    expect(read.reset.before).toMatchObject({
      at: '2026-12-02T09:57:08.000Z',
      pct: 100,
      source: 'samples.jsonl',
    });
    expect(read.reset.after).toMatchObject({
      at: '2026-12-02T10:57:05.000Z',
      pct: 1,
      source: 'samples.jsonl',
    });
    expect(read.reset.startMs).toBe(Date.parse('2026-12-02T09:57:08.000Z'));
  });

  test('the bracket can join one source to the other', () => {
    const read = findMidWeekReset({
      history: history(line('2026-12-02T10:05:00.000Z', 3)),
      samples: samples(
        sample('2026-12-02T09:57:08.000Z', 60),
        sample('2026-12-02T10:57:05.000Z', 4),
      ),
      week: WEEK,
    });
    if (read.kind !== 'found') throw new Error(`expected found: ${read.kind}`);
    expect(read.reset.before.source).toBe('samples.jsonl');
    expect(read.reset.after).toMatchObject({
      at: '2026-12-02T10:05:00.000Z',
      source: 'statusline.jsonl',
    });
  });

  test('a drop of 9 gives none', () => {
    const read = findMidWeekReset({
      history: NO_HISTORY,
      samples: samples(
        sample('2026-12-02T09:00:00.000Z', 50),
        sample('2026-12-02T10:00:00.000Z', 41),
      ),
      week: WEEK,
    });
    expect(read.kind).toBe('none');
  });

  test('two drops give the latest', () => {
    const read = findMidWeekReset({
      history: NO_HISTORY,
      samples: samples(
        sample('2026-11-30T09:00:00.000Z', 80),
        sample('2026-11-30T10:00:00.000Z', 2),
        sample('2026-12-02T09:00:00.000Z', 70),
        sample('2026-12-02T10:00:00.000Z', 1),
      ),
      week: WEEK,
    });
    if (read.kind !== 'found') throw new Error(`expected found: ${read.kind}`);
    expect(read.reset.before.at).toBe('2026-12-02T09:00:00.000Z');
    expect(read.reset.after.at).toBe('2026-12-02T10:00:00.000Z');
  });

  test('a drop just before the week began is not counted', () => {
    const read = findMidWeekReset({
      history: NO_HISTORY,
      samples: samples(
        sample('2026-11-28T21:00:00.000Z', 90),
        sample('2026-11-28T22:00:00.000Z', 5),
        sample('2026-11-29T01:00:00.000Z', 1),
      ),
      week: WEEK,
    });
    expect(read).toEqual({
      kind: 'none',
      missing: [HISTORY_PATH],
      used: ['samples.jsonl'],
    });
  });

  test('an unreadable source with no other gives unknown, with the reason', () => {
    const read = findMidWeekReset({
      history: NO_HISTORY,
      samples: {
        kind: 'failed',
        path: SAMPLES_PATH,
        reason: `could not read ${SAMPLES_PATH}: EACCES`,
      },
      week: WEEK,
    });
    expect(read).toEqual({
      kind: 'unknown',
      reason: `could not read ${SAMPLES_PATH}: EACCES`,
    });
  });

  // home-base-z2ynt.5 E6b: with no reading, no drop was seen, so no reset.
  test('neither source existing gives none, naming both as missing', () => {
    const read = findMidWeekReset({
      history: NO_HISTORY,
      samples: NO_SAMPLES,
      week: WEEK,
    });
    expect(read).toEqual({
      kind: 'none',
      missing: [SAMPLES_PATH, HISTORY_PATH],
      used: [],
    });
  });

  test('no reading inside the week gives none', () => {
    const read = findMidWeekReset({
      history: NO_HISTORY,
      samples: samples(sample('2026-11-28T21:00:00.000Z', 90)),
      week: WEEK,
    });
    expect(read).toEqual({
      kind: 'none',
      missing: [HISTORY_PATH],
      used: ['samples.jsonl'],
    });
  });

  test('one source missing while the other reads gives found or none, from the other', () => {
    const found = findMidWeekReset({
      history: history(
        line('2026-12-02T09:55:22.000Z', 100),
        line('2026-12-02T11:07:26.000Z', 1),
      ),
      samples: NO_SAMPLES,
      week: WEEK,
    });
    expect(found).toMatchObject({
      kind: 'found',
      missing: [SAMPLES_PATH],
      used: ['statusline.jsonl'],
    });
    if (found.kind !== 'found') throw new Error('expected found');
    expect(found.reset.before.at).toBe('2026-12-02T09:55:22.000Z');
    const none = findMidWeekReset({
      history: NO_HISTORY,
      samples: samples(sample('2026-12-02T09:57:08.000Z', 30)),
      week: WEEK,
    });
    expect(none).toEqual({
      kind: 'none',
      missing: [HISTORY_PATH],
      used: ['samples.jsonl'],
    });
  });
});
