#!/usr/bin/env bun
/**
 * `bun run test:repo-status:controls`: the negative control for every
 * [NC-…] test of `repo-status status` and of the repo-status options it reads
 * (home-base-5igc3.113.1, .113.4, .116), on the pattern of
 * src/session-restart/negative-controls.ts.
 *
 * For each control it breaks ONE thing in the source (an exact string
 * replacement, refused unless the string occurs exactly once), runs the test
 * file that holds the tagged test, checks that the tagged test failed, and
 * restores the file in a `finally`. Then it runs every test file once more,
 * unbroken, and expects them to pass.
 *
 * `--only <tag>,<tag>` runs the controls of those tags, and no clean run.
 *
 * Exit 0 when every control made its test fail and the clean run passed; 1
 * otherwise. --help prints this and changes nothing. Do not run signal, tests
 * or a commit in this checkout while it runs: the source is broken meanwhile.
 */
import {spawnSync} from 'node:child_process';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

const ROOT = join(import.meta.dir, '..', '..', '..', '..', '..');
const SDK = join(ROOT, 'pkg', 'justin-sdk');

interface TestFile {
  cwd: string;
  path: string;
}

const SECTIONS_TEST: TestFile = {
  cwd: SDK,
  path: 'src/repo-status/project-state/sections.test.ts',
};
const UNIT_TEST: TestFile = {
  cwd: SDK,
  path: 'src/repo-status/project-state/read-first.test.ts',
};
const SB_TEST: TestFile = {
  cwd: SDK,
  path: 'src/repo-status/project-state/sessions-beads.test.ts',
};
const DEVICE_TEST: TestFile = {
  cwd: SDK,
  path: 'src/repo-status/project-state/device.test.ts',
};
const UNTRACKED_TEST: TestFile = {
  cwd: SDK,
  path: 'tests/thread-session-untracked.test.ts',
};
const PROMPT_HOOK_TEST: TestFile = {
  cwd: SDK,
  path: 'tests/prompt-context-hook.test.ts',
};
const FROM_PROMPT_TEST: TestFile = {
  cwd: SDK,
  path: 'src/repo-status/project-state/from-prompt.test.ts',
};
const SDK_TEST: TestFile = {
  cwd: SDK,
  path: 'tests/repo-status-full-lists.test.ts',
};

const STATUS_TEST: TestFile = {
  cwd: SDK,
  path: 'src/repo-status/project-state/status.test.ts',
};
const HOME_BASE_TEST: TestFile = {
  cwd: SDK,
  path: 'src/repo-status/project-state/home-base.test.ts',
};

/** home-base's own: the retired name. */
const RETIRED_TEST: TestFile = {
  cwd: ROOT,
  path: 'src/project-state/project-state.test.ts',
};

interface Control {
  file: string;
  from: string;
  tag: string;
  test: TestFile;
  to: string;
  what: string;
}

