/**
 * The thread-rules component (home-base-yukaf.26). Its doctor check is in
 * thread-rules-doctor.test.ts.
 *
 * The rules move from the prompts repo into the SDK and are COPIED into each
 * repo by `install`. Two things are guarded here:
 *
 *   1. install writes every file byte-identical to the SDK templates, a second
 *      install changes nothing, and a drifted file is replaced (the SDK's copy
 *      wins, D-RULES-INSTALL).
 *   2. remove deletes by IDENTITY: a pristine file goes, a modified one is
 *      "left in place (modified)", and `--dry-run` writes nothing. These are the
 *      pairs the lifecycle tests use — a test that only proved "it deletes"
 *      would pass on an `rm` that deletes everything.
 *
 * Every repo here sets `componentConfig.thread.enabled` in its own project
 * config, which outranks the user file, and XDG_CONFIG_HOME points at an empty
 * directory, so the results are the same on any machine.
 */

import {afterAll, afterEach, beforeAll, describe, expect, test} from 'bun:test';
import {execSync} from 'child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs';
import {tmpdir} from 'os';
import {join} from 'path';

import {runAdd} from '../src/add';
import {stripAnsi} from '../src/check-runner';
import {COMPONENT_MANIFESTS} from '../src/component-manifest';
import {runInstall} from '../src/install';
import {buildComponentListing, renderComponentListing} from '../src/list';
import {removeComponent, runRemove} from '../src/remove';
import {SDK_HANDOFF_CALL} from '../src/sdk-invocation';
import {
  HANDOFF_COMPACTION_TITLE,
  HANDOFF_DEFERRED_TITLE,
  HANDOFF_NO_TAB_TITLE,
  HANDOFF_REFUSED_TITLE,
  HANDOFF_SUMMARY_TITLE,
} from '../src/thread/handoff-summary';
import {REPORT_BY_MOD_LINE} from '../src/thread/session-report';
import {
  FULL_REPORT_COMMAND_FILE,
  SDK_COMMAND_MARKER,
  THREAD_RULES_FILES,
  threadRulesFilesFor,
  threadRulesInstalledPath,
  threadRulesTemplateText,
} from '../src/thread-rules';
import {writeThreadRules} from '../src/thread-rules-setup';
import {createProjectSandbox, createSandbox, type Sandbox} from './sandbox';

const sandboxes: Sandbox[] = [];
function track(sandbox: Sandbox): Sandbox {
  sandboxes.push(sandbox);
  return sandbox;
}

const savedXdg = process.env.XDG_CONFIG_HOME;
const emptyXdg = mkdtempSync(join(tmpdir(), 'jsdk-thread-rules-xdg-'));
beforeAll(() => {
  process.env.XDG_CONFIG_HOME = emptyXdg;
});
afterAll(() => {
  if (savedXdg == null) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = savedXdg;
  rmSync(emptyXdg, {force: true, recursive: true});
});

let cachedRemote: string | null = null;
afterEach(() => {
  cachedRemote = null;
  while (sandboxes.length > 0) sandboxes.pop()?.cleanup();
});

/** A bare remote carrying this SDK's tag, so base-setup's pin check is offline. */
function sdkRemote(): string {
  if (cachedRemote != null) return cachedRemote;
  const host = track(createSandbox());
  const work = join(host.path, 'remote-work');
  mkdirSync(work, {recursive: true});
  execSync('git init -q -b main .', {cwd: work});
  execSync('git config user.email "test@example.com"', {cwd: work});
  execSync('git config user.name "Test"', {cwd: work});
  execSync("git commit -q --allow-empty -m 'init'", {cwd: work});
  const version = JSON.parse(
    readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf-8'),
  ) as {version: string};
  execSync(`git tag v${version.version}`, {cwd: work});
  const bare = join(host.path, 'remote.git');
  execSync(`git clone -q --bare '${work}' '${bare}'`, {cwd: host.path});
  cachedRemote = bare;
  return bare;
}

/**
 * console.log, console.warn and console.error: `would remove:` goes to log or
 * warn, and the installer's `fail` lines go to error.
 */
