/**
 * home-base-6xvia.2: the status block's last lines, the session's number in
 * its chain (D5) and the chain's dollars this usage week and since a mid-week
 * reset (D6, D11). Also: the trim guard holds both cost lines volatile (D8),
 * and the lines change nothing about which requests and questions count as new
 * or changed (D9).
 *
 * Every `thread status` run here reads its chain cost through the
 * `readChainCost` option, so nothing reads this Mac's usage files or
 * transcripts; the env points the usage directories at the sandbox as well.
 */

import type {
  ChainCost,
  ChainCostRead,
  ReadChainCostInput,
  SinceResetCost,
} from '../src/thread/chain-cost';
import type {ChainFooterInput, PartOneView} from '../src/thread/part-one';
import type {SessionMarks} from '../src/thread/session-name';
import type {Sandbox} from './sandbox';

import {afterEach, describe, expect, test} from 'bun:test';
import {mkdirSync, readFileSync, writeFileSync} from 'fs';
import {join} from 'path';

import {runBr} from '../src/beads/br';
import {stripAnsi} from '../src/check-runner';
import {PLAIN_STYLE} from '../src/cli-style';
import {fileAsk} from '../src/thread/ask';
import {
  CHAIN_COST_SINCE_RESET_LABEL,
  CHAIN_COST_WEEK_LABEL,
  CHAIN_INDEX_LABEL,
  chainCostSinceResetValue,
  chainCostWeekValue,
  PART_ONE_RULE,
  PART_ONE_SEPARATOR,
  partOneView,
  renderPartOne,
  resetBracketText,
  sessionChainIndexText,
} from '../src/thread/part-one';
import {readReportSnapshots} from '../src/thread/report-snapshots';
import {fileRequest} from '../src/thread/request';
import {ensureSessionBead} from '../src/thread/session-bead';
import {inboxJson, readInbox} from '../src/thread/session-inbox';
import {loadSessionReport, runThreadStatus} from '../src/thread/session-report';
import {
  decideTrimGuard,
  normalizeBlockLine,
  readStatusBlocks,
  VOLATILE_VALUE,
} from '../src/thread/trim-guard';
import {captureWriteStdout} from './capture-stdout';
import {initRepo} from './git-fixtures';
import {needBr} from './pinned-br';
import {createSandbox} from './sandbox';

const SESSION = '5e551011-eeee-4fff-8aaa-0123456789ab';
const LA = 'America/Los_Angeles';

const sandboxes: Sandbox[] = [];
afterEach(() => {
  while (sandboxes.length > 0) sandboxes.pop()?.cleanup();
});

// ---------------------------------------------------------------------------
// Fixtures: the week of 2026-11-28 and the reset of 2026-12-02, as measured
// ---------------------------------------------------------------------------

/** Sat 2026-11-28 3:00 pm PST, the week's start. */
const WEEK_START_MS = Date.parse('2026-11-28T23:00:00Z');
const RESET_BEFORE = '2026-12-02T09:57:08.923Z';
const RESET_AFTER = '2026-12-02T10:57:05.967Z';

const WEEK = {
  readingAt: '2026-12-03T17:30:00.000Z',
  readingPct: 35,
  resetMs: WEEK_START_MS + 7 * 24 * 3600 * 1000,
  source: 'live.json' as const,
  startMs: WEEK_START_MS,
};

const RESET = {
  after: {
    at: RESET_AFTER,
    atMs: Date.parse(RESET_AFTER),
    pct: 1,
    resetMs: WEEK.resetMs,
    source: 'samples.jsonl' as const,
  },
  before: {
    at: RESET_BEFORE,
    atMs: Date.parse(RESET_BEFORE),
    pct: 100,
    resetMs: WEEK.resetMs,
    source: 'samples.jsonl' as const,
  },
  startMs: Date.parse(RESET_BEFORE),
};

function counted(usd: number) {
  return {
    byModel: [],
    files: 1,
    kind: 'counted' as const,
    lowerBoundReasons: [],
    requests: 3,
    undatedRequests: 0,
    unparseableLines: 0,
    usd,
  };
}

