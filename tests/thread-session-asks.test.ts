/**
 * Status report v4, dispatch 2 (home-base-vzwbj.4.2): questions for Justin as
 * beads — `thread ask`, the ask grammar and renderer, `thread answers`,
 * `thread answer`, Justin's marks (`note`, `done`, `archive`), and the answers
 * on the prompt-time context line.
 *
 * Like dispatch 1's suite (thread-session-beads.test.ts), everything that
 * touches beads runs the REAL `br` in throwaway workspaces under $TMPDIR, and
 * `needBr()` THROWS when br is missing — no silent pass.
 *
 * NEGATIVE CONTROLS: recorded in home-base-vzwbj.4.2's notes.
 */

import type {AskFields} from '../src/thread/ask-format';
import type {AnswerTerminal} from '../src/thread/session-answer';
import type {Sandbox} from './sandbox';

import {afterEach, describe, expect, spyOn, test} from 'bun:test';
import {mkdirSync, readFileSync, writeFileSync} from 'fs';
import {dirname, join} from 'path';

import {brCreate, brList, brShow, runBr} from '../src/beads/br';
import {PLAIN_STYLE} from '../src/cli-style';
import {markAnswersDelivered, parseInstant} from '../src/thread/answer-store';
import {
  describeAnswersOutcome,
  readAnswers,
  runThreadAnswers,
} from '../src/thread/answers';
import {answersDeliveredPath, messageLogPath} from '../src/thread/archive';
import {describeAskOutcome, fileAsk, validateAsk} from '../src/thread/ask';
import {
  DEFAULT_JUDGED_LABEL,
  DEFAULT_TIMEOUT_HOURS,
  P0_NO_DEFAULT,
  P4_NO_DEFAULT,
  parseAsk,
  parseOptionFlag,
  parseTimeoutFlag,
  readTimeout,
  renderAskDescription,
  RISKY_DEFAULT_LABEL,
  TIMEOUT_LABEL_PREFIX,
  TIMEOUT_MAX_HOURS,
  TIMEOUT_MIN_HOURS,
  timeoutDeadline,
  timeoutLabel,
} from '../src/thread/ask-format';
import {renderAsk, renderAsks} from '../src/thread/ask-render';
import {serializeMessageLine} from '../src/thread/message-log';
import {fileRequest} from '../src/thread/request';
import {answerSessionQuestions} from '../src/thread/session-answer';
import {ensureSessionBead, toLabel} from '../src/thread/session-bead';
import {appendSessionSighting} from '../src/thread/session-index';
import {
  composeSessionContext,
  handedOffNotice,
  handedOffWarning,
  sessionContextLine,
} from '../src/thread/session-line';
import {
  appendNote,
  closeSession,
  describeCloseOutcome,
  noteSession,
  noteStamp,
} from '../src/thread/session-marks';
import {initRepo} from './git-fixtures';
import {needBr} from './pinned-br';
import {createSandbox} from './sandbox';

const SESSION = '5e551011-aaaa-4bbb-8ccc-0123456789ab';

const ON = {enabled: true, sessionBeads: true};

const sandboxes: Sandbox[] = [];
const spies: {mockRestore: () => void}[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  for (const sb of sandboxes.splice(0)) sb.cleanup();
});

/** console.log, captured for one test. */
function captureLog(): string[] {
  const lines: string[] = [];
  const spy = spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    lines.push(args.join(' '));
  });
  spies.push(spy);
  return lines;
}

function beadsRepo(sb: Sandbox, name: string, prefix = 't'): string {
  const root = initRepo(sb, name, {'README.md': `# ${name}\n`});
  const init = runBr(root, ['init', '--prefix', prefix, '-q']);
  if (!init.ok) throw new Error(`br init failed: ${init.reason ?? '?'}`);
  return root;
}

interface World {
  env: Record<string, string | undefined>;
  repo: string;
  sb: Sandbox;
  sessionBead: string;
}

/** A state dir, the knobs, a beads repo, and this session's bead filed in it. */
function world(knobs: Record<string, unknown> = ON): World {
  needBr();
  const sb = createSandbox();
  sandboxes.push(sb);
  const xdg = join(sb.path, 'xdg');
  mkdirSync(join(xdg, 'justin-sdk'), {recursive: true});
  writeFileSync(
    join(xdg, 'justin-sdk', 'config.json'),
    JSON.stringify({componentConfig: {thread: knobs}}),
  );
  const env = {
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CLAUDE_CODE_SESSION_ID: SESSION,
    CMUX_SURFACE_ID: undefined,
    CMUX_WORKSPACE_ID: undefined,
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state'),
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'no-transcripts'),
    XDG_CONFIG_HOME: xdg,
  };
  const repo = beadsRepo(sb, 'asks-repo');
  const filed = ensureSessionBead({
    cwd: repo,
    env,
    firstPrompt: {at: '2026-10-11T09:00:00.000Z', text: 'Build the export'},
    now: new Date('2026-10-11T09:00:01.000Z'),
    sessionId: SESSION,
  });
  if (filed.kind !== 'created') {
    throw new Error(`session bead not filed: ${filed.detail}`);
  }
  return {env, repo, sb, sessionBead: filed.beadId};
}

function show(w: World, id: string) {
  const shown = brShow({cwd: w.repo}, id);
  if (shown.kind !== 'ok') throw new Error(`br show ${id}: ${shown.kind}`);
  return shown.issue;
}

function questions(w: World) {
  const listed = brList({cwd: w.repo}, {all: true, types: ['question']});
  if (listed.kind !== 'ok') throw new Error('br list failed');
  return listed.issues;
}

const VALID = {
  approve: false,
  context: ['The nightly export reads every table.'],
  default: 'I use Postgres.',
  do: false,
  header: 'Export DB',
  options: ['Postgres: already running', 'SQLite: no server'],
  priority: '2',
  question: 'Which database should the export use?',
  recommend: 'a',
};

async function ask(
  w: World,
  overrides: Partial<typeof VALID> & {
    riskyDefault?: boolean;
    timeout?: null | string;
    timeoutRepeated?: boolean;
    to?: string | null;
  } = {},
) {
  return await fileAsk({
    ...VALID,
    cwd: w.repo,
    env: w.env,
    sessionId: null,
    to: null,
    ...overrides,
  });
}

/** A message-log assistant line, as the Stop hook writes it. */
function logYield(w: World, at: string): void {
  const path = messageLogPath(SESSION, w.env);
  mkdirSync(dirname(path), {recursive: true});
  writeFileSync(
    path,
    serializeMessageLine({
      at: '2026-10-11T09:00:00.000Z',
      cwd: w.repo,
      event: 'UserPromptSubmit',
      role: 'user',
      text: 'Build the export',
    }) +
      serializeMessageLine({
        at,
        cwd: w.repo,
        event: 'Stop',
        role: 'assistant',
        text: 'Here is where it stands.',
      }),
  );
}

/** Wait until the wall clock has moved on (br stamps closed_at with real time). */
async function tick(): Promise<void> {
  await Bun.sleep(15);
}

function closeWith(w: World, id: string, reason: string): void {
  const out = runBr(w.repo, ['close', id, `--reason=${reason}`]);
  if (!out.ok) throw new Error(`br close ${id}: ${out.reason ?? '?'}`);
}

// ---------------------------------------------------------------------------

describe('validateAsk: every refusal in the design, one line each', () => {
  const refusals: [string, Partial<typeof VALID>, RegExp][] = [
    ['no priority', {priority: ''}, /--priority is required/],
    ['a priority out of range', {priority: '7'}, /--priority must be 0–4/],
    ['a P0 with a default', {priority: '0'}, /a P0 has no --default/],
    [
      'a P1 without a default',
      {default: '', priority: '1'},
      /a P1 needs --default/,
    ],
    ['a P2 without a default', {default: ''}, /a P2 needs --default/],
    [
      'a P3 without a default',
      {default: '', priority: '3'},
      /a P3 needs --default/,
    ],
    [
      'exactly one option',
      {options: ['Postgres: fine'], recommend: ''},
      /exactly one --option/,
    ],
    [
      '--recommend naming a missing option',
      {recommend: 'c'},
      /--recommend c names an option that does not exist/,
    ],
    [
      '--recommend with no options',
      {options: [], recommend: 'a'},
      /there are no --option values/,
    ],
    [
      'a question over 200 characters',
      {question: 'x'.repeat(201)},
      /the question is 201 characters; the limit is 200/,
    ],
    [
      'a header over 12 characters',
      {header: 'Export database'},
      /--header is 15 characters/,
    ],
    ['no question', {question: '   '}, /give the question/],
  ];
  for (const [name, overrides, reason] of refusals) {
    test(`refuses ${name}`, () => {
      const result = validateAsk({...VALID, ...overrides});
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.reason).toMatch(reason);
      expect(result.reason).not.toContain('\n');
    });
  }

  test('accepts a P4 with no default (FYI), and a P0 records "the session stops here"', () => {
    const p4 = validateAsk({...VALID, default: '', priority: '4'});
    expect(p4.ok).toBe(true);
    if (p4.ok)
      expect(p4.fields.default).toEqual({kind: 'none', why: P4_NO_DEFAULT});
    const p0 = validateAsk({
      ...VALID,
      default: null as unknown as string,
      priority: 'P0',
    });
    expect(p0.ok).toBe(true);
    if (p0.ok) {
      expect(p0.priority).toBe(0);
      expect(p0.fields.default).toEqual({kind: 'none', why: P0_NO_DEFAULT});
    }
  });

  test('--risky-default (home-base-nt6em.5.1 D4): refused on a P0 and on a P4 with no default, kept on a question with one', () => {
    const p0 = validateAsk({
      ...VALID,
      default: '',
      priority: '0',
      riskyDefault: true,
    });
    expect(p0.ok).toBe(false);
    if (!p0.ok) {
      expect(p0.reason).toMatch(/a P0 has no default/);
      expect(p0.reason).not.toContain('\n');
    }
    const p4 = validateAsk({
      ...VALID,
      default: '',
      priority: '4',
      riskyDefault: true,
    });
    expect(p4.ok).toBe(false);
    if (!p4.ok) expect(p4.reason).toMatch(/this P4 has no --default/);
    const p2 = validateAsk({...VALID, riskyDefault: true});
    expect(p2.ok && p2.riskyDefault).toBe(true);
    const plain = validateAsk(VALID);
    expect(plain.ok && plain.riskyDefault).toBe(false);
  });

  test('infers the form: options → pick, none → answer, --do → do, --approve → approve', () => {
    const form = (overrides: Partial<typeof VALID>) => {
      const result = validateAsk({...VALID, ...overrides});
      return result.ok ? result.fields.form : result.reason;
    };
    expect(form({})).toBe('pick');
    expect(form({options: [], recommend: ''})).toBe('answer');
    expect(form({do: true, options: [], recommend: ''})).toBe('do');
    expect(form({approve: true, options: [], recommend: ''})).toBe('approve');
    expect(form({approve: true, do: true})).toMatch(/--do and --approve/);
  });
});