async function captureOutput<T>(
  fn: () => Promise<T> | T,
): Promise<{out: string; value: T}> {
  const originalLog = console.log;
  const originalWarn = console.warn;
  const originalError = console.error;
  const lines: string[] = [];
  const collect = (...args: unknown[]) => {
    lines.push(args.map((a) => String(a)).join(' '));
  };
  console.log = collect;
  console.warn = collect;
  console.error = collect;
  try {
    const value = await fn();
    return {out: stripAnsi(lines.join('\n')), value};
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
    console.error = originalError;
  }
}

/**
 * An enrolled git repo with threads on or off in its own config, and the
 * handoff successor knob set explicitly (home-base-jm5kg.8): it decides
 * whether handoff.md is installed. `records` (home-base-qx61b.2 R4) decides
 * records.md the same way, and follows the successor knob unless given, so a
 * test written before records.md still sees every file or the shared ones.
 */
function threadsRepo(
  enabled: boolean,
  successor: boolean,
  records: boolean = successor,
): string {
  const sb = track(
    createProjectSandbox({
      justinSdkConfig: {
        componentConfig: {thread: {enabled, handoff: {successor}, records}},
      },
    }),
  );
  execSync('git init -q', {cwd: sb.path});
  execSync('git config user.email "test@example.com"', {cwd: sb.path});
  execSync('git config user.name "Test"', {cwd: sb.path});
  return sb.path;
}

function installed(root: string, file: (typeof THREAD_RULES_FILES)[number]) {
  return join(root, threadRulesInstalledPath(file));
}

function template(file: (typeof THREAD_RULES_FILES)[number]): string {
  const text = threadRulesTemplateText(file);
  if (text == null) throw new Error(`template ${file} unreadable`);
  return text;
}

async function addThreadRules(root: string): Promise<void> {
  const exit = await runAdd(['thread-rules'], {
    commit: false,
    force: false,
    projectRoot: root,
    sdkRepoUrl: sdkRemote(),
  });
  expect(exit).toBe(0);
}

describe('the templates', () => {
  test('all five ship with the SDK and are not empty', () => {
    for (const file of THREAD_RULES_FILES) {
      // The /full-report command is a short instruction, not a rule.
      expect(template(file).length).toBeGreaterThan(
        file === FULL_REPORT_COMMAND_FILE ? 200 : 1000,
      );
    }
    expect(THREAD_RULES_FILES).toEqual([
      'status-report-format.md',
      'requests.md',
      'handoff.md',
      'records.md',
      'full-report.md',
    ]);
  });

  test('the manifest owns all five files, with the template as pristine content', () => {
    const files = COMPONENT_MANIFESTS['thread-rules'].files;
    expect(files.map((f) => f.path)).toEqual([
      '.claude/rules/justin-sdk/status-report-format.md',
      '.claude/rules/justin-sdk/requests.md',
      '.claude/rules/justin-sdk/handoff.md',
      '.claude/rules/justin-sdk/records.md',
      '.claude/commands/full-report.md',
    ]);
    for (const [index, file] of THREAD_RULES_FILES.entries()) {
      expect(files[index]?.pristine()).toBe(template(file));
    }
  });

  test('the command is no evidence of the component: .claude/commands/ is not the SDK’s', () => {
    expect(COMPONENT_MANIFESTS['thread-rules'].sdkOwnedPaths).toEqual([
      '.claude/rules/justin-sdk/status-report-format.md',
      '.claude/rules/justin-sdk/requests.md',
      '.claude/rules/justin-sdk/handoff.md',
      '.claude/rules/justin-sdk/records.md',
    ]);
  });

  test('the command template is user-only and carries the marker that makes it the SDK’s', () => {
    const text = template(FULL_REPORT_COMMAND_FILE);
    expect(text.startsWith('---\n')).toBe(true);
    expect(text).toContain('disable-model-invocation: true');
    expect(text).toContain('bun run justin-sdk thread status --full');
    expect(text).toContain(SDK_COMMAND_MARKER);
  });

  test('the status report rule branches on the exact mode line thread status prints in mod mode (home-base-eoesm.5)', () => {
    const text = template('status-report-format.md');
    expect(text).toContain(
      `**Where \`thread status\` prints \`${REPORT_BY_MOD_LINE}\` as its second line, the status-report mod sends the report after your turn ends.**`,
    );
    expect(text).toContain(
      `## Send the report\n\nWhere \`thread status\` printed \`${REPORT_BY_MOD_LINE}\`, skip this section`,
    );
    expect(text).toContain(
      'A `/status-report` command line from the status-report plugin in the conversation is the mod showing Justin the report; it needs no reply.',
    );
  });

  test('the status report rule sends the full report as a file and pastes only what changed, as the mayor skill does (home-base-13h2s.8, home-base-5igc3.4 D6)', () => {
    const text = template('status-report-format.md');
    expect(text).toContain('## Send the report');
    expect(text).toContain(
      'bun run justin-sdk thread status --changes --message <that file> --report-file <scratchpad>/report-<YYYY-MM-DD-HHMM>.md',
    );
    // D6: the mayor skill's form no longer differs by --changes.
    expect(text).not.toContain('which adds `--changes`');
    expect(text).toContain('Send the report file with SendUserFile.');
    expect(text).toContain('load it with ToolSearch');
    expect(text).toContain('Never build the report or the file by hand.');
    // The rule ships with the SDK it names: this SDK's thread status must
    // take all three flags, or every session following the rule exits 1.
    const help = Bun.spawnSync({
      cmd: [
        'bun',
        join(import.meta.dir, '..', 'src', 'cli.ts'),
        'thread',
        'status',
        '--help',
      ],
      env: {...process.env, JUSTIN_SDK_HEALTH_NOTICES: 'off'},
    });
    expect(help.exitCode).toBe(0);
    const flat = help.stdout.toString().replace(/\s+/g, ' ');
    expect(flat).toContain('--report-file');
    expect(flat).toContain('--message');
    expect(flat).toContain('--changes');
  });
});

