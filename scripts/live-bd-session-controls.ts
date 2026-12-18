#!/usr/bin/env bun
/**
 * Negative controls for live:bd-session (home-base-5igc3.97.3 AC 2): each
 * breaks one rule in the SDK, runs the whole live proof, prints the steps
 * that failed, and restores the files. Every control must fail the named
 * step with the named reason.
 *
 *   (a) privacy: the threads-repo write of a private session ignores privacy
 *       (the capture's legacy pass and the threads-repo adapter both let it
 *       through), so the canary lands in the temp threads repo: check 8.
 *   (b) foreign: thread status's session tree takes any `request`-labelled
 *       issue, so it lists Justin's look-alikes: step 3.
 *   (c) export: the bd store skips its export after a write, so the session
 *       bead is in bd and not in the export: step 1.
 *
 *   bun run live:bd-session:controls
 *
 * It rewrites src/thread/capture.ts, src/thread/bd.ts, src/thread/session-tree.ts
 * and src/beads/bd-store.ts while it runs (about four minutes): wait for it
 * to exit before a signal run, a test or a commit in this checkout.
 */
import {spawnSync} from 'node:child_process';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(
    'live-bd-session-controls: break the privacy gate, the foreign-issue scoping and the export after a write in turn, run `bun run live:bd-session` each time, print what failed, restore every file. Exit 0 when every control was caught.',
  );
  process.exit(0);
}

const root = join(import.meta.dir, '..');

interface Edit {
  file: string;
  from: string;
  to: string;
}

interface Control {
  /** The text the failing step's reason must hold. */
  because: string;
  edits: Edit[];
  name: string;
  /** The failing step's name starts with this. */
  step: string;
}

const CONTROLS: Control[] = [
  {
    because: '/threads:',
    edits: [
      {
        file: 'src/thread/capture.ts',
        from: "  if (privacy.kind === 'private') {\n    return {kind: 'private', reason: privacy.reason};",
        to: "  if (privacy.kind === 'private' && privacy.reason === '') {\n    return {kind: 'private', reason: privacy.reason};",
      },
      {
        file: 'src/thread/bd.ts',
        from: "  if (verdict.kind === 'public') return null;",
        to: "  if (verdict.kind === 'public' || owner != null) return null;",
      },
    ],
    name: '(a) a threads-repo write ignores privacy',
    step: '8 the canary',
  },
  {
    because: 'lists a foreign issue',
    edits: [
      {
        file: 'src/thread/session-tree.ts',
        from: '      {ids: [sessionBeadId], labels: [label], parents: []},',
        to: "      {ids: [sessionBeadId], labels: [label, 'request'], parents: []},",
      },
      {
        file: 'src/thread/session-tree.ts',
        from: '      [quoted(label), `"id":${quoted(sessionBeadId)}`],',
        to: '      [quoted(label), `"id":${quoted(sessionBeadId)}`, \'"request"\'],',
      },
      {
        file: 'src/thread/session-tree.ts',
        from: '      if (issue.id === sessionBeadId || issue.labels.includes(label)) {',
        to: "      if (issue.id === sessionBeadId || issue.labels.includes(label) || issue.labels.includes('request')) {",
      },
    ],
    name: '(b) thread status lists a foreign issue',
    step: '3 thread status',
  },
  {
    because: 'NOT in .beads/issues.jsonl',
    edits: [
      {
        file: 'src/beads/bd-store.ts',
        from: 'function exportAfterWrite(store: BdStore): BrFailed | null {\n',
        to: "function exportAfterWrite(store: BdStore): BrFailed | null {\n  if (store.root !== '') return null;\n",
      },
    ],
    name: '(c) the bd store skips its export after a write',
    step: '1 capture',
  },
];

/** The FAIL lines of a run: the step name and the reason under it. */
function failures(out: string): {name: string; reason: string}[] {
  const lines = out.split('\n');
  const found: {name: string; reason: string}[] = [];
  for (const [index, line] of lines.entries()) {
    const match = /^FAIL {2}(.+?) {2}\(/.exec(line);
    if (match?.[1] == null) continue;
    found.push({name: match[1], reason: (lines[index + 1] ?? '').trim()});
  }
  return found;
}

let allCaught = true;
for (const control of CONTROLS) {
  const originals = new Map<string, string>();
  let applies = true;
  for (const edit of control.edits) {
    const path = join(root, edit.file);
    const text = originals.get(path) ?? readFileSync(path, 'utf8');
    originals.set(path, text);
    const current = readFileSync(path, 'utf8');
    if (current.split(edit.from).length !== 2) {
      console.log(
        `${control.name}: the code moved in ${edit.file}, the control cannot apply`,
      );
      applies = false;
      break;
    }
    writeFileSync(path, current.replace(edit.from, edit.to));
  }
  try {
    if (!applies) {
      allCaught = false;
      continue;
    }
    const run = spawnSync(process.execPath, ['scripts/live-bd-session.ts'], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      timeout: 900_000,
    });
    const failed = failures(`${run.stdout}${run.stderr}`);
    const caught = failed.some(
      (each) =>
        each.name.startsWith(control.step) &&
        each.reason.includes(control.because),
    );
    allCaught &&= caught;
    console.log(
      `${control.name}: ${caught ? 'CAUGHT' : 'NOT CAUGHT'} (exit ${String(run.status)})`,
    );
    for (const each of failed) {
      console.log(`    FAIL ${each.name}\n         ${each.reason}`);
    }
  } finally {
    for (const [path, text] of originals) writeFileSync(path, text);
  }
}
console.log(allCaught ? 'every control was caught' : 'a control was missed');
process.exit(allCaught ? 0 : 1);
