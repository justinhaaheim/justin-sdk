#!/usr/bin/env bun
/**
 * Negative controls for tests/thread-mod-report.test.ts (home-base-eoesm.3):
 * each control breaks one rule in the source, runs the test file, and must see
 * the named test fail; the source is restored after every control, whatever
 * happens. Run from pkg/justin-sdk with the sandbox off:
 * `bun run test:mod-report:controls`. Exit 0 when every control was caught.
 */

import {spawnSync} from 'child_process';
import {readFileSync, writeFileSync} from 'fs';
import {join} from 'path';

if (process.argv.includes('--help')) {
  console.log(
    "mod-report-controls: break each rule of the report-by-mod code in turn (the SDK's, and the runner mod's marker refresh), run tests/thread-mod-report.test.ts (or home-base's scripts/status-report-mods.test.ts for the mod), and check the named test fails. Restores the source after each. Exit 0: every control caught.",
  );
  process.exit(0);
}

const root = join(import.meta.dir, '..');

interface Control {
  /** More edits in the same file, made with the first (two guards of one rule). */
  also?: readonly {from: string; to: string}[];
  /**
   * Set on the test run, over this process's env. home-base-eoesm.6 F10: a
   * zone other than bun test's default UTC, without which a report rendered in
   * the process's zone still matches one pinned to UTC.
   */
  env?: Readonly<Record<string, string>>;
  expect: string;
  /** Relative to pkg/justin-sdk. */
  file: string;
  from: string;
  name: string;
  /**
   * The test to run, its cwd relative to pkg/justin-sdk; absent: this
   * package's tests/thread-mod-report.test.ts. home-base-eoesm.6 F8: the
   * runner mod's controls run home-base's scripts/status-report-mods.test.ts.
   */
  test?: {cwd: string; file: string};
  to: string;
}

