#!/usr/bin/env bun
/**
 * Negative controls for worktree-retire (home-base-qxz04.31.1): take each check
 * out, run the tests that guard it, and require every one of them to FAIL FOR
 * THE RIGHT REASON. A case test fails with `Received: ""` when nothing holds the
 * worktree any more, which is the proof that the check was the only thing
 * between it and "eligible"; a control that must fail in another way says how.
 *
 * Each file is restored after its control, whatever happens. A control whose
 * text is not found exactly once is itself a failure and is named: the code
 * moved. Last, all the test files must pass.
 *
 * While this runs, a source file is briefly wrong in this checkout: do not run
 * `bun run signal`, a test or a commit here until it exits. Every repo it
 * touches is a throwaway one under the temp folder (the test interlock).
 *
 *   bun run test:worktree-retire:controls [--check] [--only <text>] [--help]
 */

import {spawnSync} from 'child_process';
import {readFileSync, writeFileSync} from 'fs';
import {join, resolve} from 'path';

const ROOT = resolve(import.meta.dirname, '..');
const TESTS = [
  ...[
    ...['-checks', '-finish', '-interlock', '-report', '-review'],
    ...[
      '-second-review',
      '-third-review',
      '-fourth-review',
      '-fifth-review',
      '-sixth-review',
      '-archive',
      '-backlog',
      '-submodules',
      '',
    ],
  ].map((part) => `tests/worktree-retire${part}.test.ts`),
  'tests/worktree-salvage-hook.test.ts',
];

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  process.stdout.write(
    'worktree-retire-controls: take each worktree-retire check out, run its tests, and require them to fail for the right reason; then require all of them to pass. Rewrites files under src/ briefly and restores them.\n  --check         only look for controls whose code moved\n  --only <text>   only the controls whose tag holds this text\n',
  );
  process.exit(0);
}

interface Control {
  file: string;
  find: string;
  replace: string;
  /** What the failure must say. Default: nothing held the worktree. */
  says?: string;
  /** The tag of the tests that must fail, without `[NC-` and `]`. */
  tag: string;
}

const NOTHING_HELD = 'Received: ""';
/** `finish` exited 0: without the guard, the worktree was removed. */
const REMOVED = 'Expected: 1\nReceived: 0';

const SAFETY = 'src/repo-status/branch-safety.ts';
const COMMITS = 'src/worktree-retire/commits.ts';
const CONFIG = 'src/sdk-config.ts';
const CONTENTS = 'src/worktree-retire/contents.ts';
const EVIDENCE = 'src/worktree-retire/evidence.ts';
const GIT_STATE = 'src/worktree-retire/git-state.ts';
const IDLE = 'src/worktree-retire/idle.ts';
const IN_USE = 'src/worktree-retire/in-use.ts';
const INTERLOCK = 'src/worktree-retire/interlock.ts';
const TYPES = 'src/worktree-retire/evidence-types.ts';
const UNCOMMITTED = 'src/worktree-retire/uncommitted.ts';
const RUN = 'src/worktree-retire/run.ts';
const BUILT = 'src/built-things.ts';
const ACCEPT = 'src/worktree-retire/accept.ts';
const FINISH = 'src/worktree-retire/finish-one.ts';
const HISTORY = 'src/worktree-retire/finish.ts';
const GIT_ENV = 'src/git-env.ts';
const HOOK = 'src/worktree-salvage/hook.ts';
const NEEDS = 'src/worktree-retire/needs.ts';
const OUTCOMES = 'src/worktree-retire/outcomes.ts';
const PROCESSES = 'src/worktree-retire/processes.ts';
const REMOVE = 'src/worktree-retire/remove.ts';
const SAVING = 'src/worktree-retire/saving.ts';
const SETTINGS = 'src/worktree-retire/settings.ts';
const STATUSES = 'src/worktree-retire/statuses.ts';
const KEEPS = 'src/worktree-retire/keeps.ts';
const REPORT = 'src/worktree-retire/report.ts';
const PAGE = 'src/worktree-retire/report-page.ts';
const GROUPS = 'src/worktree-retire/report-groups.ts';
const GOES = 'src/worktree-retire/what-goes.ts';
const BACKLOG = 'src/worktree-retire/backlog.ts';
const RECORD = 'src/worktree-retire/record.ts';
const TRUTH = 'src/worktree-retire/record-truth.ts';
const RESTORE = 'src/worktree-salvage/restore.ts';
const VERIFY = 'src/worktree-salvage/verify.ts';
const NAMES = 'src/worktree-retire/names.ts';
const ARCHIVE = 'src/worktree-retire/archive.ts';
const INDEX = 'src/worktree-retire/archive-index.ts';
const KEYS = 'src/worktree-retire/key-files.ts';
const FACTS = 'src/worktree-retire/report-facts.ts';