function members(unknown: number) {
  return [
    {beadId: 't-a', cost: counted(12.5), name: '[Moe]', sessionId: 'a'},
    {
      beadId: 't-b',
      cost: {kind: 'nothing' as const, read: false},
      name: '[Moe-1]',
      sessionId: 'b',
    },
    ...Array.from({length: unknown}, (_, index) => ({
      beadId: `t-u${index}`,
      cost: {kind: 'unknown' as const, reason: 'no transcript'},
      name: `[Moe-${index + 2}]`,
      sessionId: null,
    })),
  ];
}

function weekCost(
  kind: 'atLeast' | 'known',
  usd: number,
  options: {sessions?: number; unknown?: number} = {},
): ChainCost {
  const parts = {
    byModel: [],
    chainName: 'Moe',
    members: members(options.unknown ?? 0),
    sessionsCounted: options.sessions ?? 2,
    sessionsInChain: 2 + (options.unknown ?? 0),
    usd,
    window: WEEK,
  };
  return kind === 'known'
    ? {kind, ...parts}
    : {kind, reasons: ['[Moe-2]: no transcript'], ...parts};
}

function sinceReset(
  kind: 'atLeast' | 'known',
  usd: number,
  unknown = 0,
): SinceResetCost {
  const parts = {
    byModel: [],
    chainName: 'Moe',
    members: members(unknown),
    sessionsCounted: 1,
    sessionsInChain: 2 + unknown,
    usd,
    window: RESET,
  };
  return {
    cost:
      kind === 'known'
        ? {kind, ...parts}
        : {kind, reasons: ['[Moe-2]: no transcript'], ...parts},
    kind: 'found',
    missing: [],
    reset: RESET,
    used: ['samples.jsonl', 'statusline.jsonl'],
  };
}

const NONE: SinceResetCost = {
  kind: 'none',
  missing: [],
  used: ['samples.jsonl'],
};

function read(week: ChainCost, since: SinceResetCost = NONE): ChainCostRead {
  return {sinceReset: since, week};
}

// ---------------------------------------------------------------------------
// The wording (D5, D6, D11)
// ---------------------------------------------------------------------------

describe('Session chain index (D5): the mark plus 1', () => {
  const marks = (handoff: SessionMarks['handoff'], chain?: string) => ({
    ...(chain == null ? {} : {chain}),
    handoff,
    mayor: false,
  });

  test('a named chain: [Scorpio-28] is 29 of the Scorpio chain', () => {
    expect(sessionChainIndexText(marks(28, 'Scorpio'), null)).toBe(
      '29 of the Scorpio chain',
    );
  });

  test('an unnamed chain: [#4] is 5', () => {
    expect(sessionChainIndexText(marks(4), null)).toBe('5');
  });

  test('a first session: 1, with no handoff or compaction yet', () => {
    expect(sessionChainIndexText(marks(null), null)).toBe(
      '1 (no handoff or compaction yet)',
    );
    expect(sessionChainIndexText(marks(null, 'Ultros'), null)).toBe(
      '1 of the Ultros chain (no handoff or compaction yet)',
    );
  });

  test('[#?] is unknown, with the readers’ reason or what [#?] means', () => {
    expect(
      sessionChainIndexText(
        marks('unknown', 'Moe'),
        'the bead t-9 was not found',
      ),
    ).toBe('unknown (the bead t-9 was not found)');
    expect(sessionChainIndexText(marks('unknown'), null)).toBe(
      'unknown (the session continues another, and its number cannot be established)',
    );
  });
});

/** A value's pieces as the markdown block prints them. */
function text(pieces: ReturnType<typeof chainCostWeekValue> | null): string {
  if (pieces == null) return '(left out)';
  return pieces
    .map((piece) =>
      typeof piece === 'string'
        ? piece
        : 'code' in piece
          ? `\`${piece.code}\``
          : JSON.stringify(piece),
    )
    .join('');
}