const CONTROLS: Control[] = [
  // home-base-5igc3.54: the changes file must be the pasted block, not the
  // whole report.
  {
    expect: 'a report equals thread status --changes --message --report-file',
    file: 'src/thread/mod-report.ts',
    from: 'const blockError = writeWhole(blockFile, `${result.block}\\n`);',
    name: 'the changes file holds the whole report',
    to: "const blockError = writeWhole(blockFile, readFileSync(file, 'utf8'));",
  },
  {
    expect: 'writes pending.json',
    file: 'src/thread/session-report.ts',
    from: 'if (inModMode && own && modReport == null) {',
    name: 'thread status writes pending.json in mod mode',
    to: 'if (false) {',
  },
  {
    expect: 'retires pending.json after a none',
    file: 'src/thread/mod-report.ts',
    from: "if (decision.kind === 'none') retire(sessionId, env);",
    name: 'mod-report retires pending.json after a none',
    to: '',
  },
  // home-base-eoesm.6 F3: the retire on the report path.
  {
    expect: 'retires it after a report',
    file: 'src/thread/mod-report.ts',
    from: '  retire(sessionId, env);\n  if (pasted.stripped)',
    name: 'mod-report retires pending.json after a report',
    to: '  if (pasted.stripped)',
  },
  // home-base-eoesm.6 F1: restore the refusal of a pasted block.
  {
    expect: 'F1: a pasted status block is left out',
    file: 'src/thread/mod-report.ts',
    from: 'const pasted = answerWithoutPastedBlock(raw);',
    name: 'a pasted block is stripped, and the report still made',
    to: 'const pasted = {stripped: false, text: raw};',
  },
  {
    expect: 'is the evidence',
    file: 'src/thread/mod-report.ts',
    from: "if (runs.kind === 'none' && pending.kind === 'failed') {",
    name: 'an unreadable pending.json with no snapshot evidence is failed',
    to: 'if (false) {',
  },
  {
    expect: 'row 1a',
    file: 'src/thread/mod-report-state.ts',
    from: 'if (!input.knob) {',
    name: 'knob off is not mod mode',
    to: 'if (false) {',
  },
  {
    expect: 'row 1b',
    file: 'src/thread/mod-report-state.ts',
    from: "if (marker.kind === 'none') {",
    name: 'knob without marker is not mod mode',
    to: 'if (false) {',
  },
  // home-base-eoesm.6 F8: one control per new condition.
  {
    expect: 'F8 stale marker',
    file: 'src/thread/mod-report-state.ts',
    from: 'if (Date.parse(marker.seenAt) < lastMs) {',
    name: 'F8: a marker older than the previous turn end is not mod mode',
    to: 'if (false) {',
  },
  {
    expect: 'F8 untaken pending',
    file: 'src/thread/mod-report-state.ts',
    from: 'if (atMs < lastMs && (beforeMs == null || atMs > beforeMs)) {',
    name: "F8: the previous turn's untaken pending.json is not mod mode",
    to: 'if (false) {',
  },
  {
    expect: 'F8 older pending',
    file: 'src/thread/mod-report-state.ts',
    from: 'if (atMs < lastMs && (beforeMs == null || atMs > beforeMs)) {',
    name: 'F8: an older untaken pending.json is not counted again',
    to: 'if (atMs < lastMs) {',
  },
  {
    expect: 'F8 no previous turn',
    file: 'src/thread/mod-report-state.ts',
    from: "if (ends.kind === 'none') return {on: true};",
    name: 'F8: no previous turn end counts as alive',
    to: '',
  },
  {
    expect: 'F8 could not tell',
    file: 'src/thread/mod-report-state.ts',
    from: "  if (ends.kind === 'failed') {",
    name: 'F8: an unreadable transcript is not mod mode',
    to: "  if (ends.kind === 'failed' && false) {",
  },
  {
    expect: 'F8 could not tell',
    file: 'src/thread/mod-report-state.ts',
    from: "  if (pending.kind === 'failed') {",
    name: 'F8: an unreadable pending.json is not mod mode',
    to: "  if (pending.kind === 'failed' && false) {",
  },
  {
    expect: 'F8 could not tell',
    file: 'src/thread/mod-report-state.ts',
    from: "  if (marker.kind === 'failed') {",
    name: 'F8: an unreadable marker is not mod mode',
    to: "  if (marker.kind === 'failed' && false) {",
  },
  {
    expect: 'F8 readModMarker',
    file: 'src/thread/mod-report-state.ts',
    from: 'for (const at of [parsed.seenAt, parsed.loadedAt]) {',
    name: "F8: an older runner's loadedAt is read when there is no seenAt",
    to: 'for (const at of [parsed.seenAt]) {',
  },
  {
    expect:
      'F8 thread status: a stale marker prints the block with the loud line',
    file: 'src/thread/session-report.ts',
    from: 'modFallbackLine: fallbackLine,',
    name: 'F8: thread status prints the loud line',
    to: 'modFallbackLine: null,',
  },
  {
    expect: 'F8 row 1c',
    file: 'src/thread/mod-report.ts',
    from: "if (!mode.on && mode.kind === 'unknown') {",
    name: 'F8: mod-report says failed, never none, when the mode could not be checked',
    to: 'if (false) {',
  },
  {
    expect: "F8 mod-report: run after its own turn's turn_duration",
    file: 'src/thread/mod-report.ts',
    from: 'beforeMs: input.turnStartedMs,',
    name: "F8: mod-report judges the turn before its own (not its own turn's end)",
    to: 'beforeMs: null,',
  },
  {
    expect: 'F8 readTurnEnds',
    file: 'src/thread/report-snapshots.ts',
    from: '          if (atMs >= want.beforeMs) continue;',
    name: 'F8: readTurnEnds skips the ends at or after the time asked for',
    to: '',
  },
  {
    expect: 'F8 the Stop hook: a stale marker is not mod mode',
    file: 'src/thread/stop-check.ts',
    from: '          return readTurnEnds(path, {beforeMs: null, count: 2});',
    name: 'F8: the Stop hook uses the same rule',
    to: "          return {kind: 'none'};",
  },
  {
    expect:
      'F8: turn.complete rewrites the marker with seenAt at every main-loop turn end',
    file: '../../mods/status-report/hooks/register.ts',
    from: "      await writeMarker(\n        $,\n        dir,\n        sessionId,\n        hadMarker ? null : 'turn.complete: no marker',\n      );",
    name: 'F8: the runner rewrites its marker at every turn end, not only when none exists',
    test: {cwd: '../..', file: 'scripts/status-report-mods.test.ts'},
    to: "      if (!hadMarker) {\n        await writeMarker($, dir, sessionId, 'turn.complete: no marker');\n      }",
  },
  // home-base-eoesm.6 F9: the compaction route's note is read as a handoff.
  {
    expect: 'F9: the compaction route of thread handoff is read as a handoff',
    file: 'src/thread/mod-report.ts',
    from: 'handed off\\b/;',
    name: 'F9: "handed off by compaction" counts as a handoff',
    to: 'handed off(?! by compaction)\\b/;',
  },
  {
    expect:
      'F8: turn.complete rewrites the marker with seenAt at every main-loop turn end',
    file: '../../mods/status-report/hooks/register.ts',
    from: '    if (e.agentId !== undefined) return result;\n    try {',
    name: 'F8: the runner rewrites its marker before the interrupted-turn return',
    test: {cwd: '../..', file: 'scripts/status-report-mods.test.ts'},
    to: '    if (e.agentId !== undefined || e.isAborted) return result;\n    try {',
  },
  // home-base-5igc3.83: mod mode needs the view mod's marker too, and the
  // runner counts /status-report as answered only on the view's text.
  {
    expect: '5igc3.83 view missing',
    file: 'src/thread/mod-report-state.ts',
    from: "if (view.kind === 'none') {",
    name: '5igc3.83: the runner without the view is not mod mode',
    to: 'if (false) {',
  },
  {
    expect: '5igc3.83 view unreadable',
    file: 'src/thread/mod-report-state.ts',
    from: "  if (view.kind === 'failed') {",
    name: '5igc3.83: an unreadable view marker is not mod mode',
    to: "  if (view.kind === 'failed' && false) {",
  },
  {
    expect: '5igc3.83 view stale',
    file: 'src/thread/mod-report-state.ts',
    from: 'if (Date.parse(view.seenAt) < lastMs) {',
    name: '5igc3.83: a view marker older than the previous turn end is not mod mode',
    to: 'if (false) {',
  },
  {
    expect: '5igc3.83 thread status: the runner without the view',
    file: 'src/thread/mod-report-state.ts',
    from: "if (mode.kind === 'viewNotLoaded') {",
    name: '5igc3.83: thread status prints the view loud line',
    to: 'if (false) {',
  },
  {
    expect: 'viewAnswered: an object with',
    file: '../../mods/status-report/hooks/decide.ts',
    from: "  return (\n    typeof text === 'string' &&\n    VIEW_ANSWER_OPENINGS.some((opening) => text.startsWith(opening))\n  );",
    name: '5igc3.83: viewAnswered accepts any object, {} included',
    test: {cwd: '../..', file: 'scripts/status-report-mods.test.ts'},
    to: '  return text !== 42;',
  },
  {
    expect: "the runner's copy of the openings equals the view's",
    file: '../../mods/status-report/hooks/decide.ts',
    from: "  'No status report yet in this session.',\n  `/${VIEW_COMMAND} does not know \"`,\n];",
    name: "5igc3.83: the runner's openings drift from the view's",
    test: {cwd: '../..', file: 'scripts/status-report-mods.test.ts'},
    to: "  'No status report yet in this session.',\n];",
  },
  {
    expect: 'viewShown records what /status-report came back with',
    file: '../../mods/status-report/hooks/register.ts',
    from: 'if (viewAnswered(answered)) {',
    name: '5igc3.83: the runner logs viewShown whatever came back',
    test: {cwd: '../..', file: 'scripts/status-report-mods.test.ts'},
    to: 'if (answered !== 42) {',
  },
  {
    expect: 'row 2',
    file: 'src/thread/mod-report.ts',
    from: "if (bead.kind === 'none') {",
    name: 'no session bead is none',
    to: 'if (false) {',
  },
  {
    expect: 'row 3',
    file: 'src/thread/mod-report.ts',
    from: "if (handoff.kind === 'found') {",
    name: 'a handoff this turn is none',
    to: 'if (false) {',
  },
  {
    expect: 'row 4',
    file: 'src/thread/mod-report.ts',
    from: "if (runs.kind === 'none') return",
    name: 'no thread status run is none',
    to: 'if (false) return',
  },
  {
    expect: 'is the last report',
    file: 'src/thread/report-delta.ts',
    from: ': modTurnEndedBy(snapshot.turn, endMs)',
    name: 'a mod snapshot counts by its turn',
    to: ': atOrBefore(snapshot.at, endMs)',
  },
  {
    expect: 'a later turn is not chosen',
    file: 'src/thread/report-delta.ts',
    from: '(!Number.isNaN(startedMs) && startedMs < endMs) ||',
    name: 'a later-turn mod snapshot is not chosen',
    to: 'true ||',
  },
  {
    expect: 'still counts',
    file: 'src/thread/report-delta.ts',
    from: '(!Number.isNaN(startedMs) && startedMs < endMs) ||',
    name: 'clock skew: the turn start alone counts',
    to: 'false ||',
  },
  {
    expect: 'mod mode passes',
    file: 'src/thread/stop-check.ts',
    from: "  ) {\n    return pass('reportByMod');\n  }",
    name: 'the workTurns Stop check passes mod mode',
    to: '  ) {\n    // broken\n  }',
  },
  // home-base-eoesm.6 F2: the pass needs this turn's pending.json.
  {
    expect: 'F2: mod mode with no pending.json this turn blocks',
    file: 'src/thread/stop-check.ts',
    from: 'modPendingThisTurn(inputs.modPendingAt, lastUserMessageAt)',
    name: 'the mod-mode pass needs a pending.json',
    to: 'true',
  },
  {
    expect: 'is stale: blocks as today',
    file: 'src/thread/stop-check.ts',
    from: 'return pendingAt >= turnStartedMs;',
    name: 'a pending.json from before the turn is stale',
    to: 'return true;',
  },
  {
    expect: 'byte for byte',
    file: 'src/thread/session-report.ts',
    from: '      options.changes !== true &&\n      options.full !== true &&',
    name: '--changes prints as today in mod mode',
    to: '      options.full !== true &&',
  },
  // home-base-eoesm.6 F5: the session's own run with --message or
  // --report-file in mod mode is a plain run.
  {
    expect: 'F5:',
    file: 'src/thread/session-report.ts',
    from: '  const asPlain =\n    inModMode &&',
    name: 'F5: a flagged own run in mod mode is a plain run',
    to: '  const asPlain =\n    false &&',
  },
  {
    expect: 'F5:',
    file: 'src/thread/session-report.ts',
    from: 'const reportTo = asPlain ? null : reportPath;',
    name: 'F5: it writes no report file',
    to: 'const reportTo = reportPath;',
  },
  {
    expect: 'F5:',
    file: 'src/thread/session-report.ts',
    from: 'if (asPlain) message = null;',
    name: 'F5: it saves no message, as a plain run',
    to: '',
  },
  {
    expect: 'F5:',
    file: 'src/thread/session-report.ts',
    from: 'const changesOnly = options.changes === true && !asPlain;',
    name: 'F5: it saves the full block, as a plain run',
    to: 'const changesOnly = options.changes === true;',
  },
  {
    expect: 'F5:',
    file: 'src/thread/session-report.ts',
    from: '    inModMode &&\n    own &&\n    modReport == null &&',
    name: 'F5: a --session <other> run keeps every flag',
    to: '    inModMode &&\n    modReport == null &&',
  },
  {
    // home-base-eoesm.6 F8: mod-report's own run no longer reads the mode at
    // all (inModMode is false there), so that is the second guard to break.
    also: [
      {
        from: 'load.reportByMod && modReport == null',
        to: 'load.reportByMod',
      },
    ],
    expect: 'equals thread status',
    file: 'src/thread/session-report.ts',
    from: '    own &&\n    modReport == null &&\n    (messagePath',
    name: "F5: mod-report's own run keeps --report-file",
    to: '    own &&\n    (messagePath',
  },
  {
    expect: 'equals thread status',
    file: 'src/thread/mod-report.ts',
    from: "message: answer.text === '' ? null : answer.text,",
    name: 'the report carries the answer as thread status --message does',
    to: 'message: null,',
  },
  // home-base-eoesm.6 F10: the report renders in the zone it is given, as
  // thread status does; run in a zone that is not bun test's default UTC.
  {
    env: {TZ: 'America/Los_Angeles'},
    expect: 'a report equals thread status',
    file: 'src/thread/mod-report.ts',
    from: '    style: PLAIN_STYLE,\n    timeZone: options.timeZone,\n',
    name: 'F10: mod-report passes its time zone to the report',
    to: '    style: PLAIN_STYLE,\n',
  },
  {
    expect: 'marked shown',
    file: 'src/thread/report-snapshots.ts',
    from: 'shownAt: mod == null ? null : mod.shownAt.toISOString(),',
    name: "the mod's snapshot is saved shown",
    to: 'shownAt: null,',
  },
  {
    expect: 'never does',
    file: 'src/thread/mod-report.ts',
    from: 'if (snapshot.turn != null) return false;',
    name: "a mod snapshot is not Claude's run",
    to: '',
  },
];

