#!/usr/bin/env bun
/**
 * home-base-6xvia.1: the negative controls of the chain-cost tests
 * (tests/thread-chain-cost.test.ts) and of estimateTranscriptCost's sinceMs
 * (tests/session-cost.test.ts); home-base-6xvia.2 added the status block
 * footer's (tests/thread-chain-footer.test.ts). Each control breaks one behaviour, runs the
 * test that must catch it (it must fail), restores the file and runs the test
 * again (it must pass). Run from pkg/justin-sdk:
 * `bun run test:chain-cost:controls`.
 */

import {spawnSync} from 'node:child_process';
import {readFileSync, writeFileSync} from 'node:fs';

interface Edit {
  /** Replace every copy, not only the first. */
  all?: boolean;
  find: string;
  replace: string;
}

interface Control {
  edits: Edit[];
  file: string;
  name: string;
  test: string;
  testName: string;
}

const CHAIN_COST = 'src/thread/chain-cost.ts';
const CHAIN_COMMAND = 'src/thread/chain-command.ts';
const SESSION_COST = 'src/session-cost.ts';
const CHAIN_TEST = 'tests/thread-chain-cost.test.ts';
const SESSION_TEST = 'tests/session-cost.test.ts';
const RESET_TEST = 'tests/claude-usage-mid-week-reset.test.ts';

const ZERO_WEEK =
  "{kind: 'known', byModel: [], chainName: null, members: [], sessionsCounted: 0, sessionsInChain: 0, usd: 0, window: {readingAt: '', readingPct: 0, resetMs: 0, source: 'live.json', startMs: 0}}";