describe('Chain cost this week (D6)', () => {
  test('known: the dollars to the cent, the sessions, the window start in local time', () => {
    expect(text(chainCostWeekValue(weekCost('known', 274.271), LA))).toBe(
      '$274.27 at API list price, 2 sessions since Sat 2026-11-28 3:00 pm',
    );
    expect(
      text(chainCostWeekValue(weekCost('known', 3, {sessions: 1}), LA)),
    ).toBe('$3.00 at API list price, 1 session since Sat 2026-11-28 3:00 pm');
  });

  test('at least: the lower bound, the sessions not counted and where to see why', () => {
    expect(
      text(chainCostWeekValue(weekCost('atLeast', 12.5, {unknown: 1}), LA)),
    ).toBe(
      'at least $12.50 at API list price, 2 sessions since Sat 2026-11-28 3:00 pm; 1 session not counted (`bun run justin-sdk thread chain --cost` says why)',
    );
    expect(
      text(chainCostWeekValue(weekCost('atLeast', 12.5, {unknown: 2}), LA)),
    ).toContain('; 2 sessions not counted (');
    // A lower bound with every member counted (an unpriced model, an undated
    // request, a walk problem) names no session, and still says where to look.
    expect(text(chainCostWeekValue(weekCost('atLeast', 12.5), LA))).toBe(
      'at least $12.50 at API list price, 2 sessions since Sat 2026-11-28 3:00 pm; part of it could not be priced (`bun run justin-sdk thread chain --cost` says why)',
    );
  });

  test('unknown: UNKNOWN with the reason, never $0', () => {
    const value = text(
      chainCostWeekValue(
        {kind: 'unknown', reason: 'no reading names the current week'},
        LA,
      ),
    );
    expect(value).toBe('UNKNOWN: no reading names the current week');
    expect(value).not.toContain('$');
  });
});

describe('Chain cost since your usage reset (D11)', () => {
  test('found: the dollars and the bracket, in local time', () => {
    expect(
      text(chainCostSinceResetValue(sinceReset('known', 42.536), LA)),
    ).toBe(
      '$42.54 at API list price, since Wed 2026-12-02, between 1:57 and 2:57 am',
    );
  });

  test('found, at least and unknown: worded like the week line', () => {
    expect(
      text(chainCostSinceResetValue(sinceReset('atLeast', 4, 1), LA)),
    ).toBe(
      'at least $4.00 at API list price, since Wed 2026-12-02, between 1:57 and 2:57 am; 1 session not counted (`bun run justin-sdk thread chain --cost` says why)',
    );
    expect(
      text(
        chainCostSinceResetValue(
          {
            cost: {kind: 'unknown', reason: 'the walk threw'},
            kind: 'found',
            missing: [],
            reset: RESET,
            used: ['samples.jsonl'],
          },
          LA,
        ),
      ),
    ).toBe('UNKNOWN: the walk threw');
  });

  test('none: the line is left out; could not check: said, never left out', () => {
    expect(chainCostSinceResetValue(NONE, LA)).toBeNull();
    expect(
      text(
        chainCostSinceResetValue(
          {kind: 'couldNotCheck', reason: 'samples.jsonl: EACCES'},
          LA,
        ),
      ),
    ).toBe('could not check for a mid-week reset: samples.jsonl: EACCES');
  });

  test('the bracket across noon, and across midnight', () => {
    expect(
      resetBracketText(
        new Date('2026-12-02T19:30:00Z'),
        new Date('2026-12-02T20:30:00Z'),
        LA,
      ),
    ).toBe('Wed 2026-12-02, between 11:30 am and 12:30 pm');
    expect(
      resetBracketText(
        new Date('2026-12-03T07:30:00Z'),
        new Date('2026-12-03T08:30:00Z'),
        LA,
      ),
    ).toBe('between Wed 2026-12-02 11:30 pm and Thu 2026-12-03 12:30 am');
  });
});

// ---------------------------------------------------------------------------
// Part 1: where the lines go, in every form (D6)
// ---------------------------------------------------------------------------

function at(minute: number): Date {
  return new Date(Date.UTC(2030, 0, 1, 9, minute));
}

interface World {
  env: Record<string, string | undefined>;
  repo: string;
  sb: Sandbox;
  transcript: string;
}