const CONTROLS: readonly Control[] = [
  // home-base-5igc3.116.2: READ FIRST's closing lines, and the device items.
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/coverage.ts',
    from: "  if (fetch?.kind !== 'checked') unknown.push(",
    tag: 'NC-cover-fetch',
    test: UNIT_TEST,
    to: '  if (fetch === undefined) unknown.push(',
    what: 'a fetch that was not made leaves the claim standing',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/coverage.ts',
    from: "    unknown.push('how the default branch compares with origin');",
    tag: 'NC-cover-main',
    test: UNIT_TEST,
    to: '',
    what: 'main not compared with origin leaves the claim standing',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/coverage.ts',
    from: '    if (behind > 0) {',
    tag: 'NC-cover-behind',
    test: UNIT_TEST,
    to: '    if (behind < 0) {',
    what: "commits of origin's main that main lacks are not named",
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/coverage.ts',
    from: "    unknown.push('every branch');",
    tag: 'NC-cover-branches',
    test: UNIT_TEST,
    to: '',
    what: 'branches that could not be read leave the claim standing',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/coverage.ts',
    from: '  const unread = listed.filter((b) => b.changedFiles == null);',
    tag: 'NC-cover-branch-files',
    test: UNIT_TEST,
    to: '  const unread = listed.filter(() => false);',
    what: 'a branch whose files could not be read is not named',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/coverage.ts',
    from: '  if (copies.length > 0) {',
    tag: 'NC-cover-origin-copy',
    test: UNIT_TEST,
    to: '  if (copies.length < 0) {',
    what: "a branch's unread copy on origin is not named",
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/coverage.ts',
    from: "    unknown.push('the open PRs');",
    tag: 'NC-cover-prs',
    test: UNIT_TEST,
    to: '',
    what: 'PRs that could not be read leave the claim standing',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/coverage.ts',
    from: '  const unread = prs.filter((pr) => pr.files == null);',
    tag: 'NC-cover-pr-files',
    test: UNIT_TEST,
    to: '  const unread = prs.filter(() => false);',
    what: 'a PR whose files could not be read is not named',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/coverage.ts',
    from: '  if (indexCount >= indexLimit) {',
    tag: 'NC-cover-pr-limit',
    test: UNIT_TEST,
    to: '  if (indexCount > indexLimit) {',
    what: "a PR list cut off at gh's limit leaves the claim standing",
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/coverage.ts',
    from: "    unknown.push('the uncommitted paths of every checkout');",
    tag: 'NC-cover-checkouts',
    test: UNIT_TEST,
    to: '',
    what: 'checkouts that could not be read leave the claim standing',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/coverage.ts',
    from: '  const unread = checkouts.filter((wt) => wt.uncommitted == null);',
    tag: 'NC-cover-uncommitted',
    test: UNIT_TEST,
    to: '  const unread = checkouts.filter(() => false);',
    what: 'a checkout whose uncommitted paths could not be read is not named',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/coverage.ts',
    from: '    if (folders.length > 0) {',
    tag: 'NC-cover-folders',
    test: UNIT_TEST,
    to: '    if (folders.length < 0) {',
    what: 'an untracked folder is taken as compared',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/coverage.ts',
    from: '    if (detached.length > 0) {',
    tag: 'NC-cover-detached',
    test: UNIT_TEST,
    to: '    if (detached.length < 0) {',
    what: 'the commits of a detached HEAD are taken as compared',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/coverage.ts',
    from: "    unknown.push('the open PRs');\n    return null;",
    tag: 'NC-cover-zero',
    test: UNIT_TEST,
    to: "    unknown.push('the open PRs');\n    return {matching: 0, read: 0};",
    what: 'PRs that could not be read are counted as 0',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/render.ts',
    from: '  if (unknown.length > 0) {\n    return',
    tag: 'NC-cover-claim',
    test: UNIT_TEST,
    to: '  if (unknown.length >= 0) {\n    return',
    what: 'nothing else matches is never said',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/render.ts',
    from: "  const read = readWords(coverage);\n  const list: Field[] = [{label: 'origin', value: origin}];\n  if (about.length > 0) {",
    tag: 'NC-cover-no-about',
    test: UNIT_TEST,
    to: "  const read = readWords(coverage);\n  const list: Field[] = [{label: 'origin', value: origin}];\n  if (about.length >= 0) {",
    what: 'without --about the closing lines speak of matches',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/collect.ts',
    from: '    excludeArchive: false,',
    tag: 'NC-cover-archive',
    test: SECTIONS_TEST,
    to: '    excludeArchive: true,',
    what: 'archive/ branches are not read, so the count is short',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/read-first.ts',
    from: '  if (section.reason === DEVICES_NOT_LOOKED_AT) return null;\n',
    tag: 'NC-not-looked-at',
    test: DEVICE_TEST,
    to: '',
    what: 'READ FIRST says for every native app that its devices were not looked at',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/read-first.ts',
    from: '  if (section.reason === DEVICES_NOT_LOOKED_AT) return null;\n',
    tag: 'NC-device-list-fail',
    test: DEVICE_TEST,
    to: '  if (section.reason !== null) return null;\n',
    what: 'a device read that failed is left off READ FIRST too',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/device.ts',
    from: "readNativeApp(root, mac.status !== 'absent')",
    tag: 'NC-mac-build-package',
    test: DEVICE_TEST,
    to: 'readNativeApp(root, false)',
    what: 'an app known by its mac-build config does not say that package.json could not be read',
  },
  // home-base-5igc3.115.2: an app without eas.json.
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/device.ts',
    from: "    native?.kind === 'checked'\n      ? {\n          command: null,",
    tag: 'NC-native-ships',
    test: DEVICE_TEST,
    to: "    native?.kind === ('never' as string)\n      ? {\n          command: null,",
    what: 'a native app is said to be not built for iOS devices',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/device.ts',
    from: '        ships.length > 0\n',
    tag: 'NC-native-no-ship',
    test: DEVICE_TEST,
    to: '        ships.length >= 0\n',
    what: 'no ship script is read as "ships with nothing", not as could not tell',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/device.ts',
    from: '  if (xcodeProjects.length === 0 && ships.length === 0) {',
    tag: 'NC-ship-only',
    test: DEVICE_TEST,
    to: '  if (xcodeProjects.length === 0) {',
    what: 'only an Xcode project makes a repo an app',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/device.ts',
    from: '      value: readdirSync(root)\n',
    tag: 'NC-ios-folder',
    test: DEVICE_TEST,
    to: '      value: readdirSync(root, {recursive: true})\n        .map(String)\n',
    what: 'an Xcode project at any depth counts',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/device.ts',
    from: "    eas.kind === 'absent' ? readNativeApp(",
    tag: 'NC-eas-unchanged',
    test: DEVICE_TEST,
    to: "    eas.kind !== ('never' as string) ? readNativeApp(",
    what: 'a repo with eas.json gets the native part too',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/device.ts',
    from: "  if (read.kind === 'unreadable') return failed(read.reason);",
    tag: 'NC-package-unreadable',
    test: DEVICE_TEST,
    to: "  if (read.kind === 'unreadable') return {kind: 'checked', value: []};",
    what: 'an unreadable package.json is read as having no scripts',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/device.ts',
    from: '  const xcode = topLevelXcode(root);\n',
    tag: 'NC-never-run',
    test: DEVICE_TEST,
    to: "  const xcode = topLevelXcode(root);\n  Bun.spawnSync(['bun', 'run', 'ship:testflight'], {cwd: root});\n",
    what: 'a ship script is run',
  },
  {
    file: 'src/project-state/project-state.ts',
    from: '    process.exitCode = 2;',
    tag: 'NC-retired',
    test: RETIRED_TEST,
    to: '    process.exitCode = 0;',
    what: 'the retired name exits as if it had answered',
  },
  {
    file: 'pkg/justin-sdk/src/prompt-context/hook.ts',
    from: "const BY_HAND = 'bun run justin-sdk repo-status status <repo>';",
    tag: 'NC-by-hand',
    test: PROMPT_HOOK_TEST,
    to: "const BY_HAND = 'project-state <repo>';",
    what: 'the hook sends Claude to the retired name',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/from-prompt.ts',
    from: "process.kill(-child.pid, 'SIGKILL');",
    tag: 'NC-kill-group',
    test: FROM_PROMPT_TEST,
    to: "process.kill(child.pid, 'SIGKILL');",
    what: 'only the child is stopped at the budget, not what it started',
  },
  // home-base-5igc3.116.1: `repo-status status` gives all of it.
  {
    file: 'pkg/justin-sdk/src/repo-status/repo-status.ts',
    from: 'const callerEnv = {...process.env};',
    tag: 'NC-caller-locks',
    test: STATUS_TEST,
    to: 'const callerEnv = {...process.env, GIT_OPTIONAL_LOCKS: undefined};',
    what: "the caller's GIT_OPTIONAL_LOCKS=0 is lost, so the fetch runs",
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/repo-status.ts',
    from: '    fetch: args.fetch !== false,',
    tag: 'NC-no-fetch',
    test: STATUS_TEST,
    to: '    fetch: true,',
    what: '--no-fetch is not passed on',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/repo-status.ts',
    from: 'const callerEnv = {...process.env};',
    tag: 'NC-own-locks',
    test: STATUS_TEST,
    to: "process.env.GIT_OPTIONAL_LOCKS = '0';\n  const callerEnv = {...process.env};",
    what: "the tool's own value is read as the caller's, so no run ever fetches",
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/from-prompt.ts',
    from: '      env: env as NodeJS.ProcessEnv,',
    tag: 'NC-prompt-env',
    test: STATUS_TEST,
    to: "      env: {...env, GIT_OPTIONAL_LOCKS: '0'} as NodeJS.ProcessEnv,",
    what: "the --from-prompt child inherits the tool's value",
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/full-status.ts',
    from: '          : await printer.text(report),',
    tag: 'NC-same-ledger',
    test: STATUS_TEST,
    to: '          : (await printer.text(report)).slice(0, -1),',
    what: 'the ledger inside the full output is altered',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/full-status.ts',
    from: '        ...(report == null ? {} : await printer.object(report)),',
    tag: 'NC-one-key',
    test: STATUS_TEST,
    to: '        ledger: report == null ? {} : await printer.object(report),',
    what: 'the ledger fields move under a key of their own',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/full-status.ts',
    from: 'objects.length === 1 ? objects[0] : objects',
    tag: 'NC-array',
    test: STATUS_TEST,
    to: 'objects',
    what: 'one repo becomes an array of one',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/repo-status.ts',
    from: "  command: '$0',",
    tag: 'NC-bare',
    test: STATUS_TEST,
    to: "  command: '$0 [repos..]',",
    what: 'the bare form takes repo names',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/repo-status.ts',
    from: '  if (named.length > 0 && args.repo != null) {',
    tag: 'NC-repo-twice',
    test: STATUS_TEST,
    to: '  if (named.length > 0 && repoOf(args) !== process.cwd()) {',
    what: '--repo is compared with the current folder, so naming that folder is ignored (F1)',
  },
  {
    file: 'pkg/justin-sdk/src/forensics/command.ts',
    from: '            ledgerOnly: true,',
    tag: 'NC-forensics',
    test: STATUS_TEST,
    to: '            ledgerOnly: false,',
    what: 'the retired alias prints the new sections',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/full-status.ts',
    from: '    if (reports[i]?.branches == null) exitCode = 1;',
    tag: 'NC-ledger-failure',
    test: STATUS_TEST,
    to: '    if (reports[i]?.branches === null) exitCode = 1;',
    what: 'a ledger that was not built exits 0',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/gather.ts',
    from: 'i % count === n',
    tag: 'NC-slices',
    test: STATUS_TEST,
    to: 'i % count === 0',
    what: 'every slice reads the same checkouts',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/render.ts',
    from: '    if (words == null || n <= SHORT_ITEMS) {',
    tag: 'NC-short',
    test: UNIT_TEST,
    to: '    if (n <= SHORT_ITEMS) {',
    what: 'the short form cuts a could not check',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/sources.ts',
    from: '    states: STATES_UNDERSTOOD,\n',
    tag: 'NC-live-states',
    test: SB_TEST,
    to: '',
    what: 'triage live is not told which states it may answer with',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/read-first.ts',
    from: "  if (live.state === 'asking') {\n",
    tag: 'NC-live-asking',
    test: SB_TEST,
    to: "  if (live.state === 'never') {\n",
    what: 'a session at a pop-up shown without its question (home-base-5igc3.123.1)',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/read-first.ts',
    from: "  return live.state === 'unknown'\n",
    tag: 'NC-live-unknown',
    test: SB_TEST,
    to: "  return live.state !== 'working'\n",
    what: 'a state this code does not know is shown as unknown',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/home-base.ts',
    from: '    if (existsSync(threads) && existsSync(triage)) {',
    tag: 'NC-home-base',
    test: HOME_BASE_TEST,
    to: '    if (existsSync(threads) || root === usual) {',
    what: 'a home-base that is not there is used anyway',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/home-base.ts',
    from: '  for (const root of [around, usual]) {',
    tag: 'NC-usual-place',
    test: HOME_BASE_TEST,
    to: '  for (const root of [around]) {',
    what: '~/Dev/home-base is not looked at',
  },
  // home-base-5igc3.116.3: the command's environment change is the run's.
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/full-status.ts',
    from: "const TOOL = 'repo-status';",
    tag: 'NC-load-effect',
    test: SECTIONS_TEST,
    to: "const TOOL = 'repo-status';\nprocess.env.GIT_OPTIONAL_LOCKS = '0';",
    what: 'GIT_OPTIONAL_LOCKS set for everyone who imports the module',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/gather.ts',
    from: "  process.env.GIT_OPTIONAL_LOCKS = '0';",
    tag: 'NC-load-effect',
    test: SECTIONS_TEST,
    to: '',
    what: 'the command runs git without GIT_OPTIONAL_LOCKS=0',
  },
  // home-base-5igc3.113.12: V3, V4, V5, V8.
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/read-first.ts',
    from: '  if (prLine != null) items.push(prLine);',
    tag: 'NC-counted-lines',
    test: UNIT_TEST,
    to: '  if (prLine != null && about.length === 0) items.push(prLine);',
    what: 'the open-PR line shown only when no --about is given (V3)',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/read-first.ts',
    from: '  if (hiddenLine != null) items.push(hiddenLine);',
    tag: 'NC-counted-lines',
    test: UNIT_TEST,
    to: '  if (hiddenLine != null && about.length === 0) items.push(hiddenLine);',
    what: 'the hidden-branches line shown only when no --about is given (V3)',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/read-first.ts',
    from: "  if (triage === 'working') return [];",
    tag: 'NC-least-reassuring',
    test: SB_TEST,
    to: "  if (triage === 'working' || s.sessionId !== '') return [];",
    what: 'triage live alone decides the headline: a running process is ignored (V4)',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/sessions.ts',
    from: '    if (!olderThanWindow) {',
    tag: 'NC-window',
    test: SB_TEST,
    to: '    if (olderThanWindow || !olderThanWindow) {',
    what: 'a session older than the scan window reported as a disagreement (V4)',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/read-first.ts',
    from: "        q.priority !== 0 && q.status !== 'in_progress' && matched.has(q.id),",
    tag: 'NC-question-about',
    test: UNIT_TEST,
    to: '        q.priority === -1,',
    what: 'open questions below P0 that match --about left off READ FIRST (V5)',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/sessions.ts',
    from: "        (openQuestions.some((q) => q.blocking?.group === 'blocking') ||",
    tag: 'NC-blocking-rule',
    test: UNIT_TEST,
    to: '        (openQuestions.some((q) => q.priority === 0) ||',
    what: '"waiting on you" by P0 only, not the blocking rule (V5)',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/render.ts',
    from: '  if (state.fixtureData.length === 0) return [];',
    tag: 'NC-fixture-header',
    test: SECTIONS_TEST,
    to: '  if (state.fixtureData.length >= 0) return [];',
    what: 'no FIXTURE DATA line with a fixture variable set (V8)',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/full-status.ts',
    from: '        fixtureData: state.fixtureData,\n        ...repo,',
    tag: 'NC-fixture-header',
    test: SECTIONS_TEST,
    to: '        ...repo,\n        fixtureData: state.fixtureData,',
    what: '.facts does not lead with fixtureData (V8)',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/read-first.ts',
    from: '    items.push(...questionItems(beads, brDb));',
    tag: 'NC-p0-no-about',
    test: SB_TEST,
    to: '    if (about.length > 0) items.push(...questionItems(beads, brDb));',
    what: 'open P0 questions shown only when --about is given',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/beads.ts',
    from: '      (issue.description != null && matchesAbout(issue.description, value)),',
    tag: 'NC-about-description',
    test: SB_TEST,
    to: '      false,',
    what: 'beads matched by title only',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/read-first.ts',
    from: '    return [`holders could not be checked: ${holders.reason}`];',
    tag: 'NC-holders-failed',
    test: SB_TEST,
    to: "    return ['held by no session (no sid: label)'];",
    what: 'a failed holders lookup shown as no holder',
  },
  {
    file: 'pkg/justin-sdk/src/prompt-context/hook.ts',
    from: '      (value as Record<string, unknown>)[SWITCH_KEY] === true',
    tag: 'NC-switch-off',
    test: PROMPT_HOOK_TEST,
    to: '      (value as Record<string, unknown>)[SWITCH_KEY] !== undefined',
    what: 'the every-message switch read as on for any value (.113.6)',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/from-prompt.ts',
    from: "join('[-_.\\\\s]*')",
    tag: 'NC-repo-words',
    test: FROM_PROMPT_TEST,
    to: "join('-')",
    what: 'repo names recognised only as folder names, not as words (.113.6)',
  },
  {
    file: 'pkg/justin-sdk/src/thread/session-untracked.ts',
    from: '      : Date.parse(session.transcriptTouchedAt);',
    tag: 'NC-touched',
    test: UNTRACKED_TEST,
    to: '      : Date.parse(session.scannedLastAt);',
    what: "the inbox's transcript-touched suffix fed the conversation time (F4)",
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/render.ts',
    from: '  const clean = checkouts.filter((w) => isCleanMerged(w, listed, mainBranch));',
    tag: 'NC-clean-worktrees',
    test: UNIT_TEST,
    to: '  const clean = checkouts.filter(() => false);',
    what: 'every worktree printed as a full block (F1)',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/render.ts',
    from: '  const extra: Field[] = [...(item.display?.fields ?? [])];',
    tag: 'NC-stacked-session',
    test: SB_TEST,
    to: '  const extra: Field[] = [];',
    what: 'READ FIRST items printed without their stacked fields (F5)',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/collect.ts',
    from: '              ? readChangedFiles(originTip(baseRow), originTip(row), root).files',
    tag: 'NC-stacked-pr',
    test: SECTIONS_TEST,
    to: '              ? readChangedFiles(report.repo.baselineSha, originTip(row), root).files',
    what: "a stacked PR's files measured against main, not its base (F2)",
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/core.ts',
    from: '  if (tip.worktreePath != null && !agedOut) {',
    tag: 'NC-shared-filter',
    test: UNIT_TEST,
    to: "  if (tip.worktreePath === 'never' && !agedOut) {",
    what: "repo-status's worktree exemption removed: the sections must follow it (F3)",
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/collect-sessions.ts',
    from: "      if (gate?.kind === 'refused') holdersRefused = gate.reason;",
    tag: 'NC-br-gate',
    test: SB_TEST,
    to: "      if (gate?.kind === 'never') holdersRefused = '';",
    what: 'holders looked up without consulting the br version gate (F7)',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/sources.ts',
    from: '  if (pinned.text !== homeBase.text) {',
    tag: 'NC-br-gate',
    test: SB_TEST,
    to: '  if (pinned.text === "never") {',
    what: "the gate skips comparing the repo's pin with home-base's br (F7)",
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/sessions.ts',
    from: "    if (threadsWorking && live.state === 'closed') {",
    tag: 'NC-disagree',
    test: SB_TEST,
    to: "    if (threadsWorking && live.state === 'working') {",
    what: 'threads "working" against triage "closed" not printed',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/sessions.ts',
    from: "  return read.kind === 'read'\n    ? {kind: 'read', tookMs: read.tookMs ?? null}",
    tag: 'NC-threads-fail',
    test: SB_TEST,
    to: "  return read.kind !== ('x' as string)\n    ? {kind: 'read', tookMs: read.tookMs ?? null}",
    what: 'a source that failed reported as read',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/sources.ts',
    from: "      kind: 'failed',\n      reason: childFailure(result, 'threads --json'),",
    tag: 'NC-threads-reader',
    test: SB_TEST,
    to: "      kind: 'read' as 'failed',\n      reason: childFailure(result, 'threads --json'),",
    what: 'threads --json exiting 1 read as a list',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/sessions.ts',
    from: "    return {kind: 'couldNotCheck', reason: triage.reason};",
    tag: 'NC-triage-fail',
    test: SB_TEST,
    to: "    return {cutOffAt: null, helpersRunning: 0, kind: 'read', newestRecordAt: null, reason: null, state: 'closed', turnEndedAt: null, windowSeenAt: null};",
    what: 'a failed triage live read shown as closed',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/sessions.ts',
    from: "      input.live.kind === 'read' ? input.live.sessionIds.has(id) : null;",
    tag: 'NC-live-fail',
    test: SB_TEST,
    to: "      input.live.kind === 'read' ? input.live.sessionIds.has(id) : false;",
    what: 'a failed live-process read shown as no process',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/collect-sessions.ts',
    from: '  if (live.sessionIds.has(selfSessionId)) return live;',
    tag: 'NC-live-fail',
    test: SB_TEST,
    to: '  return live;',
    what: 'a sandboxed live-process read that misses this session taken as complete',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/beads.ts',
    from: '  if (rev != null) {',
    tag: 'NC-beads-at',
    test: SB_TEST,
    to: "  if (rev === 'never') {",
    what: '--beads-at ignored',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/read-first.ts',
    from: '      } else if (runtime != null && newest.runtime !== runtime) {',
    tag: 'NC-device-runtime',
    test: DEVICE_TEST,
    to: "      } else if (runtime != null && newest.runtime === 'never') {",
    what: 'a build runtime that differs from the checkout not reported',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/device.ts',
    from: "      return {command, kind: 'locked'};",
    tag: 'NC-device-locked',
    test: DEVICE_TEST,
    to: "      return {apps: [], kind: 'read'};",
    what: 'a locked device read as having none of the apps',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/device.ts',
    from: '  const tookMs = Date.now() - started;\n  if (result.status !== 0) {',
    tag: 'NC-eas-fail',
    test: DEVICE_TEST,
    to: '  const tookMs = Date.now() - started;\n  if (result.status === -99) {',
    what: "a failed eas build:list not reported with eas's own message",
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/device.ts',
    from: "  if (native != null && native.kind !== 'checked' && mac.status === 'absent') {",
    tag: 'NC-not-an-app',
    test: DEVICE_TEST,
    to: "  if (eas.kind === ('never' as string) && native != null && native.kind !== 'checked') {",
    what: 'a repo that is no app checked as one',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/device.ts',
    from: "  '--non-interactive',\n];",
    tag: 'NC-device-argv',
    test: DEVICE_TEST,
    to: "  '--non-interactive',\n  '--auto-submit',\n];",
    what: 'eas run with a flag beyond the read-only ones',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/collect.ts',
    from: '  const top = read.value.trim();\n',
    tag: 'NC-readonly',
    test: SECTIONS_TEST,
    to: "  const top = read.value.trim();\n  gitRead(top, ['branch', 'nc-deliberate-write']);\n",
    what: 'a deliberate `git branch` write in the command',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/worktree-state.ts',
    from: "return {...process.env, GIT_OPTIONAL_LOCKS: '0'};",
    tag: 'NC-readonly',
    test: SECTIONS_TEST,
    to: "return {...process.env, GIT_OPTIONAL_LOCKS: '1'};",
    what: '`git status` allowed to take optional locks (rewrites the index of a touched checkout)',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/worktree-state.ts',
    from: "return {...process.env, GIT_OPTIONAL_LOCKS: '0'};",
    tag: 'GIT_OPTIONAL_LOCKS=0 on every git status',
    test: SDK_TEST,
    to: "return {...process.env, GIT_OPTIONAL_LOCKS: '1'};",
    what: 'the unit test of the same lock',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/collect.ts',
    from: '      prs: row.prs ?? null,',
    tag: 'NC-gh',
    test: SECTIONS_TEST,
    to: '      prs: row.prs ?? [],',
    what: 'PRs that were not read shown as an empty list ("no PR")',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/fetch.ts',
    from: "    execFileSync('git', fetchArgv(repo), {",
    tag: 'NC-fetch-fail',
    test: SECTIONS_TEST,
    to: "    if (Date.now() < 0) execFileSync('git', fetchArgv(repo), {",
    what: 'a fetch that never runs reported as fetched',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/fetch.ts',
    from: '      fetchHead: restoreFetchHead(fetchHeadBefore),',
    tag: 'NC-fetch-fail',
    test: SECTIONS_TEST,
    to: "      fetchHead: typeof fetchHeadBefore === 'string' ? '' : 'not restored',",
    what: 'FETCH_HEAD left as the failed fetch wrote it',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/fetch.ts',
    from: '  if (lines.length !== 1 || lines[0] !== DEFAULT_REFSPEC) {',
    tag: 'NC-refspec',
    test: SECTIONS_TEST,
    to: '  if (lines.length === 0) {',
    what: 'any refspec accepted',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/collect.ts',
    from: "  if (!read.ok) return {kind: 'failed', reason: read.error};",
    tag: 'NC-not-a-repo',
    test: SECTIONS_TEST,
    to: "  if (!read.ok) throw new Error('NC: one bad repo aborts the run');",
    what: 'one unreadable repo aborts the whole run',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/read-first.ts',
    from: '  return text.toLowerCase().includes(about.toLowerCase());',
    tag: 'NC-about',
    test: SECTIONS_TEST,
    to: '  return text === about;',
    what: 'exact match instead of a case-insensitive substring',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/project-state/read-first.ts',
    from: '  return text.toLowerCase().includes(about.toLowerCase());',
    tag: 'NC-about-unit',
    test: UNIT_TEST,
    to: '  return text.includes(about);',
    what: 'a case-sensitive match',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/report.ts',
    from: '  if (overlaps || keepChangedFiles) {',
    tag: 'keepChangedFiles',
    test: SDK_TEST,
    to: '  if (overlaps) {',
    what: 'changed-file lists read only with overlaps on',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/worktree-state.ts',
    from: '      paths: entries.flatMap((e) => e.paths),',
    tag: 'allUncommittedPaths',
    test: SDK_TEST,
    to: '      paths: entries.map((e) => e.paths[e.paths.length - 1] ?? ""),',
    what: "a rename's old side dropped",
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/prs.ts',
    from: '  return [...(index.byHeadRef.get(bareName(branchName)) ?? [])].sort(',
    tag: 'allPrs',
    test: SDK_TEST,
    to: '  return [...(index.byHeadRef.get(bareName(branchName)) ?? [])].slice(0, 1).sort(',
    what: 'only the ranked first PR kept',
  },
  {
    file: 'pkg/justin-sdk/src/repo-status/prs.ts',
    from: '  if (!index.available) return null;\n  return [...(index.byHeadRef',
    tag: 'allPrs',
    test: SDK_TEST,
    to: '  if (!index.available) return [];\n  return [...(index.byHeadRef',
    what: 'PRs not read shown as none',
  },
];

