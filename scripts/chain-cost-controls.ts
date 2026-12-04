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
        find: 'if (starts.every(skip)) return starts.map(nothingUnread);',
        replace: '',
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
        all: true,
        find: "if (week.kind === 'failed') return unknownWeek(week.reason);",
        replace: `if (week.kind === 'failed') return {sinceReset: {kind: 'none', missing: [], used: []}, week: ${ZERO_WEEK}};`,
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
        find: "    const reason = `measuring the chain's cost threw: ${message(error)}`;",
        replace:
          "    if (error instanceof Error) throw error;\n    const reason = `measuring the chain's cost threw: ${message(error)}`;",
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
        find: 'const cached = readers.cache?.read(sessionId, key) ?? null;',
        replace: 'const cached = null as MemberWeekCost | null;',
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
        find: '        // Missing, unreadable or not JSON: a miss, and the member is read.\n        return null;',
        replace: "        return [{kind: 'nothing', read: true}];",
      },
    ],
    file: 'src/thread/chain-cost-cache.ts',
    name: 'cache: an unreadable entry gives a value instead of a miss',
    test: CHAIN_TEST,
    testName: 'an unreadable cache entry is read again',
  },
  {
    edits: [
      {
        find: 'if (cost != null) fields.push(costField(cost, member.beadId, allTime));',
        replace: '',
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
        find: 'if (cost != null) fields.push(costField(cost, member.beadId, allTime));',
        replace:
          "fields.push(cost == null ? {label: 'This week', value: 'n/a'} : costField(cost, member.beadId, allTime));",
      },
    ],
    file: CHAIN_COMMAND,
    name: 'without --cost: the listing gains a line',
    test: CHAIN_TEST,
    testName: 'without --cost the listing is exactly',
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
        'priced = await readers.price(mainPath, starts);',
        'priced = [...(await readers.price(mainPath, starts.slice(0, 1))), ...(await readers.price(mainPath, starts.slice(1)))];',
        'one read: each window read apart',
        'read once for the week and the time since',
      ],
      [
        CHAIN_COST,
        "      sinceReset: {kind: 'couldNotCheck', reason: reset.reason},",
        "      sinceReset: {kind: 'none', missing: [], used: []},",
        'since reset: an unreadable reset reads as none',
        'could not be looked for gives couldNotCheck',
      ],
      [
        'src/thread/chain-cost-cache.ts',
        '    starts,\n',
        '    starts: starts.slice(0, 1),\n',
        'cache: the key leaves out the reset start',
        'another reset start is a miss',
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
      [
        {
          find: 'return `${handoff + 1}${of}`;',
          replace: 'return `${handoff}${of}`;',
        },
      ],
      'footer: the index drops the +1',
      // `-t` is a pattern: no brackets.
      'a named chain:',
    ),
    control(
      PART_ONE,
      [
        {
          find: 'return `${handoff + 1}${of}`;',
          replace: 'return `${handoff}${of}`;',
        },
      ],
      'footer: the index drops the +1 (the Session line check)',
      'the index equals the Session line',
    ),
    control(
      PART_ONE,
      [
        {
          find: 'return `1${of} (no handoff or compaction yet)`;',
          replace: 'return `1${of}`;',
        },
      ],
      'footer: the first-session wording dropped',
      'a first session: 1, with no handoff or compaction yet',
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
          find: 'return [`at least ${head}`, ...lowerBoundTail(membersNotCounted(cost))];',
          replace: 'return [head];',
        },
      ],
      'footer: a lower bound printed as an exact figure',
      'at least: the lower bound, the sessions not counted',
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
          find: "if (since.kind === 'none') return null;",
          replace: "if (since.kind === 'none') return ['no reset'];",
        },
      ],
      'footer: the since-reset line shown when no reset was found',
      'none: the line is left out',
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
      'none: the line is left out',
    ),
    control(
      PART_ONE,
      [
        {
          find: 'from.period === to.period ? from.time : `${from.time} ${from.period}`;',
          replace: 'from.time;',
        },
      ],
      'footer: the bracket drops the first period across noon',
      'the bracket across noon, and across midnight',
    ),
    control(
      PART_ONE,
      [
        {
          find: '  if (input.chainFooter != null) {\n    gitFields.push(\n      ...chainFooterFields(input.chainFooter, sessionMarks, timeZone),',
          replace:
            "  if (true) {\n    gitFields.push(\n      ...chainFooterFields(input.chainFooter ?? {cost: {sinceReset: {kind: 'none', missing: [], used: []}, week: {kind: 'unknown', reason: 'absent'}}, indexUnknownReason: null}, sessionMarks, timeZone),",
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
      'the three lines, in order, right after Commits this session',
    ),
    control(
      PART_ONE,
      [
        {
          find: '    .filter((entry) => !CHAIN_FOOTER_LABELS.has(entry.label))\n',
          replace: '',
        },
      ],
      'footer: the long labels widen the ANSI label column of every line',
      'the long footer labels do not move the label column',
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
    control(
      TRIM_GUARD,
      [{find: '|Chain cost this week|', replace: '|'}],
      'trim guard: Chain cost this week not volatile (D8)',
      'a pasted block whose cost differs from the saved one passes',
    ),
    control(
      TRIM_GUARD,
      [{find: '|Chain cost since your usage reset)', replace: ')'}],
      'trim guard: Chain cost since your usage reset not volatile (D8)',
      'a pasted block whose cost differs from the saved one passes',
    ),
    control(
      TRIM_GUARD,
      [
        {
          find: '|Chain cost this week|',
          replace: '|Chain cost this week|Session chain index|',
        },
      ],
      'trim guard: the index made volatile',
      'a changed index does not',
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

// home-base-6xvia.2: the status block's footer (tests/thread-chain-footer.test.ts).
CONTROLS.push(...footerControls());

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
  const dirty = dirtyTree();
  if (dirty != null) {
    console.error(
      `chain-cost-controls: refused, the tree is not clean (commit first, so a restore cannot lose work):\n${dirty}`,
    );
    return 2;
  }
  const originals = new Map<string, string>();
  let bad = 0;
  try {
    for (const control of CONTROLS) {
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
      ? `All ${CONTROLS.length} controls caught and restored.`
      : `${bad} of ${CONTROLS.length} controls failed.`,
  );
  return bad === 0 ? 0 : 1;
}

process.exit(main());