// ---------------------------------------------------------------------------
// home-base-nt6em.5.3.1: the timer on an optional question (T1, T2, T3),
// with Justin's change of 2026-11-28: one 24-hour default, P2 and P3 only.
// Negative controls: recorded in home-base-nt6em.5.3.1's notes.

describe('the timer label (home-base-nt6em.5.3 T1, T3)', () => {
  test('the constants: timeout:, 1 to 2160 hours, one 24-hour default', () => {
    expect(TIMEOUT_LABEL_PREFIX).toBe('timeout:');
    expect(TIMEOUT_MIN_HOURS).toBe(1);
    expect(TIMEOUT_MAX_HOURS).toBe(2160);
    expect(DEFAULT_TIMEOUT_HOURS).toBe(24);
    expect(timeoutLabel(72)).toBe('timeout:72h');
    expect(() => timeoutLabel(0)).toThrow();
    expect(() => timeoutLabel(1.5)).toThrow();
    expect(() => timeoutLabel(2161)).toThrow();
  });

  test('parseTimeoutFlag accepts <N>h and <N>d from 1 hour to 90 days', () => {
    const accepted: [string, number][] = [
      ['1h', 1],
      ['48h', 48],
      ['3d', 72],
      ['90d', 2160],
      ['2160h', 2160],
    ];
    for (const [raw, hours] of accepted) {
      expect([raw, parseTimeoutFlag(raw)]).toEqual([raw, {hours, ok: true}]);
    }
  });

  test('parseTimeoutFlag refuses everything else, each with a one-line reason', () => {
    const refused: [string, RegExp][] = [
      ['48', /is not <N>h or <N>d/],
      ['1.5d', /is not <N>h or <N>d/],
      ['2w', /is not <N>h or <N>d/],
      ['0h', /is 0 hours, and a timer is 1 to 2160 hours/],
      ['0d', /is 0 hours, and a timer is 1 to 2160 hours/],
      ['91d', /is 2184 hours, and a timer is 1 to 2160 hours/],
      ['2161h', /is 2161 hours, and a timer is 1 to 2160 hours/],
      ['48 h', /is not <N>h or <N>d/],
      ['-1h', /is not <N>h or <N>d/],
      ['', /the value is empty/],
      ['h', /is not <N>h or <N>d/],
    ];
    for (const [raw, reason] of refused) {
      const parsed = parseTimeoutFlag(raw);
      expect([raw, parsed.ok]).toEqual([raw, false]);
      if (parsed.ok) continue;
      expect(parsed.reason).toMatch(reason);
      expect(parsed.reason).not.toContain('\n');
    }
  });

  test('readTimeout: a valid label at any priority; with no label, 24 hours for P2 and P3 and none for P0, P1, P4 and an unknown priority', () => {
    expect(readTimeout(['ask', 'timeout:48h'], 2)).toEqual({
      hours: 48,
      kind: 'label',
    });
    // A label is read at any priority: what it means on a P1 is the reader's.
    expect(readTimeout(['timeout:5h'], 1)).toEqual({hours: 5, kind: 'label'});
    expect(readTimeout(['timeout:2160h'], null)).toEqual({
      hours: 2160,
      kind: 'label',
    });
    expect(readTimeout(['ask'], 2)).toEqual({
      hours: 24,
      kind: 'priorityDefault',
    });
    expect(readTimeout([], 3)).toEqual({hours: 24, kind: 'priorityDefault'});
    for (const priority of [0, 1, 4, null]) {
      expect([priority, readTimeout(['ask'], priority)]).toEqual([
        priority,
        {kind: 'none'},
      ]);
    }
  });

  test('readTimeout: a doubled or malformed label is invalid with a reason, never the default', () => {
    const invalid: [string[], RegExp][] = [
      [['timeout:48h', 'timeout:24h'], /carries 2 timeout labels/],
      [['timeout:0h'], /the label timeout:0h is not timeout:<N>h/],
      [['timeout:48'], /the label timeout:48 is not timeout:<N>h/],
      [['timeout:2d'], /the label timeout:2d is not timeout:<N>h/],
      [['timeout:h'], /the label timeout:h is not timeout:<N>h/],
      [['timeout:1.5h'], /the label timeout:1.5h is not timeout:<N>h/],
      [['timeout:2161h'], /the label timeout:2161h is not timeout:<N>h/],
      [['timeout:048h'], /the label timeout:048h is not timeout:<N>h/],
    ];
    for (const [labels, reason] of invalid) {
      // P2 and P3 have a default, so a fallback would show here.
      for (const priority of [2, 3]) {
        const read = readTimeout(['ask', ...labels], priority);
        expect([labels, priority, read.kind]).toEqual([
          labels,
          priority,
          'invalid',
        ]);
        if (read.kind !== 'invalid') continue;
        expect(read.reason).toMatch(reason);
        expect(read.reason).not.toContain('\n');
      }
    }
  });

  test('timeoutDeadline: the created time plus the hours; null for a null or unparseable created time', () => {
    expect(
      timeoutDeadline('2026-11-28T13:24:43.293939Z', 24)?.toISOString(),
    ).toBe('2026-11-29T13:24:43.293Z');
    expect(
      timeoutDeadline('2026-11-28T05:00:00-08:00', 72)?.toISOString(),
    ).toBe('2026-12-01T13:00:00.000Z');
    expect(timeoutDeadline('2026-11-28T13:24:43Z', 1)?.toISOString()).toBe(
      '2026-11-28T14:24:43.000Z',
    );
    for (const created of [
      null,
      '',
      'not a time',
      '2026-11-28',
      '11/28/2026 13:00',
      '2026-11-28T13:24:43',
      '2026-13-45T99:99:99Z',
    ]) {
      expect([created, timeoutDeadline(created, 24)]).toEqual([created, null]);
    }
  });
});

describe('validateAsk: who gets a timer, and what --timeout refuses (home-base-nt6em.5.3 T2)', () => {
  const timerOf = (overrides: Parameters<typeof validateAsk>[0]) => {
    const result = validateAsk(overrides);
    return result.ok
      ? {fromFlag: result.timeoutFromFlag, hours: result.timeoutHours}
      : result.reason;
  };

  test('a P2 or P3 with a text default gets 24 hours, or the --timeout hours', () => {
    expect(timerOf({...VALID, priority: '2'})).toEqual({
      fromFlag: false,
      hours: 24,
    });
    expect(timerOf({...VALID, priority: '3'})).toEqual({
      fromFlag: false,
      hours: 24,
    });
    expect(timerOf({...VALID, timeout: '3d'})).toEqual({
      fromFlag: true,
      hours: 72,
    });
    expect(timerOf({...VALID, priority: '3', timeout: '5h'})).toEqual({
      fromFlag: true,
      hours: 5,
    });
  });

  test('a P0, a P1, a P4, a --do and a --risky-default question get no timer', () => {
    const none = {fromFlag: false, hours: null};
    expect(timerOf({...VALID, default: '', priority: '0'})).toEqual(none);
    expect(timerOf({...VALID, priority: '1'})).toEqual(none);
    expect(timerOf({...VALID, priority: '4'})).toEqual(none);
    expect(timerOf({...VALID, default: '', priority: '4'})).toEqual(none);
    expect(timerOf({...VALID, do: true, options: [], recommend: ''})).toEqual(
      none,
    );
    expect(timerOf({...VALID, riskyDefault: true})).toEqual(none);
  });

  const refusals: [string, Parameters<typeof validateAsk>[0], RegExp][] = [
    [
      'a P0',
      {...VALID, default: '', priority: '0', timeout: '48h'},
      /--timeout is refused on a P0/,
    ],
    [
      'a P1',
      {...VALID, priority: '1', timeout: '48h'},
      /--timeout is refused on a P1: a P1 waits for Justin to answer.*use P2 or P3/,
    ],
    [
      'a P4 with a default',
      {...VALID, priority: '4', timeout: '48h'},
      /--timeout is refused on a P4/,
    ],
    [
      'a P4 without a default',
      {...VALID, default: '', priority: '4', timeout: '48h'},
      /--timeout is refused on a P4/,
    ],
    [
      '--do',
      {...VALID, do: true, options: [], recommend: '', timeout: '48h'},
      /--timeout is refused with --do/,
    ],
    [
      '--risky-default',
      {...VALID, riskyDefault: true, timeout: '48h'},
      /--timeout is refused with --risky-default/,
    ],
    [
      'a malformed value',
      {...VALID, timeout: '1.5d'},
      /--timeout is refused: "1\.5d" is not <N>h or <N>d.*such as 48h or 3d/,
    ],
    [
      'the flag given twice',
      {...VALID, timeout: null, timeoutRepeated: true},
      /--timeout was given more than once/,
    ],
  ];
  for (const [name, input, reason] of refusals) {
    test(`refuses --timeout on ${name}, in one line`, () => {
      const result = validateAsk(input);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.reason).toMatch(reason);
      expect(result.reason).not.toContain('\n');
    });
  }
});

