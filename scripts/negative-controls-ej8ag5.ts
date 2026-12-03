#!/usr/bin/env bun
/**
 * home-base-ej8ag.5: the negative controls of the compaction-iteration tests.
 * Each control breaks one line, runs the test that must catch it (it must
 * fail), restores the file and runs the test again (it must pass). Run from
 * pkg/justin-sdk with the sandbox off: `bun scripts/negative-controls-ej8ag5.ts`.
 */

import {spawnSync} from 'node:child_process';
import {readFileSync, writeFileSync} from 'node:fs';

interface Control {
  file: string;
  find: string;
  name: string;
  replace: string;
  test: string;
  testName: string;
}

const CONTROLS: Control[] = [
  {
    file: 'src/thread/session-handoff.ts',
    find: 'removeLabels: change.remove,',
    name: 'the reconcile keeps the old number label',
    replace: 'removeLabels: [],',
    test: 'tests/thread-handoff-number.test.ts',
    testName: 'ej8ag',
  },
  {
    file: 'src/thread/compaction-count.ts',
    find: '  if (starts <= counted) return null;\n',
    name: 'the pure change ignores L equal to K',
    replace: '',
    test: 'tests/compaction-count.test.ts',
    testName: 'iterationLabelChange',
  },
  {
    file: 'src/thread/tab-title.ts',
    find: '!hasCountedCompaction(labels)',
    name: 'the tab rule ignores compactions:',
    replace: 'true',
    test: 'tests/thread-handoff-names.test.ts',
    testName: 'ej8ag',
  },
  {
    file: 'src/thread/compact.ts',
    find: '    if (envText(input.env, COMPACT_TRIAL_ENV) != null) return off;\n',
    name: 'session-start counts a trial copy',
    replace: '',
    test: 'tests/compaction-count.test.ts',
    testName: 'recordCompactionStart',
  },
  {
    file: 'src/thread/compact.ts',
    find: '      lines.push(iterationLine(reconciled, session.labels));',
    name: '--done does not name the number',
    replace: '      void reconciled;',
    test: 'tests/thread-compact.test.ts',
    testName: 'ej8ag',
  },
  {
    file: 'src/hook-output.ts',
    find: "            ...(sessionTitle !== '' ? {sessionTitle} : {}),",
    name: 'the hook JSON drops sessionTitle',
    replace: '',
    test: 'tests/compaction-count.test.ts',
    testName: 'sessionTitle',
  },
  // home-base-ej8ag.5.1 F1 and F3.
  {
    file: 'src/thread/capture.ts',
    find: "if (lookup.kind !== 'found') return namedNothing();",
    name: 'F1: a bead that is not found is looked up on every prompt',
    replace: "if (lookup.kind !== 'found') return null;",
    test: 'tests/compaction-count.test.ts',
    testName: 'F1',
  },
  {
    file: 'src/thread/capture.ts',
    find: 'labels: compactionIteration.labels,',
    name: 'F3 a: the name syncs do not see the reconciled labels',
    replace: 'labels: lookup.session.labels,',
    test: 'tests/thread-workspace-name.test.ts',
    testName: 'ej8ag',
  },
  {
    file: 'src/thread/capture.ts',
    find: 'handoff: number === 0 ? null : number,',
    name: 'F3 b: the session name ignores the uncounted compaction',
    replace: 'handoff: marks.handoff,',
    test: 'tests/compaction-count.test.ts',
    testName: 'compactionSessionTitle',
  },
  {
    file: 'src/hook-output.ts',
    find: '      sessionTitle = specific.sessionTitle;',
    name: 'F3 c: the dispatcher merge drops sessionTitle',
    replace: '',
    test: 'tests/compaction-count.test.ts',
    testName: 'mergeHandlerOutputs',
  },
  {
    file: 'src/thread/capture.ts',
    find: 'compactionIteration = reconcileWithoutNames(options, env);',
    name: 'F3 d: with nameWorkspaces off nothing is counted',
    replace: 'compactionIteration = null;',
    test: 'tests/thread-workspace-name.test.ts',
    testName: 'ej8ag',
  },
  // home-base-ej8ag.5.2 I9: only the main transcript's compactions count.
  {
    file: 'src/thread/session-handoff.ts',
    find: '...effectiveCompactionCount({main: main.count, starts: starts.count}),',
    name: 'I9: the main transcript is ignored (E = L, the old count): reconcile',
    replace:
      '...effectiveCompactionCount({main: starts.count, starts: starts.count}),',
    test: 'tests/thread-handoff-number.test.ts',
    testName: 'I9',
  },
  {
    file: 'src/thread/session-handoff.ts',
    find: '...effectiveCompactionCount({main: main.count, starts: starts.count}),',
    name: 'I9: the main transcript is ignored (E = L, the old count): capture names nothing new',
    replace:
      '...effectiveCompactionCount({main: starts.count, starts: starts.count}),',
    test: 'tests/thread-workspace-name.test.ts',
    testName: 'subagent-only compaction line renames nothing',
  },
  {
    file: 'src/thread/compaction-count.ts',
    find: '    if (at >= since - BOUNDARY_LEEWAY_MS) count += 1;',
    name: 'I9: no main boundary is ever counted',
    replace: '    if (at < since - BOUNDARY_LEEWAY_MS) count += 1;',
    test: 'tests/thread-handoff-number.test.ts',
    testName: 'one main boundary after it',
  },
  {
    file: 'src/thread/compaction-count.ts',
    find: '    if (at >= since - BOUNDARY_LEEWAY_MS) count += 1;',
    name: 'I9: a boundary 61 s before the first line counts (window too wide)',
    replace: '    if (at >= since - 2 * BOUNDARY_LEEWAY_MS) count += 1;',
    test: 'tests/thread-handoff-number.test.ts',
    testName: 'before the first starts line minus 60',
  },
  {
    file: 'src/thread/compaction-count.ts',
    find: '    if (at >= since - BOUNDARY_LEEWAY_MS) count += 1;',
    name: 'I9: a boundary 59 s before the first line does not count (no leeway)',
    replace: '    if (at >= since) count += 1;',
    test: 'tests/thread-handoff-number.test.ts',
    testName: 'before the first starts line minus 60',
  },
  {
    file: 'src/thread/compaction-count.ts',
    find: '    if (at >= since - BOUNDARY_LEEWAY_MS) count += 1;',
    name: 'I9 pure: the 60 s window is ignored',
    replace: '    count += 1;',
    test: 'tests/compaction-count.test.ts',
    testName: 'is not counted; one inside the 60 s',
  },
  {
    file: 'src/thread/compaction-count.ts',
    find: '    if (Number.isNaN(at)) {',
    name: 'I9 pure: a boundary with no time is read as not counted',
    // Never true: NaN === NaN is false.
    replace: '    if (Number.isNaN(at) && at === at) {',
    test: 'tests/compaction-count.test.ts',
    testName: 'no readable time',
  },
  {
    file: 'src/thread/compaction-count.ts',
    find: '  const count = Math.min(input.starts, input.main);',
    name: 'I9 pure: E is C, not min(L, C)',
    replace: '  const count = input.main;',
    test: 'tests/compaction-count.test.ts',
    testName: 'E is min',
  },
  {
    file: 'src/thread/session-handoff.ts',
    find: "  return {\n    kind: 'unknown',\n    reason: `the session's main transcript could not be read: ${tried.join('; ')}`,\n  };",
    name: 'I9: a transcript that cannot be read reads as no compaction (rule 7)',
    replace:
      "  return {count: 0, kind: 'read', path: null, unbacked: starts.count};",
    test: 'tests/thread-handoff-number.test.ts',
    testName: 'missing or unreadable main transcript',
  },
  {
    file: 'src/thread/session-handoff.ts',
    find: "  if (path.includes('/subagents/')) return null;\n  return path.endsWith(`/${sessionId}.jsonl`) ? path : null;",
    name: 'I9: a subagent transcript in the payload is read as the main one',
    replace: '  return path;',
    test: 'tests/compaction-count.test.ts',
    testName: 'payload path to a subagent file',
  },
  {
    file: 'src/thread/session-handoff.ts',
    find: '  const fromPayload = mainTranscriptCandidate(input.transcriptPath, sessionId);',
    name: 'I9: the payload path is never used (a moved transcript is missed)',
    replace: '  const fromPayload: null | string = null;',
    test: 'tests/compaction-count.test.ts',
    testName: 'moved transcript',
  },
  {
    file: 'src/thread/capture.ts',
    find: "if (effective.kind !== 'read' || effective.count <= titled.counted) {",
    name: 'I9: the session name looks up the bead for a subagent line',
    replace:
      "if (effective.kind !== 'read' || starts.count <= titled.counted) {",
    test: 'tests/compaction-count.test.ts',
    testName: '8da4d4e9 case',
  },
  {
    file: 'src/thread/capture.ts',
    find: 'Math.max(0, effective.count - counted.count)',
    name: 'I9: the session name counts every starts line (L, not E)',
    replace: 'Math.max(0, starts.count - counted.count)',
    test: 'tests/compaction-count.test.ts',
    testName: 'subagent.*line',
  },
  {
    file: 'src/thread/capture.ts',
    find: '    if (starts.count <= titled.count) return null;\n',
    name: 'I9: the session name reads the transcript on every prompt',
    replace: '',
    test: 'tests/compaction-count.test.ts',
    testName: 'read only when the starts file has more lines',
  },
  {
    file: 'src/thread/capture.ts',
    find: '      markTitled(titled.counted);\n',
    name: 'I9: an unreadable transcript is read again on the next prompt',
    replace: '',
    test: 'tests/compaction-count.test.ts',
    testName: 'cannot be found gives no name',
  },
  {
    file: 'src/thread/capture.ts',
    find: '(outcome.compactionIteration.unbacked ?? 0) > 0',
    name: 'I9: the run record leaves out an unbacked line',
    replace: '(outcome.compactionIteration.unbacked ?? 0) > 99',
    test: 'tests/thread-workspace-name.test.ts',
    testName: 'subagent-only compaction line renames nothing',
  },
  {
    file: 'src/thread/capture.ts',
    // The first of the two reconcile calls: reconcileWithoutNames.
    find: '      labels: lookup.session.labels,\n      sessionId: options.sessionId,\n      transcriptPath: options.transcriptPath ?? null,',
    name: 'I9: the capture child (nameWorkspaces off) drops the payload transcript',
    replace:
      '      labels: lookup.session.labels,\n      sessionId: options.sessionId,\n      transcriptPath: null,',
    test: 'tests/thread-workspace-name.test.ts',
    testName: 'with nameWorkspaces off the compaction is still counted',
  },
  {
    file: 'src/thread/compact.ts',
    find: "transcriptPath: transcript.kind === 'found' ? transcript.path : null,",
    name: 'I9: --done does not hand the reconcile its transcript',
    replace: 'transcriptPath: null,',
    test: 'tests/thread-compact.test.ts',
    testName: 'hands the reconcile the transcript',
  },
  {
    file: 'src/thread/compact.ts',
    find: 'reconciled.unbacked == null || reconciled.unbacked === 0',
    name: 'I9: --done does not name an unbacked line',
    replace: 'true',
    test: 'tests/thread-compact.test.ts',
    testName: 'hands the reconcile the transcript',
  },
  {
    file: 'src/thread/compaction-count.ts',
    find: "  if (seen.agentId != null && seen.agentId.trim() !== '') {",
    name: 'I9 guard: agent_id is not looked at',
    replace: '  if (seen.agentId === "never") {',
    test: 'tests/compaction-count.test.ts',
    testName: 'agent_id appends nothing',
  },
  {
    file: 'src/thread/compaction-count.ts',
    find: "  if (seen.transcriptPath?.includes('/subagents/') === true) {",
    name: 'I9 guard: a /subagents/ transcript path is not looked at',
    replace: '  if (seen.transcriptPath === "never") {',
    test: 'tests/compaction-count.test.ts',
    testName: 'under /subagents/ is skipped',
  },
  {
    file: 'src/thread/compaction-count.ts',
    find: "  if (seen.agentId != null && seen.agentId.trim() !== '') {",
    name: 'I9 guard: an empty agent_id is skipped',
    replace: '  if (seen.agentId != null) {',
    test: 'tests/compaction-count.test.ts',
    testName: 'empty agent_id',
  },
  {
    file: 'src/thread/compact.ts',
    find: "      input.now ?? new Date(),\n      seen,\n    );\n    return {forJustin: null, kind: 'appended'};",
    name: 'I9 guard: the starts line does not say what it saw',
    replace:
      "      input.now ?? new Date(),\n    );\n    return {forJustin: null, kind: 'appended'};",
    test: 'tests/compaction-count.test.ts',
    testName: 'empty agent_id',
  },
  // home-base-ej8ag.5.2, the session-name race (a boundary written late).
  {
    file: 'src/thread/capture.ts',
    find: '        effective.unbacked > 0 &&',
    name: 'race: a recent unbacked line is recorded at once (the old behaviour)',
    replace: '        effective.unbacked > 99 &&',
    test: 'tests/compaction-count.test.ts',
    testName: 'late boundary: a boundary written after',
  },
  {
    file: 'src/thread/compaction-count.ts',
    find: '  return age > -UNBACKED_RETRY_MS && age < UNBACKED_RETRY_MS;',
    name: 'race: an unbacked line is read again on every prompt, forever',
    replace: '  return true;',
    test: 'tests/compaction-count.test.ts',
    testName: 'late boundary: an unbacked line',
  },
  {
    file: 'src/thread/compaction-count.ts',
    find: '  return age > -UNBACKED_RETRY_MS && age < UNBACKED_RETRY_MS;',
    name: 'race pure: any age is recent',
    replace: '  return true;',
    test: 'tests/compaction-count.test.ts',
    testName: 'newestStartIsRecent',
  },
];