const CONTROLS: Control[] = [
  {
    file: INTERLOCK,
    find: 'if (refusal == null) return;',
    replace: "if (refusal !== '') return;",
    says: 'it did not throw',
    tag: 'interlock',
  },
  // C1
  {
    file: EVIDENCE,
    find: ".includes('sdk-sweep')",
    replace: ".includes('no-such-name')",
    tag: 'sweep',
  },
  {
    file: GIT_STATE,
    find: 'if (realpathSync(common) !== realpathSync(commonDir)) {',
    replace: 'if (common === commonDir) {',
    says: 'its HEAD moved while it was being read',
    tag: 'link',
  },
  {
    file: EVIDENCE,
    find: 'if (context.commandFolders.some((folder) => isInside(folder, real))) {',
    replace: 'if (context.commandFolders.length === 0) {',
    says: '- Expected  - 7',
    tag: 'runs-from',
  },
  // C2
  {
    file: COMMITS,
    find: "else if (commits.value.kind === 'nowhere') {",
    replace: "else if (commits.value.detail === '') {",
    tag: 'commits',
  },
  {
    file: SAFETY,
    find: 'proof.allContentOnBaseline && mergesNotOnMain.length === 0',
    replace: 'proof.allContentOnBaseline',
    tag: 'merge',
  },
  {
    file: SAFETY,
    find: 'if (!FULL_SHA.test(sha)) return null;',
    replace: "if (!FULL_SHA.test(sha)) return {detail: 'origin had it once'};",
    tag: 'remote',
  },
  {
    file: SAFETY,
    find: 'if (!heads.ok) return {error: `${remote} did not answer: ${heads.error}`};',
    replace: "if (!heads.ok) return {detail: 'assumed'};",
    tag: 'remote-down',
  },
  {
    file: SAFETY,
    find: 'if (isNoCopy(cwd, address.value.trim(), [])) return null;',
    replace: '',
    tag: 'self-remote',
  },
  // C3
  {
    file: COMMITS,
    find: "} else if (!(commits.ok && commits.value.kind === 'in main')) {",
    replace: '} else if (!commits.ok) {',
    tag: 'detached',
  },
  // C4
  {
    file: GIT_STATE,
    find: "if (known != null) return [hold('C4', known)];",
    replace: 'if (known != null) return [];',
    tag: 'progress',
  },
  {
    file: GIT_STATE,
    find: 'return PRIVATE_NAMES.has(name)',
    replace: 'return PRIVATE_NAMES.size > 0',
    tag: 'private-name',
  },
  {
    file: GIT_STATE,
    find: 'if (refs.length > 0) {',
    replace: 'if (refs.length > 99) {',
    tag: 'private-ref',
  },
  // C5
  {
    file: EVIDENCE,
    find: '} else if (status.value.hidden.length > 0) {',
    replace: '} else if (status.value.hidden.length > 99) {',
    tag: 'hidden',
  },
  {
    file: STATUSES,
    find: 'const fresh = readStatus(root, [], env);',
    replace: 'const fresh = readStatus(root, []);',
    tag: 'hidden',
  },
  // C6, C12's stale lock, C16
  {
    file: EVIDENCE,
    find: '  holds.push(...changes.holds);\n',
    replace: '',
    tag: 'dirty',
  },
  {
    file: UNCOMMITTED,
    find: '    others.length === 0 &&\n',
    replace: '',
    tag: 'lock-with-manifest',
  },
  {
    file: UNCOMMITTED,
    find: "    only.startsWith('.M ') &&\n",
    replace: '',
    tag: 'lock-staged',
  },
  {
    file: EVIDENCE,
    find: 'if (bunLockDiff != null) {',
    replace: "if (bunLockDiff === '') {",
    says: 'drop bun.lock change',
    tag: 'bun-lock',
  },
  {
    file: EVIDENCE,
    find: 'if (reflogOnly.ok && reflogOnly.value.commits.length > 0) {',
    replace: 'if (reflogOnly.ok && reflogOnly.value.commits.length < 0) {',
    says: '-   "keep commits"',
    tag: 'reflog',
  },
  {
    file: EVIDENCE,
    find: "if (task.lock.kind === 'stale') {",
    replace: "if (task.lock.kind === 'stale' && task.path === '') {",
    says: 'clear stale lock',
    tag: 'stale',
  },
  {
    file: UNCOMMITTED,
    find: '`diff ${sha256(diff.value)}`, ',
    replace: '',
    says: 'Expected: not',
    tag: 'key-diff',
  },
  {
    file: UNCOMMITTED,
    find: '`index ${sha256(index.value)}`',
    replace: '',
    says: 'Expected: not',
    tag: 'key-index',
  },
  {
    file: UNCOMMITTED,
    find: '${sha256OfFile(path)}',
    replace: '${typeof sha256OfFile}',
    says: 'Expected: not',
    tag: 'key-untracked',
  },
  {
    file: UNCOMMITTED,
    find: 'diffCut: diff.value.length > DIFF_SHOWN_BYTES,',
    replace: 'diffCut: false,',
    says: 'Expected: true',
    tag: 'diff-cut',
  },
  // C7
  {
    file: EVIDENCE,
    find: '      ...inside.holds,\n',
    replace: '',
    tag: 'nested',
  },
  {
    file: CONTENTS,
    find: ': elsewhere != null || known != null\n',
    replace: ": elsewhere === ''\n",
    tag: 'foreign',
  },
  {
    file: CONTENTS,
    find: "['HEAD', 'refs', 'objects/pack'].filter(",
    replace: "['HEAD', 'no-such', 'nor-this'].filter(",
    tag: 'bare',
  },
  // C8
  {
    file: GIT_STATE,
    find: 'for (const {detail} of read.holds) {',
    replace: 'for (const {detail} of read.holds.slice(99)) {',
    tag: 'sub-ignored',
  },
  {
    file: EVIDENCE,
    find: '...moduleHolds(',
    replace: '...((..._all: unknown[]) => [])(',
    tag: 'modules',
  },
  // C9
  {
    file: CONTENTS,
    find: "${inside.map((detail) => `; ${detail}`).join('')}`,\n      listed,\n    );",
    replace: '`,\n      listed,\n    );\n    holds.pop();',
    tag: 'unknown',
  },
  {
    file: CONTENTS,
    find: 'if (!task.claudeMade) {',
    replace: 'if (!task.claudeMade && files.length === 0) {',
    tag: 'claude-made',
  },
  {
    file: CONTENTS,
    find: "say('holds built things', below(built));",
    replace: '',
    tag: 'built',
  },
  {
    file: 'src/tree-walk.ts',
    find: "if (dirent.isDirectory() && action !== 'skip') stack.push(childRel);",
    replace:
      "if (dirent.isDirectory() && action !== 'skip' && childRel.split('/').length < 4) stack.push(childRel);",
    tag: 'deep',
  },
  {
    file: BUILT,
    find: '!isSimulatorBuild(entry, rel))))',
    replace: 'isSimulatorBuild(entry, rel))))',
    says: 'expect(received)',
    tag: 'built-symbols',
  },
  {
    file: CONTENTS,
    find: 'if (!entry.isDirectory()) {\n      return `${join(folder, entry.name)}',
    replace:
      'if (!entry.isDirectory()) {\n      continue;\n      return `${join(folder, entry.name)}',
    says: 'build/: 5 files',
    tag: 'shape',
  },
  {
    file: CONTENTS,
    find: "? 'app.json'\n      : null;",
    replace: "? 'app.json'\n      : 'app.json';",
    tag: 'expo',
  },
  {
    file: CONTENTS,
    find: "if (name === 'target' && beside('Cargo.toml')) {",
    replace: "if (name === 'target') {",
    tag: 'beside',
  },
  {
    file: CONTENTS,
    find: 'return [...mine].some(([id, at]) => at > (main.get(id) ?? -Infinity));',
    replace: 'return mine.size > 0;',
    says: 'br_history',
    tag: 'history',
  },
  {
    file: CONTENTS,
    find: 'return [...mine].some(([id, at]) => at > (main.get(id) ?? -Infinity));',
    replace: 'return [...mine].some(([id]) => !main.has(id));',
    says: 'br_history',
    tag: 'history-new',
  },
  {
    file: CONTENTS,
    find: 'return `${file.rel}\\t${file.bytes}\\t${file.mtimeMs}\\t${file.ctimeMs}`;',
    replace: 'return file.rel;',
    says: 'Expected: not',
    tag: 'accept',
  },
  {
    file: CONTENTS,
    find: 'if (!/^holds (?:archives|downloaded)/u.test(detail)) {',
    replace: "if (detail === '') {",
    says: 'My.xcarchive',
    tag: 'tmp-notes',
  },
  // C10
  {
    file: CONTENTS,
    find: 'if (stat.isDirectory() && (stat.mode & 0o200) === 0) {',
    replace: 'if (stat.isDirectory() && stat.mode === 0) {',
    tag: 'read-only',
  },
  {
    file: CONTENTS,
    find: 'if (locked.value.has(path)) {',
    replace: "if (locked.value.has('')) {",
    tag: 'uchg',
  },
  // C11
  {
    file: EVIDENCE,
    find: '    ...processes.holds,\n',
    replace: '',
    tag: 'process',
  },
  {
    file: IN_USE,
    find: 'machine.ownPids.has(first.pid) &&',
    replace: '',
    tag: 'own',
  },
  {
    file: IN_USE,
    find: 'return !handles.every((h) => isFolder(h.path));',
    replace: 'return false;',
    tag: 'watchman',
  },
  {
    file: IN_USE,
    find: "return {holds: [couldNotCheck('C11', machine.handles.error)], parked: []};",
    replace: 'return {holds: [], parked: []};',
    tag: 'lsof',
  },
  // C12
  {
    file: IN_USE,
    find: '} else if (isInside(realOrSame(entry.cwd), root)) {',
    replace: "} else if (entry.cwd === '') {",
    tag: 'registry',
  },
  {
    file: IN_USE,
    find: 'if (entry.cwd == null) {\n',
    replace: 'if (entry.cwd == null) continue;\n    if (entry.pid < 0) {\n',
    tag: 'no-cwd',
  },
  {
    file: IN_USE,
    find: "if (lock.kind === 'held') holds.push(hold('C12', lock.detail));",
    replace: '',
    tag: 'lock',
  },
  {
    file: IN_USE,
    find: "if (startedAt == null) return {detail: shown, kind: 'stale'};",
    replace:
      "if (startedAt !== match[2]) return {detail: shown, kind: 'stale'};",
    tag: 'lock-spelling',
  },
  {
    file: IN_USE,
    find: "holds.push(couldNotCheck('C12', machine.processes.error));",
    replace: '',
    tag: 'ps',
  },
  {
    file: IN_USE,
    find: 'if (!table.byPid.has(1)) {',
    replace: 'if (table.byPid.size === 0) {',
    tag: 'pid-1',
  },
  {
    file: IN_USE,
    find: "kind: 'held',\n    };\n  }\n  const startedAt",
    replace: "kind: 'stale',\n    };\n  }\n  const startedAt",
    says: 'could not check',
    tag: 'lock-ps',
  },
  {
    file: IN_USE,
    find: "holds.push(couldNotCheck('C12', machine.registry.error));",
    replace: '',
    tag: 'no-registry',
  },
  {
    file: IN_USE,
    find: ': registry.problems.length > 0',
    replace: ': registry.problems.length > 99',
    tag: 'bad-registry',
  },
  // C13
  {
    file: IN_USE,
    find: '(text != null && names(text, path));',
    replace: "text === '?';",
    tag: 'pointer',
  },
  {
    file: IN_USE,
    find: '(target != null && isInside(target, root)) ||',
    replace: '',
    tag: 'link-in',
  },
  {
    file: IN_USE,
    find: 'for (const read of [machine.pointers, repoPointers]) {',
    replace: 'for (const read of [machine.pointers]) {',
    tag: 'main-link',
  },
  {
    file: IN_USE,
    find: "holds.push(couldNotCheck('C13', read.error));",
    replace: '',
    tag: 'bad-pointer',
  },
  // C14, C15
  {
    file: EVIDENCE,
    find: 'holds.push(...idleHolds(activity, new Date(task.idleAt)));',
    replace: 'void idleHolds;',
    tag: 'idle',
  },
  {
    file: IDLE,
    find: 'return ids == null\n',
    replace: 'return ids == null || ids.length > 0\n',
    tag: 'open-work',
  },
  // C17
  {
    file: NEEDS,
    find: 'names.find(([name]) => writes(text, name)) ?? [];',
    replace: "names.find(([name]) => writes(text, name) && text === '') ?? [];",
    tag: 'needed',
  },
  {
    file: NEEDS,
    find: 'names.find(([name]) => writes(text, name)) ?? [];',
    replace: "names.find(([name]) => writes(text, name) && text === '') ?? [];",
    tag: 'needed-path',
  },
  {
    file: NEEDS,
    find: "return {holds: [couldNotCheck('C17', beads.error)], needs: []};",
    replace: 'void couldNotCheck;\n    return {holds: [], needs: []};',
    tag: 'bad-beads',
  },
  {
    file: EVIDENCE,
    find: '.filter(([worktree]) => about(worktree) != null)',
    replace: '.filter(([worktree]) => about(worktree) === "nothing")',
    tag: 'keep',
  },
  // F1 to F5: without each rule the fixture is held again
  {
    file: BUILT,
    find: "part === 'node_modules' ||\n      part === 'Pods' ||\n      part.endsWith('.xcframework')",
    replace:
      "part === 'nothing' ||\n      part === 'Pods' ||\n      part.endsWith('.xcframework')",
    says: 'P.dSYM',
    tag: 'shipped',
  },
  {
    file: IN_USE,
    find: 'worksElsewhere(machine, first.pid, root),',
    replace: 'first.pid < 0,',
    says: 'open .claude/.cc-writes',
    tag: 'left',
  },
  {
    file: EVIDENCE,
    find: "if (recent.length > 0) holds.push(hold('C11', `in use: ${line}`));",
    replace: 'if (recent.length > 99) holds.push(...recent);',
    tag: 'parked',
  },
  {
    file: CONTENTS,
    find: "name.startsWith('.detox-build') ? DETOX_ITEMS : [],",
    replace: '[],',
    says: '.detox-build/',
    tag: 'client-stamp',
  },
  {
    file: CONTENTS,
    find: 'SWIFTPM_CLONE.test(`${repo}/`) &&',
    replace: "SWIFTPM_CLONE.test('') &&",
    says: 'is a git repository of its own',
    tag: 'swiftpm',
  },
  {
    file: GIT_STATE,
    find: '      files: [{bytes: size, name: SET_ASIDE, sha256}],\n      holds: [',
    replace:
      '      files: [{bytes: size, name: SET_ASIDE, sha256}],\n      holds: [].length === 0 ? [] : [',
    tag: 'private-patch',
  },
  // finish: the switch
  {
    file: HISTORY,
    find: ": removalSwitch(io.env, 'finish').off;",
    replace:
      ": removalSwitch(io.env, 'finish').off?.slice(0, 0) === '' ? null : null;",
    says: 'NOTHING IS REMOVED OR WRITTEN: switched off',
    tag: 'switch',
  },
  {
    file: SETTINGS,
    find: 'off: `the user config could not be read, which counts as switched off: ${settings.error}`,',
    replace: 'off: null,',
    says: 'Expected to contain: "counts as switched off"',
    tag: 'user-only',
  },
  {
    file: SETTINGS,
    find: "...(command === 'sweep' && !sweep ? ['sweep'] : []),",
    replace: '',
    says: 'switched off: sweep is not',
    tag: 'sweep-switch',
  },
  // The list Justin reads, and the daily job (home-base-qxz04.31.3)
  {
    file: 'src/worktree-retire/report-groups.ts',
    find: 'else groups.asIs.push(row);',
    replace: '',
    says: 'the list holds 11 worktrees and the plan 12',
    tag: 'every',
  },
  {
    file: 'src/worktree-retire/report-page.ts',
    find: 'if (missing > 0 && known.length === 0) return UNKNOWN;',
    replace: '',
    says: 'could not check in total',
    tag: 'not-measured',
  },
  {
    file: 'src/worktree-retire/report-facts.ts',
    find: 'if (mine == null || !sameSize.some((other) => hash(other) === mine)) {',
    replace: 'if (mine == null) {',
    says: 'main folder: 1 of 2',
    tag: 'media',
  },
  {
    file: HISTORY,
    find: 'if (args.scheduled === true && off != null) {',
    replace: 'if (args.dryRun && args.scheduled === true && off != null) {',
    says: 'Nothing was read or removed',
    tag: 'off',
  },
  {
    file: CONTENTS,
    find: "${inside.map((detail) => `; ${detail}`).join('')}",
    replace: '',
    says: 'holds built things: Demo.app',
    tag: 'app-named',
  },
  // finish: accepting
  {
    file: ACCEPT,
    find: '(whole ?? why.get(entry.acceptKey));',
    replace:
      "(whole ?? why.get(entry.acceptKey) ?? (own.length > 0 ? 'any key' : undefined));",
    says: REMOVED,
    tag: 'old-key',
  },
  {
    file: ACCEPT,
    find: "const stays = verdicts.filter((entry) => entry.verdict !== 'junk');",
    replace:
      "const stays = verdicts.filter((entry) => entry.verdict === 'keep');",
    says: '4 may go, 1 held',
    tag: 'verdict',
  },
  // finish: saving
  {
    file: SAVING,
    find: 'saved.change = result.stampDir;',
    replace: 'saved.change = null;',
    says: 'worktree-salvage restore',
    tag: 'change',
  },
  {
    file: SAVING,
    find: 'saved.privateFiles.push(dest);',
    replace: '',
    says: 'ENOENT',
    tag: 'private-copy',
  },
  {
    file: SAVING,
    find: 'for (const sha of evidence.reflogTips) {',
    replace: 'for (const sha of evidence.reflogTips.slice(99)) {',
    // The proof that follows refuses to go on (M1).
    says: 'Expected: 0\nReceived: 1',
    tag: 'keep-commits',
  },
  {
    file: SAVING,
    find: 'if (copied !== read.sha256) {',
    replace: "if (copied === '') {",
    says: REMOVED,
    tag: 'copy',
  },
  {
    file: SAVING,
    find: 'return free < bytes + FREE_SPACE_MARGIN',
    replace: 'return free < bytes - FREE_SPACE_MARGIN',
    says: REMOVED,
    tag: 'space',
  },
  {
    file: SAVING,
    find: 'if (!same(join(now.path, file.path), file.sha256)) {',
    replace: "if (file.path === '') {",
    says: REMOVED,
    tag: 'changed-after',
  },
  // finish: the order
  {
    file: FINISH,
    find: "return failed(\n      'record',\n      `its record could not be written: ${messageOf(error)}`,\n    );",
    replace: 'void error;',
    // It was removed with no record, and only the last write said so.
    says: 'the worktree is removed, but its record still says',
    tag: 'record',
  },
  {
    file: FINISH,
    find: '...recheckDifferences(evidence, second),\n    ...(now.go ? [] : now.reasons),',
    replace: '...(now.go ? [] : []),',
    says: REMOVED,
    tag: 'second-reading',
  },
  {
    file: REMOVE,
    find: '  if (changed != null) return changed;\n',
    replace: '',
    says: REMOVED,
    tag: 'last-look',
  },
  {
    file: REMOVE,
    find: 'if (text !== stale.detail.trim()) return `its lock changed: ${text}`;',
    replace: 'void text;',
    says: REMOVED,
    tag: 'new-lock',
  },
  {
    file: REMOVE,
    find: "? 'only bun install changed bun.lock, and its patch is saved'",
    replace: '? null',
    says: '--force: only bun install',
    tag: 'force-lock',
  },
  {
    file: OUTCOMES,
    find: "const stopped =\n      outcome.kind === 'failed'",
    replace: "const stopped =\n      outcome.name === ''",
    says: '1 worktree not tried',
    tag: 'stop',
  },
  {
    file: FINISH,
    find: "if (lock.kind === 'busy') {",
    replace: "if (lock.kind === 'busy' && options.stamp === '') {",
    says: 'another finish is at work',
    tag: 'run-lock',
  },
  {
    file: FINISH,
    find: 'branchSha(target.repoRoot, branch) !== head',
    replace: 'branchSha(target.repoRoot, branch) == null',
    says: 'Expected: 1',
    tag: 'branch',
  },
  // the hook
  {
    file: HOOK,
    find: "    ? 'Claude Code would delete the worktree without looking at what only it holds'",
    replace: '    ? null',
    says: 'Expected: 2\nReceived: 0',
    tag: 'hook-remove',
  },
  {
    file: HOOK,
    find: "if (action === 'keep') return null;",
    replace: "if (action !== 'remove') return null;",
    says: 'Expected: 2\nReceived: 0',
    tag: 'hook-unknown',
  },
  {
    file: HOOK,
    find: 'tool_name: z.string(),',
    replace: "tool_name: z.string().default(''),",
    says: 'Expected: 2\nReceived: 0',
    tag: 'hook-no-tool',
  },
  {
    file: HOOK,
    find: 'return `the hook payload on stdin is not JSON (${String(error)})`;',
    replace: "return error == null ? '' : null;",
    says: 'Expected: 2\nReceived: 0',
    tag: 'hook-json',
  },
  {
    file: 'src/worktree-salvage/command.ts',
    find: 'let code = 2;',
    replace: 'let code = 1;',
    says: 'Expected: 2\nReceived: 1',
    tag: 'hook-throws',
  },
  {
    file: HOOK,
    find: "onFailure: 'block',",
    replace: '',
    says: 'onFailure',
    tag: 'hook-entry',
  },
  {
    file: HOOK,
    find: '"$code." \'${INSTEAD}\' >&2; exit ${HOOK_BLOCK_EXIT}; }`',
    replace: '"$code." \'${INSTEAD}\' >&2; exit "$code"; }`',
    says: 'Expected: 2',
    tag: 'hook-launcher',
  },
  {
    file: HOOK,
    find: '*\'"tool_input":{"action":"keep"\'*) exit 0;;',
    replace: '*\'"action":"no"\'*) exit 0;;',
    says: 'Expected: 0',
    tag: 'hook-keep',
  },
  // Could not check
  {
    file: EVIDENCE,
    find: "      couldNotCheck('C5', status.error),\n      couldNotCheck('C6', status.error),\n",
    replace: '',
    says: '-   "C5"',
    tag: 'git',
  },
  {
    file: EVIDENCE,
    find: "      couldNotCheck('C7', survey.error),\n      couldNotCheck('C10', survey.error),\n",
    replace: '',
    tag: 'unreadable',
  },
  {
    file: EVIDENCE,
    find: "if (!reflogOnly.ok) holds.push(couldNotCheck('C16', reflogOnly.error));",
    replace: '',
    tag: 'bad-reflog',
  },
  // run
  {
    file: RUN,
    find: "if (typeof version === 'number' && version !== PLAN_SCHEMA_VERSION) {",
    replace: "if (typeof version === 'string') {",
    says: 'schema 1',
    tag: 'schema',
  },
  // The independent review of 2026-12-22 (home-base-qxz04.31.4)
  {
    file: NEEDS,
    find: 'names.find(([name]) => writes(text, name)) ?? [];',
    replace: "names.find(([name]) => writes(text, name) && text === '') ?? [];",
    tag: 'need-word',
  },
  {
    file: NEEDS,
    find: 'new Map([[folded(basename(folder)), folder]])',
    replace: 'new Map([[folded(folder), folder]])',
    tag: 'need-deep',
  },
  {
    file: EVIDENCE,
    find: '!state.verified : state.strays.length > 0',
    replace: '!state.verified : state.strays.length > 99',
    tag: 'uninitialised',
  },
  {
    file: SAFETY,
    find: "['rev-list', '--all', '--reflog', '--stdin'],",
    replace: "['rev-list', '--branches', '--stdin'],",
    tag: 'sub-reflog',
  },
  {
    file: GIT_STATE,
    find: 'existsSync(join(gitDir, SET_ASIDE))',
    replace: "existsSync(join(gitDir, 'no such file'))",
    tag: 'sub-paused',
  },
  {
    file: SAFETY,
    find: "git(cwd, ['ls-remote', '--', remote], true);",
    replace:
      "git(cwd, ['for-each-ref', '--format=%(objectname)%09x', 'refs/remotes'], true);",
    tag: 'sub-remote-now',
  },
  {
    file: SAFETY,
    find: 'return only.length > 0 && errors.length > 0',
    replace: 'if (errors.length > 0) return [];\n  return errors.length > 0',
    tag: 'sub-remote-dead',
  },
  {
    file: CONTENTS,
    find: "say('holds signing files', below(signing));",
    replace: '',
    tag: 'signing',
  },
  {
    file: BUILT,
    find: "name !== 'debug.keystore' &&",
    replace: '',
    says: 'debug.keystore',
    tag: 'signing-debug',
  },
  {
    file: CONTENTS,
    find: 'workInClone(root, repo) == null',
    replace: 'workInClone(root, repo) !== ""',
    tag: 'rebuildable-repo',
  },
  {
    file: CONTENTS,
    find: "fetched.value.includes('+refs/*:refs/*')",
    replace: "fetched.value === ''",
    says: '.build/repositories/dep/ is a git repository of its own',
    tag: 'package-clone',
  },
  {
    file: CONTENTS,
    find: "say('holds downloaded or received files', [...received.value].sort());",
    replace: '',
    tag: 'received',
  },
  {
    file: BUILT,
    find: 'const name = dirent.name.toLowerCase();',
    replace: 'const name = dirent.name;',
    tag: 'built-case',
  },
  {
    file: BUILT,
    find: '      ZIPPED.test(name) ||\n',
    replace: '',
    says: 'holds archives',
    tag: 'built-zipped',
  },
  {
    file: BUILT,
    find: "(name.endsWith('.xcframework') && !isInstalled(entry, rel)) ||",
    replace: '',
    tag: 'built-xcframework',
  },
  {
    file: CONTENTS,
    find: 'classes.rebuildable.push({list: list.value, path, why});',
    replace: 'classes.rebuildable.push({list: [], path, why});',
    says: 'ios/build/Run.xcresult',
    tag: 'listed',
  },
  {
    file: FINISH,
    find: '...rebuildable.flatMap((folder) => folder.list),',
    replace: '',
    says: 'Expected to contain',
    tag: 'listed-record',
  },
  {
    file: CONTENTS,
    find: '(file) => mainRoot == null || !sameAsMain(root, mainRoot, file),',
    replace: "(file) => file.rel === '',",
    says: 'my-hook.sh',
    tag: 'husky',
  },
  {
    file: CONTENTS,
    find: '|CACHEDIR\\.TAG)$/u,',
    replace: '|.*)$/u,',
    tag: 'target',
  },
  {
    file: REMOVE,
    find: 'if (other.length > 0) {',
    replace: 'if (other.length > 99) {',
    says: REMOVED,
    tag: 'last-class',
  },
  {
    file: IDLE,
    find: 'ignored != null && ignored.ms > signs.value.ms',
    replace: 'ignored != null && ignored.ms < 0',
    tag: 'idle-ignored',
  },
  {
    file: PROCESSES,
    find: "env: {...process.env, LC_ALL: 'en_US.UTF-8'},",
    replace: 'env: process.env,',
    says: 'Expected to contain: "é—.txt"',
    tag: 'lsof-locale',
  },
  {
    file: PROCESSES,
    find: 'return unescaped(path).normalize',
    replace: 'return path.normalize',
    tag: 'lsof-escape',
  },
  {
    file: PROCESSES,
    find: ".normalize('NFC').toLowerCase();",
    replace: ".normalize('NFC');",
    tag: 'lsof-case',
  },
  {
    file: CONTENTS,
    find: 'for (const all of kinds.values()) {',
    replace:
      "for (const all of files.some((file) => file.path.endsWith('.db')) ? [] : kinds.values()) {",
    says: 'Received: ".beads/beads.db"',
    tag: 'history-db',
  },
  {
    file: EVIDENCE,
    find: 'if (status.ok && status.value.filtered.length > 0) {',
    replace: 'if (status.ok && status.value.filtered.length > 99) {',
    tag: 'filter',
  },
  {
    file: CONTENTS,
    find: "...['-iname', '.git', '-o'],",
    replace: "...['-name', '.git', '-o'],",
    tag: 'git-case',
  },
  {
    file: SETTINGS,
    find: 'if (repo != null) {',
    replace: "if (repo === '') {",
    says: 'Expected: true\nReceived: false',
    tag: 'config-in-repo',
  },
  {
    file: FINISH,
    find: 'if (place != null) return left(place);',
    replace: 'void place;',
    says: 'Expected: true\nReceived: false',
    tag: 'state-in-repo',
  },
  {
    file: UNCOMMITTED,
    find: "'--binary', '--full-index',",
    replace: "'--full-index',",
    says: 'Binary files',
    tag: 'bun-binary',
  },
  {
    file: REMOVE,
    find: 'const status = link.ok\n    ?',
    replace: "const status = link.ok || path !== ''\n    ?",
    says: 'git status shows nothing changed',
    tag: 'leftover-link',
  },
  {
    file: CONTENTS,
    find: 'if (!DENIES_DELETION.test(all.value)) continue;',
    replace: 'if (batch.length > 0) continue;',
    tag: 'acl',
  },
  {
    file: SAFETY,
    find: 'return mine == null || commonDirOf(real) === mine;',
    replace: "return mine == null || real === resolve(mine, '..');",
    says: 'Received: "yes"',
    tag: 'same-repo-link',
  },
  {
    file: SAFETY,
    find: 'const address = addressOf(cwd, remote);',
    replace: 'const address = url;',
    says: 'Received: "yes"',
    tag: 'same-repo-rule',
  },
  {
    file: CONTENTS,
    find: '\\t${file.ctimeMs}`;',
    replace: '`;',
    says: 'Expected: not',
    tag: 'ctime',
  },
  {
    file: 'src/worktree-retire/run-lock.ts',
    find: "database.run('BEGIN IMMEDIATE');",
    replace: "database.run('BEGIN DEFERRED');",
    says: '- []',
    tag: 'lock-race',
  },
  {
    file: 'src/worktree-retire/run-lock.ts',
    find: "database.run('BEGIN IMMEDIATE');",
    replace: "database.run('BEGIN EXCLUSIVE');",
    says: 'Expected: 60',
    tag: 'lock-race',
  },
  {
    file: CONTENTS,
    find: '/^(?:\\.DS_Store|\\.eslintcache|dynamic',
    replace: '/^(?:\\.eslintcache|dynamic',
    says: 'src/.DS_Store',
    tag: 'ds-store',
  },
  {
    file: GIT_ENV,
    find: "!name.startsWith('GIT_')",
    replace: "name !== ''",
    says: 'C1: not a worktree of this repo',
    tag: 'git-env',
  },
  {
    file: GIT_ENV,
    find: "!name.startsWith('GIT_')",
    replace: "name !== ''",
    says: 'error: expect(received).toEqual(expected)',
    tag: 'git-env-safety',
  },
  // The second review (home-base-qxz04.31.5).
  {
    file: HISTORY,
    find: '(entry) => !known.has(entry.worktree)',
    replace: "(entry) => entry.worktree === ''",
    says: 'Expected: 2\nReceived: 0',
    tag: 'verdict-unknown',
  },
  {
    file: EVIDENCE,
    find: '.filter(({worktree}) => about(worktree) != null)',
    replace: '.filter(({worktree}) => about(worktree) === "nothing")',
    says: 'Expected: true\nReceived: false',
    tag: 'keep-stored',
  },
  {
    file: HISTORY,
    find: 'const lost = rememberKeeps(io.env, keeps);',
    replace: 'const lost = null;',
    says: 'Expected: true\nReceived: false',
    tag: 'keep-stored',
  },
  {
    file: HISTORY,
    find: 'if (keeps.length > 0 && !args.dryRun) {',
    replace:
      'if (keeps.length > 0 && !args.dryRun && removalSwitch(io.env, "finish").off == null) {',
    says: 'Expected: 1\nReceived: 0',
    tag: 'keep-off',
  },
  // The page stores no verdict (home-base-qxz04.31.6, S1): put the storing back.
  {
    file: REPORT,
    find: 'const going = goingRows(groups);',
    replace:
      "const going = goingRows(groups);\n  (await import('./keeps')).rememberKeeps(io.env, verdicts);",
    says: 'keeps.jsonl',
    tag: 'page-stores',
  },
  {
    file: EVIDENCE,
    find: "[couldNotCheck('C17', kept.error)]",
    replace: '[]',
    says: 'Expected: true\nReceived: false',
    tag: 'keep-unreadable',
  },
  {
    file: KEEPS,
    find: "(keep) => keep.verdict !== 'forget'",
    replace: "(keep) => keep.why !== ''",
    says: '--forget-keep primary/done',
    tag: 'keep-forget',
  },
  {
    file: NAMES,
    find: 'return folded(worktree.trim());',
    replace: 'return worktree;',
    says: 'on the keep list of the user config: mine',
    tag: 'keep-case',
  },
  {
    file: FINISH,
    find: 'idleNow: target.planned?.idle == null ? undefined : now,',
    replace:
      "idleNow: target.planned?.idle == null || options.command === 'run' ? undefined : now,",
    says: 'Expected: true\nReceived: false',
    tag: 'run-idle',
  },
  {
    file: GIT_STATE,
    find: 'return left.length === 0 && initialized.length > 0',
    replace: 'return left.length < 99 || initialized.length > 99',
    tag: 'modules-left',
  },
  {
    file: GIT_STATE,
    find: 'if (strange.length > 0) {',
    replace: 'if (strange.length > 99) {',
    says: 'Expected to contain: "C8"',
    tag: 'modules-strange',
  },
  {
    file: GIT_STATE,
    find: 'left.push(entry.rel);',
    replace: 'void left;',
    says: 'Expected to contain: "C8"',
    tag: 'modules-beside',
  },
  {
    file: CONTENTS,
    find: "said.split('\\n').some((line) => !NO_COMMIT_MADE.test(line))",
    replace:
      "said.split('\\n').some((line) => !NO_COMMIT_MADE.test(line)) && said === 'x'",
    tag: 'clone-remote-now',
  },
  {
    file: CONTENTS,
    find: 'const changed = [...uncommitted, ...nestedRepos, ...hidden, ...filtered];',
    replace:
      'const changed = [...uncommitted, ...nestedRepos, ...filtered]; void hidden;',
    tag: 'clone-hidden',
  },
  {
    file: COMMITS,
    find: "const kept = ['--branches', '--tags'];",
    replace: "const kept = ['--all'];",
    says: '"value": []',
    tag: 'reflog-remembered',
  },
  {
    file: NEEDS,
    find: 'names.find(([name]) => writes(text, name)) ?? [];',
    replace: "names.find(([name]) => writes(text, name) && text === '') ?? [];",
    tag: 'need-any',
  },
  {
    file: NEEDS,
    find: '...ids.map((id) => `(?<![0-9a-z])${id}`),',
    replace: '...ids.slice(99),',
    says: '"C17"',
    tag: 'need-agent',
  },
  {
    file: BUILT,
    find: '/\\.(?:cer|key|pem)$/',
    replace: '/\\.(?:never)$/',
    tag: 'signing-shipped',
  },
  {
    file: BUILT,
    find: '/\\.(?:jks|keystore)|',
    replace: '/\\.(?:jks|keystore)$|',
    tag: 'signing-anywhere',
  },
  {
    file: BUILT,
    find: 'key(?:store)?\\.properties',
    replace: 'keystore\\.properties',
    tag: 'signing-gradle',
  },
  {
    file: BUILT,
    find: '          !isInstalled(entry, rel) &&\n          !SWIFTPM',
    replace: '          !SWIFTPM',
    says: 'holds signing files',
    tag: 'signing-package',
  },
  {
    file: CONTENTS,
    find: '/^\\.(?:DS_Store|modules\\.yaml',
    replace: '/^\\.(?:.*|DS_Store|modules\\.yaml',
    says: 'node_modules/: holds .env.mine',
    tag: 'top-dot',
  },
  {
    file: CONTENTS,
    find: '/^(?:\\.DS_Store|\\.buildSystem',
    replace: '/^(?:\\..*|\\.DS_Store|\\.buildSystem',
    says: '.build/: holds .notes',
    tag: 'top-dot',
  },
  {
    file: EVIDENCE,
    find: 'if (entry.prunable) {',
    replace: 'if (entry.prunable && real === "") {',
    says: 'half removed',
    tag: 'half-removed',
  },
  {
    file: UNCOMMITTED,
    find: '!size.ok || size.value > CHANGE_LIMIT_BYTES',
    replace: '!size.ok',
    says: 'so no key accepts it',
    tag: 'change-too-big',
  },
  {
    file: HISTORY,
    find: 'args.scheduled === true ? SCHEDULED_LIMIT : null;',
    replace: 'null;',
    says: 'Ready: 42',
    tag: 'sweep-limit',
  },
  {
    file: HISTORY,
    find: 'failed ||= !nothingBroke(all.outcomes);',
    replace: '',
    says: 'Expected: 1\nReceived: 0',
    tag: 'sweep-middle',
  },
  {
    file: 'src/worktree-retire/command.ts',
    find: 'The remove switch does NOT cover run',
    replace: 'The remove switch',
    says: 'does NOT cover run',
    tag: 'run-switch-text',
  },
  // The third review (home-base-qxz04.31.7)
  {
    file: CONTENTS,
    find: '      natives.push(...own.value);',
    replace: '      void own.value;',
    says: 'no copy of',
    tag: 'native',
  },
  {
    file: CONTENTS,
    find: '} else if (size > CHANGE_LIMIT_BYTES) {',
    replace: '} else if (size < 0) {',
    tag: 'native-big',
  },
  {
    file: REMOVE,
    find: '    ...classes.copied.map((file) => `${copiedLine(file)} (copied)`),\n',
    replace: '',
    says: 'Expected: true\nReceived: false',
    tag: 'native-look',
  },
  {
    file: TYPES,
    find: 'listOrNone(classes.copied.map(copiedLine)),',
    replace: "'',",
    says: 'Expected: true\nReceived: false',
    tag: 'native-recheck',
  },
  {
    file: SAVING,
    find: '      const problem = copyNative(evidence.path, saved.native, file, seams);\n      if (problem != null) return',
    replace:
      "      const problem = copyNative(evidence.path, saved.native, file, seams);\n      if (problem === '') return",
    says: 'Expected: true\nReceived: false',
    tag: 'native-copy',
  },
  {
    file: CONTENTS,
    find: 'if (natives.length > 0 && !task.beadsAreCopied) {',
    replace: 'if (natives.length < 0) {',
    tag: 'native-submodule',
  },
  {
    file: NEEDS,
    find: 'names.find(([name]) => writes(text, name)) ?? [];',
    replace: "names.find(([name]) => writes(text, name) && text === '') ?? [];",
    tag: 'need-folder',
  },
  {
    file: NEEDS,
    find: 'if (folder == null || NOTHING_LOST.test(folder)) continue;',
    replace: 'if (folder == null) continue;',
    says: 'names node_modules in it',
    tag: 'need-not',
  },
  {
    file: KEEPS,
    find: 'return keys.flatMap((key) => {',
    replace: 'return keys.slice(keys.length).flatMap((key) => {',
    tag: 'keep-key',
  },
  {
    file: KEEPS,
    find: '(mine ? known : others).has(nameKey(key))',
    replace: 'known.has(nameKey(key))',
    says: 'names no worktree of',
    tag: 'keep-other',
  },
  {
    file: HISTORY,
    find: 'failed ||= badKeys.size > 0;',
    replace: '',
    says: 'Expected: 1\nReceived: 0',
    tag: 'keep-sweep',
  },
  {
    file: CONFIG,
    find: "errorCode(error) === 'ENOENT' && nothingAt(path)",
    replace: "errorCode(error) === 'ENOENT'",
    tag: 'config-link',
  },
  {
    file: KEEPS,
    find: 'if (isAbsent(path)) {',
    replace: 'if (Bun.file(path).size === 0) {',
    says: 'Expected to contain: "the stored keep verdicts"',
    tag: 'keeps-link',
  },
  {
    file: IN_USE,
    find: '...outside.bins.flatMap(linksIn),',
    replace: '',
    tag: 'pointer-bin',
  },
  {
    file: IN_USE,
    find: '...CLAUDE_FOLDERS.flatMap((name) =>',
    replace: '...CLAUDE_FOLDERS.slice(9).flatMap((name) =>',
    tag: 'pointer-claude',
  },
  {
    file: IN_USE,
    find: "linksTwoDeep(join(home, '.claude', name)),",
    replace: "linksIn(join(home, '.claude', name)),",
    tag: 'pointer-deep',
  },
  {
    file: IN_USE,
    find: '...DOT_FILES.flatMap((name) => fileAt(join(home, name))),',
    replace: '',
    tag: 'pointer-dot',
  },
  {
    file: IN_USE,
    find: 'text: folded(crontab.value),',
    replace: "text: '',",
    tag: 'pointer-cron',
  },
  {
    file: IN_USE,
    find: "...linksIn(join(commonDir, 'hooks')),",
    replace: '',
    tag: 'pointer-hook',
  },
  {
    file: IN_USE,
    find: 'if (!crontab.ok) return crontab;',
    replace: 'if (!crontab.ok) return {ok: true, value: []};',
    tag: 'pointer-unread',
  },
  {
    file: CONTENTS,
    find: 'new Set([newest, largest])',
    replace: 'new Set([newest])',
    says: 'issues.20261202_000000_1.jsonl',
    tag: 'history-largest',
  },
  {
    file: CONTENTS,
    find: 'if (kind == null) copyToo(file);',
    replace: 'if (kind == null) continue;',
    says: 'beads.db.good',
    tag: 'history-odd',
  },
  {
    file: COMMITS,
    find: "const kept = ['--branches', '--tags'];",
    replace: "const kept = ['--all'];",
    says: '"value": []',
    tag: 'detached-ref',
  },
  {
    file: CONTENTS,
    find: 'entry.isFile() ? own.files : own.folders;',
    replace: 'entry.isFile() ? own.files : null;',
    tag: 'top-folder',
  },
  {
    file: CONTENTS,
    find: 'dynamic-version\\.local\\.(?:d\\.ts|json)',
    replace: 'dynamic-version\\.local\\.[a-z.]+',
    tag: 'dynamic-version',
  },
  {
    file: BUILT,
    find: '(?:aab|apks?|dmg|pkg|prefpane|saver)',
    replace: '(?:aab|apk|dmg|pkg)',
    tag: 'built-kinds',
  },
  {
    file: BUILT,
    find: 'PACKED.test(name) &&',
    replace: "name === '' &&",
    tag: 'packed',
  },
  {
    file: BUILT,
    find: '!SWIFTPM_OWN.test(path)',
    replace: "path !== ''",
    says: 'holds archives',
    tag: 'packed-shipped',
  },
  {
    file: CONTENTS,
    find: 'return SWIFTPM_MIRROR.test(`${repo}/`) &&',
    replace: "return repo !== '' &&",
    tag: 'mirror',
  },
  {
    file: CONTENTS,
    find: 'if (task.forIdle === true) {',
    replace: 'if (task.forIdle === null) {',
    tag: 'idle-build',
  },
  {
    file: FINISH,
    find: 'if (saved.native != null) {',
    replace: "if (saved.native === '') {",
    says: 'is not back',
    tag: 'restore-native',
  },
  {
    file: FINISH,
    find: 'if (saved.beads != null) {',
    replace: "if (saved.beads === '') {",
    says: 'is not back',
    tag: 'restore-beads',
  },
  {
    file: FINISH,
    find: 'for (const file of saved.privateFiles) {',
    replace: 'for (const file of saved.privateFiles.slice(9)) {',
    says: 'is not back',
    tag: 'restore-patch',
  },
  {
    file: FINISH,
    find: 'for (const ref of saved.refs) {',
    replace: 'for (const ref of saved.refs.slice(9)) {',
    says: 'retired/done/',
    tag: 'restore-ref',
  },
  {
    file: FINISH,
    find: 'if (target.defaultBranch != null && defaultBranch !== target.defaultBranch) {',
    replace: "if (target.defaultBranch === '') {",
    says: 'its default branch is',
    tag: 'default-branch',
  },
  // The backlog path, attacked by a fourth reviewer (home-base-qxz04.31.8)
  {
    file: CONTENTS,
    find: "    if (kind != null) {\n      holds.push(\n        hold('C7'",
    replace: "    if (kind === '') {\n      holds.push(\n        hold('C7'",
    says: 'expect(received).toEqual(expected)',
    tag: 'inner-key',
  },
  {
    file: IN_USE,
    find: 'found.push({name: `${repo.name}/',
    replace: 'if (link === "") found.push({name: `${repo.name}/',
    says: 'expect(received).toEqual(expected)',
    tag: 'inner-other',
  },
  {
    file: ACCEPT,
    find: '...evidence.inside.flatMap(',
    replace: '...evidence.inside.slice(9).flatMap(',
    says: 'it goes',
    tag: 'inner-verdict',
  },
  {
    file: EVIDENCE,
    find: '...inside.map((one): [string, string]',
    replace: '...inside.slice(9).map((one): [string, string]',
    says: 'which lies inside it): mine',
    tag: 'inner-keep',
  },
  {
    file: RESTORE,
    find: '(entry.mode == null || (stat.mode & 0o7777) === modeOf(entry)) &&',
    replace: '',
    says: 'Expected: "755"',
    tag: 'restore-mode',
  },
  {
    file: FINISH,
    find: '# The branch named ${head}.',
    replace: '# The branch.',
    says: 'The branch named',
    tag: 'restore-head',
  },
  {
    file: FINISH,
    find: '...(staged.length === 0',
    replace: '...(staged.length < 99',
    says: 'A. staged.txt',
    tag: 'restore-staged',
  },
  {
    file: VERIFY,
    find: 'before.map(statusKey)',
    replace: 'before.slice(-1).map(statusKey)',
    says: 'it was NOT removed',
    tag: 'two-lines',
  },
  {
    file: RESTORE,
    find: '.filter((one) => !written.has(one))',
    replace: ".filter((one) => one !== '' || written.has(one))",
    says: 'nothing was restored',
    tag: 'restore-cached',
  },
  {
    file: OUTCOMES,
    find: 'gone >= limit',
    replace: 'index >= limit && gone >= 0',
    says: 'expect(received).toEqual(expected)',
    tag: 'limit',
  },
  {
    file: BACKLOG,
    find: 'if (record == null) gone.add(path);',
    replace:
      "if (record == null)\n        removed.set(path, {file: '', path, startedAt: '', worktree: ''});",
    says: 'Already removed: 0.',
    tag: 'gone-unrecorded',
  },
  {
    file: RUN,
    find: '          !removed.has(w.path) &&\n',
    replace: '',
    says: 'Type 2 to remove',
    tag: 'run-again',
  },
  {
    file: BACKLOG,
    find: 'new Set([...names, ...records.map((one) => one.worktree)])',
    replace: 'new Set(names)',
    says: 'refused',
    tag: 'name-removed',
  },
  {
    file: OUTCOMES,
    find: 'outcome.broke) broken += 1;',
    replace: 'outcome.broke) broken += 9;',
    says: 'expect(received).toEqual(expected)',
    tag: 'broke-on',
  },
  {
    file: OUTCOMES,
    find: 'BROKEN_IN_A_ROW = 3',
    replace: 'BROKEN_IN_A_ROW = 99',
    says: 'Expected: true\nReceived: false',
    tag: 'broke-three',
  },
  {
    file: FINISH,
    find: 'if (!existsSync(target.repoRoot)) {',
    replace: "if (target.repoRoot === '') {",
    says: 'its repo is not at',
    tag: 'repo-moved',
  },
  {
    file: ACCEPT,
    find: '.filter((name) => named.has(name))',
    replace: ".filter((name) => named.has(name) && name === '')",
    says: 'Two worktrees have the same name: 2',
    tag: 'same-name',
  },
  {
    file: PAGE,
    find: '...(notMerged(row)\n      ? [',
    replace: "...(row.worktree === ''\n      ? [",
    says: 'Not merged. Its commits',
    tag: 'row-remote',
  },
  {
    file: PAGE,
    find: '...row.goes.repositories.map(',
    replace: '...row.goes.repositories.slice(9).map(',
    says: 'its commits too',
    tag: 'row-repo',
  },
  {
    file: GOES,
    find: '...ignored.declared.map(',
    replace: '...ignored.declared.slice(9).map(',
    says: 'artifacts/ 1 file',
    tag: 'row-lost',
  },
  {
    file: PAGE,
    find: '    ...row.steps.map(e),\n',
    replace: '',
    says: 'The lock of a Claude session',
    tag: 'row-step',
  },
  {
    file: GOES,
    find: '...goes.repositories.map(',
    replace: '...goes.repositories.slice(9).map(',
    says: 'commits included',
    tag: 'dry-run',
  },
  {
    file: GROUPS,
    find: 'if (removed.has(evidence.path)) groups',
    replace: 'if (removed.size < 0) groups',
    says: 'Nothing has been deleted',
    tag: 'page-removed',
  },
  {
    file: GROUPS,
    find: 'else if (gone.has(evidence.path)) {',
    replace: 'else if (gone.size < 0) {',
    says: '<b>1</b>would go',
    tag: 'page-gone',
  },
  {
    file: TRUTH,
    find: '`the folder is gone, and this run ended',
    replace: '`removed; this run ended',
    says: 'the folder is gone, and this run',
    tag: 'log-gone',
  },
  {
    file: RECORD,
    find: "entry.isFile() && entry.name.endsWith('.json')",
    replace: "entry.name.endsWith('.json')",
    // Read as a record, its folder holds the worktree itself (M4).
    says: 'Expected: 0\nReceived: 1',
    tag: 'log-name',
  },
  {
    file: SAFETY,
    find: "const ssh = sshCommand.trim() === '' ? 'ssh' : sshCommand.trim();",
    replace: "const ssh = sshCommand === '' ? '' : 'ssh';",
    says: 'origin has it now',
    tag: 'ssh-own',
  },
  {
    file: GIT_ENV,
    find: 'own > 0 ? own : 120_000',
    replace: 'own < 0 ? own : 0',
    says: 'Expected: < 15000',
    tag: 'time-limit',
  },
  // home-base-qxz04.31.10
  {
    file: STATUSES,
    find: '    rmSync(temp, {force: true, recursive: true});\n',
    replace: '',
    says: 'worktree-retire-index-',
    tag: 'index-left',
  },
  {
    file: NEEDS,
    find: 'lost ? files : []',
    replace: '[]',
    tag: 'need-below',
  },
  {
    file: NEEDS,
    find: "['tmp', ...generated.map(withoutSlash)]",
    replace: "['tmp', ...generated.slice(9)]",
    tag: 'need-declared',
  },
  {
    file: NAMES,
    find: "text.normalize('NFC').toLowerCase()",
    replace: 'text.toLowerCase()',
    tag: 'need-form',
  },
  {
    file: NEEDS,
    find: '...(Array.isArray(issue.labels) ?',
    replace: "...(issue.labels === '' ?",
    tag: 'need-label',
  },
  {
    file: KEEPS,
    find: "return !isAbsent(join(home, 'Dev', owner, '.git'));",
    replace: "return !isAbsent(join(home, 'Dev', owner));",
    says: 'names no worktree of notes',
    tag: 'keep-owner',
  },
  {
    file: KEEPS,
    find: "if (['', '.', '..'].includes(owner)) return false;",
    replace: '',
    says: 'config is not <repo>/<name>',
    tag: 'keep-owner',
  },
  {
    file: BACKLOG,
    find: 'if (record != null) back.set(path, record);',
    replace: 'if (record != null) gone.delete(path);',
    says: '1 of 2  a1: removed',
    tag: 'back',
  },
  {
    file: RUN,
    find: '          !back.has(w.path) &&\n',
    replace: '',
    says: 'Type 1 to remove',
    tag: 'back-run',
  },
  {
    file: GROUPS,
    find: '} else if (back.has(evidence.path)) {',
    replace: '} else if (back.size < 0) {',
    says: 'It was brought back',
    tag: 'back-page',
  },
  {
    file: COMMITS,
    find: "'REBASE_HEAD', 'FETCH_HEAD']",
    replace: "'REBASE_HEAD']",
    says: 'expect(received).toEqual(expected)',
    tag: 'fetch-head',
  },
  {
    file: CONTENTS,
    find: 'android: /^(?:[^/]+\\/)?build$/u',
    replace: 'android: /(?:^|\\/)build$/u',
    says: 'BuildInfo.java',
    tag: 'native-build',
  },
  {
    file: CONTENTS,
    find: 'ios: /^(?:build|Pods)$/u',
    replace: 'ios: /(?:^|\\/)(?:build|Pods)$/u',
    says: 'ios/App/Pods/Mine.swift',
    tag: 'native-build',
  },
  {
    file: REMOVE,
    find: 'removed.refused && lookAgain()',
    replace: 'lookAgain()',
    says: 'a1: left alone',
    tag: 'git-killed',
  },
  {
    file: REMOVE,
    find: 'refused: status === GIT_DIED &&',
    replace: 'refused: status === 1 &&',
    says: 'a1: FAILED',
    tag: 'git-refused',
  },
  {
    file: FINISH,
    find: '`${SDK_LATEST} worktree-salvage restore',
    replace: '`bun run justin-sdk worktree-salvage restore',
    says: 'justin-sdk-latest',
    tag: 'restore-latest',
  },
  {
    file: FINISH,
    find: 'sdkVersion: getSdkVersion() ?? UNKNOWN_VERSION',
    replace: 'sdkVersion: UNKNOWN_VERSION',
    says: 'version unknown',
    tag: 'restore-version',
  },
  {
    file: RESTORE,
    find: 'return (path, stat) => inodes.get(folded(path)) === idOf(stat);',
    replace: 'return (path, stat) => path === idOf(stat);',
    says: 'nothing was restored',
    tag: 'restore-case',
  },
  {
    file: RESTORE,
    find: ' || !isSpelledSo(dest)',
    replace: '',
    says: 'nothing was restored',
    tag: 'restore-twice',
  },
  {
    file: RESTORE,
    find: '(stat.isDirectory() && willBeEmptied(dest, going))',
    replace: "dest === ''",
    says: 'nothing was restored',
    tag: 'restore-emptied',
  },
  {
    file: RESTORE,
    find: '      removeEmptied(root, plan.dest);\n',
    replace: '',
    says: 'FAILED part-way',
    tag: 'restore-emptied',
  },
  {
    file: RESTORE,
    find: 'else kept.add(path);',
    replace: '',
    says: 'Received',
    tag: 'restore-kept',
  },
  {
    file: FINISH,
    find: '(change?.indexEntries ?? []).map(',
    replace: '(change?.indexEntries ?? []).slice(9).map(',
    says: 'Received: "no line"',
    tag: 'restore-index',
  },
  {
    file: IN_USE,
    find: 'folded(join(basename(repoRoot), relative(repoRoot, root)))',
    replace: 'folded(root)',
    tag: 'pointer-form',
  },
  {
    file: NAMES,
    find: "text.normalize('NFC').toLowerCase()",
    replace: "text.normalize('NFC')",
    tag: 'pointer-form',
  },
  {
    file: IN_USE,
    find: "folded(readFileSync(path, 'utf-8'))",
    replace: "folded(readFileSync(path, 'latin1'))",
    tag: 'pointer-utf8',
  },
  {
    file: IN_USE,
    find: 'isInside(root, home) ? relative(home, root) : root',
    replace: 'root',
    tag: 'pointer-elsewhere',
  },
  {
    file: IN_USE,
    find: "  ...['.profile', '.zprofile',",
    replace: "  ...['.zprofile',",
    tag: 'pointer-files',
  },
  {
    file: IN_USE,
    find: "...pluginsAt(join(home, '.claude/plugins/installed_plugins.json')),",
    replace: '',
    tag: 'pointer-files',
  },
  {
    file: CONTENTS,
    find: 'if (read?.ok === true) seen(read.value);',
    replace: '',
    tag: 'idle-beads',
  },
  {
    file: CONTENTS,
    find: '].filter((text) => text != null);',
    replace: '].filter((text) => text != null).slice(0, 1);',
    says: 'commit',
    tag: 'clone-all',
  },
  {
    file: FINISH,
    find: '...evidence.holds.map(repositoryOf)',
    replace: '...evidence.holds.slice(99).map(repositoryOf)',
    says: 'node_modules/fork/note',
    tag: 'clone-listed',
  },
  {
    file: RECORD,
    find: 'if (isAbsent(root)) return',
    replace: 'if (!existsSync(root)) return',
    says: 'No worktree was removed yet',
    tag: 'records-reach',
  },
  {
    file: BACKLOG,
    find: 'const read = removedWorktrees(stateDir(env));',
    replace:
      'const tried = removedWorktrees(stateDir(env));\n  const read = tried.ok ? tried : {ok: true as const, value: {problems: [], removed: []}};',
    says: 'what was removed before could not be read',
    tag: 'records-plan',
  },
  {
    file: HOOK,
    find: '*\'"tool_input":{"action":"keep"\'*) exit 0;;',
    replace: '*\'"action":"keep"\'*) exit 0;;',
    says: 'Expected: 2\nReceived: 0',
    tag: 'hook-nested',
  },
  {
    file: GOES,
    find: 'const copied = copiedIn(path);',
    replace: 'const copied = copiedIn(path).slice(99);',
    says: 'ios/ 2',
    tag: 'lost-copied',
  },
  {
    file: BACKLOG,
    find: '(one) => Date.parse(one.startedAt) >= Date.parse(plan.createdAt),',
    replace: '(one) => one.startedAt !== plan.createdAt,',
    says: 'a verdict names',
    tag: 'name-before',
  },
  // M1 to M7 of home-base-qxz04.31.11.
  {
    file: COMMITS,
    find: "[...kept, '--remotes']",
    replace: 'kept',
    says: 'Received: "51 commits to keep"',
    tag: 'fetch-remote',
  },
  {
    file: COMMITS,
    find: 'notReached(repoRoot, fetched, [',
    replace: 'notReached(repoRoot, new Set<string>(), [',
    says: 'expect(received).toEqual(expected)',
    tag: 'fetch-pruned',
  },
  {
    file: COMMITS,
    find: 'commits.filter((sha) => !parents.has(sha))',
    replace: 'commits.filter((sha) => !parents.has(sha + sha))',
    says: 'kept by 17 refs',
    tag: 'ref-tips',
  },
  {
    file: SAVING,
    find: 'if (lost.value.length > 0) {',
    replace: 'if (lost.value.length < 0) {',
    says: 'Received: "saved"',
    tag: 'ref-proof',
  },
  {
    file: COMMITS,
    find: "{GIT_NO_REPLACE_OBJECTS: '1'}",
    replace: '{}',
    says: 'Received: []',
    tag: 'ref-replaced',
  },
  {
    file: CONTENTS,
    find: 'if (!own.ok) return `that could not be read: ${own.error}`;',
    replace: '',
    tag: 'clone-damaged',
  },
  {
    file: STATUSES,
    find: 'realpathSync(answered) === realpathSync(at)',
    replace: "realpathSync(answered) !== ''",
    tag: 'clone-damaged',
  },
  {
    file: CONTENTS,
    find: "['HEAD', 'refs', 'objects/pack'].filter(",
    replace: "['HEAD', 'refs'].filter(",
    tag: 'bare-found',
  },
  {
    file: RESTORE,
    find: '        parentGoes(root, entry.path, going) ||\n',
    replace: '',
    says: 'shared/one.txt',
    tag: 'restore-through',
  },
  {
    file: BACKLOG,
    find: 'else if (unread != null) unsure.set(path, unread);',
    replace: '',
    says: 'Left alone: app/a1. A record',
    tag: 'unread-plan',
  },
  {
    file: BACKLOG,
    find: 'else if (unread != null) unsure.set(path, unread);',
    replace: '',
    says: 'does not read',
    tag: 'unread-page',
  },
  {
    file: RUN,
    find: ' &&\n          !unsure.has(w.path),',
    replace: ',',
    says: 'Type 2 to remove',
    tag: 'unread-run',
  },
  {
    file: EVIDENCE,
    find: ": [couldNotCheck('C17', `the records of removals: ${records.error}`)];",
    replace: ': [];',
    tag: 'records-link',
  },
  {
    file: EVIDENCE,
    find: '    ...recordHolds(context, base.name),\n',
    replace: '',
    says: 'does not read',
    tag: 'unread-hold',
  },
  {
    file: KEEPS,
    find: 'if ((mine ? known : others).has(nameKey(key))) return [];',
    replace:
      'if (mine ? known.has(nameKey(key)) : isRepoInDev(repo.home, owner)) return [];',
    tag: 'keep-has',
  },
  {
    file: FINISH,
    find: "sdkCommit: sdkCommitAt(resolve(import.meta.dirname, '../..')),",
    replace: 'sdkCommit: null,',
    says: 'Received: null',
    tag: 'sdk-commit',
  },
  {
    file: RECORD,
    find: "typeof sha === 'string' && FULL_SHA.test(sha) ? sha : null",
    replace: 'null',
    says: 'Received: null',
    tag: 'sdk-published',
  },
  {
    file: RECORD,
    find: 'if (!own.ok || !head.ok',
    replace: 'if (!head.ok',
    says: 'Expected: null',
    tag: 'sdk-unknown',
  },
  {
    file: IN_USE,
    find: '({...plugin, projectPath: null})',
    replace: '({...plugin})',
    says: 'installed_plugins.json points into it',
    tag: 'plugin-project',
  },
  {
    file: IN_USE,
    find: '({...plugin, projectPath: null})',
    replace: '({installPath: plugin.installPath})',
    tag: 'plugin-other',
  },
  {
    file: IN_USE,
    find: '        installPath: z.string(),\n',
    replace: '',
    tag: 'plugin-shape',
  },
  // ── The archive of tmp/ and accepted files (home-base-qxz04.31.12) ──────────
  {
    // Nothing is archived, and the record says so: the files are simply gone.
    file: FINISH,
    find: 'archive: archive == null ? null : {repoName, root: archive, stamp},',
    replace: 'archive: null,',
    says: 'toMatchObject',
    tag: 'archive-lists',
  },
  {
    file: ARCHIVE,
    find: '    ...holds.map(repositoryOf).filter((path) => path != null),\n',
    replace: '',
    says: 'Expected: > 5',
    tag: 'archive-repo',
  },
  {
    file: SAVING,
    find: '    if (!made.ok) return made;\n    archive = {made: made.value};\n    if (made.value != null) {',
    replace:
      '    archive = made.ok ? {made: made.value} : null;\n    if (made.ok && made.value != null) {',
    says: REMOVED,
    tag: 'archive-clone',
  },
  {
    file: ARCHIVE,
    find: 'if (sha256OfFile(join(files, rel)) !== sum) {',
    replace: 'if (sum === "") {',
    says: 'does not match its original',
    tag: 'archive-sum',
  },
  {
    file: ARCHIVE,
    find: 'if (stateOf(originalsOf(evidence).entries) !== stateOf(entries)) {',
    replace: 'if (entries.length < 0) {',
    says: 'changed while they were being archived',
    tag: 'archive-meanwhile',
  },
  {
    file: ARCHIVE,
    find: 'if (unlike.length > 0) {',
    replace: 'if (unlike.length < 0) {',
    says: REMOVED,
    tag: 'archive-dates',
  },
  {
    file: ARCHIVE,
    find: 'return free < ARCHIVE_MIN_FREE',
    replace: 'return free < 0',
    says: REMOVED,
    tag: 'archive-space',
  },
  {
    // The file is left out of the sums, so nothing reads it.
    file: ARCHIVE,
    find: ".filter((entry) => entry.kind === 'file')\n      .map(({rel}) => [rel, sha256OfFile(join(root, rel))]),",
    replace:
      ".filter((entry) => entry.kind === 'file' && entry.mode !== 0)\n      .map(({rel}) => [rel, sha256OfFile(join(root, rel))]),",
    says: 'Expected to contain: "could not be read"',
    tag: 'archive-unread',
  },
  {
    file: ARCHIVE,
    find: "if (process.platform !== 'darwin') {",
    replace: "if (process.platform === 'win32') {",
    says: REMOVED,
    tag: 'archive-mac',
  },
  {
    file: SAVING,
    find: '    problems.push(...archiveDiffers(kept.archive.made, now));\n',
    replace: '',
    says: REMOVED,
    tag: 'archive-right-before',
  },
  {
    file: REMOVE,
    find: "(held) ${entry.digest ?? 'not read'}`",
    replace: '(held)`',
    says: REMOVED,
    tag: 'archive-held-digest',
  },
  {
    file: FINISH,
    find: "    ...(archive == null ? [] : [['the archive', archive] as const]),\n",
    replace: '',
    says: REMOVED,
    tag: 'archive-place',
  },
  {
    file: SETTINGS,
    find: 'return isAbsolute(folder)',
    replace: "return folder !== ''",
    says: 'is refused',
    tag: 'archive-place',
  },
  {
    file: FINISH,
    find: '    if (archive.value != null) assertUnderInterlock(archive.value);\n',
    replace: '',
    says: 'Received promise that resolved',
    tag: 'archive-interlock',
  },
  {
    file: ARCHIVE,
    find: '  assertUnderInterlock(root);\n',
    replace: '',
    says: 'Received function did not throw',
    tag: 'archive-interlock-look',
  },
  {
    file: ARCHIVE,
    find: 'if (differences(entries, sums, folder).length === 0) return folder;',
    replace: 'if (folder === "") return folder;',
    says: 'Received: "2 archive"',
    tag: 'archive-once',
  },
  {
    file: ARCHIVE,
    find: '      .filter((shape) => !theirs.has(shape))\n',
    replace: '      .filter(() => false)\n',
    says: 'Expected: "null"',
    tag: 'archive-more',
  },
  {
    file: ARCHIVE,
    find: '      .filter((shape) => !mine.has(shape))\n',
    replace: '      .filter(() => false)\n',
    says: 'Expected: "null"',
    tag: 'archive-fewer',
  },
  {
    file: ARCHIVE,
    find: '.filter(([rel, sum]) => sums.get(rel) !== sum)',
    replace: '.filter(() => false)',
    says: 'Expected: "null"',
    tag: 'archive-byte',
  },
  {
    file: ARCHIVE,
    find: "if (name.endsWith('.partial') || !existsSync",
    replace: 'if (!existsSync',
    says: 'Expected: "null"',
    tag: 'archive-unfinished',
  },
  {
    file: KEYS,
    find: 'if (found.length === 0 || found[0]?.rel === path) continue;',
    replace: 'if (found.length >= 0) continue;',
    tag: 'archive-key',
  },
  {
    file: ARCHIVE,
    find: ').filter((entry) => !keys.has(entry.rel));',
    replace: ');',
    says: 'tmp/repo/.env',
    tag: 'archive-key-out',
  },
  {
    file: SAVING,
    find: '(file) => !keys.has(file.path),',
    replace: '() => keys != null,',
    says: 'cert.p12',
    tag: 'archive-key-native',
  },
  {
    file: KEYS,
    find: '    !sameAsMain(root, mainRoot, file);',
    replace: '    mainRoot !== root;',
    says: 'Expected: ""',
    tag: 'archive-key-main',
  },
  {
    file: KEYS,
    find: 'return KEY_NAME.test(name) && !NO_KEY.test(name);',
    replace: 'return KEY_NAME.test(name) || NO_KEY.test(name);',
    says: 'Expected: ""',
    tag: 'archive-key-sample',
  },
  {
    file: SETTINGS,
    find: 'if (settings.ok && !settings.value.archiveTmp) return',
    replace: 'if (!settings.ok) return',
    says: 'Expected  - 1',
    tag: 'archive-knob',
  },
  {
    file: SETTINGS,
    find: 'if (settings.ok && !settings.value.archiveTmp) return',
    replace: 'if (!settings.ok || !settings.value.archiveTmp) return',
    says: 'Expected  - 1',
    tag: 'archive-knob-unread',
  },
  {
    file: SETTINGS,
    find: 'archiveTmp: own?.archiveTmp !== false,',
    replace: 'archiveTmp: true,',
    says: 'Expected: null',
    tag: 'archive-off',
  },
  {
    file: FINISH,
    find: '    if (!options.dryRun) {\n      return removeRead(',
    replace: '    if (options.stamp != null) {\n      return removeRead(',
    says: 'archive first: 3 files',
    tag: 'archive-dry',
  },
  {
    file: PAGE,
    find: '    ...archiveLines(row),\n',
    replace: '',
    says: 'Archived first, in',
    tag: 'archive-page',
  },
  {
    file: FACTS,
    find: 'Math.max(0, all.value - kept.value)',
    replace: 'Math.max(0, all.value)',
    says: 'Expected to not contain: "MB"',
    tag: 'archive-freed',
  },
  {
    file: HISTORY,
    find: '...(saved.archive == null\n',
    replace: '...(saved.archive != null\n',
    says: 'Expected to contain: ",in/',
    tag: 'archive-log',
  },
  {
    file: INDEX,
    find: 'problems.push(`${folder}/archive.json does not read',
    replace: 'void (`${folder}/archive.json does not read',
    says: 'app/odd/broken/archive.json does not read',
    tag: 'archive-index',
  },
  {
    file: INDEX,
    find: "if (existsSync(page) && !readFileSync(page, 'utf-8').includes(MARKER)) {",
    replace: "if (page === '') {",
    says: 'no such file',
    tag: 'archive-aside',
  },
  {
    file: KEYS,
    find: ".filter((entry) => !entry.path.endsWith('/') && isKeyFile(entry.path))",
    replace: '.filter(() => false)',
    says: 'Lost for good: .env.local 1 file',
    tag: 'archive-old-key',
  },
  {
    file: TYPES,
    find: 'keys: z.array(ListedFileSchema).optional(),',
    replace: 'keys: z.array(ListedFileSchema),',
    says: 'is not a worktree-retire plan',
    tag: 'archive-old-plan',
  },
  {
    file: RECORD,
    find: '    .object({bytes: z.number(), files: z.number(), folder: z.string()})\n    .nullable()\n    .default(null),',
    replace:
      '    .object({bytes: z.number(), files: z.number(), folder: z.string()})\n    .nullable(),',
    says: 'is not a record',
    tag: 'archive-old-record',
  },
  // What git ignores inside a submodule (home-base-qxz04.31.13)
  ...[
    {tag: 'sub-native'},
    {says: 'Expected: true\nReceived: false', tag: 'sub-native-finish'},
  ].map((control) => ({
    file: GIT_STATE,
    find: 'for (const {detail} of read.holds) {',
    // As it was: only the holds about a held path, which are those with a key.
    replace:
      'for (const {detail} of read.holds.filter((one) => one.acceptKey != null)) {',
    ...control,
  })),
  {
    file: REMOVE,
    find: 'if (submodules.length > 0) {',
    replace: 'if (submodules.length > 99) {',
    says: 'Expected: true\nReceived: false',
    tag: 'sub-last-look',
  },
  {
    file: GIT_STATE,
    find: 'claudeMade: false,',
    replace: 'claudeMade: true,',
    tag: 'sub-tmp',
  },
  {
    file: GIT_STATE,
    find: 'beadsAreCopied: false,',
    replace: 'beadsAreCopied: true,',
    tag: 'sub-beads',
  },
  {
    file: GIT_STATE,
    find: 'declared: {ok: true, value: []},',
    replace: "declared: {ok: true, value: ['artifacts/']},",
    tag: 'sub-declared',
  },
  {
    file: GOES,
    find: 'list: results,',
    replace: 'list: results.slice(99),',
    says: 'Expected to contain: "delete sub/ (1 files)',
    tag: 'sub-results',
  },
  {
    file: FINISH,
    find: '(state) => state.results ?? [])',
    replace: '(state) => state.results?.slice(99) ?? [])',
    says: 'Expected to contain: "sub/ios/build/Run.xcresult"',
    tag: 'sub-results-record',
  },
  {
    file: TYPES,
    find: '...resultLines(state.results ?? []),',
    replace: '',
    says: 'Expected: true\nReceived: false',
    tag: 'sub-results-recheck',
  },
  {
    file: EVIDENCE,
    find: 'submodules.value.map((state) => state.newest)',
    replace: 'submodules.value.slice(99).map((state) => state.newest)',
    tag: 'sub-idle',
  },
  {
    file: GIT_STATE,
    find: '        forIdle,\n        ignored: status.value.ignored,',
    replace: '        ignored: status.value.ignored,',
    tag: 'sub-idle',
  },
];