describe('the /full-report command file (home-base-1rxt0.14)', () => {
  test('install writes it with threads on, whatever fullReportCommand says', async () => {
    const root = threadsRepo(true, false);
    await addThreadRules(root);
    expect(
      readFileSync(join(root, '.claude/commands/full-report.md'), 'utf-8'),
    ).toBe(template(FULL_REPORT_COMMAND_FILE));
  });

  test('an older SDK copy (marker present) is replaced', () => {
    const root = threadsRepo(true, false);
    const path = join(root, '.claude/commands/full-report.md');
    mkdirSync(join(root, '.claude/commands'), {recursive: true});
    writeFileSync(path, `old text\n<!-- ${SDK_COMMAND_MARKER} -->\n`);
    expect(writeThreadRules(root, {kind: 'off'}, {kind: 'off'})).toBe(true);
    expect(readFileSync(path, 'utf-8')).toBe(
      template(FULL_REPORT_COMMAND_FILE),
    );
  });

  test("a repo's own full-report.md (no marker) is left byte for byte, and said", async () => {
    const root = threadsRepo(true, false);
    const path = join(root, '.claude/commands/full-report.md');
    mkdirSync(join(root, '.claude/commands'), {recursive: true});
    const mine = 'My own full report command.\n';
    writeFileSync(path, mine);
    const {out, value} = await captureOutput(() =>
      writeThreadRules(root, {kind: 'off'}, {kind: 'off'}),
    );
    expect(value).toBe(true);
    expect(readFileSync(path, 'utf-8')).toBe(mine);
    expect(out).toContain(
      "left in place: .claude/commands/full-report.md — a command of this repo's own",
    );
  });

  test("remove leaves a repo's own full-report.md in place", () => {
    const root = threadsRepo(true, false);
    const path = join(root, '.claude/commands/full-report.md');
    mkdirSync(join(root, '.claude/commands'), {recursive: true});
    const mine = 'My own full report command.\n';
    writeFileSync(path, mine);
    removeComponent(root, 'thread-rules', {dryRun: false});
    expect(readFileSync(path, 'utf-8')).toBe(mine);
  });
});