let missed = 0;
for (const control of CONTROLS) {
  const path = join(root, control.file);
  const original = readFileSync(path, 'utf8');
  const edits = [{from: control.from, to: control.to}, ...(control.also ?? [])];
  const absent = edits.find((edit) => !original.includes(edit.from));
  if (absent != null) {
    console.log(
      `MISSING  ${control.name}: the text to break is not in ${control.file}: ${JSON.stringify(absent.from)}`,
    );
    missed += 1;
    continue;
  }
  writeFileSync(
    path,
    edits.reduce((text, edit) => text.replace(edit.from, edit.to), original),
  );
  let output = '';
  try {
    const test = control.test ?? {
      cwd: '.',
      file: 'tests/thread-mod-report.test.ts',
    };
    const run = spawnSync('bun', ['test', test.file], {
      cwd: join(root, test.cwd),
      encoding: 'utf8',
      env: {...process.env, ...control.env},
    });
    output = `${run.stdout}${run.stderr}`;
  } finally {
    writeFileSync(path, original);
  }
  const failed = output
    .split('\n')
    .filter((line) => line.startsWith('(fail)'))
    .map((line) =>
      line.replace(/^\(fail\) /, '').replace(/ \[[\d.]+ms\]$/, ''),
    );
  const caught = failed.some((line) => line.includes(control.expect));
  if (!caught) missed += 1;
  console.log(
    `${caught ? 'CAUGHT ' : 'MISSED '} ${control.name}\n    failed: ${failed.length === 0 ? 'none' : failed.join('\n            ')}`,
  );
}
console.log(
  missed === 0
    ? '\nEvery control was caught.'
    : `\n${missed} control(s) missed.`,
);
process.exit(missed === 0 ? 0 : 1);