const CONTROLS: Control[] = [
  {
    edits: [
      {
        find: 'if (request.atMs < sinceMs) continue;',
        replace: 'if (request.atMs <= sinceMs) continue;',
      },
    ],
    file: SESSION_COST,
    name: 'sinceMs: > instead of >=',
    test: SESSION_TEST,
    testName: 'prices only requests at or after the start',
  },
  {
    edits: [{find: 'if (request.atMs < sinceMs) continue;', replace: ''}],
    file: SESSION_COST,
    name: 'sinceMs: the filter dropped',
    test: SESSION_TEST,
    testName: 'prices only requests at or after the start',
  },
  {
    edits: [
      {
        find: 'if (request.atMs < sinceMs) continue;',
        replace: 'if (request.atMs <= sinceMs) continue;',
      },
    ],
    file: SESSION_COST,
    name: 'chain: a request exactly at the start is left out (> for >=)',
    test: CHAIN_TEST,
    testName: 'before the start is excluded',
  },
  {
    edits: [{find: 'if (request.atMs < sinceMs) continue;', replace: ''}],
    file: SESSION_COST,
    name: 'chain: a request before the start is counted (filter dropped)',
    test: CHAIN_TEST,
    testName: 'before the start is excluded',
  },
  {
    edits: [
      {
        find: 'estimateTranscriptCostWindows(mainPath, starts)',
        replace:
          'estimateTranscriptCostWindows(mainPath, starts, {includeSubagents: false})',
      },
    ],
    file: CHAIN_COST,
    name: 'chain: the subagent transcripts are not priced',
    test: CHAIN_TEST,
    testName: 'a subagent transcript is included',
  },
  {
    edits: [
      {
        find: '    const stats = await readTranscriptRequests(file, requests);',
        replace:
          '    const own = new Map<string, CostRequest>();\n    const stats = await readTranscriptRequests(file, own);\n    for (const [key, value] of own) requests.set(`${file}:${key}`, value);',
      },
    ],
    file: SESSION_COST,
    name: 'chain: a request in both a main and a subagent file is counted twice',
    test: CHAIN_TEST,
    testName: 'counted once',
  },
  {
    edits: [{find: 'if (estimate.usd == null) {', replace: 'if (false) {'}],
    file: CHAIN_COST,
    name: 'chain: a model with no list price is not a lower bound',
    test: CHAIN_TEST,
    testName: 'no list price gives atLeast',
  },
  {
    edits: [
      {
        find: "if (found.status === 'not-found') {\n    return unknown(",
        replace:
          "if (found.status === 'not-found') {\n    return {kind: 'nothing', read: false};\n    void unknown(",
      },
    ],
    file: CHAIN_COST,
    name: 'chain: a missing transcript reads as nothing this week',
    test: CHAIN_TEST,
    testName: 'a missing transcript gives atLeast',
  },
  {
    edits: [
      {
        find: 'if (sessionId == null) {\n    return unknown(',
        replace:
          "if (sessionId == null) {\n    return {kind: 'nothing', read: false};\n    void unknown(",
      },
    ],
    file: CHAIN_COST,
    name: 'chain: a member with no sid: label reads as nothing this week',
    test: CHAIN_TEST,
    testName: 'no sid: label gives atLeast',
  },
  {
    edits: [{find: 'if (undatedRequests > 0) {', replace: 'if (false) {'}],
    file: CHAIN_COST,
    name: 'chain: undated requests are not a lower bound',
    test: CHAIN_TEST,
    testName: 'an undated request gives atLeast',
  },
  {
    edits: [
      {find: "if (walk.kind === 'incomplete') {", replace: 'if (false) {'},
    ],
    file: CHAIN_COST,
    name: 'chain: an incomplete walk is not a lower bound',
    test: CHAIN_TEST,
    testName: 'an incomplete walk gives atLeast',
  },
  {
    edits: [
      {
        find: 'skip(window.startMs) ? nothingUnread() : (cached[index] ?? null),',
        replace: '(cached[index] ?? null),',
      },
    ],
    file: CHAIN_COST,
    name: 'chain: a member with no file changed since the start is read anyway',
    test: CHAIN_TEST,
    testName: 'not read at all',
  },
  {
    edits: [
      {
        find: "      ? {\n          kind: 'unknown',\n          reason: week.kind === 'failed' ? week.reason : 'not measured',\n        }",
        replace: `      ? ${ZERO_WEEK}`,
      },
    ],
    file: CHAIN_COST,
    name: 'chain: an unreadable week reads as $0',
    test: CHAIN_TEST,
    testName: 'an unreadable week gives unknown',
  },
  {
    edits: [
      {
        find: "    sinceReset = {kind: 'weekUnknown', reason: week.reason};",
        replace: "    sinceReset = {kind: 'none', missing: [], used: []};",
      },
    ],
    file: CHAIN_COST,
    name: 'chain (E6b): an unknown week reads as no reset',
    test: CHAIN_TEST,
    testName: 'an unreadable week gives unknown',
  },
  {
    edits: [
      {
        find: '  } catch (error) {\n    return unknownChainCostRead(',
        replace:
          '  } catch (error) {\n    if (error instanceof Error) throw error;\n    return unknownChainCostRead(',
      },
    ],
    file: CHAIN_COST,
    name: 'chain: the entry point lets a throw escape',
    test: CHAIN_TEST,
    testName: 'anything thrown inside the entry point',
  },
  {
    edits: [
      {
        find: '  const cached =\n    readers.cache?.read(',
        replace: '  const cached = [] ??\n    readers.cache?.read(',
      },
    ],
    file: CHAIN_COST,
    name: 'cache: never hits',
    test: CHAIN_TEST,
    testName: 'an unchanged member is a hit',
  },
  {
    edits: [{find: 'stats[index]?.size ?? null,', replace: 'null,'}],
    file: 'src/thread/chain-cost-cache.ts',
    name: 'cache: the key leaves out the file size',
    test: CHAIN_TEST,
    testName: 'a file whose size changed is a miss',
  },
  {
    edits: [
      {
        find: '          : null,\n      );\n    },\n    write:',
        replace:
          "          : file == null\n            ? {kind: 'nothing' as const, read: true}\n            : null,\n      );\n    },\n    write:",
      },
    ],
    file: 'src/thread/chain-cost-cache.ts',
    name: 'cache: an unreadable (or missing) file reads as a hit of nothing',
    test: CHAIN_TEST,
    testName: 'an unreadable cache entry is read again',
  },
  {
    edits: [
      {
        find: '    if (cost != null) {\n      fields.push(\n        costField(',
        replace: '    if (false) {\n      fields.push(\n        costField(',
      },
    ],
    file: CHAIN_COMMAND,
    name: '--cost: no line under each session',
    test: CHAIN_TEST,
    testName: 'each session gets a line',
  },
  {
    edits: [
      {
        find: '    if (cost != null) {\n      fields.push(\n        costField(\n          cost,',
        replace:
          "    if (true) {\n      fields.push(\n        cost == null ? {label: 'This week', value: 'n/a'} : costField(\n          cost,",
      },
    ],
    file: CHAIN_COMMAND,
    name: 'without --cost: the listing gains a line',
    test: CHAIN_TEST,
    testName: 'without --cost the listing is exactly',
  },
  // ---- home-base-z2ynt.5 E5: --cost's Today ----
  {
    edits: [
      {
        find: '    if (options.today != null && !allTime) {',
        replace: '    if (false) {',
      },
    ],
    file: CHAIN_COMMAND,
    name: '--cost (E5): no Today line under each session',
    test: CHAIN_TEST,
    testName: '--cost adds Today',
  },
  {
    edits: [
      {
        find: '  if (today != null) fields.push(todayField(today));',
        replace: '',
      },
    ],
    file: CHAIN_COMMAND,
    name: '--cost (E5): no Today line in the summary',
    test: CHAIN_TEST,
    testName: '--cost adds Today',
  },
  {
    edits: [
      {
        find: 'subagents included, from the start of the current weekly window',
        replace: 'from the start of the week',
      },
    ],
    file: 'src/thread/command.ts',
    name: '--help: the COST paragraph loses its window and subagents',
    test: CHAIN_TEST,
    testName: '--help documents --cost',
  },
  // ---- home-base-6xvia.3: the mid-week reset rule (D11) ----
  ...(
    [
      [
        'before.pct - after.pct >= MID_WEEK_RESET_MIN_DROP',
        'before.pct - after.pct >= 0',
        'reset: any non-rise is a drop',
        'no drop gives none',
      ],
      [
        'Math.abs(before.resetMs - after.resetMs) <= SAME_WINDOW_TOLERANCE_MS',
        'true',
        'reset: a moved reset still counts',
        'a scheduled reset',
      ],
      [
        '    readings.push(...historyReadings(history));',
        '',
        'reset: the statusline history is not merged',
        'join one source to the other',
      ],
      [
        'export const MID_WEEK_RESET_MIN_DROP = 10;',
        'export const MID_WEEK_RESET_MIN_DROP = 9;',
        'reset: a drop of 9 counts',
        'a drop of 9 gives none',
      ],
      [
        '      found = {after, before, startMs: before.atMs};',
        '      found ??= {after, before, startMs: before.atMs};',
        'reset: the first drop wins',
        'two drops give the latest',
      ],
      [
        '        reading.atMs >= week.startMs &&',
        '',
        'reset: readings before the week are used',
        'just before the week began',
      ],
      [
        "  if (samples.kind === 'failed')\n    return {kind: 'unknown', reason: samples.reason};",
        "  if (samples.kind === 'failed')\n    return {kind: 'none', missing: [], used: []};",
        'reset: an unreadable source reads as none',
        'an unreadable source with no other',
      ],
      [
        "  if (samples.kind === 'missing') missing.push(samples.path);",
        "  if (samples.kind === 'missing') return {kind: 'unknown', reason: 'missing'};",
        'reset: one missing source makes it unknown',
        'one source missing while the other reads',
      ],
      // home-base-z2ynt.5 E6b: no file, or no reading this week, is none.
      [
        '  // home-base-z2ynt.5 E6b: no file and no reading this week both mean no drop',
        "  if (used.length === 0) return {kind: 'unknown', reason: 'neither exists'};\n  // home-base-z2ynt.5 E6b: no file and no reading this week both mean no drop",
        'reset (E6b): no source at all reads as could not check',
        'neither source existing gives none',
      ],
      [
        '  let found: MidWeekReset | null = null;',
        "  if (inWeek.length === 0) return {kind: 'unknown', reason: 'no reading'};\n  let found: MidWeekReset | null = null;",
        'reset (E6b): no reading this week reads as could not check',
        'no reading inside the week gives none',
      ],
    ] as const
  ).map(
    ([find, replace, name, testName]): Control => ({
      edits: [{find, replace}],
      file: 'src/claude-usage-week.ts',
      name,
      test: RESET_TEST,
      testName,
    }),
  ),
  // ---- home-base-6xvia.3: one read, since the reset, all time, the walk (D7, D10, D11) ----
  ...(
    [
      [
        CHAIN_COST,
        '      priced = await readers.price(\n        mainPath,\n        missed.map(({window}) => window.startMs),\n      );',
        '      priced = [\n        ...(await readers.price(mainPath, missed.slice(0, 1).map(({window}) => window.startMs))),\n        ...(await readers.price(mainPath, missed.slice(1).map(({window}) => window.startMs))),\n      ];',
        'one read: each window read apart',
        'read once for the week and the time since',
      ],
      [
        CHAIN_COST,
        "    sinceReset = {kind: 'couldNotCheck', reason: reset.reason};",
        "    sinceReset = {kind: 'none', missing: [], used: []};",
        'since reset: an unreadable reset reads as none',
        'could not be looked for gives couldNotCheck',
      ],
      [
        'src/thread/chain-cost-cache.ts',
        'file.windows.find((window) => window.startMs === startMs)',
        'file.windows.find(() => true)',
        'cache: an entry for another start is a hit',
        'another reset start is a miss',
      ],
      // ---- home-base-z2ynt.5 E1: one entry per (member, window start) ----
      [
        'src/thread/chain-cost-cache.ts',
        '      return starts.map((startMs) =>\n        file?.filesKey === filesKey',
        '      const all = starts.every((one) => file?.windows.some((window) => window.startMs === one) === true);\n      return starts.map((startMs) =>\n        all && file?.filesKey === filesKey',
        'cache (E1): one entry for the whole set of starts, so a new day misses every window',
        'a new day re-reads only the member',
      ],
      [
        CHAIN_COST,
        '    {startMs: day.startMs, words: TODAY_WORDS},',
        '    {startMs: day.startMs - 1, words: TODAY_WORDS},',
        'today (E1): the window starts a millisecond before midnight',
        'a new day re-reads only the member',
      ],
      [
        CHAIN_COST,
        '  const startMs = wallMidnight - offsetAt(guess);',
        '  const startMs = wallMidnight - offsetAt(nowMs);',
        "localDayOf (E1): midnight from now's offset, wrong on a daylight-time day",
        'the daylight-time change',
      ],
      [
        CHAIN_COST,
        '  const startMs = wallMidnight - offsetAt(guess);',
        '  const startMs = wallMidnight;',
        'localDayOf (E1): midnight in UTC, not the local zone',
        'Los Angeles: 2026-12-04 starts at 08:00Z',
      ],
      // ---- home-base-z2ynt.5 E2: the chain's start ----
      [
        CHAIN_COST,
        '    .filter((at): at is string => at != null)\n    .sort();',
        '    .filter((at): at is string => at != null);',
        'chain start (E2): the first line, not the earliest',
        'known: the earliest dated line of the first session',
      ],
      [
        CHAIN_COST,
        '  const first = walk.members[0];',
        '  const first = walk.members[walk.startIndex];',
        "chain start (E2): the start bead's log, not the first session's",
        'known: the earliest dated line of the first session',
      ],
      [
        CHAIN_COST,
        "    problem: dated.length === 0 ? 'no line of its message log is dated' : null,",
        '    problem: null,',
        'chain start (E2): an undated log loses its reason',
        'unknown: said with the reason',
      ],
      [
        CHAIN_COMMAND,
        'if (sinceReset != null) fields.push(...sinceResetFields(sinceReset));',
        '',
        '--cost: the since-reset line is left out',
        'shows the since-reset total',
      ],
      [
        SESSION_COST,
        '    if (sinceMs != null) {',
        '    if (true) {',
        'all time: undated requests are dropped',
        'every request counts, whatever its date',
      ],
      [
        CHAIN_COST,
        'startMs != null && newestMs < startMs',
        'newestMs < (startMs ?? Number.POSITIVE_INFINITY)',
        'all time: an old member is skipped',
        'every request counts, whatever its date',
      ],
      [
        CHAIN_COMMAND,
        '    if (options.allTime === true) {\n      return {',
        "    if (options.allTime === true && options.readWeek?.(0).kind === 'ok') {\n      return {",
        '--all-time: the week is read first',
        'reads no week',
      ],
      [
        'src/thread/chain-walk.ts',
        '      options.skipReverseSearchFromStart === true &&',
        '      false &&',
        'walk: the option is ignored',
        'never calls the reverse reader',
      ],
      [
        CHAIN_COST,
        'running && startHasNoHandoffMark(readers, input.beadId),',
        'running,',
        'walk: a handed-off start skips the search',
        'a handed-off start bead still searches',
      ],
      [
        'src/thread/chain-walk.ts',
        '      options.skipReverseSearchFromStart === true &&',
        '      options.skipReverseSearchFromStart !== false &&',
        'walk: the option is on by default',
        'without the option, nothing changes',
      ],
    ] as const
  ).map(
    ([file, find, replace, name, testName]): Control => ({
      edits: [{find, replace}],
      file,
      name,
      test: CHAIN_TEST,
      testName,
    }),
  ),
];