describe('install (AC 1)', () => {
  test('add writes every file byte-identical; a second install changes nothing', async () => {
    const root = threadsRepo(true, true);
    await addThreadRules(root);
    // home-base-mbnjv.6 AC1: the handoff rule is among them.
    expect(readFileSync(installed(root, 'handoff.md'), 'utf-8')).toBe(
      template('handoff.md'),
    );
    for (const file of THREAD_RULES_FILES) {
      expect(readFileSync(installed(root, file), 'utf-8')).toBe(template(file));
    }
    const mtimes = THREAD_RULES_FILES.map(
      (file) => statSync(installed(root, file)).mtimeMs,
    );

    const {out, value} = await captureOutput(() =>
      runInstall({projectRoot: root, sdkRepoUrl: sdkRemote()}),
    );
    expect(value).toBe(0);
    expect(out).toContain('thread-rules: applied');
    expect(
      THREAD_RULES_FILES.map((file) => statSync(installed(root, file)).mtimeMs),
    ).toEqual(mtimes);
    for (const file of THREAD_RULES_FILES) {
      expect(readFileSync(installed(root, file), 'utf-8')).toBe(template(file));
    }
  });

  test('install replaces a drifted file with the SDK copy and says so', async () => {
    const root = threadsRepo(true, true);
    await addThreadRules(root);
    const target = installed(root, 'requests.md');
    writeFileSync(target, '# my own requests rule\n');

    const {out} = await captureOutput(() =>
      runAdd(['thread-rules'], {
        commit: false,
        force: false,
        projectRoot: root,
        sdkRepoUrl: sdkRemote(),
      }),
    );
    expect(readFileSync(target, 'utf-8')).toBe(template('requests.md'));
    expect(out).toContain(
      "replaced .claude/rules/justin-sdk/requests.md: it differed from the SDK's copy",
    );
  });

  test('list shows the component with its purpose', async () => {
    const root = threadsRepo(true, true);
    await addThreadRules(root);
    const listing = buildComponentListing(root);
    const row = listing.rows.find((r) => r.name === 'thread-rules');
    expect(row).toMatchObject({
      applicable: true,
      installed: true,
      resolved: true,
    });
    const text = renderComponentListing(listing);
    expect(text).toContain('thread-rules');
    expect(text).toContain(COMPONENT_MANIFESTS['thread-rules'].purpose);
  });

  test('list says it does not apply where threads are off', () => {
    const root = threadsRepo(false, false);
    const row = buildComponentListing(root).rows.find(
      (r) => r.name === 'thread-rules',
    );
    expect(row).toMatchObject({applicable: false, installed: false});
  });
});

/**
 * home-base-jm5kg.8. Justin, 2026-10-30: "it's probably better to not put
 * information about this in critical-rules until i'm ready for all projects to
 * adopt it." handoff.md is installed only where
 * componentConfig.thread.handoff.successor is on; nothing else installed names
 * a handoff or spawn command; and install, which never removes, names a
 * handoff.md it finds where the knob is off.
 */