/** A state dir, the knobs, a beads repo, this session's bead, a request and a question. */
async function world(): Promise<World> {
  needBr();
  const sb = createSandbox();
  sandboxes.push(sb);
  const xdg = join(sb.path, 'xdg');
  mkdirSync(join(xdg, 'justin-sdk'), {recursive: true});
  writeFileSync(
    join(xdg, 'justin-sdk', 'config.json'),
    JSON.stringify({
      componentConfig: {
        thread: {enabled: true, sessionBeads: true, trimGuard: true},
      },
    }),
  );
  const env: Record<string, string | undefined> = {
    CHORES_STATE_DIR: join(sb.path, 'chores-state'),
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CLAUDE_CODE_SESSION_ID: SESSION,
    CLAUDE_USAGE_DATA_DIR: join(sb.path, 'usage-data'),
    CLAUDE_USAGE_STATE_DIR: join(sb.path, 'usage-state'),
    CMUX_SURFACE_ID: undefined,
    CMUX_WORKSPACE_ID: undefined,
    JUSTIN_SDK_CHAIN_NAME_RESERVATION: '',
    JUSTIN_SDK_CONTINUES: '',
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_SDK_SPAWNED_BY_SESSION: '',
    JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state'),
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'projects'),
    VITALS_STATE_DIR: join(sb.path, 'vitals-state'),
    XDG_CONFIG_HOME: xdg,
  };
  const repo = initRepo(sb, 'footer-repo', {'README.md': '# footer\n'});
  const init = runBr(repo, ['init', '--prefix', 't', '-q']);
  if (!init.ok) throw new Error(`br init failed: ${init.reason ?? '?'}`);
  const filed = ensureSessionBead({
    cwd: repo,
    env,
    firstPrompt: {at: at(0).toISOString(), text: 'Price the chain'},
    now: at(0),
    sessionId: SESSION,
  });
  if (filed.kind !== 'created') throw new Error(filed.detail);
  const base = {cwd: repo, env, now: at(0), sessionId: null};
  const request = await fileRequest({
    ...base,
    bead: null,
    doneWhen: null,
    here: false,
    title: 'Show the chain cost',
  });
  if (request.kind !== 'filed') throw new Error('request not filed');
  const asked = await fileAsk({
    approve: false,
    context: ['Context for the question'],
    cwd: repo,
    default: 'I keep going as planned.',
    do: false,
    env,
    header: null,
    options: [],
    priority: '3',
    question: 'Round to the dollar?',
    recommend: null,
    sessionId: null,
    to: request.id,
  });
  if (asked.kind !== 'filed') throw new Error(`ask: ${asked.kind}`);
  const dir = join(sb.path, 'projects', 'footer-repo');
  mkdirSync(dir, {recursive: true});
  const transcript = join(dir, `${SESSION}.jsonl`);
  writeFileSync(
    transcript,
    `${JSON.stringify({
      cwd: repo,
      message: {content: 'Price the chain', role: 'user'},
      sessionId: SESSION,
      timestamp: at(0).toISOString(),
      type: 'user',
    })}\n`,
  );
  return {env, repo, sb, transcript};
}

async function loaded(w: World) {
  const load = await loadSessionReport({
    asIfYielded: true,
    cwd: w.repo,
    env: w.env,
    now: at(1),
    selector: null,
    sessionId: null,
  });
  if (load.kind !== 'loaded') throw new Error(JSON.stringify(load));
  return load;
}

function view(
  load: Awaited<ReturnType<typeof loaded>>,
  options: {chainFooter?: ChainFooterInput | null; marks?: SessionMarks},
): PartOneView {
  return partOneView({
    action: load.action,
    ...(options.chainFooter === undefined
      ? {}
      : {chainFooter: options.chainFooter}),
    counts: load.counts,
    ...(options.marks == null ? {} : {marks: options.marks}),
    model: load.model,
    now: at(1),
    optional: load.optional,
    status: load.status,
    timeZone: LA,
  });
}

const FOOTER: ChainFooterInput = {
  cost: read(weekCost('known', 274.271), sinceReset('known', 42.536)),
  indexUnknownReason: null,
};

/** The label of each field line, in order, in either form. */
function labels(out: string): string[] {
  // Strip ANSI, then take `- **Label:**` / `* **Label:**` or the ANSI form's
  // `Label:` at the start of an indented line.
  return stripAnsi(out)
    .split('\n')
    .map(
      (line) =>
        /^[-*] \*\*([^*]+):\*\*/u.exec(line)?.[1] ??
        /^ {2,}([A-Z][A-Za-z ]+):\s/u.exec(line)?.[1] ??
        null,
    )
    .filter((label): label is string => label != null);
}