/**
 * home-base-6xvia.2's controls: the footer's wording and place in Part 1 (D5,
 * D6, D11), its one read per `thread status` run, the trim guard's volatile
 * cost lines (D8), the report delta (D9) and `thread inbox --json` (D6).
 */
function footerControls(): Control[] {
  const PART_ONE = 'src/thread/part-one.ts';
  const SESSION_REPORT = 'src/thread/session-report.ts';
  const TRIM_GUARD = 'src/thread/trim-guard.ts';
  const SESSION_INBOX = 'src/thread/session-inbox.ts';
  const FOOTER_TEST = 'tests/thread-chain-footer.test.ts';
  const control = (
    file: string,
    edits: Edit[],
    name: string,
    testName: string,
  ): Control => ({edits, file, name, test: FOOTER_TEST, testName});
  return [
    control(
      PART_ONE,
      [{find: 'return `${handoff + 1}`;', replace: 'return `${handoff}`;'}],
      'footer: the index drops the +1',
      // `-t` is a pattern: no brackets.
      'a named chain:',
    ),
    control(
      PART_ONE,
      [{find: 'return `${handoff + 1}`;', replace: 'return `${handoff}`;'}],
      'footer: the index drops the +1 (the Session line check)',
      'the index equals the Session line',
    ),
    control(
      PART_ONE,
      [
        {
          find: "if (handoff == null) return '1 (no handoff or compaction yet)';",
          replace: "if (handoff == null) return '1';",
        },
      ],
      'footer: the first-session wording dropped',
      'a first session: 1, with no handoff or compaction yet',
    ),
    control(
      PART_ONE,
      [
        {
          find: "  return chain == null || chain === '' ? CHAIN_UNNAMED : chain;",
          replace: "  return chain ?? '';",
        },
      ],
      'footer (E3): an unnamed chain shows nothing, not "unnamed"',
      'an unnamed chain:',
    ),
    control(
      PART_ONE,
      [
        {
          find: "  if (start.kind === 'unknown') return `unknown (${start.reason})`;",
          replace: "  if (start.kind === 'unknown') return 'unknown';",
        },
      ],
      'footer (E2): an unknown start loses its reason',
      'unknown: said in words, with the reason',
    ),
    control(
      PART_ONE,
      [
        {
          find: 'return `unknown (${unknownReason ?? INDEX_UNKNOWN_DEFAULT})`;',
          replace: "return 'unknown';",
        },
      ],
      'footer: the unknown index loses its reason',
      'is unknown, with the readers',
    ),
    control(
      PART_ONE,
      [
        {
          find: '    `at least ${chainCostUsdText(cost.usd)} (',
          replace: '    `${chainCostUsdText(cost.usd)} (',
        },
      ],
      'footer: a lower bound printed as an exact figure',
      'at least: the lower bound, the sessions not counted',
    ),
    control(
      PART_ONE,
      [
        {
          find: '  const sessions = plural(cost.sessionsCounted, ',
          replace: '  const sessions = plural(cost.sessionsInChain, ',
        },
      ],
      'footer (E3): the sessions counted are the whole chain, not those with a request',
      'known: the dollars to the cent and the sessions with a request',
    ),
    control(
      PART_ONE,
      [
        {
          find: "if (cost.kind === 'unknown') return [`UNKNOWN: ${cost.reason}`];",
          replace:
            "if (cost.kind === 'unknown') return ['$0.00 at API list price'];",
        },
      ],
      'footer: an unknown week printed as $0',
      'unknown: UNKNOWN with the reason, never',
    ),
    control(
      PART_ONE,
      [
        {
          find: "    case 'none':\n    case 'weekUnknown':\n      return null;",
          replace:
            "    case 'none':\n      return ['no reset'];\n    case 'weekUnknown':\n      return null;",
        },
      ],
      'footer: the since-reset line shown when no reset was found',
      'none: no line; could not check',
    ),
    control(
      PART_ONE,
      [
        {
          find: "    case 'none':\n    case 'weekUnknown':\n      return null;",
          replace:
            "    case 'none':\n      return ['no reset'];\n    case 'weekUnknown':\n      return null;",
        },
      ],
      'footer: the since-reset line shown when no reset was found (Part 1)',
      'the reset line: none and the week unknown leave it out',
    ),
    control(
      PART_ONE,
      [
        {
          find: "    case 'none':\n    case 'weekUnknown':\n      return null;",
          replace:
            "    case 'none':\n      return null;\n    case 'weekUnknown':\n      return ['the week is unknown'];",
        },
      ],
      'footer (E6b): the since-reset line shown when the week is unknown',
      'the week unknown: no line',
    ),
    control(
      PART_ONE,
      [
        {
          find: 'return [`could not check for a mid-week reset: ${since.reason}`];',
          replace: 'return null;',
        },
      ],
      'footer: a reset that could not be looked for is left out',
      'could not check: said, never left out',
    ),
    control(
      PART_ONE,
      [
        {
          find: '  if (input.chainFooter != null) {\n    gitFields.push(\n      ...chainFooterFields(input.chainFooter, sessionMarks, timeZone),',
          replace:
            "  if (true) {\n    gitFields.push(\n      ...chainFooterFields(input.chainFooter ?? {cost: {chain: {index: {kind: 'unknown', reason: 'absent'}, name: null, start: {kind: 'unknown', reason: 'absent'}}, sinceReset: {kind: 'none', missing: [], used: []}, sinceStart: {kind: 'unknown', reason: 'absent'}, today: {kind: 'unknown', reason: 'absent'}, week: {kind: 'unknown', reason: 'absent'}}, indexUnknownReason: null}, sessionMarks, timeZone),",
        },
      ],
      'footer: the lines rendered when the input is absent',
      'the input absent: none of the lines',
    ),
    control(
      PART_ONE,
      [
        {
          find: '  if (input.chainFooter != null) {\n    gitFields.push(',
          replace: '  if (input.chainFooter != null) {\n    gitFields.unshift(',
        },
      ],
      'footer: the lines placed at the top of the group, not after Commits',
      'its six nested lines, in order, right after Commits this session',
    ),
    control(
      PART_ONE,
      [
        {
          find: '  lines.push(\n    chainLine(CHAIN_COST_TODAY_LABEL, chainCostFigureValue(cost.today)),\n  );',
          replace: '',
        },
      ],
      'footer (E3): the today line left out',
      'its six nested lines, in order, right after Commits this session',
    ),
    control(
      PART_ONE,
      [
        {
          find: '      chainCostFigureValue(cost.sinceStart, CHAIN_COST_ALL_TIME_WHY_COMMAND),',
          replace:
            '      chainCostFigureValue(cost.week, CHAIN_COST_ALL_TIME_WHY_COMMAND),',
        },
      ],
      "footer (E3): since start shows the week's figure",
      'its six nested lines, in order, right after Commits this session',
    ),
    // home-base-z2ynt.5 E3: "Session chain:" is shorter than "Commits this
    // session:", so dropping the filter alone moves nothing. The control
    // lengthens the label too: the filter must hold it out of the column.
    control(
      PART_ONE,
      [
        {
          find: "export const CHAIN_LABEL = 'Session chain';",
          replace:
            "export const CHAIN_LABEL = 'Session chain, a label longer than the column';",
        },
        {
          find: '    .filter((entry) => !CHAIN_FOOTER_LABELS.has(entry.label))\n',
          replace: '',
        },
      ],
      'footer: a long Session chain label widens the ANSI label column of every line',
      'does not move the label column',
    ),
    control(
      SESSION_REPORT,
      [
        {
          find: '      chainFooter,\n      delta: {...delta, compact: false},',
          replace: '      delta: {...delta, compact: false},',
        },
      ],
      'footer: the report file built without the footer',
      'one read per run, for the session bead',
    ),
    control(
      SESSION_REPORT,
      [
        {
          find: 'startIsRunningSession: input.own,',
          replace: 'startIsRunningSession: true,',
        },
      ],
      'footer: another session’s run takes the running-session walk shortcut',
      'is not the running session: no walk shortcut',
    ),
    control(
      SESSION_REPORT,
      [
        {
          find: '      // readChainCost never throws; a reader passed in by a caller might.',
          replace: '      throw error;',
        },
      ],
      'footer: a reader that throws breaks the block',
      'a reader that throws: UNKNOWN lines',
    ),
    control(
      SESSION_REPORT,
      [
        {
          find: '      items: view.snapshot,',
          replace:
            "      items: {...view.snapshot, cost: blockText.includes('$10.00') ? 'ten' : 'other'},",
        },
      ],
      'footer: the cost leaks into the report snapshot items (D9)',
      'two runs differing only in the cost',
    ),
    // home-base-z2ynt.5 E4: the four cost labels are volatile, and only they.
    ...(
      [
        ['|Cost since start|', '|', 'Cost since start'],
        ['|Cost this week|', '|', 'Cost this week'],
        ['|Cost since usage reset|', '|', 'Cost since usage reset'],
        ['|Cost today)', ')', 'Cost today'],
      ] as const
    ).flatMap(([find, replace, label]) => [
      control(
        TRIM_GUARD,
        [{find, replace}],
        `trim guard (E4): ${label} not volatile`,
        'each of the four cost lines normalizes',
      ),
      control(
        TRIM_GUARD,
        [{find, replace}],
        `trim guard (E4): ${label} not volatile (a pasted block)`,
        'a pasted block whose cost differs from the saved one passes',
      ),
    ]),
    control(
      TRIM_GUARD,
      [{find: '|Cost today)', replace: '|Cost today|Index)'}],
      'trim guard: the index made volatile',
      'a changed index does not',
    ),
    control(
      TRIM_GUARD,
      [{find: '|Cost today)', replace: '|Cost today|Chain cost this week)'}],
      'trim guard: an old label kept volatile',
      'the old labels are gone',
    ),
    control(
      SESSION_INBOX,
      [
        {
          find: '              ...row.loaded.model,\n              log:',
          replace:
            '              ...row.loaded.model,\n              chainFooter: {indexUnknownReason: null},\n              log:',
        },
      ],
      'inbox --json: the footer made a field of each session model',
      'the inbox JSON has neither the input nor its words',
    ),
  ];
}