describe('the ask grammar', () => {
  const FIXTURES: AskFields[] = [
    {
      context: [
        'The nightly export reads every table.',
        'Postgres is up: port 5432.',
      ],
      default: {kind: 'text', text: 'I use Postgres: the safe choice.'},
      form: 'pick',
      header: 'Export DB',
      options: [
        {label: 'Postgres', why: 'already running: one less service: really'},
        {label: 'SQLite at 12:30', why: null},
        {label: 'Both', why: 'two copies'},
      ],
      recommended: 0,
    },
    {
      context: [],
      default: {kind: 'none', why: P0_NO_DEFAULT},
      form: 'answer',
      header: null,
      options: [],
      recommended: null,
    },
    {
      context: ['- a context line that starts with a dash'],
      default: {kind: 'none', why: P4_NO_DEFAULT},
      form: 'do',
      header: 'Device',
      options: [],
      recommended: null,
    },
    {
      context: [],
      default: {kind: 'text', text: 'none: I keep going'},
      form: 'approve',
      header: null,
      options: [
        {label: 'Yes', why: null},
        {label: 'No', why: 'then I stop: and say so'},
      ],
      recommended: 1,
    },
  ];

  FIXTURES.forEach((fixture, index) => {
    test(`round-trips fixture ${index + 1}: parseAsk(render(ask)) equals ask`, () => {
      const parsed = parseAsk(renderAskDescription(fixture));
      expect(parsed).toEqual({ask: fixture, ok: true});
    });
  });

  test('--option splits on the FIRST ": ", so a why with colons survives', () => {
    expect(parseOptionFlag('Postgres: fast: and: here')).toEqual({
      label: 'Postgres',
      why: 'fast: and: here',
    });
    expect(parseOptionFlag('Run at 12:30')).toEqual({
      label: 'Run at 12:30',
      why: null,
    });
    expect(parseOptionFlag('  Spaced    out  ')).toEqual({
      label: 'Spaced out',
      why: null,
    });
    // A colon with no space after it is part of the label; " : " splits.
    expect(parseOptionFlag('Ratio 16:9 : wide')).toEqual({
      label: 'Ratio 16:9',
      why: 'wide',
    });
  });

  test('the written description is what the design shows', () => {
    const [first] = FIXTURES;
    if (first == null) throw new Error('no fixture');
    expect(renderAskDescription(first)).toBe(
      [
        'Form: pick',
        'Header: Export DB',
        '',
        'Context:',
        '- The nightly export reads every table.',
        '- Postgres is up: port 5432.',
        '',
        'Options:',
        'a. (Recommended) Postgres: already running: one less service: really',
        'b. SQLite at 12:30',
        'c. Both: two copies',
        '',
        'Default: I use Postgres: the safe choice.',
      ].join('\n'),
    );
  });

  const MALFORMED: [string, string][] = [
    ['free text', 'Please pick a database.'],
    ['an empty description', ''],
    ['an unknown form', 'Form: choose\n\nDefault: x'],
    ['one option', 'Form: pick\n\nOptions:\na. Only\n\nDefault: x'],
    [
      'two recommendations',
      'Form: pick\n\nOptions:\na. (Recommended) A\nb. (Recommended) B\n\nDefault: x',
    ],
    [
      'letters out of order',
      'Form: pick\n\nOptions:\na. A\nc. C\n\nDefault: x',
    ],
    ['no default line', 'Form: answer\nHeader: Hi'],
    ['text after the default', 'Form: answer\n\nDefault: x\nmore'],
  ];
  for (const [name, text] of MALFORMED) {
    test(`refuses ${name}, keeping the raw text`, () => {
      const parsed = parseAsk(text);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) expect(parsed.raw).toBe(text);
    });
  }
});

describe('the ask renderer', () => {
  const question = (
    overrides: Partial<{
      description: string | null;
      id: string;
      priority: number | null;
      title: string;
    }>,
  ) => ({
    description: renderAskDescription({
      context: [
        'The nightly export reads every table.',
        'Postgres is already running.',
      ],
      default: {kind: 'text', text: 'I use Postgres.'},
      form: 'pick',
      header: null,
      options: [
        {label: 'Postgres', why: 'already running'},
        {label: 'SQLite', why: 'no server'},
      ],
      recommended: 0,
    }),
    id: 't-abc.2',
    priority: 2,
    title: 'Which database should the export use?',
    ...overrides,
  });

  test('markdown: a context line starting with a list marker stays one plain bullet (pp1vx.14.1)', () => {
    const steps = question({
      description: renderAskDescription({
        context: [
          '1. Run `cd ~/Dev/x`.',
          '2) then this',
          '- a dash line',
          '* a star line',
          '1.5 GB is not a marker',
          'Step 1: already safe',
        ],
        default: {kind: 'text', text: 'I wait.'},
        form: 'answer',
        header: null,
        options: [],
        recommended: null,
      }),
    });
    const text = renderAsks([steps], {style: PLAIN_STYLE});
    expect(text).toContain('- 1\\. Run `cd ~/Dev/x`.');
    expect(text).toContain('- 2\\) then this');
    expect(text).toContain('- \\- a dash line');
    expect(text).toContain('- \\* a star line');
    expect(text).toContain('- 1.5 GB is not a marker');
    expect(text).toContain('- Step 1: already safe');
    // The terminal (ANSI) rendering has no markdown to misread: unchanged.
    const ansi = renderAsk(steps, 1, {color: true, width: null});
    expect(ansi).toContain('1. Run `cd ~/Dev/x`.');
    expect(ansi).not.toContain('1\\.');
  });

  test('markdown: numbered, badge, bold question, context, options, italic default, a blank line after every item and between options', () => {
    const p0 = question({
      description: renderAskDescription({
        context: [],
        default: {kind: 'none', why: P0_NO_DEFAULT},
        form: 'answer',
        header: 'Deploy',
        options: [],
        recommended: null,
      }),
      id: 't-abc.3',
      priority: 0,
      title: 'May I deploy to production?',
    });
    const p4 = question({
      description: renderAskDescription({
        context: [],
        default: {kind: 'none', why: P4_NO_DEFAULT},
        form: 'answer',
        header: null,
        options: [],
        recommended: null,
      }),
      id: 't-abc.4',
      priority: 4,
      title: 'The old cache folder is gone.',
    });
    expect(renderAsks([p4, question({}), p0], {style: PLAIN_STYLE})).toBe(
      [
        '1. 🛑 P0 · [Answer] Deploy · **May I deploy to production?** (t-abc.3)',
        '',
        "   *If you don't answer: I stop here; this one is yours.*",
        '',
        '2. 🟡 P2 · [Pick a/b] **Which database should the export use?** (t-abc.2)',
        '',
        '   - The nightly export reads every table.',
        '   - Postgres is already running.',
        '',
        '   - a. (Recommended) Postgres — already running',
        '',
        '   - b. SQLite — no server',
        '',
        "   *If you don't answer: I use Postgres.*",
        '',
        '3. ⚪ P4 · [Answer] **The old cache folder is gone.** (t-abc.4)',
        '',
        "   *If you don't answer: nothing changes — FYI, no reply expected.*",
      ].join('\n'),
    );
  });

  test('an unparseable description renders as written under a ⚠️ line, never nothing', () => {
    const text = renderAsk(
      question({description: 'Pick one:\nPostgres or SQLite?', priority: 3}),
      1,
      PLAIN_STYLE,
    );
    expect(text).toBe(
      [
        '1. ⚪ P3 · **Which database should the export use?** (t-abc.2)',
        '',
        '   ⚠️ Not in the ask format (the first line is not "Form: …"); shown as written:',
        '',
        '   Pick one:',
        '   Postgres or SQLite?',
      ].join('\n'),
    );
    expect(renderAsk(question({description: null}), 1, PLAIN_STYLE)).toContain(
      '⚠️ This question has no description',
    );
  });

  test('ANSI: bold question, red P0 badge, green recommendation, italic default, the same blank lines', () => {
    const style = {color: true, width: null};
    const text = renderAsk(question({}), 1, style);
    expect(text).toMatchSnapshot();
    expect(text).toContain(
      '\u001b[1mWhich database should the export use?\u001b[0m',
    );
    expect(text).toContain(
      "\u001b[3mIf you don't answer: I use Postgres.\u001b[0m",
    );
    expect(text).toContain('\u001b[1;32m(Recommended)\u001b[0m');
    // A blank line between every block: badge line, context, a, b, default.
    expect(text.split('\n\n')).toHaveLength(5);
    expect(renderAsk(question({priority: 0}), 1, style)).toContain(
      '\u001b[1;31m🛑 P0\u001b[0m',
    );
  });
});