describe('Part 1 (D6): the lines go after Commits this session, before Resume', () => {
  test('markdown and ANSI: the three lines, in order, right after Commits this session', async () => {
    const w = await world();
    const load = await loaded(w);
    for (const style of [PLAIN_STYLE, {color: true, width: null}]) {
      const out = renderPartOne(view(load, {chainFooter: FOOTER}), style);
      const order = labels(out);
      const commits = order.indexOf('Commits this session');
      expect(commits).toBeGreaterThan(-1);
      expect(order.slice(commits, commits + 6)).toEqual([
        'Commits this session',
        CHAIN_INDEX_LABEL,
        CHAIN_COST_WEEK_LABEL,
        CHAIN_COST_SINCE_RESET_LABEL,
        'Resume',
        'Pane',
      ]);
    }
    const markdown = renderPartOne(
      view(load, {chainFooter: FOOTER}),
      PLAIN_STYLE,
    );
    expect(markdown).toContain(
      '- **Chain cost this week:** $274.27 at API list price, 2 sessions since Sat 2026-11-28 3:00 pm\n- **Chain cost since your usage reset:** $42.54 at API list price, since Wed 2026-12-02, between 1:57 and 2:57 am\n\n* **Resume:**',
    );
  });

  test('the index equals the Session line’s mark plus 1, from the same marks', async () => {
    const w = await world();
    const load = await loaded(w);
    const named = renderPartOne(
      view(load, {
        chainFooter: FOOTER,
        marks: {chain: 'Moe', handoff: 4, mayor: false},
      }),
      PLAIN_STYLE,
    );
    expect(named).toContain('**Session:** [FOOTER-REPO][Moe-4] ');
    expect(named).toContain('- **Session chain index:** 5 of the Moe chain\n');
    const first = renderPartOne(view(load, {chainFooter: FOOTER}), PLAIN_STYLE);
    // This session's bead carries no number and no continues: — a first session.
    expect(first).toContain(
      '- **Session chain index:** 1 (no handoff or compaction yet)\n',
    );
    const unknown = renderPartOne(
      view(load, {
        chainFooter: {
          ...FOOTER,
          indexUnknownReason: 'the bead t-9 was not found',
        },
        marks: {handoff: 'unknown', mayor: false},
      }),
      PLAIN_STYLE,
    );
    expect(unknown).toContain('**Session:** [FOOTER-REPO][#?] ');
    expect(unknown).toContain(
      '- **Session chain index:** unknown (the bead t-9 was not found)\n',
    );
  });

  test('no reset found: the since-reset line is left out, the other two stay', async () => {
    const w = await world();
    const load = await loaded(w);
    const out = renderPartOne(
      view(load, {
        chainFooter: {
          cost: read(weekCost('known', 1)),
          indexUnknownReason: null,
        },
      }),
      PLAIN_STYLE,
    );
    expect(labels(out)).toContain(CHAIN_COST_WEEK_LABEL);
    expect(labels(out)).toContain(CHAIN_INDEX_LABEL);
    expect(labels(out)).not.toContain(CHAIN_COST_SINCE_RESET_LABEL);
  });

  test('the input absent: none of the lines, and the rest of the block unchanged', async () => {
    const w = await world();
    const load = await loaded(w);
    const without = renderPartOne(view(load, {}), PLAIN_STYLE);
    const absentNull = renderPartOne(
      view(load, {chainFooter: null}),
      PLAIN_STYLE,
    );
    for (const out of [without, absentNull]) {
      for (const label of [
        CHAIN_INDEX_LABEL,
        CHAIN_COST_WEEK_LABEL,
        CHAIN_COST_SINCE_RESET_LABEL,
      ]) {
        expect(out).not.toContain(label);
      }
    }
    const withLines = renderPartOne(
      view(load, {chainFooter: FOOTER}),
      PLAIN_STYLE,
    );
    expect(
      withLines
        .split('\n')
        .filter(
          (line) => !/^- \*\*(?:Session chain index|Chain cost)/u.test(line),
        )
        .join('\n'),
    ).toBe(without);
  });

  test('ANSI: the long footer labels do not move the label column of any other line', async () => {
    const w = await world();
    const load = await loaded(w);
    // Unwrapped, so each footer field is one line; the padding is the column.
    const style = {color: true, width: null};
    const without = renderPartOne(view(load, {}), style);
    const withLines = renderPartOne(view(load, {chainFooter: FOOTER}), style);
    const footerLine = /^ +(?:Session chain index|Chain cost)/u;
    expect(
      withLines
        .split('\n')
        .filter((line) => !footerLine.test(stripAnsi(line)))
        .join('\n'),
    ).toBe(without);
    // The longest label still has a space before its value.
    expect(stripAnsi(withLines)).toContain(
      'Chain cost since your usage reset: $42.54',
    );
  });
});