/**
 * home-base-z2ynt.5 E6's controls: the summary file's atomic write, its
 * reader, its lock, a throw inside a refresh, and the untracked kind
 * (tests/thread-chain-cost-summary.test.ts).
 */
function summaryControls(): Control[] {
  const SUMMARY = 'src/thread/chain-cost-summary.ts';
  const SUMMARY_READ = 'src/thread/chain-cost-summary-read.ts';
  const SUMMARY_TEST = 'tests/thread-chain-cost-summary.test.ts';
  return (
    [
      [
        '    writeFileSync(temp, `${JSON.stringify(summary)}\\n`);\n    renameSync(temp, path);',
        '    writeFileSync(path, `${JSON.stringify(summary)}\\n`);',
        'summary: written in place, not through a temporary file and a rename',
        'a hard link to the old file keeps the old bytes',
      ],
      [
        "    if (isRecord(error) && error.code === 'ENOENT') {",
        '    if (false) {',
        'reader: no file reads as unreadable, not missing',
        'no file is missing',
      ],
      [
        "  if (!isRecord(value) || value.schema !== CHAIN_COST_SUMMARY_SCHEMA) {\n    return {kind: 'missing', path};",
        "  if (!isRecord(value) || value.schema !== CHAIN_COST_SUMMARY_SCHEMA) {\n    return {kind: 'unreadable', path, reason: 'another schema'};",
        'reader: another schema reads as unreadable, not missing',
        'a file of another schema is missing',
      ],
      [
        '  if (!isRecord(value) || value.schema !== CHAIN_COST_SUMMARY_SCHEMA) {',
        '  if (!isRecord(value)) {',
        'reader: another schema is read as this one',
        'a file of another schema is missing',
      ],
      [
        '  return problem == null\n',
        '  return problem == null || true\n',
        'reader: a broken figure reads as ok',
        'a file that is not JSON, or of this schema with a broken figure',
      ],
      [
        "  if (ageMs <= SUMMARY_LOCK_STALE_MS) return {kind: 'held'};\n",
        '',
        'lock: a held lock is taken over',
        'a held lock: the refresh returns at once',
      ],
      [
        "  if (ageMs <= SUMMARY_LOCK_STALE_MS) return {kind: 'held'};",
        "  if (ageMs >= 0) return {kind: 'held'};",
        'lock: an abandoned lock is never taken',
        'a lock older than 2 minutes is abandoned',
      ],
      [
        'export const SUMMARY_LOCK_STALE_MS = 2 * 60 * 1000;',
        'export const SUMMARY_LOCK_STALE_MS = 10 * 60 * 1000;',
        'lock: abandoned after 10 minutes, not 2',
        'a lock older than 2 minutes is abandoned',
      ],
      [
        "  } catch (error) {\n    return {kind: 'failed', reason: errorText(error)};",
        "  } catch (error) {\n    if (error instanceof Error) throw error;\n    return {kind: 'failed', reason: errorText(error)};",
        'refresh: a throw escapes',
        'writes nothing, does not escape, and releases the lock',
      ],
      [
        '    } finally {\n      lock.release();',
        "    } finally {\n      writeFileSync(path, '{}');\n      lock.release();",
        'refresh: a throw leaves a file behind',
        'writes nothing, does not escape, and releases the lock',
      ],
      [
        "        summary = {...base, kind: 'untracked', reason: bead.reason};",
        "        summary = {...base, kind: 'unknown', reason: bead.reason};",
        'refresh: a session with no bead is unknown, not untracked',
        'a session with no session bead gets an untracked summary',
      ],
      [
        "            read.week.kind === 'unknown'\n              ? null",
        "            read.week.kind === 'unknown'\n              ? {resetMs: 0, startMs: 0}",
        'refresh: an unknown week is written as a week',
        'an unknown read gives UNKNOWN figures',
      ],
    ] as const
  ).map(
    ([find, replace, name, testName]): Control => ({
      edits: [{find, replace}],
      // The reader and the lock's age limit moved to the light module
      // (home-base-z2ynt.6); the refresher stayed.
      file:
        name.startsWith('reader:') || name.includes('10 minutes')
          ? SUMMARY_READ
          : SUMMARY,
      name,
      test: SUMMARY_TEST,
      testName,
    }),
  );
}