describe('thread ask (real br)', () => {
  test('files ONE question bead under the session bead when no request is in progress, with priority, labels and a parseable description', async () => {
    const w = world();
    const outcome = await ask(w);
    expect(outcome.kind).toBe('filed');
    if (outcome.kind !== 'filed') return;
    expect(outcome.parent).toBe(w.sessionBead);
    expect(outcome.request).toBeNull();
    expect(outcome.unlinkedWhy).toContain('no request is in progress');
    const issue = show(w, outcome.id);
    expect(issue.issueType).toBe('question');
    expect(issue.priority).toBe(2);
    // home-base-4wfoz D2: its id, the first the machine-wide counter hands
    // out (this test's state dir starts empty).
    // home-base-nt6em.5.1 F2: a question with a text default says it was
    // filed where a default could be marked risky. home-base-nt6em.5.3 T1:
    // a P2 with a default gets the 24-hour timer.
    expect(issue.labels.sort()).toEqual([
      'ask',
      DEFAULT_JUDGED_LABEL,
      'qid:100',
      `sid:${SESSION}`,
      'timeout:24h',
    ]);
    expect(outcome.shortId).toBe('Q100');
    expect(issue.title).toBe(VALID.question);
    expect(issue.id.startsWith(`${w.sessionBead}.`)).toBe(true);
    const parsed = parseAsk(issue.description);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.ask).toEqual(outcome.fields);
    expect(questions(w)).toHaveLength(1);
    const printed = describeAskOutcome(outcome, PLAIN_STYLE);
    expect(printed.exitCode).toBe(0);
    expect(printed.lines[0]).toMatch(
      new RegExp(
        `^ask ${outcome.id} · Q100 · 🟡 P2 · filed under ${w.sessionBead}`,
      ),
    );
    expect(printed.lines.join('\n')).toContain(
      `1. [Q100] 🟡 P2 · [Pick a/b] Export DB · **${VALID.question}** (${outcome.id})`,
    );
  });

  test('--risky-default adds the risky-default label and nothing else (home-base-nt6em.5.1 D4)', async () => {
    const w = world();
    const outcome = await ask(w, {riskyDefault: true});
    expect(outcome.kind).toBe('filed');
    if (outcome.kind !== 'filed') return;
    expect(show(w, outcome.id).labels.sort()).toEqual([
      'ask',
      DEFAULT_JUDGED_LABEL,
      'qid:100',
      RISKY_DEFAULT_LABEL,
      `sid:${SESSION}`,
    ]);
    // The grammar is unchanged: the description still parses.
    expect(parseAsk(show(w, outcome.id).description).ok).toBe(true);
  });

  test('[F2] default-judged goes on every question with a default, and on none without one (home-base-nt6em.5.1)', async () => {
    const w = world();
    const p3 = await ask(w, {priority: '3'});
    const p4 = await ask(w, {
      default: '',
      options: [],
      priority: '4',
      recommend: '',
    });
    const p0 = await ask(w, {
      default: '',
      options: [],
      priority: '0',
      recommend: '',
    });
    expect([p3.kind, p4.kind, p0.kind]).toEqual(['filed', 'filed', 'filed']);
    if (p3.kind !== 'filed' || p4.kind !== 'filed' || p0.kind !== 'filed') {
      return;
    }
    expect(show(w, p3.id).labels).toContain(DEFAULT_JUDGED_LABEL);
    expect(show(w, p4.id).labels).not.toContain(DEFAULT_JUDGED_LABEL);
    expect(show(w, p0.id).labels).not.toContain(DEFAULT_JUDGED_LABEL);
  });

  /** The `timeout:` labels br holds for a filed question. */
  function timerLabels(w: World, id: string): string[] {
    return show(w, id).labels.filter((label) =>
      label.startsWith(TIMEOUT_LABEL_PREFIX),
    );
  }

  test('[timer] a P2 and a P3 with a default carry timeout:24h, and --timeout writes its hours (3d as timeout:72h) (home-base-nt6em.5.3 T1)', async () => {
    const w = world();
    const p2 = await ask(w);
    const p3 = await ask(w, {priority: '3'});
    const days = await ask(w, {timeout: '3d'});
    const hours = await ask(w, {priority: '3', timeout: '5h'});
    const filed = [p2, p3, days, hours];
    expect(filed.map((outcome) => outcome.kind)).toEqual([
      'filed',
      'filed',
      'filed',
      'filed',
    ]);
    const ids = filed.map((outcome) =>
      outcome.kind === 'filed' ? outcome.id : '',
    );
    expect(ids.map((id) => timerLabels(w, id))).toEqual([
      ['timeout:24h'],
      ['timeout:24h'],
      ['timeout:72h'],
      ['timeout:5h'],
    ]);
    // br stored what readTimeout reads back.
    expect(readTimeout(show(w, ids[2] ?? '').labels, 2)).toEqual({
      hours: 72,
      kind: 'label',
    });
  });

  test('[timer] a P0, a P1, a P4 with and without a default, a --do and a --risky-default question carry no timeout: label (home-base-nt6em.5.3 T2)', async () => {
    const w = world();
    const bare = {options: [], recommend: ''};
    const filed = [
      await ask(w, {...bare, default: '', priority: '0'}),
      await ask(w, {priority: '1'}),
      await ask(w, {priority: '4'}),
      await ask(w, {...bare, default: '', priority: '4'}),
      await ask(w, {...bare, do: true}),
      await ask(w, {riskyDefault: true}),
    ];
    expect(filed.every((outcome) => outcome.kind === 'filed')).toBe(true);
    for (const outcome of filed) {
      if (outcome.kind !== 'filed') continue;
      expect([outcome.priority, timerLabels(w, outcome.id)]).toEqual([
        outcome.priority,
        [],
      ]);
      expect(outcome.timer).toBeNull();
    }
  });

  test('[timer] every --timeout refusal exits 2 and files nothing', async () => {
    const w = world();
    const refused = [
      await ask(w, {default: '', priority: '0', timeout: '48h'}),
      await ask(w, {priority: '1', timeout: '48h'}),
      await ask(w, {priority: '4', timeout: '48h'}),
      await ask(w, {default: '', priority: '4', timeout: '48h'}),
      await ask(w, {do: true, timeout: '48h'}),
      await ask(w, {riskyDefault: true, timeout: '48h'}),
      await ask(w, {timeout: '48'}),
      await ask(w, {timeoutRepeated: true}),
    ];
    for (const outcome of refused) {
      expect(outcome.kind).toBe('invalid');
      expect(describeAskOutcome(outcome, PLAIN_STYLE).exitCode).toBe(2);
    }
    expect(questions(w)).toHaveLength(0);
  });

  test('[timer] thread ask prints the timer line for a question with one, the no-timer line for a P1, and neither for a P0, a P4, a --do or a --risky-default question; the first line keeps its shape', async () => {
    const w = world();
    const byDefault = await ask(w);
    const byFlag = await ask(w, {priority: '3', timeout: '3d'});
    const none = await ask(w, {priority: '1'});
    if (
      byDefault.kind !== 'filed' ||
      byFlag.kind !== 'filed' ||
      none.kind !== 'filed'
    ) {
      throw new Error('not filed');
    }
    const printed = (outcome: typeof byDefault) =>
      describeAskOutcome(outcome, PLAIN_STYLE).lines;

    const first = printed(byDefault);
    expect(first[0]).toMatch(
      new RegExp(
        `^ask ${byDefault.id} · Q100 · 🟡 P2 · filed under ${w.sessionBead} \\(`,
      ),
    );
    expect(first.slice(1, 5)).toEqual([
      '',
      '⏱️ Timer: 24 hours, the default for a P2. If it runs out with no answer, a restart of this session may act on the default.',
      '',
      'Justin will see:',
    ]);

    const second = printed(byFlag);
    expect(second[0]).toMatch(
      new RegExp(`^ask ${byFlag.id} · Q101 · ⚪ P3 · `),
    );
    expect(second[2]).toBe(
      '⏱️ Timer: 72 hours, set with --timeout. If it runs out with no answer, a restart of this session may act on the default.',
    );

    // A P1 says it has no timer, in the same place.
    const third = printed(none);
    expect(third[0]).toMatch(new RegExp(`^ask ${none.id} · Q102 · 🟡 P1 · `));
    expect(third.slice(1, 5)).toEqual([
      '',
      '⏱️ No timer: this is a P1, so its session is not restarted until Justin answers.',
      '',
      'Justin will see:',
    ]);
    expect(third.join('\n')).not.toContain('Timer:');

    // A P0, a P4, a --do and a --risky-default question print neither line.
    const bare = {options: [], recommend: ''};
    for (const overrides of [
      {...bare, default: '', priority: '0'},
      {priority: '4'},
      {...bare, do: true},
      {riskyDefault: true},
    ]) {
      const outcome = await ask(w, overrides);
      if (outcome.kind !== 'filed') throw new Error('not filed');
      const lines = printed(outcome);
      expect(lines[0]).toMatch(new RegExp(`^ask ${outcome.id} · Q[0-9]+ · `));
      expect([overrides, lines.slice(1, 3)]).toEqual([
        overrides,
        ['', 'Justin will see:'],
      ]);
      expect(lines.join('\n')).not.toContain('⏱️');
    }
  });

  test("links the session's ONLY in-progress request by label (the parent stays the session bead); with two, links none and says why", async () => {
    const w = world();
    const first = await fileRequest({
      bead: null,
      cwd: w.repo,
      doneWhen: null,
      env: w.env,
      here: false,
      sessionId: null,
      title: 'Build the export',
    });
    expect(first.kind).toBe('filed');
    if (first.kind !== 'filed') return;
    const linked = await ask(w);
    expect(linked.kind).toBe('filed');
    if (linked.kind !== 'filed') return;
    expect(linked.parent).toBe(w.sessionBead);
    expect(linked.request?.id).toBe(first.id);
    expect(show(w, linked.id).labels).toContain(toLabel(first.id));

    const second = await fileRequest({
      bead: null,
      cwd: w.repo,
      doneWhen: null,
      env: w.env,
      here: false,
      sessionId: null,
      title: 'Fix the import',
    });
    expect(second.kind).toBe('filed');
    const unlinked = await ask(w, {question: 'And the import?'});
    expect(unlinked.kind).toBe('filed');
    if (unlinked.kind !== 'filed') return;
    expect(unlinked.parent).toBe(w.sessionBead);
    expect(unlinked.request).toBeNull();
    expect(unlinked.unlinkedWhy).toContain('2 requests are in progress');
    expect(
      show(w, unlinked.id).labels.filter((label) => label.startsWith('to:')),
    ).toEqual([]);
  });

  test('--to links the named bead (session DB, then the current directory’s); a --to in neither is refused', async () => {
    const w = world();
    const other = brCreate({cwd: w.repo}, {title: 'Some task', type: 'task'});
    expect(other.kind).toBe('ok');
    if (other.kind !== 'ok') return;
    const filed = await ask(w, {to: other.id});
    expect(filed.kind === 'filed' && filed.parent).toBe(w.sessionBead);
    expect(filed.kind === 'filed' && filed.request?.id).toBe(other.id);
    // A bead only the CURRENT DIRECTORY's DB holds (the conductor in main
    // filing for a request in its worktree's DB) is linked too.
    const elsewhere = beadsRepo(w.sb, 'elsewhere-repo', 'e');
    const there = brCreate(
      {cwd: elsewhere},
      {title: 'Elsewhere task', type: 'task'},
    );
    if (there.kind !== 'ok') throw new Error('elsewhere bead not filed');
    const cross = await fileAsk({
      ...VALID,
      cwd: elsewhere,
      env: w.env,
      sessionId: null,
      to: there.id,
    });
    expect(cross.kind).toBe('filed');
    if (cross.kind !== 'filed') return;
    expect(cross.parent).toBe(w.sessionBead);
    expect(cross.request?.id).toBe(there.id);
    expect(show(w, cross.id).labels).toContain(toLabel(there.id));
    const missing = await ask(w, {to: 't-nope'});
    expect(missing.kind).toBe('failed');
    if (missing.kind === 'failed')
      expect(missing.reason).toContain(
        "is in neither this session's beads DB nor the current directory's",
      );
  });

  test('an invalid ask exits 2 and files NOTHING', async () => {
    const w = world();
    const outcome = await ask(w, {default: 'x', priority: '0'});
    expect(outcome.kind).toBe('invalid');
    expect(describeAskOutcome(outcome, PLAIN_STYLE).exitCode).toBe(2);
    expect(questions(w)).toHaveLength(0);
  });

  test('knob off: refused, nothing filed', async () => {
    const w = world();
    const off = {...w.env, XDG_CONFIG_HOME: join(w.sb.path, 'off-xdg')};
    const outcome = await fileAsk({
      ...VALID,
      cwd: w.repo,
      env: off,
      sessionId: null,
      to: null,
    });
    expect(outcome.kind).toBe('disabled');
    expect(questions(w)).toHaveLength(0);
  });
});