describe('the handoff rule follows componentConfig.thread.handoff.successor (jm5kg.8)', () => {
  const HANDOFF_PATH = '.claude/rules/justin-sdk/handoff.md';

  test('successor off: add writes the shared rules and NOT handoff.md, and says why', async () => {
    const root = threadsRepo(true, false);
    const {out} = await captureOutput(() => addThreadRules(root));
    expect(existsSync(installed(root, 'handoff.md'))).toBe(false);
    for (const file of ['status-report-format.md', 'requests.md'] as const) {
      expect(readFileSync(installed(root, file), 'utf-8')).toBe(template(file));
    }
    expect(out).toContain(
      'handoff.md is not installed here: componentConfig.thread.handoff.successor is off.',
    );
  });

  test('CONTROL: successor on, the same add writes handoff.md', async () => {
    const root = threadsRepo(true, true);
    await addThreadRules(root);
    expect(readFileSync(installed(root, 'handoff.md'), 'utf-8')).toBe(
      template('handoff.md'),
    );
  });

  test('successor off, the SDK copy of handoff.md already here: install keeps it, untouched, and names it even though install runs quiet', async () => {
    const root = threadsRepo(true, true);
    await addThreadRules(root);
    const target = installed(root, 'handoff.md');
    const before = statSync(target).mtimeMs;
    // Justin turns the knob off (the shortcut-helpers case).
    writeFileSync(
      join(root, 'justin-sdk.config.json'),
      JSON.stringify({
        componentConfig: {thread: {enabled: true, handoff: {successor: false}}},
        components: ['base-setup', 'thread-rules-setup'],
      }),
    );

    const {out, value} = await captureOutput(() =>
      runInstall({projectRoot: root, sdkRepoUrl: sdkRemote()}),
    );
    expect(value).toBe(0);
    expect(readFileSync(target, 'utf-8')).toBe(template('handoff.md'));
    expect(statSync(target).mtimeMs).toBe(before);
    expect(out).toContain(
      `left in place: ${HANDOFF_PATH} — componentConfig.thread.handoff.successor is off here`,
    );
    expect(out).toContain(
      `it is byte-identical to the SDK's copy, so deleting it loses nothing: git rm ${HANDOFF_PATH}`,
    );
  });

  test('successor off, an EDITED handoff.md: install neither rewrites it nor calls deleting it free', async () => {
    const root = threadsRepo(true, false);
    const target = installed(root, 'handoff.md');
    mkdirSync(join(target, '..'), {recursive: true});
    writeFileSync(target, '# my own handoff notes\n');

    const {out} = await captureOutput(() => addThreadRules(root));
    expect(readFileSync(target, 'utf-8')).toBe('# my own handoff notes\n');
    expect(out).toContain(
      "it differs from the SDK's copy, so read it before you delete it",
    );
    expect(out).not.toContain('loses nothing');
  });

  test('NEGATIVE CONTROL: successor on, the same edited handoff.md IS replaced (the SDK copy wins)', async () => {
    const root = threadsRepo(true, true);
    const target = installed(root, 'handoff.md');
    mkdirSync(join(target, '..'), {recursive: true});
    writeFileSync(target, '# my own handoff notes\n');
    await addThreadRules(root);
    expect(readFileSync(target, 'utf-8')).toBe(template('handoff.md'));
  });

  test('an unreadable knob writes no handoff.md, writes the rest, and fails loudly (rule 7)', async () => {
    const root = threadsRepo(true, true);
    const {out, value} = await captureOutput(() =>
      writeThreadRules(root, {kind: 'unknown', reason: 'boom'}, {kind: 'on'}),
    );
    expect(value).toBe(false);
    expect(existsSync(installed(root, 'handoff.md'))).toBe(false);
    expect(existsSync(installed(root, 'requests.md'))).toBe(true);
    expect(out).toContain(
      `could not read componentConfig.thread.handoff.successor (boom) — NOT writing ${HANDOFF_PATH}`,
    );
  });

  test('threadRulesFilesFor: handoff.md only with the successor knob on, records.md only with the records knob on', () => {
    expect(threadRulesFilesFor(true, true)).toEqual(THREAD_RULES_FILES);
    expect(threadRulesFilesFor(false, false)).toEqual([
      'status-report-format.md',
      'requests.md',
      'full-report.md',
    ]);
    expect(threadRulesFilesFor(true, false)).toEqual([
      'status-report-format.md',
      'requests.md',
      'handoff.md',
      'full-report.md',
    ]);
    expect(threadRulesFilesFor(false, true)).toEqual([
      'status-report-format.md',
      'requests.md',
      'records.md',
      'full-report.md',
    ]);
  });

  test('the shared templates name no handoff or spawn command, and do not point at handoff.md', () => {
    for (const file of threadRulesFilesFor(false, true)) {
      const text = template(file);
      for (const banned of [
        'thread handoff',
        'thread spawn',
        'handoff.md',
        SDK_HANDOFF_CALL,
      ]) {
        expect({banned, file, found: text.includes(banned)}).toEqual({
          banned,
          file,
          found: false,
        });
      }
    }
  });

  test('remove still deletes a stray pristine handoff.md by identity, knob off', async () => {
    const root = threadsRepo(true, true);
    await addThreadRules(root);
    writeFileSync(
      join(root, 'justin-sdk.config.json'),
      JSON.stringify({
        componentConfig: {thread: {enabled: true, handoff: {successor: false}}},
        components: ['base-setup', 'thread-rules-setup'],
      }),
    );
    const report = removeComponent(root, 'thread-rules');
    expect(report.outcomes).toContainEqual({
      kind: 'removed',
      what: HANDOFF_PATH,
    });
  });
});