// ---------------------------------------------------------------------------
// `thread status`, end to end: computed once, shown in every render (D6)
// ---------------------------------------------------------------------------

/** One `thread status` run, in-process, its cost from `cost`: its whole stdout. */
async function status(
  w: World,
  now: Date,
  cost: (input: ReadChainCostInput) => Promise<ChainCostRead>,
  options: {reportFile?: string; sessionId?: string} = {},
): Promise<string> {
  const printed: string[] = [];
  const spy = captureWriteStdout((chunk) => printed.push(chunk));
  try {
    const code = await runThreadStatus({
      cwd: w.repo,
      env: w.env,
      now,
      readChainCost: cost,
      reportFile: options.reportFile ?? null,
      sessionId: options.sessionId ?? null,
      style: PLAIN_STYLE,
      timeZone: LA,
    });
    expect(code).toBe(0);
  } finally {
    spy.mockRestore();
  }
  return printed.join('\n');
}

function costing(usd: number, calls: ReadChainCostInput[] = []) {
  return (input: ReadChainCostInput): Promise<ChainCostRead> => {
    calls.push(input);
    return Promise.resolve(
      read(weekCost('known', usd), sinceReset('known', usd / 2)),
    );
  };
}

/** Part 1 as printed: the 🛑 line through the ♒ line. */
function block(out: string): string {
  const start = out.indexOf(PART_ONE_RULE);
  const end = out.indexOf(PART_ONE_SEPARATOR) + PART_ONE_SEPARATOR.length;
  return out.slice(start, end);
}

describe('thread status: the footer is read once and shown everywhere', () => {
  test('one read per run, for the session bead, as the running session; printed, saved and in the report file', async () => {
    const w = await world();
    const calls: ReadChainCostInput[] = [];
    const reportFile = join(w.sb.path, 'report.md');
    const out = await status(w, at(1), costing(274.271, calls), {reportFile});
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      nowMs: at(1).getTime(),
      startIsRunningSession: true,
    });
    expect(calls[0]?.beadId).toMatch(/^t-/u);
    const week =
      '- **Chain cost this week:** $274.27 at API list price, 2 sessions since Sat 2026-11-28 3:00 pm';
    const since =
      '- **Chain cost since your usage reset:** $137.14 at API list price, since Wed 2026-12-02, between 1:57 and 2:57 am';
    const index = '- **Session chain index:** 1 (no handoff or compaction yet)';
    const saved = readStatusBlocks(SESSION, w.env);
    if (saved.kind !== 'found') throw new Error(saved.kind);
    const savedText = saved.blocks.at(-1)?.text ?? '';
    for (const shown of [out, readFileSync(reportFile, 'utf8'), savedText]) {
      expect(shown).toContain(index);
      expect(shown).toContain(week);
      expect(shown).toContain(since);
    }
  });

  test('another session’s run (--session) is not the running session: no walk shortcut', async () => {
    const w = await world();
    const calls: ReadChainCostInput[] = [];
    await status(w, at(1), costing(1, calls), {sessionId: SESSION});
    expect(calls[0]?.startIsRunningSession).toBe(true);
    const other = {
      ...w,
      env: {...w.env, CLAUDE_CODE_SESSION_ID: 'someone-else'},
    };
    await status(other, at(2), costing(1, calls), {sessionId: SESSION});
    expect(calls[1]?.startIsRunningSession).toBe(false);
  });

  test('a reader that throws: UNKNOWN lines, and the block is still printed whole', async () => {
    const w = await world();
    const out = await status(w, at(1), () =>
      Promise.reject(new Error('disk on fire')),
    );
    expect(out).toContain(
      "- **Chain cost this week:** UNKNOWN: measuring the chain's cost threw: disk on fire",
    );
    expect(out).toContain(
      "- **Chain cost since your usage reset:** could not check for a mid-week reset: measuring the chain's cost threw: disk on fire",
    );
    expect(out).not.toContain('$0');
    expect(block(out).trimEnd().split('\n').at(-1)).toBe(PART_ONE_SEPARATOR);
  });
});

// ---------------------------------------------------------------------------
// D8: the trim guard holds both cost lines volatile, and only them
// ---------------------------------------------------------------------------