// home-base-6xvia.2: the status block's footer (tests/thread-chain-footer.test.ts).
CONTROLS.push(...footerControls());
// home-base-z2ynt.5 E6: the statusline's summary file.
CONTROLS.push(...summaryControls());
// home-base-z2ynt.8: each cache version has its own file.
CONTROLS.push({
  edits: [
    {
      find: '      ? join(dir, memberCacheFileName(sessionId, version))',
      replace: '      ? join(dir, `${sessionId}.json`)',
    },
  ],
  file: 'src/thread/chain-cost-cache.ts',
  name: 'cache (z2ynt.8): every version shares one file',
  test: 'tests/thread-chain-cost-cache-version.test.ts',
  testName: 'each keeps its own hit',
});

interface Run {
  failed: number;
  passed: number;
  text: string;
}

function runTest(test: string, testName: string): Run {
  const run = spawnSync('bun', ['test', test, '-t', testName], {
    encoding: 'utf8',
  });
  const text = `${run.stdout}${run.stderr}`;
  const count = (word: string): number => {
    const line = text
      .split('\n')
      .find((entry) => new RegExp(`^\\s*\\d+ ${word}$`, 'u').test(entry));
    return line == null ? 0 : Number.parseInt(line.trim(), 10);
  };
  const failedLines = text
    .split('\n')
    .filter((line) => line.startsWith('(fail)'))
    .map((line) => `      ${line}`)
    .join('\n');
  return {
    failed: count('fail'),
    passed: count('pass'),
    text: `${count('pass')} pass, ${count('fail')} fail${failedLines === '' ? '' : `\n${failedLines}`}`,
  };
}