describe('thread answers: only what Claude has not been shown yet (R1: delivery, not yield time)', () => {
  test('lists every answer not yet delivered — one closed BEFORE the last assistant line included — then marks them, so the next run says "No new answers."', async () => {
    const w = world();
    const ids: string[] = [];
    for (const question of [
      'Mid-turn one?',
      'New one?',
      'Withdrawn?',
      'Still open?',
    ]) {
      const filed = await ask(w, {question});
      if (filed.kind !== 'filed') throw new Error(filed.kind);
      ids.push(filed.id);
    }
    const [midId, newId, withdrawnId] = ids as [string, string, string, string];
    // Answered while Claude was mid-turn: the close time PRECEDES the yield.
    closeWith(w, midId, 'answer: b, before the yield');
    await tick();
    logYield(w, new Date().toISOString());
    await tick();
    closeWith(w, newId, 'answer: use SQLite: it is fine');
    closeWith(w, withdrawnId, 'no longer needed');

    const outcome = await readAnswers({
      all: false,
      cwd: w.repo,
      env: w.env,
      sessionId: null,
    });
    expect(outcome.kind).toBe('read');
    if (outcome.kind !== 'read') return;
    expect(outcome.answered.map((entry) => entry.issue.id).sort()).toEqual(
      [midId, newId].sort(),
    );
    const printed = describeAnswersOutcome(outcome, PLAIN_STYLE);
    expect(printed.exitCode).toBe(0);
    const text = printed.lines.join('\n');
    expect(text).toContain('New answers (not shown to you before): 2');
    expect(text).toContain(`**New one?** (${newId})`);
    expect(text).toContain(`**Mid-turn one?** (${midId})`);
    expect(text).toContain("Justin's answer: use SQLite: it is fine");

    // runThreadAnswers prints them and records them as delivered.
    const out = captureLog();
    expect(
      await runThreadAnswers({
        all: false,
        cwd: w.repo,
        env: w.env,
        sessionId: null,
        style: PLAIN_STYLE,
      }),
    ).toBe(0);
    expect(out.join('\n')).toContain('Mid-turn one?');
    const again = await readAnswers({
      all: false,
      cwd: w.repo,
      env: w.env,
      sessionId: null,
    });
    expect(describeAnswersOutcome(again, PLAIN_STYLE)).toEqual({
      exitCode: 0,
      lines: ['No new answers.'],
    });

    // --all ignores the marker.
    const all = await readAnswers({
      all: true,
      cwd: w.repo,
      env: w.env,
      sessionId: null,
    });
    expect(
      all.kind === 'read' && all.answered.map((entry) => entry.issue.id).sort(),
    ).toEqual([newId, midId].sort());
  });

  test('"No new answers." when every answer was already delivered', async () => {
    const w = world();
    const filed = await ask(w);
    if (filed.kind !== 'filed') throw new Error(filed.kind);
    closeWith(w, filed.id, 'answer: a');
    expect(markAnswersDelivered(SESSION, [filed.id], w.env).kind).toBe(
      'written',
    );
    const outcome = await readAnswers({
      all: false,
      cwd: w.repo,
      env: w.env,
      sessionId: null,
    });
    const printed = describeAnswersOutcome(outcome, PLAIN_STYLE);
    expect(printed).toEqual({exitCode: 0, lines: ['No new answers.']});
  });

  test('a beads DB that cannot be read is a FAILURE (exit 1, named), never "No new answers."', async () => {
    const w = world();
    // A beads.db that br cannot open: br exits 2 with DATABASE_ERROR "Is a
    // directory" (measured 2026-10-11, br 0.1.37). A garbage FILE would not do:
    // br 0.1.37 moves a corrupt database to .br_recovery, rebuilds it from the
    // JSONL and answers "no issues" with exit 0.
    const broken = join(w.sb.path, 'broken-repo');
    mkdirSync(join(broken, '.beads', 'beads.db'), {recursive: true});
    appendSessionSighting(
      {
        at: '2026-10-11T10:00:00.000Z',
        beadId: 'b-1',
        beadsDir: join(broken, '.beads'),
        branch: 'main',
        checkoutPath: broken,
        event: 'adopted-in',
        repo: 'broken-repo',
        sessionId: SESSION,
      },
      w.env,
    );
    const outcome = await readAnswers({
      all: false,
      cwd: w.repo,
      env: w.env,
      sessionId: null,
    });
    const printed = describeAnswersOutcome(outcome, PLAIN_STYLE);
    expect(printed.exitCode).toBe(1);
    expect(printed.lines.join('\n')).toContain('could not read');
    expect(printed.lines.join('\n')).not.toContain('No new answers.');
  });

  test('an unreadable delivered marker lists EVERY answer, and says why', async () => {
    const w = world();
    const filed = await ask(w);
    if (filed.kind !== 'filed') throw new Error(filed.kind);
    closeWith(w, filed.id, 'answer: a');
    expect(markAnswersDelivered(SESSION, [filed.id], w.env).kind).toBe(
      'written',
    );
    writeFileSync(answersDeliveredPath(SESSION, w.env), '{not a list');
    const outcome = await readAnswers({
      all: false,
      cwd: w.repo,
      env: w.env,
      sessionId: null,
    });
    const printed = describeAnswersOutcome(outcome, PLAIN_STYLE);
    expect(printed.exitCode).toBe(0);
    expect(printed.lines.join('\n')).toContain(
      'Could not tell which answers you have already been shown',
    );
    expect(printed.lines.join('\n')).toContain("Justin's answer: a");
  });

  test("br's microsecond close times compare correctly with the log's milliseconds", () => {
    expect(parseInstant('2026-10-11T12:50:18.229905Z')).toBe(
      Date.parse('2026-10-11T12:50:18.229Z'),
    );
    expect(parseInstant('not a time')).toBeNull();
    expect(parseInstant(null)).toBeNull();
  });
});

/** A terminal that types `inputs` in order and records what was printed. */
function scripted(inputs: (string | null)[]): {
  printed: string[];
  terminal: AnswerTerminal;
} {
  const printed: string[] = [];
  const queue = [...inputs];
  return {
    printed,
    terminal: {
      print: (text) => printed.push(text),
      readLine: (prompt) => {
        printed.push(prompt);
        return Promise.resolve(
          queue.length === 0 ? null : (queue.shift() ?? null),
        );
      },
    },
  };
}