/**
 * home-base-qx61b.2 R4: records.md is installed only where
 * componentConfig.thread.records is on, under the same rules as handoff.md.
 */
describe('the records rule follows componentConfig.thread.records (qx61b.2 R4)', () => {
  const RECORDS_PATH = '.claude/rules/justin-sdk/records.md';

  test('records off: add writes the shared rules and NOT records.md, and says why', async () => {
    const root = threadsRepo(true, true, false);
    const {out} = await captureOutput(() => addThreadRules(root));
    expect(existsSync(installed(root, 'records.md'))).toBe(false);
    expect(existsSync(installed(root, 'handoff.md'))).toBe(true);
    expect(out).toContain(
      'records.md is not installed here: componentConfig.thread.records is off.',
    );
  });

  test('CONTROL: records on, the same add writes records.md', async () => {
    const root = threadsRepo(true, false, true);
    await addThreadRules(root);
    expect(readFileSync(installed(root, 'records.md'), 'utf-8')).toBe(
      template('records.md'),
    );
    expect(existsSync(installed(root, 'handoff.md'))).toBe(false);
  });

  test('records off, the SDK copy already here: install keeps it, untouched, and names it', async () => {
    const root = threadsRepo(true, false, true);
    await addThreadRules(root);
    const target = installed(root, 'records.md');
    writeFileSync(
      join(root, 'justin-sdk.config.json'),
      JSON.stringify({
        componentConfig: {thread: {enabled: true, records: false}},
        components: ['base-setup', 'thread-rules-setup'],
      }),
    );
    const {out, value} = await captureOutput(() =>
      runInstall({projectRoot: root, sdkRepoUrl: sdkRemote()}),
    );
    expect(value).toBe(0);
    expect(readFileSync(target, 'utf-8')).toBe(template('records.md'));
    expect(out).toContain(
      `left in place: ${RECORDS_PATH} — componentConfig.thread.records is off here`,
    );
  });

  test('an unreadable records knob writes no records.md, writes the rest, and fails loudly (rule 7)', async () => {
    const root = threadsRepo(true, true, true);
    const {out, value} = await captureOutput(() =>
      writeThreadRules(root, {kind: 'on'}, {kind: 'unknown', reason: 'boom'}),
    );
    expect(value).toBe(false);
    expect(existsSync(installed(root, 'records.md'))).toBe(false);
    expect(existsSync(installed(root, 'handoff.md'))).toBe(true);
    expect(out).toContain(
      `could not read componentConfig.thread.records (boom) — NOT writing ${RECORDS_PATH}`,
    );
  });

  test('the records rule names the two commands and the answer-only addition, and is short', () => {
    const text = template('records.md');
    // Single quotes: inside double quotes the shell runs backticked text in
    // an answer as a command (review of 2026-11-28, finding 1).
    expect(text).toContain("thread reply '<his question, in his words>'");
    expect(text).toContain("--answer '<the answer>'");
    expect(text).toContain("thread fyi '<one line>'");
    expect(text).not.toContain('--answer "');
    expect(text).toContain('Wrap every value in single quotes');
    expect(text).toContain('"needs nothing but the answer"');
    expect(text).toContain('Subagents never run');
    expect(text.trimEnd().split('\n').length).toBeLessThanOrEqual(30);
  });
});