describe('the trim guard (D8)', () => {
  test('both cost lines normalize to the volatile value; the index does not', () => {
    for (const label of [CHAIN_COST_WEEK_LABEL, CHAIN_COST_SINCE_RESET_LABEL]) {
      expect(
        normalizeBlockLine(`- **${label}:** $1.00 at API list price`),
      ).toBe(`- **${label}:** ${VOLATILE_VALUE}`);
    }
    expect(normalizeBlockLine('- **Session chain index:** 29')).toBe(
      '- **Session chain index:** 29',
    );
  });

  test('a pasted block whose cost differs from the saved one passes; a changed index does not', async () => {
    const w = await world();
    const out = await status(w, at(1), costing(10));
    const saved = readStatusBlocks(SESSION, w.env);
    const decide = (message: string) =>
      decideTrimGuard({
        agentId: null,
        braked: false,
        lastAssistantMessage: `${message}\n\n## Deviations\n\n- none`,
        saved,
        sessionId: SESSION,
        stopHookActive: false,
      }).action;
    expect(decide(block(out))).toBe('pass');
    // The session spent between the saved run and the paste.
    const spent = block(out)
      .replace('$10.00 at API list price, 2', '$12.34 at API list price, 2')
      .replace(
        '$5.00 at API list price, since',
        '$6.17 at API list price, since',
      );
    expect(spent).not.toBe(block(out));
    expect(decide(spent)).toBe('pass');
    // Control: the index is not volatile, so an edited one is caught.
    const renumbered = block(out).replace(
      '**Session chain index:** 1 (',
      '**Session chain index:** 2 (',
    );
    expect(renumbered).not.toBe(block(out));
    expect(decide(renumbered)).toBe('block');
    // Control: deleting a cost line is still caught.
    const cut = block(out)
      .split('\n')
      .filter((line) => !line.includes(CHAIN_COST_WEEK_LABEL))
      .join('\n');
    expect(decide(cut)).toBe('block');
  });
});

// ---------------------------------------------------------------------------
// D9: the cost changes nothing about the report delta
// ---------------------------------------------------------------------------

describe('report deltas (D9)', () => {
  test('two runs differing only in the cost: the same snapshot items, the same block apart from the cost lines', async () => {
    const w = await world();
    const first = await status(w, at(1), costing(10));
    const second = await status(w, at(1), costing(99.99));
    const snapshots = readReportSnapshots(SESSION, w.env);
    if (snapshots.kind !== 'found') throw new Error(snapshots.kind);
    const [a, b] = snapshots.snapshots.slice(-2);
    expect(a?.items).toBeDefined();
    expect(Object.keys(a?.items ?? {}).length).toBeGreaterThan(0);
    expect(b?.items).toEqual(a?.items ?? {});
    const withoutCost = (out: string) =>
      block(out)
        .split('\n')
        .filter((line) => !line.includes('**Chain cost'))
        .join('\n');
    expect(first).not.toBe(second);
    expect(withoutCost(second)).toBe(withoutCost(first));
    // The block digests agree too: a reply holding either block shows both.
    expect(b?.block).toEqual(a?.block ?? null);
  });
});

// ---------------------------------------------------------------------------
// D6: not a SessionModel field, so `thread inbox --json` never carries it
// ---------------------------------------------------------------------------

describe('thread inbox --json (D6)', () => {
  test('after a thread status run that showed the lines, the inbox JSON has neither the input nor its words', async () => {
    const w = await world();
    const out = await status(w, at(1), costing(10));
    expect(out).toContain(CHAIN_COST_WEEK_LABEL);
    const inbox = await readInbox({
      cwd: w.repo,
      days: 30,
      env: w.env,
      now: at(2),
      repo: null,
    });
    if (inbox.kind !== 'read') throw new Error(inbox.reason);
    const json = JSON.stringify(inboxJson(inbox.read));
    // The session is listed, with its model, so the check is not vacuous.
    expect(json).toContain(SESSION);
    expect(json).toContain('"model":{');
    for (const word of [
      'chainFooter',
      'indexUnknownReason',
      'sinceReset',
      CHAIN_INDEX_LABEL,
      CHAIN_COST_WEEK_LABEL,
      CHAIN_COST_SINCE_RESET_LABEL,
      'API list price',
    ]) {
      expect(json).not.toContain(word);
    }
  });
});