describe('thread answer (Justin, in the terminal)', () => {
  test('the walk: text answers, Enter skips (stays open), d takes the default, d on a P0 is refused', async () => {
    const w = world();
    const p3 = await ask(w, {
      default: 'I keep the old name.',
      priority: '3',
      question: 'Rename the module?',
    });
    const p0 = await ask(w, {
      default: '',
      options: [],
      priority: '0',
      question: 'May I delete the old table?',
      recommend: '',
    });
    const p2 = await ask(w, {question: 'Which database?'});
    if (p3.kind !== 'filed' || p0.kind !== 'filed' || p2.kind !== 'filed')
      throw new Error('not filed');
    const {printed, terminal} = scripted(['d', 'Yes, it is empty', '', 'd']);
    const outcome = await answerSessionQuestions({
      ask: null,
      cwd: w.repo,
      env: w.env,
      selector: null,
      sessionId: null,
      style: PLAIN_STYLE,
      terminal,
      text: null,
    });
    expect(outcome.kind).toBe('walked');
    if (outcome.kind !== 'walked') return;
    // Most urgent first: P0, then P2, then P3.
    expect(outcome.result.answered).toEqual([p0.id, p3.id]);
    expect(outcome.result.skipped).toEqual([p2.id]);
    expect(printed.join('\n')).toContain('a P0 has no default');
    expect(show(w, p0.id).closeReason).toBe('answer: Yes, it is empty');
    expect(show(w, p2.id).status).not.toBe('closed');
    expect(show(w, p3.id).closeReason).toBe(
      'answer: default taken — I keep the old name.',
    );
  });

  test('--ask answers one question non-interactively; a closed or non-question bead is refused', async () => {
    const w = world();
    const filed = await ask(w);
    if (filed.kind !== 'filed') throw new Error(filed.kind);
    const one = await answerSessionQuestions({
      ask: filed.id,
      cwd: w.repo,
      env: w.env,
      selector: null,
      sessionId: null,
      text: 'b, but only for now',
    });
    expect(one).toEqual({
      id: filed.id,
      kind: 'answeredOne',
      reason: 'answer: b, but only for now',
      shortId: filed.shortId,
      title: filed.question,
    });
    // home-base-1rxt0.4 D4: every filed question gets an id.
    expect(filed.shortId).toMatch(/^Q[1-9][0-9]*$/u);
    expect(show(w, filed.id).closeReason).toBe('answer: b, but only for now');
    const again = await answerSessionQuestions({
      ask: filed.id,
      cwd: w.repo,
      env: w.env,
      selector: null,
      sessionId: null,
      text: 'c',
    });
    expect(again.kind === 'failed' && again.reason).toContain('already closed');
    const notQuestion = await answerSessionQuestions({
      ask: w.sessionBead,
      cwd: w.repo,
      env: w.env,
      selector: null,
      sessionId: null,
      text: 'c',
    });
    expect(notQuestion.kind === 'failed' && notQuestion.reason).toContain(
      'not a question',
    );
  });

  test('a question id as the positional walks just that question; a session bead id from a plain terminal works', async () => {
    const w = world();
    const a = await ask(w, {question: 'First?'});
    const b = await ask(w, {question: 'Second?'});
    if (a.kind !== 'filed' || b.kind !== 'filed') throw new Error('not filed');
    const plain = {...w.env, CLAUDE_CODE_SESSION_ID: undefined};
    const single = scripted(['only this']);
    const one = await answerSessionQuestions({
      ask: null,
      cwd: w.repo,
      env: plain,
      selector: b.id,
      sessionId: null,
      style: PLAIN_STYLE,
      terminal: single.terminal,
      text: null,
    });
    expect(one.kind === 'walked' && one.result.answered).toEqual([b.id]);
    const bySession = scripted(['first answer']);
    const walked = await answerSessionQuestions({
      ask: null,
      cwd: w.sb.path,
      env: plain,
      selector: w.sessionBead,
      sessionId: null,
      style: PLAIN_STYLE,
      terminal: bySession.terminal,
      text: null,
    });
    expect(walked.kind === 'walked' && walked.result.answered).toEqual([a.id]);
  });
});

describe("Justin's marks: note, done, archive", () => {
  test('note appends a dated line, keeping what was there', async () => {
    const w = world();
    const at = new Date(2026, 9, 11, 14, 5);
    expect(noteStamp(at)).toBe('2026-10-11 14:05');
    expect(appendNote('earlier text\n', 'second', at)).toBe(
      'earlier text\n- 2026-10-11 14:05: second',
    );
    const first = await noteSession({
      cwd: w.repo,
      env: w.env,
      now: at,
      session: null,
      text: 'Looks good so far',
    });
    expect(first.kind).toBe('noted');
    const later = new Date(2026, 9, 11, 15, 30);
    await noteSession({
      cwd: w.repo,
      env: w.env,
      now: later,
      session: w.sessionBead,
      text: 'Ship it',
    });
    expect(show(w, w.sessionBead).notes).toBe(
      '- 2026-10-11 14:05: Looks good so far\n- 2026-10-11 15:30: Ship it',
    );
  });

  test('done closes the open questions, the open requests and the session with "done: Justin — …"; an answered question keeps its answer', async () => {
    const w = world();
    const request = await fileRequest({
      bead: null,
      cwd: w.repo,
      doneWhen: null,
      env: w.env,
      here: false,
      sessionId: null,
      title: 'Build the export',
    });
    if (request.kind !== 'filed') throw new Error(request.kind);
    const open = await ask(w, {question: 'Open one?'});
    const answered = await ask(w, {question: 'Answered one?'});
    if (open.kind !== 'filed' || answered.kind !== 'filed')
      throw new Error('not filed');
    closeWith(w, answered.id, 'answer: yes');
    const outcome = await closeSession('done', {
      cwd: w.repo,
      env: w.env,
      reason: 'wrapped up',
      selector: null,
      sessionId: null,
    });
    expect(outcome.kind).toBe('closed');
    if (outcome.kind !== 'closed') return;
    expect(outcome.failures).toEqual([]);
    expect(outcome.sessionClosed).toBe(true);
    for (const id of [open.id, request.id, w.sessionBead]) {
      expect(show(w, id).status).toBe('closed');
      expect(show(w, id).closeReason).toBe('done: Justin — wrapped up');
    }
    expect(show(w, answered.id).closeReason).toBe('answer: yes');
  });

  test('done is final over open children: it closes the request and the session anyway, leaves the children open, and LISTS them', async () => {
    const w = world();
    const request = await fileRequest({
      bead: null,
      cwd: w.repo,
      doneWhen: null,
      env: w.env,
      here: false,
      sessionId: null,
      title: 'Build the export',
    });
    if (request.kind !== 'filed') throw new Error(request.kind);
    const subTask = brCreate(
      {cwd: w.repo},
      {parent: request.id, title: 'A sub-task', type: 'task'},
    );
    const sideBead = brCreate(
      {cwd: w.repo},
      {
        parent: w.sessionBead,
        title: 'A follow-up filed under the session',
        type: 'task',
      },
    );
    if (subTask.kind !== 'ok' || sideBead.kind !== 'ok')
      throw new Error('child');
    const outcome = await closeSession('done', {
      cwd: w.repo,
      env: w.env,
      reason: null,
      selector: null,
      sessionId: null,
    });
    expect(outcome.kind).toBe('closed');
    if (outcome.kind !== 'closed') return;
    expect(outcome.failures).toEqual([]);
    expect(outcome.sessionClosed).toBe(true);
    expect(show(w, request.id).closeReason).toBe('done: Justin');
    expect(show(w, w.sessionBead).closeReason).toBe('done: Justin');
    expect(show(w, subTask.id).status).toBe('open');
    expect(show(w, sideBead.id).status).toBe('open');
    expect(outcome.leftOpen.map((bead) => bead.id).sort()).toEqual(
      [sideBead.id, subTask.id].sort(),
    );
    const printed = describeCloseOutcome('thread done', outcome);
    expect(printed.exitCode).toBe(0);
    const text = printed.lines.join('\n');
    expect(text).toContain('Left open (still in the backlog): 2');
    expect(text).toContain(`  - ${subTask.id} · A sub-task`);
    expect(text).toContain(
      `  - ${sideBead.id} · A follow-up filed under the session`,
    );
  });

  test('done closes NOTHING when one of the session’s beads DBs cannot be read', async () => {
    const w = world();
    const broken = join(w.sb.path, 'broken-repo');
    mkdirSync(join(broken, '.beads', 'beads.db'), {recursive: true});
    appendSessionSighting(
      {
        at: '2026-10-11T10:00:00.000Z',
        beadId: 'b-1',
        beadsDir: join(broken, '.beads'),
        branch: 'main',
        checkoutPath: broken,
        event: 'adopted-in',
        repo: 'broken-repo',
        sessionId: SESSION,
      },
      w.env,
    );
    const outcome = await closeSession('done', {
      cwd: w.repo,
      env: w.env,
      reason: null,
      selector: null,
      sessionId: null,
    });
    expect(outcome.kind === 'failed' && outcome.reason).toContain(
      'nothing was closed',
    );
    expect(show(w, w.sessionBead).status).toBe('in_progress');
  });

  test('archive needs --reason, closes with "archived: …" and labels the session bead archived', async () => {
    const w = world();
    const open = await ask(w);
    if (open.kind !== 'filed') throw new Error(open.kind);
    const usage = await closeSession('archive', {
      cwd: w.repo,
      env: w.env,
      reason: null,
      selector: null,
      sessionId: null,
    });
    expect(usage.kind).toBe('usage');
    expect(show(w, w.sessionBead).status).toBe('in_progress');
    const outcome = await closeSession('archive', {
      cwd: w.repo,
      env: w.env,
      reason: 'superseded by the v5 plan',
      selector: w.sessionBead,
      sessionId: null,
    });
    expect(outcome.kind === 'closed' && outcome.sessionClosed).toBe(true);
    const session = show(w, w.sessionBead);
    expect(session.closeReason).toBe('archived: superseded by the v5 plan');
    expect(session.labels).toContain('archived');
    expect(show(w, open.id).closeReason).toBe(
      'archived: superseded by the v5 plan',
    );
  });

  // R4 (home-base-vzwbj.4.9): archive must not close an epic it only adopted.
  test('R4: archive RELEASES an adopted epic (open, unlabelled, children untouched) while the request this session created is closed', async () => {
    const w = world();
    const epic = brCreate(
      {cwd: w.repo},
      {status: 'in_progress', title: 'The big epic', type: 'epic'},
    );
    if (epic.kind !== 'ok') throw new Error(epic.reason);
    const epicChild = brCreate(
      {cwd: w.repo},
      {parent: epic.id, title: 'Epic child', type: 'task'},
    );
    if (epicChild.kind !== 'ok') throw new Error(epicChild.reason);
    const base = {
      cwd: w.repo,
      doneWhen: null,
      env: w.env,
      here: false,
      sessionId: null,
    };
    const adopted = await fileRequest({...base, bead: epic.id, title: null});
    const created = await fileRequest({
      ...base,
      bead: null,
      title: 'A request this session made',
    });
    if (adopted.kind !== 'filed' || created.kind !== 'filed')
      throw new Error('not filed');

    const outcome = await closeSession('archive', {
      cwd: w.repo,
      env: w.env,
      reason: 'parked',
      selector: null,
      sessionId: null,
    });
    expect(outcome.kind).toBe('closed');
    if (outcome.kind !== 'closed') return;
    expect(outcome.failures).toEqual([]);
    expect(outcome.released).toEqual([{id: epic.id, title: 'The big epic'}]);

    const epicNow = show(w, epic.id);
    expect(epicNow.status).toBe('in_progress');
    expect(epicNow.labels).not.toContain('request');
    expect(epicNow.labels).not.toContain(`sid:${SESSION}`);
    expect(show(w, epicChild.id).status).toBe('open');
    expect(show(w, created.id).closeReason).toBe('archived: parked');
    expect(show(w, w.sessionBead).closeReason).toBe('archived: parked');
    // The epic's own child is not "left open" by this archive: it was never
    // under anything the archive closed.
    expect(outcome.leftOpen.map((bead) => bead.id)).not.toContain(epicChild.id);
    const text = describeCloseOutcome('thread archive', outcome).lines.join(
      '\n',
    );
    expect(text).toContain('Released back to the backlog');
    expect(text).toContain(`  - ${epic.id} · The big epic`);
  });
});