describe('remove deletes by identity (AC 1)', () => {
  test('--dry-run names every file and writes nothing', async () => {
    const root = threadsRepo(true, true);
    await addThreadRules(root);
    const {out, value} = await captureOutput(() =>
      runRemove(['thread-rules'], {dryRun: true, projectRoot: root}),
    );
    expect(value).toBe(0);
    expect(out).toContain(
      'would remove: .claude/rules/justin-sdk/status-report-format.md',
    );
    expect(out).toContain('would remove: .claude/rules/justin-sdk/requests.md');
    expect(out).toContain('would remove: .claude/rules/justin-sdk/handoff.md');
    expect(out).toContain('would drop thread-rules-setup');
    expect(out).toContain('(dry-run) nothing was changed');
    for (const file of THREAD_RULES_FILES) {
      expect(existsSync(installed(root, file))).toBe(true);
    }
    const config = JSON.parse(
      readFileSync(join(root, 'justin-sdk.config.json'), 'utf-8'),
    ) as {components?: string[]};
    expect(config.components).toContain('thread-rules-setup');
  });

  test('pristine files are removed', async () => {
    const root = threadsRepo(true, true);
    await addThreadRules(root);
    const report = removeComponent(root, 'thread-rules');
    expect(report.outcomes).toEqual([
      {
        kind: 'removed',
        what: '.claude/rules/justin-sdk/status-report-format.md',
      },
      {kind: 'removed', what: '.claude/rules/justin-sdk/requests.md'},
      {kind: 'removed', what: '.claude/rules/justin-sdk/handoff.md'},
      {kind: 'removed', what: '.claude/rules/justin-sdk/records.md'},
      // home-base-1rxt0.14: the SDK's own command, byte-identical, goes too.
      {kind: 'removed', what: '.claude/commands/full-report.md'},
    ]);
    for (const file of THREAD_RULES_FILES) {
      expect(existsSync(installed(root, file))).toBe(false);
    }
  });

  test('NEGATIVE CONTROL: a modified file is left in place (modified); its pristine sibling still goes', async () => {
    const root = threadsRepo(true, true);
    await addThreadRules(root);
    const edited = installed(root, 'status-report-format.md');
    writeFileSync(edited, `${template('status-report-format.md')}\nmine\n`);

    const plan = await captureOutput(() =>
      runRemove(['thread-rules'], {dryRun: true, projectRoot: root}),
    );
    expect(plan.out).toContain(
      'left in place (modified): .claude/rules/justin-sdk/status-report-format.md',
    );

    const report = removeComponent(root, 'thread-rules');
    expect(report.outcomes).toContainEqual({
      kind: 'modified',
      what: '.claude/rules/justin-sdk/status-report-format.md',
    });
    expect(existsSync(edited)).toBe(true);
    expect(readFileSync(edited, 'utf-8')).toContain('mine');
    expect(existsSync(installed(root, 'requests.md'))).toBe(false);
  });
});

/**
 * home-base-5igc3.68.1 (epic home-base-5igc3.68 D5): every session where the
 * compaction switch is on learns the compaction outcome from the handoff rule,
 * so both rules name every heading the handoff summary can carry, and the
 * handoff rule says what a session does after "Handed off by compaction".
 */
describe('the handoff headings in the rules (home-base-5igc3.68.1)', () => {
  const headings = [
    HANDOFF_SUMMARY_TITLE,
    HANDOFF_NO_TAB_TITLE,
    HANDOFF_COMPACTION_TITLE,
    HANDOFF_REFUSED_TITLE,
    HANDOFF_DEFERRED_TITLE,
  ];

  test('handoff.md and the status-report handoff exception name every heading', () => {
    const exception =
      template('status-report-format.md')
        .split('\n')
        .find((line) =>
          line.startsWith('**One exception: a turn that ends in a handoff.**'),
        ) ?? '';
    for (const heading of headings) {
      expect(template('handoff.md')).toContain(`**${heading}**`);
      expect(exception).toContain(`**${heading}**`);
    }
  });

  test('handoff.md says what a session does after Handed off by compaction', () => {
    const text = template('handoff.md');
    const section = text.split('## Handed off by compaction')[1] ?? '';
    expect(section).toContain('No new session starts');
    expect(section).toContain('Send no block file. Start no new work.');
    expect(section).toContain('thread compact --done` with the sandbox off');
    expect(section).toContain('/compact');
  });
});