const HELP = `bun run test:chain-cost:controls   (from pkg/justin-sdk)

The negative controls of home-base-6xvia.1 (a chain's dollars this usage
week, and estimateTranscriptCost's sinceMs). Each control breaks one
behaviour, runs the test that must catch it (it must fail), restores the file
and runs the test again (it must pass). It refuses a dirty tree, so a restore
can never overwrite work, and it restores every file it touched in a finally.
Exit 0 every control caught and restored · 1 a control was not caught, did
not apply, or its restored run failed · 2 refused (a dirty tree).
--check applies every control's edits in memory only and names those that
no longer apply: no file is written and no test runs.
--only <text> runs only the controls whose name contains <text>.
--help prints this and does nothing else.`;

/** The tree's uncommitted changes under this package, or null when clean. */
function dirtyTree(): null | string {
  const status = spawnSync('git', ['status', '--porcelain', '--', '.'], {
    encoding: 'utf8',
  });
  if (status.status !== 0) {
    const why = status.stderr.trim();
    return `git status failed: ${why === '' ? `exit ${String(status.status)}` : why}`;
  }
  return status.stdout.trim() === '' ? null : status.stdout.trim();
}

function applyEdits(text: string, edits: readonly Edit[]): null | string {
  let out = text;
  for (const edit of edits) {
    if (!out.includes(edit.find)) return null;
    out =
      edit.all === true
        ? out.replaceAll(edit.find, edit.replace)
        : out.replace(edit.find, edit.replace);
  }
  return out;
}