describe('the prompt-time line carries new answers', () => {
  test('composeSessionContext: the count on the line, then one bullet per answer', () => {
    const text = composeSessionContext({
      answers: [
        {answer: 'b', id: 't-1.2', question: 'Which database?'},
        {
          answer: 'default taken — I keep the name.',
          id: 't-1.3',
          question: 'Rename it?',
        },
      ],
      beadId: 't-1',
      kind: 'session',
      requests: {done: 0, kind: 'counted', open: 1},
      title: 'Build the export',
      titleProblem: null,
    });
    const [line, ...bullets] = text.split('\n');
    expect(line).toContain(' · new answers from Justin: 2 · ');
    expect(bullets).toEqual([
      '- Which database? (t-1.2) → Justin: b',
      '- Rename it? (t-1.3) → Justin: default taken — I keep the name.',
    ]);
  });

  // R1 (home-base-vzwbj.4.9): delivery, not yield time.
  test('end to end from the files: an answer recorded mid-turn (closed BEFORE the last assistant line) is shown ONCE, then not again', async () => {
    const w = world();
    const midTurn = await ask(w, {question: 'Mid-turn?'});
    const later = await ask(w, {question: 'Later?'});
    if (midTurn.kind !== 'filed' || later.kind !== 'filed')
      throw new Error('not filed');
    // Justin answers while Claude is still working; Claude then yields.
    closeWith(w, midTurn.id, 'answer: old');
    await tick();
    logYield(w, new Date().toISOString());
    const first =
      sessionContextLine({cwd: w.repo, env: w.env, sessionId: SESSION}) ?? '';
    expect(first).toContain('new answers from Justin: 1');
    expect(first.split('\n').slice(1)).toEqual([
      `- Mid-turn? (${midTurn.id}) → Justin: old`,
    ]);
    const second =
      sessionContextLine({cwd: w.repo, env: w.env, sessionId: SESSION}) ?? '';
    expect(second).not.toContain('new answers');
    expect(second.split('\n')).toHaveLength(1);
    closeWith(w, later.id, 'answer: new: with a colon');
    const third =
      sessionContextLine({cwd: w.repo, env: w.env, sessionId: SESSION}) ?? '';
    expect(third).toContain('new answers from Justin: 1');
    expect(third.split('\n').slice(1)).toEqual([
      `- Later? (${later.id}) → Justin: new: with a colon`,
    ]);
  });
});

describe('the prompt-time line says when the session was handed off (home-base-5uu56.2)', () => {
  test('handedOffNotice reads continued-by: first, then handed-off, else nothing', () => {
    expect(handedOffNotice(['session', 'continued-by:t-9'])).toEqual({
      kind: 'continued',
      successors: ['t-9'],
    });
    expect(
      handedOffNotice(['handed-off', 'continued-by:t-9', 'continued-by:t-8']),
    ).toEqual({kind: 'continued', successors: ['t-9', 't-8']});
    expect(handedOffNotice(['session', 'handed-off'])).toEqual({
      kind: 'awaiting',
    });
    // Control: a successor's own `continues:` is not a handoff of this session.
    expect(handedOffNotice(['session', 'continues:t-1'])).toBeNull();
  });

  test('composeSessionContext: the warning opens the context, on its own line', () => {
    const text = composeSessionContext({
      beadId: 't-1',
      handedOff: {kind: 'continued', successors: ['t-9']},
      kind: 'session',
      requests: {done: 0, kind: 'counted', open: 1},
      title: 'Build the export',
      titleProblem: null,
    });
    const [lead, line] = text.split('\n');
    expect(lead).toStartWith('⚠️ HANDED OFF: session t-9 continues this one');
    expect(lead).toContain('`bun run justin-sdk thread show t-9`');
    expect(lead).toContain('tell Justin');
    expect(line).toStartWith('[thread] session t-1 ');
  });

  test('end to end from the files: no warning, then one once a successor links', () => {
    const w = world();
    const before =
      sessionContextLine({cwd: w.repo, env: w.env, sessionId: SESSION}) ?? '';
    expect(before).not.toContain('HANDED OFF');
    expect(before.split('\n')).toHaveLength(1);
    const linked = runBr(w.repo, [
      'update',
      w.sessionBead,
      '--add-label',
      'continued-by:t-successor',
    ]);
    if (!linked.ok) throw new Error(linked.reason ?? 'br update failed');
    const after =
      sessionContextLine({cwd: w.repo, env: w.env, sessionId: SESSION}) ?? '';
    const [lead, line] = after.split('\n');
    expect(lead).toStartWith(
      '⚠️ HANDED OFF: session t-successor continues this one',
    );
    expect(line).toStartWith(`[thread] session ${w.sessionBead} `);
  });
});

describe('home-base-dfilh.6 R2: after a refused or deferred handoff, the prompt-time line says no other session exists', () => {
  test('handedOffNotice: refused and deferred read as noSuccessor; a started successor or a link still wins', () => {
    expect(handedOffNotice(['handed-off', 'handoff-refused'])).toEqual({
      kind: 'noSuccessor',
      why: 'refused',
    });
    expect(handedOffNotice(['handed-off', 'handoff-deferred'])).toEqual({
      kind: 'noSuccessor',
      why: 'deferred',
    });
    // A later run that opened a tab: a successor may yet link.
    expect(
      handedOffNotice(['handed-off', 'handoff-refused', 'successor-started']),
    ).toEqual({kind: 'awaiting'});
    expect(
      handedOffNotice(['handed-off', 'handoff-refused', 'continued-by:t-9']),
    ).toEqual({kind: 'continued', successors: ['t-9']});
    // A subagent's refused call alone hands nothing off: no notice.
    expect(handedOffNotice(['session', 'handoff-refused'])).toBeNull();
  });

  test('the refused warning says no new session started and this one is live, and never suggests another', () => {
    const refused = handedOffWarning({kind: 'noSuccessor', why: 'refused'});
    expect(refused).toStartWith('⚠️ HANDOFF REFUSED: ');
    expect(refused).toContain('no new session started');
    expect(refused).toContain('this session is still the live one');
    expect(refused).not.toContain('HANDED OFF');
    expect(refused).not.toContain('no successor has linked yet');
    expect(refused).not.toContain('here or there');
    expect(refused).not.toContain('the other session');
    const deferred = handedOffWarning({kind: 'noSuccessor', why: 'deferred'});
    expect(deferred).toStartWith('⚠️ HANDOFF DEFERRED: ');
    expect(deferred).toContain('this session is still the live one');
    expect(deferred).not.toContain('here or there');
  });

  test('end to end from the files: a refused handoff opens the context with the refused warning', () => {
    const w = world();
    const labelled = runBr(w.repo, [
      'update',
      w.sessionBead,
      '--add-label',
      'handed-off',
      '--add-label',
      'handoff-refused',
    ]);
    if (!labelled.ok) throw new Error(labelled.reason ?? 'br update failed');
    const context =
      sessionContextLine({cwd: w.repo, env: w.env, sessionId: SESSION}) ?? '';
    const [lead, line] = context.split('\n');
    expect(lead).toStartWith('⚠️ HANDOFF REFUSED: ');
    expect(lead).not.toContain('no successor has linked yet');
    expect(line).toStartWith(`[thread] session ${w.sessionBead} `);
  });
});

