/**
 * home-base-5igc3.123.1: every branch of `popUpFact` (A2 as the inbox applies
 * it), on invented facts. F1 and F2 of the conductor's review: a registry read
 * whole with no live entry is never asking; only a registry that could not be
 * read falls back to the transcript's open AskUserQuestion.
 */
import type {SessionProcess} from '../src/claude-process';
import type {PopUpFact} from '../src/thread/pop-up';
import type {OpenToolRead} from '../src/thread/transcript-ending';

import {describe, expect, test} from 'bun:test';

import {popUpFact, popUpWords} from '../src/thread/pop-up';

const ASKED_AT = '2026-12-21T18:34:34.000Z';
const WAITING_SINCE_MS = Date.parse('2026-12-21T18:34:35.000Z');

const QUESTIONS = [
  {
    header: 'Lantern',
    multiSelect: false,
    options: ['Brass', 'Paper'],
    question: 'Which lantern should hang over the porch?',
  },
];

const POP_UP: OpenToolRead = {
  kind: 'open',
  tool: {at: ASKED_AT, id: 't1', name: 'AskUserQuestion', questions: QUESTIONS},
};
const BASH: OpenToolRead = {
  kind: 'open',
  tool: {at: ASKED_AT, id: 't2', name: 'Bash', questions: null},
};
const NONE: OpenToolRead = {kind: 'none'};
const UNREAD_TRANSCRIPT: OpenToolRead = {
  kind: 'unknown',
  reason: 'could not read it',
};

function live(
  registryStatus: string | null,
  over: Partial<Extract<SessionProcess, {kind: 'live'}>> = {},
): SessionProcess {
  return {
    kind: 'live',
    pid: 4242,
    procStart: 'Mon Dec 21 17:00:00 2026',
    registryStatus,
    startedAtMs: Date.parse('2026-12-21T17:00:00.000Z'),
    statusUpdatedAtMs: WAITING_SINCE_MS,
    stopped: false,
    waitingFor: registryStatus === 'waiting' ? 'input needed' : null,
    ...over,
  };
}

const NO_ENTRY: SessionProcess = {kind: 'none'};
const UNREADABLE: SessionProcess = {
  kind: 'unknown',
  pid: null,
  reason: 'the process listing failed: ps exited 1',
  registryStatus: null,
  startedAtMs: null,
  statusUpdatedAtMs: null,
};

const ASKING_SINCE_CALL: PopUpFact = {
  ask: {
    questions: QUESTIONS,
    since: ASKED_AT,
    tool: 'AskUserQuestion',
    waitingFor: null,
  },
  kind: 'asking',
};

type Row = [
  name: string,
  process: SessionProcess | null,
  openTool: OpenToolRead | undefined,
  expected: PopUpFact | 'unknown' | null,
];

const ROWS: Row[] = [
  [
    'registry waiting, an open AskUserQuestion: asking since the registry, with the question',
    live('waiting'),
    POP_UP,
    {
      ask: {
        questions: QUESTIONS,
        since: new Date(WAITING_SINCE_MS).toISOString(),
        tool: 'AskUserQuestion',
        waitingFor: 'input needed',
      },
      kind: 'asking',
    },
  ],
  [
    'registry waiting, another tool open (a permission prompt): asking, the tool named, no questions',
    live('waiting'),
    BASH,
    {
      ask: {
        questions: null,
        since: new Date(WAITING_SINCE_MS).toISOString(),
        tool: 'Bash',
        waitingFor: 'input needed',
      },
      kind: 'asking',
    },
  ],
  [
    'registry waiting, nothing open: asking, no tool and no questions',
    live('waiting'),
    NONE,
    {
      ask: {
        questions: null,
        since: new Date(WAITING_SINCE_MS).toISOString(),
        tool: null,
        waitingFor: 'input needed',
      },
      kind: 'asking',
    },
  ],
  [
    'registry busy, an open AskUserQuestion: unknown',
    live('busy'),
    POP_UP,
    'unknown',
  ],
  [
    'registry idle, an open AskUserQuestion: unknown',
    live('idle'),
    POP_UP,
    'unknown',
  ],
  ['registry idle, nothing open: not asking', live('idle'), NONE, null],
  [
    'a live entry with no status, an open AskUserQuestion: asking since the call',
    live(null),
    POP_UP,
    ASKING_SINCE_CALL,
  ],
  [
    'a stopped claude whose registry says waiting: not asking (paused comes first)',
    live('waiting', {stopped: true}),
    POP_UP,
    null,
  ],
  [
    '[NC-U1] a registry read whole with no live entry, an open AskUserQuestion: not asking (its process is gone)',
    NO_ENTRY,
    POP_UP,
    null,
  ],
  [
    'a registry or listing that could not be read, an open AskUserQuestion: asking since the call',
    UNREADABLE,
    POP_UP,
    ASKING_SINCE_CALL,
  ],
  [
    'a registry or listing that could not be read, nothing open: not asking',
    UNREADABLE,
    NONE,
    null,
  ],
  [
    'a registry that could not be read and a transcript that could not be read: not asking',
    UNREADABLE,
    UNREAD_TRANSCRIPT,
    null,
  ],
  [
    'the registry not read (the transcript alone), an open AskUserQuestion: asking since the call',
    null,
    POP_UP,
    ASKING_SINCE_CALL,
  ],
  [
    'the open call not read: not asking unless the registry says waiting',
    UNREADABLE,
    undefined,
    null,
  ],
];

describe('popUpFact (A2 as the inbox applies it), every branch', () => {
  for (const [name, process, openTool, expected] of ROWS) {
    test(name, () => {
      const fact = popUpFact(process, openTool);
      if (expected === 'unknown') {
        expect(fact?.kind).toBe('unknown');
        expect(fact?.kind === 'unknown' ? fact.reason : '').toMatch(
          /registry says .* AskUserQuestion/u,
        );
      } else {
        expect(fact).toEqual(expected);
      }
    });
  }
});

describe('popUpWords', () => {
  const now = new Date('2026-12-21T23:00:00.000Z');
  test('a question: header, question and choices', () => {
    expect(
      popUpWords(
        {
          questions: QUESTIONS,
          since: null,
          tool: 'AskUserQuestion',
          waitingFor: null,
        },
        now,
      ),
    ).toBe(
      'a question in its tab: Lantern: Which lantern should hang over the porch? (Brass / Paper)',
    );
  });
  test('another tool: the tool and what the registry says it waits for', () => {
    expect(
      popUpWords(
        {
          questions: null,
          since: null,
          tool: 'Bash',
          waitingFor: 'input needed',
        },
        now,
      ),
    ).toBe('a prompt in its tab: Bash (input needed)');
  });
});