const only = process.argv[process.argv.indexOf('--only') + 1];
const chosen = process.argv.includes('--only')
  ? CONTROLS.filter((control) => control.tag.includes(only ?? ''))
  : CONTROLS;
const failures: string[] = [];

function runTests(files: readonly string[], tag: string | null) {
  const out = spawnSync(
    process.execPath,
    [
      'run',
      'test',
      ...files,
      ...(tag == null ? [] : ['-t', `\\[NC-${tag}\\]`]),
    ],
    {cwd: ROOT, encoding: 'utf-8'},
  );
  const text = `${out.stdout}${out.stderr}`;
  const number = (word: string) =>
    Number(new RegExp(`^ +(\\d+) ${word}$`, 'mu').exec(text)?.[1] ?? 0);
  return {failed: number('fail'), passed: number('pass'), text};
}

for (const {file, find, replace, says = NOTHING_HELD, tag} of chosen) {
  const path = join(ROOT, file);
  const original = readFileSync(path, 'utf-8');
  const times = original.split(find).length - 1;
  const name = `${tag} (${file.split('/').at(-1) ?? file})`;
  if (times !== 1) {
    failures.push(`${name}: its code moved (found ${times} times)`);
    process.stdout.write(`MOVED  ${name}\n`);
    continue;
  }
  if (process.argv.includes('--check')) continue;
  let result: ReturnType<typeof runTests>;
  try {
    writeFileSync(
      path,
      original.replace(find, () => replace),
    );
    result = runTests(TESTS, tag);
  } finally {
    writeFileSync(path, original);
  }
  const {failed, passed, text} = result;
  const right = text.includes(says);
  const good = failed > 0 && passed === 0 && right;
  process.stdout.write(
    `${good ? 'ok    ' : 'WRONG '} ${name}: ${failed} failed, ${passed} passed${right ? '' : `, and not with ${JSON.stringify(says)}`}\n`,
  );
  if (!good) {
    failures.push(name);
    const said = text
      .split('\n')
      .filter((line) => /^(?:error|Expected|Received)/u.test(line));
    process.stdout.write(
      `${said
        .slice(0, 6)
        .map((line) => `         ${line.slice(0, 200)}\n`)
        .join('')}`,
    );
  }
}

if (!process.argv.includes('--check') && !process.argv.includes('--only')) {
  const all = runTests(TESTS, null);
  process.stdout.write(
    `\nall restored: ${all.passed} passed, ${all.failed} failed\n`,
  );
  if (all.failed > 0 || all.passed === 0) failures.push('the restored tests');
}
process.stdout.write(
  failures.length === 0
    ? `\n${chosen.length} controls, all as they should be\n`
    : `\nNOT GOOD: ${failures.join('; ')}\n`,
);
process.exit(failures.length === 0 ? 0 : 1);