/** One test file; with a tag, only its tests whose name holds the tag. */
function runTest(
  test: TestFile,
  tag?: string,
): {
  failed: string[];
  output: string;
  status: number | null;
} {
  const run = spawnSync(
    'bun',
    ['test', '--timeout=60000', ...(tag == null ? [] : ['-t', tag]), test.path],
    {
      cwd: test.cwd,
      encoding: 'utf8',
    },
  );
  const output = `${run.stdout}\n${run.stderr}`;
  const failed = output
    .split('\n')
    .filter((l) => l.startsWith('(fail)'))
    .map((l) => l.trim());
  return {failed, output, status: run.status};
}

function main(): number {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log(readFileSync(import.meta.path, 'utf8').split('*/')[0]);
    return 0;
  }
  const at = process.argv.indexOf('--only');
  const only = at < 0 ? null : (process.argv[at + 1] ?? '').split(',');
  const chosen = CONTROLS.filter((c) => only == null || only.includes(c.tag));
  if (chosen.length === 0) {
    console.error('no control has that tag');
    return 1;
  }
  let ok = true;
  for (const control of chosen) {
    const path = join(ROOT, control.file);
    const original = readFileSync(path, 'utf8');
    const count = original.split(control.from).length - 1;
    if (count !== 1) {
      console.log(
        `REFUSED  ${control.tag}: the string occurs ${count} times in ${control.file}`,
      );
      ok = false;
      continue;
    }
    try {
      writeFileSync(path, original.replace(control.from, control.to));
      const run = runTest(control.test, control.tag);
      const hit = run.failed.filter((l) => l.includes(control.tag));
      if (run.status !== 0 && hit.length > 0) {
        console.log(`FAILED AS IT MUST  ${control.tag}: ${control.what}`);
        for (const line of run.failed) console.log(`    ${line}`);
      } else {
        ok = false;
        console.log(
          `DID NOT FAIL  ${control.tag}: ${control.what} (exit ${run.status})`,
        );
        for (const line of run.failed) console.log(`    ${line}`);
      }
    } finally {
      writeFileSync(path, original);
    }
  }
  if (only != null) return ok ? 0 : 1;
  for (const test of [
    STATUS_TEST,
    HOME_BASE_TEST,
    SECTIONS_TEST,
    UNIT_TEST,
    SB_TEST,
    DEVICE_TEST,
    SDK_TEST,
    PROMPT_HOOK_TEST,
    FROM_PROMPT_TEST,
    RETIRED_TEST,
  ]) {
    const run = runTest(test);
    const pass = /(\d+) pass/u.exec(run.output)?.[1] ?? '?';
    console.log(
      `${run.status === 0 ? 'CLEAN PASS' : 'CLEAN RUN FAILED'}  ${test.path} (${pass} pass)`,
    );
    if (run.status !== 0) ok = false;
  }
  return ok ? 0 : 1;
}

process.exitCode = main();