function main(): number {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log(HELP);
    return 0;
  }
  if (process.argv.includes('--check')) {
    // Applies each control's edits in memory only: no file written, no test run.
    const stale = CONTROLS.filter(
      (control) =>
        applyEdits(readFileSync(control.file, 'utf8'), control.edits) == null,
    );
    for (const control of stale) console.log(`NOT APPLIED ${control.name}`);
    console.log(
      `${CONTROLS.length - stale.length} of ${CONTROLS.length} controls apply.`,
    );
    return stale.length === 0 ? 0 : 1;
  }
  const dirty = dirtyTree();
  if (dirty != null) {
    console.error(
      `chain-cost-controls: refused, the tree is not clean (commit first, so a restore cannot lose work):\n${dirty}`,
    );
    return 2;
  }
  const onlyAt = process.argv.indexOf('--only');
  const only = onlyAt === -1 ? null : (process.argv[onlyAt + 1] ?? '');
  const chosen =
    only == null
      ? CONTROLS
      : CONTROLS.filter((control) => control.name.includes(only));
  const originals = new Map<string, string>();
  let bad = 0;
  try {
    for (const control of chosen) {
      const original =
        originals.get(control.file) ?? readFileSync(control.file, 'utf8');
      originals.set(control.file, original);
      const broken = applyEdits(original, control.edits);
      if (broken == null) {
        console.log(`NOT APPLIED ${control.name}: a line was not found\n`);
        bad += 1;
        continue;
      }
      writeFileSync(control.file, broken);
      let brokenRun: Run;
      try {
        brokenRun = runTest(control.test, control.testName);
      } finally {
        writeFileSync(control.file, original);
      }
      const restored = runTest(control.test, control.testName);
      const caught = brokenRun.failed > 0;
      const clean = restored.failed === 0 && restored.passed > 0;
      if (!caught || !clean) bad += 1;
      console.log(
        `${caught && clean ? 'CAUGHT' : 'NOT CAUGHT'} ${control.name}\n  broken:   ${brokenRun.text}\n  restored: ${restored.text}\n`,
      );
    }
  } finally {
    for (const [file, text] of originals) writeFileSync(file, text);
  }
  console.log(
    bad === 0
      ? `All ${chosen.length} controls caught and restored.`
      : `${bad} of ${chosen.length} controls failed.`,
  );
  return bad === 0 ? 0 : 1;
}

process.exit(main());