describe('the CLI', () => {
  function cli(
    w: World,
    args: string[],
    options: {
      cwd?: string;
      env?: Record<string, string | undefined>;
      stdin?: string;
    } = {},
  ) {
    const cliEntry = join(import.meta.dirname, '..', 'src', 'cli.ts');
    const env = Object.fromEntries(
      Object.entries({...process.env, ...w.env, ...options.env}).filter(
        (entry): entry is [string, string] => entry[1] != null,
      ),
    );
    const run = Bun.spawnSync([process.execPath, cliEntry, 'thread', ...args], {
      cwd: options.cwd ?? w.repo,
      env,
      stdin:
        options.stdin != null
          ? new TextEncoder().encode(options.stdin)
          : 'ignore',
    });
    return {
      code: run.exitCode,
      err: run.stderr.toString(),
      out: run.stdout.toString(),
    };
  }

  test('thread ask --help names --risky-default, and the CLI refuses it on a P0 with exit 2 (home-base-nt6em.5.1 D4)', () => {
    const w = world();
    const help = cli(w, ['ask', '--help']);
    expect(help.code).toBe(0);
    // Collapsed: yargs wraps piped help at a width set by the checkout's path.
    const text = help.out.replace(/\s+/g, ' ');
    expect(text).toContain('--risky-default');
    expect(text).toContain('no tool restarts the session on that default');
    const refused = cli(w, [
      'ask',
      'Delete the old backups?',
      '--priority',
      '0',
      '--risky-default',
    ]);
    expect(refused.code).toBe(2);
    expect(refused.err).toContain('a P0 has no default');
  });

  test('[timer] thread ask --help names --timeout, the 24-hour default, that a P1 has none, and what it refuses (home-base-nt6em.5.3)', () => {
    const w = world();
    const help = cli(w, ['ask', '--help']);
    expect(help.code).toBe(0);
    // Collapsed: yargs wraps piped help at a width set by the checkout's path.
    const text = help.out.replace(/\s+/g, ' ');
    expect(text).toContain('--timeout');
    expect(text).toContain(
      'a P2 or P3 question with a --default, not --do and not --risky-default, gets a 24-hour timer, or the one set with --timeout <N>h or <N>d (1h to 90d)',
    );
    expect(text).toContain(
      'When it runs out with no answer, a restart of the session may act on the default',
    );
    expect(text).toContain(
      'A P1 has no timer: its session is not restarted until he answers.',
    );
    expect(text).toContain(
      '--timeout on a P0, a P1, a P4, --do or --risky-default, given twice, or not <N>h or <N>d from 1h to 90d (2160h)',
    );
    // The option's own line.
    expect(text).toContain(
      'Without it the timer is 24 hours. A P1 has no timer: its session is not restarted until he answers. Refused on a P0, a P1, a P4, --do and --risky-default.',
    );
  });

  test('[timer] the rule template gives the --timeout usage and the timer bullet (home-base-nt6em.5.3)', () => {
    const template = readFileSync(
      join(
        import.meta.dirname,
        '..',
        'templates',
        'rules',
        'status-report-format.md',
      ),
      'utf8',
    );
    expect(template).toContain(
      '[--default "<what you do if he never answers>"] [--timeout <N>h|<N>d] [--to <request or bead id>]',
    );
    expect(template).toContain(
      '- A P2 or P3 question with a default gets a 24-hour timer, or the one you set with `--timeout <N>h` or `--timeout <N>d` (1 hour to 90 days). When it runs out unanswered, a restart of the session may act on the default; set it longer when he needs more time to weigh in. A P1 has no timer: its session is not restarted until he answers.',
    );
  });

  // One CLI run per refusal: exit 2, the reason on stderr, nothing filed.
  const timeoutRefusals: [string, string[], string][] = [
    [
      'a P0',
      ['Go on?', '-p', '0', '--timeout', '48h'],
      '--timeout is refused on a P0',
    ],
    [
      'a P1',
      ['Go on?', '-p', '1', '--default', 'I go on', '--timeout', '48h'],
      '--timeout is refused on a P1',
    ],
    [
      'a P4 with a default',
      ['FYI?', '-p', '4', '--default', 'Nothing', '--timeout', '48h'],
      '--timeout is refused on a P4',
    ],
    [
      'a P4 without a default',
      ['FYI?', '-p', '4', '--timeout', '48h'],
      '--timeout is refused on a P4',
    ],
    [
      '--do',
      ['Try it?', '-p', '2', '--do', '--default', 'I wait', '--timeout', '48h'],
      '--timeout is refused with --do',
    ],
    [
      '--risky-default',
      [
        'Delete it?',
        '-p',
        '2',
        '--default',
        'I delete it',
        '--risky-default',
        '--timeout',
        '48h',
      ],
      '--timeout is refused with --risky-default',
    ],
    [
      'a malformed value',
      ['Go on?', '-p', '2', '--default', 'I go on', '--timeout', '1.5d'],
      '--timeout is refused: "1.5d" is not <N>h or <N>d',
    ],
    [
      'the flag given twice',
      [
        'Go on?',
        '-p',
        '2',
        '--default',
        'I go on',
        '--timeout',
        '48h',
        '--timeout',
        '24h',
      ],
      '--timeout was given more than once',
    ],
  ];
  for (const [name, args, reason] of timeoutRefusals) {
    test(`[timer] the CLI refuses --timeout on ${name}: exit 2, nothing filed`, () => {
      const w = world();
      const run = cli(w, ['ask', ...args]);
      expect(run.code).toBe(2);
      expect(run.err).toContain(reason);
      expect(run.out).toBe('');
      expect(questions(w)).toHaveLength(0);
    });
  }

  // home-base-qx61b.2.3 F8: a one-value flag given twice reached .trim() as
  // an array and threw. Now: exit 2, one line, nothing filed.
  const repeatedRefusals: [string, string[], string][] = [
    [
      '--priority',
      ['Go on?', '-p', '2', '-p', '3', '--default', 'I go on'],
      'thread ask: refused — --priority was given more than once; give it once',
    ],
    [
      '--to',
      ['Go on?', '-p', '4', '--to', 't-1', '--to', 't-2'],
      'thread ask: refused — --to was given more than once; give it once',
    ],
    [
      '--default and --header',
      [
        'Go on?',
        '-p',
        '2',
        '--default',
        'a',
        '--default',
        'b',
        '--header',
        'x',
        '--header',
        'y',
      ],
      'thread ask: refused — --header, --default were each given more than once; give each once',
    ],
  ];
  for (const [name, args, line] of repeatedRefusals) {
    test(`[F8] the CLI refuses ${name} given twice: exit 2, one line, nothing filed`, () => {
      const w = world();
      const run = cli(w, ['ask', ...args]);
      expect(run.code).toBe(2);
      expect(run.err.trim()).toBe(line);
      expect(run.out).toBe('');
      expect(questions(w)).toHaveLength(0);
    });
  }

  test('[timer] the CLI files a P2 with --timeout 3d as timeout:72h', () => {
    const w = world();
    const run = cli(w, [
      'ask',
      'Go on?',
      '-p',
      '2',
      '--default',
      'I go on',
      '--timeout',
      '3d',
    ]);
    expect(run.err).toBe('');
    expect(run.code).toBe(0);
    const id = /^ask (\S+) · /.exec(run.out)?.[1] ?? '';
    expect(
      show(w, id).labels.filter((label) => label.startsWith('timeout:')),
    ).toEqual(['timeout:72h']);
    expect(run.out).toContain('⏱️ Timer: 72 hours, set with --timeout.');
  });

  test('ask → answer (piped into the readline walk) → answers → note → done, end to end', () => {
    const w = world();
    const invalid = cli(w, ['ask', 'Which', 'database?', '--priority', '2']);
    expect(invalid.code).toBe(2);
    expect(invalid.err).toContain('a P2 needs --default');
    const filed = cli(w, [
      'ask',
      'Which database?',
      '-p',
      '2',
      '--option',
      'Postgres: up: really',
      '--option',
      'SQLite',
      '--recommend',
      'a',
      '--default',
      'Postgres',
      '--context',
      'one',
      '--context',
      'two',
    ]);
    expect(filed.err).toBe('');
    expect(filed.code).toBe(0);
    const id = /^ask (\S+)/.exec(filed.out)?.[1] ?? '';
    expect(filed.out).toContain('- a. (Recommended) Postgres — up: really');
    // Two empty lines between the context bullets: Claude may paste this, and
    // Claude Code drops one (home-base-j8q3e.1.10 F7, as in Part 1).
    expect(filed.out).toContain('   - one\n\n\n   - two');
    const second = cli(w, [
      'ask',
      'Rename it?',
      '-p',
      '3',
      '--default',
      'I keep it',
    ]);
    const secondId = /^ask (\S+)/.exec(second.out)?.[1] ?? '';

    const walked = cli(w, ['answer'], {stdin: 'Postgres, please\n\n'});
    expect(walked.code).toBe(0);
    expect(walked.out).toContain(`✓ ${id} recorded: answer: Postgres, please`);
    expect(walked.out).toContain(`↷ ${secondId} skipped`);
    expect(show(w, id).closeReason).toBe('answer: Postgres, please');
    expect(show(w, secondId).status).not.toBe('closed');

    const answers = cli(w, ['answers']);
    expect(answers.code).toBe(0);
    expect(answers.out).toContain("Justin's answer: Postgres, please");

    expect(cli(w, ['note', 'All', 'good']).code).toBe(0);
    const done = cli(w, ['done', '--reason', 'finished']);
    expect(done.code).toBe(0);
    expect(show(w, secondId).closeReason).toBe('done: Justin — finished');
    expect(show(w, w.sessionBead).closeReason).toBe('done: Justin — finished');
  });

  test('thread archive by session bead id from a plain terminal: --reason required, then closed and labelled', () => {
    const w = world();
    const plain = {CLAUDE_CODE_SESSION_ID: undefined};
    const usage = cli(w, ['archive', w.sessionBead], {env: plain});
    expect(usage.code).toBe(2);
    expect(usage.err).toContain('needs --reason');
    const archived = cli(
      w,
      ['archive', w.sessionBead, '--reason', 'no longer needed'],
      {env: plain},
    );
    expect(archived.err).toBe('');
    expect(archived.code).toBe(0);
    expect(show(w, w.sessionBead).closeReason).toBe(
      'archived: no longer needed',
    );
    expect(show(w, w.sessionBead).labels).toContain('archived');
  });

  test('knob off: thread answer --ask is refused (the legacy answer path is untouched), and thread answers points at thread inbox', () => {
    const w = world();
    const off = {XDG_CONFIG_HOME: join(w.sb.path, 'off-xdg')};
    const answer = cli(w, ['answer', '--ask', 't-1', 'yes'], {env: off});
    expect(answer.code).toBe(2);
    expect(answer.err).toContain('needs componentConfig.thread.sessionBeads');
    const answers = cli(w, ['answers'], {env: off});
    expect(answers.code).toBe(1);
    expect(answers.err).toContain('thread inbox');
  });
});