function runTest(test: string, testName: string): string {
  const run = spawnSync('bun', ['test', test, '-t', testName], {
    encoding: 'utf8',
  });
  const text = `${run.stdout}${run.stderr}`;
  const counts = text
    .split('\n')
    .filter((line) => /^\s*\d+ (pass|fail)$/u.test(line))
    .map((line) => line.trim())
    .join(', ');
  const failed = text
    .split('\n')
    .filter((line) => line.startsWith('(fail)'))
    .map((line) => `      ${line}`)
    .join('\n');
  return `${counts}${failed === '' ? '' : `\n${failed}`}`;
}

const HELP = `bun run test:ej8ag5:controls   (from pkg/justin-sdk, sandbox off)

The negative controls of home-base-ej8ag.5 (each compaction counts as the
next iteration). Each control breaks one line of source, runs the test that
must catch it (it must fail), restores the file and runs the test again (it
must pass). It refuses a dirty tree, so a restore can never overwrite work,
and it restores every file it touched in a finally. --help prints this and
does nothing else.`;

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

function main(): number {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log(HELP);
    return 0;
  }
  const dirty = dirtyTree();
  if (dirty != null) {
    console.error(
      `negative-controls-ej8ag5: refused, the tree is not clean (commit first, so a restore cannot lose work):\n${dirty}`,
    );
    return 2;
  }
  const originals = new Map<string, string>();
  try {
    for (const control of CONTROLS) {
      const original =
        originals.get(control.file) ?? readFileSync(control.file, 'utf8');
      originals.set(control.file, original);
      if (!original.includes(control.find)) {
        console.log(`SKIPPED ${control.name}: the line was not found`);
        continue;
      }
      writeFileSync(
        control.file,
        original.replace(control.find, control.replace),
      );
      let broken: string;
      try {
        broken = runTest(control.test, control.testName);
      } finally {
        writeFileSync(control.file, original);
      }
      const restored = runTest(control.test, control.testName);
      console.log(
        `${control.name}\n  broken:   ${broken}\n  restored: ${restored}\n`,
      );
    }
  } finally {
    for (const [file, text] of originals) writeFileSync(file, text);
  }
  return 0;
}

process.exit(main());
