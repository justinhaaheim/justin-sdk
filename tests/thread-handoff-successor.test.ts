/**
 * `thread handoff` with and without componentConfig.thread.handoff.successor
 * (home-base-mbnjv.2). Real br and the real handOff() in $TMPDIR workspaces;
 * cmux, the gate and the clock are injected fakes, so no test reaches the
 * real cmux, reads a real screen, or opens anything. The three screens in
 * tests/fixtures/handoff-successor/ are real: captured by the M1 measurement
 * (2026-10-29, Claude Code 2.1.312, a throwaway cmux workspace).
 */

import type {CmuxCall} from '../src/thread/cmux';
import type {HandoffGateResult} from '../src/thread/handoff-gate';
import type {
  PredecessorWatch,
  WatcherStart,
} from '../src/thread/handoff-predecessor';
import type {ThreadHandoffCommandOptions} from '../src/thread/handoff-successor';
import type {Sandbox} from './sandbox';

import {afterEach, describe, expect, setDefaultTimeout, test} from 'bun:test';
import {execFileSync} from 'child_process';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'fs';
import {dirname, join} from 'path';

import {brShow, brUpdate, runBr} from '../src/beads/br';
import {stripAnsi} from '../src/check-runner';
import {PLAIN_STYLE} from '../src/cli-style';
import {messageLogPath} from '../src/thread/archive';
import {focusRootOfCheckout} from '../src/thread/focus-command';
import {
  handoffDeferralMessage,
  readLaunchRecord,
  runHandoffGate,
} from '../src/thread/handoff-gate';
import {
  classifySuccessorScreen,
  HANDOFF_DEFERRED_SUMMARY_NEXT,
  HANDOFF_NO_TAB_SUMMARY_NEXT,
  HANDOFF_REFUSED_SUMMARY_NEXT,
  HANDOFF_STEP_FAILED_INSTRUCTIONS,
  handoffKickoffPath,
  parseNewSurface,
  SANDBOXED_CALL_INSTRUCTIONS,
  SUCCESSOR_STARTED_NEXT,
  successorClaudeWords,
  successorCommand,
  successorName,
  threadHandoffCommand,
} from '../src/thread/handoff-successor';
import {handoffSummary} from '../src/thread/handoff-summary';
import {MAYOR_SUCCESSOR_SENTENCE} from '../src/thread/mayor-sentence';
import {serializeMessageLine} from '../src/thread/message-log';
import {NO_BREAK_SPACE} from '../src/thread/pane-join';
import {predecessorWatchSchema} from '../src/thread/predecessor-watch';
import {
  markSessionPrivate,
  privateMarkPath,
  privateSessionsDir,
} from '../src/thread/privacy';
import {fileRequest} from '../src/thread/request';
import {
  kickoffText,
  TYPED_COMMAND_BYTE_LIMIT,
  typedCommandBytes,
  typedCommandTooLong,
} from '../src/thread/respawn';
import {ensureSessionBead, MAYOR_ROLE_LABEL} from '../src/thread/session-bead';
import {
  describeHandoffOutcome,
  handOff,
  handoffBlockStatusWords,
  restatedBlock,
} from '../src/thread/session-handoff';
import {sessionName} from '../src/thread/session-name';
import {selectSession} from '../src/thread/session-select';
import {initRepo} from './git-fixtures';
import {needBr} from './pinned-br';
import {childWrites} from './private-child-proof';
import {createSandbox} from './sandbox';

const OLD = '01d00000-1111-4222-8333-0000000000a1';
const WS = 'AAAA0000-1111-4222-8333-0000000000b2';
const SURF = 'CCCC0000-1111-4222-8333-0000000000c3';
const PANE = 'DDDD0000-1111-4222-8333-0000000000d4';
const SOCK = '/tmp/handoff-successor-test/cmux.sock';
const NOW = new Date('2030-01-01T10:00:00.000Z');

// Many tests here run whole handoffs against real br: on 2026-11-28 six
// different ones timed out at about 5.0 to 5.1 s, bun's default, at load
// averages of 70 to 481.
setDefaultTimeout(60_000);

const FIXTURES = join(import.meta.dir, 'fixtures', 'handoff-successor');
const screen = (name: string) => readFileSync(join(FIXTURES, name), 'utf8');
const TRUST_DIALOG = screen('trust-dialog.txt');
const ZSH_BEFORE_CLAUDE = screen('zsh-before-claude.txt');
const CLAUDE_UP = screen('claude-up-working.txt');

const sandboxes: Sandbox[] = [];
afterEach(() => {
  for (const sb of sandboxes.splice(0)) sb.cleanup();
});

interface World {
  beadId: string;
  env: Record<string, string | undefined>;
  repo: string;
  stateDir: string;
}

function world(handoff: Record<string, unknown> | null): World {
  needBr();
  const sb = createSandbox();
  sandboxes.push(sb);
  const xdg = join(sb.path, 'xdg');
  mkdirSync(join(xdg, 'justin-sdk'), {recursive: true});
  const thread: Record<string, unknown> = {enabled: true, sessionBeads: true};
  if (handoff != null) thread.handoff = handoff;
  writeFileSync(
    join(xdg, 'justin-sdk', 'config.json'),
    JSON.stringify({componentConfig: {thread}}),
  );
  const stateDir = join(sb.path, 'state');
  const env: Record<string, string | undefined> = {
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CLAUDE_CODE_SESSION_ID: OLD,
    CMUX_SOCKET_PATH: SOCK,
    CMUX_SURFACE_ID: SURF,
    CMUX_WORKSPACE_ID: WS,
    HOME: join(sb.path, 'home'),
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_THREADS_STATE_DIR: stateDir,
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'projects'),
    XDG_CONFIG_HOME: xdg,
  };
  const repo = initRepo(sb, 'handoff-repo', {'README.md': '# r\n'});
  const init = runBr(repo, ['init', '--prefix', 't', '-q']);
  if (!init.ok) throw new Error(`br init failed: ${init.reason ?? '?'}`);
  const filed = ensureSessionBead({
    cwd: repo,
    env,
    firstPrompt: {at: '2030-01-01T09:00:00.000Z', text: 'migrate the db'},
    now: new Date('2030-01-01T09:00:00.000Z'),
    sessionId: OLD,
  });
  if (filed.kind !== 'created') throw new Error(filed.detail);
  // home-base-6n7my.2 D3: a first session's log says it began on his words, so
  // its successor is #1. Without a log the number is unknown.
  const logPath = messageLogPath(OLD, env);
  mkdirSync(dirname(logPath), {recursive: true});
  writeFileSync(
    logPath,
    serializeMessageLine({
      at: '2030-01-01T09:00:00.000Z',
      cwd: repo,
      event: 'UserPromptSubmit',
      role: 'user',
      text: 'migrate the db',
    }),
  );
  return {beadId: filed.beadId, env, repo, stateDir};
}

const ON = {successor: true};

/** The tree JSON cmux prints for --workspace WS: one pane holding SURF. */
const TREE = JSON.stringify({
  windows: [
    {
      workspaces: [
        {
          id: WS,
          panes: [
            {
              id: PANE,
              ref: 'pane:285',
              surfaces: [{id: SURF, ref: 'surface:300'}],
            },
          ],
          ref: 'workspace:191',
        },
      ],
    },
  ],
});

/**
 * A fake cmux: records every call. `tree` answers TREE, `new-surface` the
 * measured "OK surface:306 pane:285 workspace:191", `rename-tab` OK, and
 * `read-screen` the next of `screens` (the last one repeats).
 */
function fakeCmux(
  input: {
    newSurface?: CmuxCall;
    /** `rename-tab`'s answer (mbnjv.3); default OK. */
    renameTab?: CmuxCall;
    screens?: string[];
    tree?: CmuxCall;
  } = {},
) {
  const calls: string[][] = [];
  const screens = input.screens ?? [CLAUDE_UP];
  let read = 0;
  const run = (args: readonly string[]): Promise<CmuxCall> => {
    calls.push([...args]);
    if (args.includes('tree')) {
      return Promise.resolve(input.tree ?? {kind: 'ok', stdout: TREE});
    }
    if (args[0] === 'new-surface') {
      return Promise.resolve(
        input.newSurface ?? {
          kind: 'ok',
          stdout: 'OK surface:306 pane:285 workspace:191\n',
        },
      );
    }
    if (args[0] === 'rename-tab') {
      return Promise.resolve(input.renameTab ?? {kind: 'ok', stdout: 'OK\n'});
    }
    if (args[0] === 'read-screen') {
      const text = screens[Math.min(read, screens.length - 1)] ?? '';
      read += 1;
      return Promise.resolve({kind: 'ok', stdout: text});
    }
    return Promise.resolve({
      kind: 'failed',
      reason: `the fake cmux does not know ${args.join(' ')}`,
      timedOut: false,
    });
  };
  return {calls, run};
}

/** A fake clock: sleep advances it, so a timeout costs no real time. */
function fakeTime() {
  let now = 0;
  return {
    clock: () => now,
    sleep: (ms: number) => {
      now += ms;
      return Promise.resolve();
    },
  };
}

const PASS: HandoffGateResult = {
  facts: {
    chain: {kind: 'skipped'},
    guardPassNote: null,
    liveSessions: {
      bySource: {agents: 0, hookStore: 0, ps: 3, screen: 0},
      kind: 'counted',
      sessionIds: 3,
      total: 3,
      unplaced: {background: 0, pane: 0, process: 0},
    },
    surfaceId: SURF,
    usage: {
      ageMinutes: 10,
      sampledAt: '2030-01-01T09:50:00.000Z',
      sessionPercent: 10,
      weekPercent: 20,
    },
    workspaceId: WS,
  },
  kind: 'pass',
};

const REFUSED: HandoffGateResult = {
  detail: 'the 5-hour session window is at 91 % (ceiling 85 %)',
  kind: 'refused',
  message:
    'handoff refused: usageHigh: the 5-hour session window is at 91 % (ceiling 85 %)\n\nNo successor was started.',
  ranInSandbox: false,
  reason: 'usageHigh',
};

function gateOf(result: HandoffGateResult) {
  const seen: unknown[] = [];
  const gate = (input: unknown) => {
    seen.push(input);
    return Promise.resolve(result);
  };
  return {gate, seen};
}

function opts(
  w: World,
  more: Partial<ThreadHandoffCommandOptions> = {},
): ThreadHandoffCommandOptions {
  return {
    cwd: w.repo,
    dryRun: false,
    env: w.env,
    model: null,
    note: 'pick up at step 3',
    now: NOW,
    sessionId: null,
    // The output does not depend on whether the test's stdout is a TTY.
    style: PLAIN_STYLE,
    to: null,
    ...more,
  };
}

function deps(
  cmux: ReturnType<typeof fakeCmux>,
  gate: ReturnType<typeof gateOf>,
) {
  return {
    ...fakeTime(),
    gate: gate.gate,
    run: cmux.run,
    successorPollMs: 500,
    successorTimeoutMs: 2000,
  };
}

function bead(w: World) {
  const shown = brShow({cwd: w.repo}, w.beadId);
  if (shown.kind !== 'ok') throw new Error(`br show: ${shown.kind}`);
  return shown.issue;
}

/**
 * home-base-zoaly D1 and D4: the summary's commands are pinned to the primary
 * checkout of the session's repo, `bun run --cwd <root> justin-sdk …`, when
 * it holds the SDK's bin. This fixture's repo has none, so each command is the
 * bare one, followed by where to run it and why (never a `cd … &&`, which
 * moved the shell, and never a path that was not checked). The pinned
 * spelling is covered by the pure summary test below.
 */
function bareCommand(w: World, args: string): {code: string; why: string} {
  const selected = selectSession({
    env: w.env,
    selector: null,
    sessionIdOption: null,
  });
  if (selected.kind !== 'found') throw new Error(selected.kind);
  const checkout = selected.session.checkoutPath;
  if (checkout == null) throw new Error('no checkout recorded');
  return {
    code: `bun run justin-sdk ${args}`,
    why: `(run it in a repo with justin-sdk installed: ${checkout} has no node_modules/.bin/justin-sdk)`,
  };
}

/** bareCommand as the markdown summary prints it: code, then why. */
function mdCommand(w: World, args: string): string {
  const {code, why} = bareCommand(w, args);
  return `\`${code}\` ${why}`;
}

/** bareCommand as a TTY prints it: no backticks. */
function ttyCommand(w: World, args: string): string {
  const {code, why} = bareCommand(w, args);
  return `${code} ${why}`;
}

const handoffsDir = (w: World) => join(w.stateDir, 'handoffs');
const blockPathOf = (w: World) => join(handoffsDir(w), `${OLD}.md`);
const kickoffPathOf = (w: World) => join(handoffsDir(w), `${OLD}.kickoff.md`);

/**
 * home-base-en116: this session's own transcript under the world's
 * transcripts root, shaped like a real one (records' shapes only): a reply on
 * sonnet, a /model switch to `model`, an advisor call on fable, a subagent
 * file on haiku and a `<synthetic>` record last.
 */
function writeOwnTranscript(
  w: World,
  model: string,
  effort: null | string = 'xhigh',
): string {
  const project = join(w.env.JUSTIN_THREADS_TRANSCRIPTS_ROOT ?? '', 'p');
  mkdirSync(join(project, OLD, 'subagents'), {recursive: true});
  const reply = (name: string, at: string, more: object = {}) => ({
    ...(effort == null ? {} : {effort}),
    isSidechain: false,
    message: {content: [{type: 'text'}], model: name, role: 'assistant'},
    sessionId: OLD,
    timestamp: at,
    type: 'assistant',
    ...more,
  });
  const records = [
    reply('claude-sonnet-5-5', '2030-01-01T09:00:00.000Z', {effort: 'low'}),
    reply(model, '2030-01-01T09:10:00.000Z'),
    reply(model, '2030-01-01T09:20:00.000Z', {
      advisorModel: 'claude-fable-5-2',
      message: {
        content: [{type: 'advisor_tool_result'}],
        model,
        role: 'assistant',
        usage: {
          iterations: [
            {type: 'message'},
            {model: 'claude-fable-5-2', type: 'advisor_message'},
          ],
        },
      },
    }),
    {
      isSidechain: false,
      message: {model: '<synthetic>', role: 'assistant'},
      sessionId: OLD,
      timestamp: '2030-01-01T09:30:00.000Z',
      type: 'assistant',
    },
  ];
  const main = join(project, `${OLD}.jsonl`);
  writeFileSync(main, `${records.map((r) => JSON.stringify(r)).join('\n')}\n`);
  writeFileSync(
    join(project, OLD, 'subagents', 'agent-a1.jsonl'),
    `${JSON.stringify(reply('claude-haiku-5-5', '2030-01-01T09:40:00.000Z', {isSidechain: true}))}\n`,
  );
  return main;
}

/** The --command new-surface was given. */
function typedLine(cmux: ReturnType<typeof fakeCmux>): string {
  const call = cmux.calls.find((args) => args[0] === 'new-surface') ?? [];
  return call[call.indexOf('--command') + 1] ?? '';
}

/** Every call that could open, type into or close something: none allowed. */
function writeCalls(calls: readonly string[][]): string[][] {
  const readOnly = (args: readonly string[]) =>
    args.includes('tree') || args[0] === 'read-screen' || args[0] === 'ping';
  return calls.filter((args) => !readOnly(args));
}

// ---------------------------------------------------------------------------

describe('knob off (D10): thread handoff exactly as before', () => {
  test('routes to handOff() and prints describeHandoffOutcome(), byte for byte', async () => {
    const w = world(null);
    const fixed = {
      block: '🤝 **HANDOFF** — fixed block',
      followUpFailures: [],
      kind: 'handedOff' as const,
      requests: {kind: 'counted' as const, open: 1, total: 2},
      successor: {kind: 'noBeadYet' as const, sessionId: 'abc'},
    };
    const asked: unknown[] = [];
    const cmux = fakeCmux();
    const gate = gateOf(PASS);
    const result = await threadHandoffCommand(opts(w, {to: 'abc'}), {
      ...deps(cmux, gate),
      handOff: (input) => {
        asked.push(input);
        return Promise.resolve(fixed);
      },
    });
    const expected = describeHandoffOutcome(fixed);
    expect(result.exitCode).toBe(expected.exitCode);
    expect(result.lines).toEqual(expected.lines);
    expect(asked).toEqual([
      {
        cwd: w.repo,
        env: w.env,
        note: 'pick up at step 3',
        now: NOW,
        sessionId: null,
        to: 'abc',
      },
    ]);
    expect(cmux.calls).toEqual([]);
    expect(gate.seen).toEqual([]);
  });

  test('a real handoff: the old lines and bead, no tab, then the block file and the no-tab summary (fix round F1, F2)', async () => {
    const before = world(null);
    const legacy = describeHandoffOutcome(
      await handOff({
        blockStatus: {kind: 'noTab'},
        cwd: before.repo,
        env: before.env,
        note: 'pick up at step 3',
        now: NOW,
        sessionId: null,
        to: null,
      }),
    );
    const w = world(null);
    const cmux = fakeCmux();
    const gate = gateOf(PASS);
    const result = await threadHandoffCommand(opts(w), deps(cmux, gate));
    const normalise = (lines: string[], id: string) =>
      lines.map((line) => line.replaceAll(id, '<BEAD>'));
    expect(result.exitCode).toBe(0);
    expect(result.exitCode).toBe(legacy.exitCode);
    expect(
      normalise(result.lines.slice(0, legacy.lines.length), w.beadId),
    ).toEqual(normalise(legacy.lines, before.beadId));
    expect(bead(w).labels).toEqual(bead(before).labels);
    expect(bead(w).notes).toBe(bead(before).notes);
    expect(bead(w).labels).toContain('handed-off');
    expect(cmux.calls).toEqual([]);
    expect(gate.seen).toEqual([]);
    // F2: the block says no tab opened, never a bare "Handed off".
    const text = result.lines.join('\n');
    expect(text).toContain(
      '- **Status:** 🤝 Handed off, no new tab: the next session starts from this block',
    );
    // F1: the block file, then the instruction and the summary naming it.
    const saved = readFileSync(blockPathOf(w), 'utf8');
    expect(result.lines).toContain(saved.trimEnd());
    expect(result.lines.slice(-3)).toEqual([
      HANDOFF_NO_TAB_SUMMARY_NEXT,
      '',
      [
        '🤝 **Handed off, no new tab**',
        '',
        '- **This session:** the first session of its chain (no number). No new session was started: the next one starts from the block file.',
        '- **New tab:** none: componentConfig.thread.handoff.successor is off, so this command opens no tab.',
        `- **Block file:** \`${blockPathOf(w)}\``,
        '- **Requests:** none filed',
        `- **Full report:** ${mdCommand(w, `thread show ${w.beadId}`)}`,
      ].join('\n'),
    ]);
  });

  test('fix round F2: a refused handoff writes "Handoff refused" into the block itself', async () => {
    const w = world(ON);
    const result = await threadHandoffCommand(
      opts(w),
      deps(fakeCmux(), gateOf(REFUSED)),
    );
    expect(result.exitCode).toBe(3);
    const saved = readFileSync(blockPathOf(w), 'utf8');
    expect(saved).toContain(
      '- **Status:** ⛔ Handoff refused (usageHigh): no new session started. the 5-hour session window is at 91 % (ceiling 85 %)',
    );
    expect(saved).not.toContain('**Status:** 🤝 Handed off');
  });

  test('--dry-run and --model are refused with exit 2 and nothing written', async () => {
    for (const more of [{dryRun: true}, {model: 'haiku'}]) {
      const w = world(null);
      const cmux = fakeCmux();
      const result = await threadHandoffCommand(
        opts(w, more),
        deps(cmux, gateOf(PASS)),
      );
      expect(result.exitCode).toBe(2);
      expect(result.lines.join('\n')).toContain(
        'needs componentConfig.thread.handoff.successor on',
      );
      expect(bead(w).labels).not.toContain('handed-off');
      expect(cmux.calls).toEqual([]);
    }
  });
});

describe('knob on: refusals before anything is written (exit 2)', () => {
  test('--session naming another session refuses; nothing written, no gate', async () => {
    const w = world(ON);
    const cmux = fakeCmux();
    const gate = gateOf(PASS);
    const other = '0e400000-1111-4222-8333-00000000ffff';
    const result = await threadHandoffCommand(
      opts(w, {sessionId: other}),
      deps(cmux, gate),
    );
    expect(result.exitCode).toBe(2);
    expect(result.lines.join('\n')).toContain(
      `--session ${other} is not the session this runs in (${OLD})`,
    );
    expect(gate.seen).toEqual([]);
    expect(cmux.calls).toEqual([]);
    expect(bead(w).labels).not.toContain('handed-off');
  });

  test('--session naming this session is fine', async () => {
    const w = world(ON);
    const cmux = fakeCmux();
    const result = await threadHandoffCommand(
      opts(w, {sessionId: OLD}),
      deps(cmux, gateOf(PASS)),
    );
    expect(result.exitCode).toBe(0);
  });

  test("this tab's pane is not in the workspace: exit 2, nothing written", async () => {
    const w = world(ON);
    const tree = TREE.replace(SURF, 'EEEE0000-1111-4222-8333-0000000000e5');
    const cmux = fakeCmux({tree: {kind: 'ok', stdout: tree}});
    const result = await threadHandoffCommand(
      opts(w),
      deps(cmux, gateOf(PASS)),
    );
    expect(result.exitCode).toBe(2);
    expect(result.lines.join('\n')).toContain(
      `surface ${SURF} is not in workspace ${WS}`,
    );
    expect(writeCalls(cmux.calls)).toEqual([]);
    expect(bead(w).labels).not.toContain('handed-off');
    expect(existsSync(handoffsDir(w))).toBe(false);
  });

  test('home-base-8vywn: a claude line of 1,000 bytes or more is refused; nothing written, no gate, no cmux, dry run too', async () => {
    for (const dryRun of [false, true]) {
      const w = world(ON);
      const cmux = fakeCmux();
      const gate = gateOf(PASS);
      const model = 'm'.repeat(TYPED_COMMAND_BYTE_LIMIT);
      const result = await threadHandoffCommand(
        opts(w, {dryRun, model}),
        deps(cmux, gate),
      );
      expect(result.exitCode).toBe(2);
      const text = result.lines.join('\n');
      expect(text).toContain('thread handoff: refused:');
      expect(text).toContain('bytes');
      expect(text).toContain('Nothing was written.');
      expect(gate.seen).toEqual([]);
      expect(cmux.calls).toEqual([]);
      expect(bead(w).labels).not.toContain('handed-off');
      expect(existsSync(handoffsDir(w))).toBe(false);
    }
  });

  test('--to links only, as before: no gate, no cmux', async () => {
    const w = world(ON);
    const cmux = fakeCmux();
    const gate = gateOf(PASS);
    const result = await threadHandoffCommand(
      opts(w, {to: '0e400000-1111-4222-8333-00000000aaaa'}),
      deps(cmux, gate),
    );
    expect(result.exitCode).toBe(0);
    expect(result.lines.join('\n')).toContain('has no session bead yet');
    expect(gate.seen).toEqual([]);
    expect(cmux.calls).toEqual([]);
    expect(bead(w).labels).toContain('handed-off');
  });
});

describe('home-base-1vcgs.1 F4: a successor this session already names (knob on, D2)', () => {
  const S1 = 't-s1';
  /** This session was continued by S1 before it was resumed. */
  function continuedBy(w: World): void {
    const written = brUpdate({cwd: w.repo}, w.beadId, {
      addLabels: [`continued-by:${S1}`],
    });
    if (written.kind === 'failed') throw new Error('br update failed');
  }
  const reading =
    (activity: {kind: 'stopped'} | {kind: 'working'; lastRecordAt: string}) =>
    () =>
      Promise.resolve({activity, kind: 'read' as const, sessionId: 'sid-s1'});
  const WORKING = {
    kind: 'working' as const,
    lastRecordAt: '2030-01-01T09:59:00.000Z',
  };
  const STOPPED_LINE = `This session was already continued by ${S1}, which has stopped; the new successor becomes the newest.`;

  test('working now: exit 2 before the gate, with nothing written and no cmux call', async () => {
    const w = world(ON);
    continuedBy(w);
    const cmux = fakeCmux();
    const gate = gateOf(PASS);
    const result = await threadHandoffCommand(opts(w), {
      ...deps(cmux, gate),
      readSuccessorActivity: reading(WORKING),
    });
    expect(result.exitCode).toBe(2);
    expect(result.lines.join('\n')).toContain(
      `thread handoff: refused: ${S1} continues this session and is working now; continue there (claude --resume sid-s1)`,
    );
    expect(gate.seen).toEqual([]);
    expect(cmux.calls).toEqual([]);
    expect(bead(w).labels).not.toContain('handed-off');
    expect(existsSync(handoffsDir(w))).toBe(false);
  });

  test('working now, dry run: the Successors field says a real run would refuse, and nothing is written', async () => {
    const w = world(ON);
    continuedBy(w);
    const cmux = fakeCmux();
    const notesBefore = bead(w).notes;
    const result = await threadHandoffCommand(opts(w, {dryRun: true}), {
      ...deps(cmux, gateOf(PASS)),
      readSuccessorActivity: reading(WORKING),
    });
    expect(result.exitCode).toBe(0);
    const text = stripAnsi(result.lines.join('\n'));
    expect(text).toContain('Dry run: nothing written or opened');
    expect(text).toMatch(
      new RegExp(
        `Successors:\\s+a real run would refuse: ${S1} continues this session and is working now`,
        'u',
      ),
    );
    expect(writeCalls(cmux.calls)).toEqual([]);
    expect(bead(w).labels).not.toContain('handed-off');
    expect(bead(w).notes).toBe(notesBefore);
    expect(existsSync(handoffsDir(w))).toBe(false);
  });

  test('stopped: the one line, in the dry run and in the real run, which goes ahead', async () => {
    const dry = world(ON);
    continuedBy(dry);
    const dryResult = await threadHandoffCommand(opts(dry, {dryRun: true}), {
      ...deps(fakeCmux(), gateOf(PASS)),
      readSuccessorActivity: reading({kind: 'stopped'}),
    });
    expect(dryResult.exitCode).toBe(0);
    expect(stripAnsi(dryResult.lines.join('\n'))).toMatch(
      new RegExp(`Successors:\\s+${STOPPED_LINE}`, 'u'),
    );
    expect(bead(dry).labels).not.toContain('handed-off');

    const w = world(ON);
    continuedBy(w);
    const cmux = fakeCmux();
    const gate = gateOf(PASS);
    const result = await threadHandoffCommand(opts(w), {
      ...deps(cmux, gate),
      readSuccessorActivity: reading({kind: 'stopped'}),
    });
    expect(result.exitCode).toBe(0);
    expect(stripAnsi(result.lines.join('\n'))).toMatch(
      new RegExp(`Successors:\\s+${STOPPED_LINE}`, 'u'),
    );
    expect(gate.seen).toHaveLength(1);
    expect(bead(w).labels).toContain('handed-off');
  });
});

describe('knob on: the gate refuses (exit 3, C2)', () => {
  test('hands off, records the refusal, prints the block and the message, opens nothing', async () => {
    const w = world(ON);
    const cmux = fakeCmux();
    const result = await threadHandoffCommand(
      opts(w),
      deps(cmux, gateOf(REFUSED)),
    );
    expect(result.exitCode).toBe(3);
    expect(result.launch).toBeNull();
    const text = result.lines.join('\n');
    expect(text).toContain('🤝 **HANDOFF**');
    expect(text).toContain('pick up at step 3');
    expect(text).toContain(
      `Recorded on ${w.beadId}: handoff refused: usageHigh — the 5-hour session window is at 91 % (ceiling 85 %)`,
    );
    // home-base-9ihcl.6: the refusal, what to end the turn with, the summary.
    // home-base-dfilh.6 R1: headed "refused", never "Handed off", and it says
    // this session is still the live one. dfilh.5 H1: it names the block file.
    expect(result.lines.slice(-5)).toEqual([
      REFUSED.message,
      '',
      HANDOFF_REFUSED_SUMMARY_NEXT,
      '',
      [
        '⛔ **Handoff refused: no new session started**',
        '',
        '- **This session:** the first session of its chain (no number), still the live one: no other session continues it. It can keep working here, or the next session can be started from the block file.',
        '- **Why:** the handoff was recorded, then refused (usageHigh): the 5-hour session window is at 91 % (ceiling 85 %). No tab was opened.',
        `- **Block file:** \`${blockPathOf(w)}\``,
        '- **Requests:** none filed',
        `- **Full report:** ${mdCommand(w, `thread show ${w.beadId}`)}`,
      ].join('\n'),
    ]);
    expect(text).not.toContain('🤝 **Handed off**');
    const issue = bead(w);
    expect(issue.labels).toContain('handed-off');
    expect(issue.labels).toContain('handoff-refused');
    expect(issue.notes).toContain('handoff refused: usageHigh —');
    expect(cmux.calls).toEqual([]);
    // home-base-dfilh.5 H1: the block is saved even though nothing opened,
    // and the file holds exactly the block that was printed.
    const saved = readFileSync(blockPathOf(w), 'utf8');
    expect(saved).toContain('🤝 **HANDOFF**');
    expect(saved).toContain('pick up at step 3');
    expect(result.lines).toContain(saved.trimEnd());
  });

  test('home-base-dfilh.5 H1: a block file that cannot be saved is said, loudly, and the exit stays 3', async () => {
    const w = world(ON);
    // A FILE where the handoffs folder belongs: the save must fail.
    mkdirSync(w.stateDir, {recursive: true});
    writeFileSync(handoffsDir(w), 'not a folder\n');
    const result = await threadHandoffCommand(
      opts(w),
      deps(fakeCmux(), gateOf(REFUSED)),
    );
    expect(result.exitCode).toBe(3);
    const text = result.lines.join('\n');
    expect(text).toContain(
      `⚠️ The handoff block could NOT be saved to ${blockPathOf(w)}: `,
    );
    const summary = result.lines.at(-1) ?? '';
    expect(summary).toContain(
      `- **Block file:** ⚠️ NOT saved to ${blockPathOf(w)}: `,
    );
    expect(summary).not.toContain(`\`${blockPathOf(w)}\``);
    expect(bead(w).labels).toContain('handed-off');
  });

  test('cmux answered Operation not permitted: the call ran inside the sandbox, exit 2, NOTHING written (mbnjv.9 design 3, F9)', async () => {
    const w = world(ON);
    const cmux = fakeCmux();
    const sandboxed: HandoffGateResult = {
      detail:
        'this call ran inside the Claude Code sandbox, so it could not reach cmux (the socket answered Operation not permitted). cmux said: … (Operation not permitted, errno 1)',
      kind: 'refused',
      message: 'unused: exit 2 prints its own lines',
      ranInSandbox: true,
      reason: 'cmuxUnreachable',
    };
    const result = await threadHandoffCommand(
      opts(w),
      deps(cmux, gateOf(sandboxed)),
    );
    expect(result.exitCode).toBe(2);
    expect(result.launch).toBeNull();
    const text = result.lines.join('\n');
    expect(text).toContain(
      'thread handoff: refused: this call ran inside the Claude Code sandbox',
    );
    expect(text).toContain('Nothing was written.');
    for (const line of SANDBOXED_CALL_INSTRUCTIONS)
      expect(text).toContain(line);
    // Nothing written: no handoff, no refusal, no block, no cmux call.
    const issue = bead(w);
    expect(issue.labels).not.toContain('handed-off');
    expect(issue.labels).not.toContain('handoff-refused');
    expect(cmux.calls).toEqual([]);
    expect(existsSync(handoffsDir(w))).toBe(false);
  });
});

describe('knob on: the gate passes', () => {
  test('a tab mark that fails is reported and the exit stays 0 (mbnjv.3)', async () => {
    const w = world(ON);
    const cmux = fakeCmux({
      renameTab: {
        kind: 'failed',
        reason: 'cmux rename-tab failed: boom',
        timedOut: false,
      },
      screens: [CLAUDE_UP],
    });
    const result = await threadHandoffCommand(
      opts(w),
      deps(cmux, gateOf(PASS)),
    );
    expect(result.exitCode).toBe(0);
    expect(result.lines.join('\n')).toContain(
      '⚠️ not marked handed off: cmux rename-tab failed: boom',
    );
  });

  test('exit 0: the exact new-surface argv, the block file, and the next step', async () => {
    const w = world(ON);
    const cmux = fakeCmux({screens: [ZSH_BEFORE_CLAUDE, CLAUDE_UP]});
    const result = await threadHandoffCommand(
      opts(w, {model: 'haiku'}),
      deps(cmux, gateOf(PASS)),
    );
    expect(result.exitCode).toBe(0);

    const selected = selectSession({
      env: w.env,
      selector: null,
      sessionIdOption: null,
    });
    if (selected.kind !== 'found') throw new Error(selected.kind);
    const {session} = selected;
    const name = successorName(session, w.env);
    expect(name).toBe('[HANDOFF-REPO][#1] migrate the db');
    const blockPath = blockPathOf(w);
    const kickoff = kickoffText(blockPath, w.beadId, null);
    expect(kickoff).toContain(
      `bun run justin-sdk thread request --continues ${w.beadId}`,
    );
    expect(kickoff.startsWith('/')).toBe(false);

    expect(cmux.calls[0]).toEqual([
      '--json',
      '--id-format',
      'both',
      'tree',
      '--workspace',
      WS,
    ]);
    expect(cmux.calls[1]).toEqual([
      'new-surface',
      '--workspace',
      WS,
      '--pane',
      PANE,
      '--working-directory',
      session.checkoutPath,
      '--command',
      // home-base-en116: the kickoff is read from its file, not typed.
      `claude --permission-mode auto --remote-control '[HANDOFF-REPO][#1] migrate the db' --name '[HANDOFF-REPO][#1] migrate the db' --model haiku "$(command cat -- ${kickoffPathOf(w)})"`,
      '--focus',
      'false',
    ]);
    expect(readFileSync(kickoffPathOf(w), 'utf8')).toBe(
      `You are the successor of a handed-off Claude Code session. Read ${blockPath}. First run the command under its pick-up section: bun run justin-sdk thread request --continues ${w.beadId}. Every open request and question carries over to this session; the note is the order to take them in, not the whole scope. Then continue the work the block describes, starting from its note.`,
    );
    expect(cmux.calls.slice(2)).toEqual([
      ['read-screen', '--workspace', WS, '--surface', 'surface:306'],
      ['read-screen', '--workspace', WS, '--surface', 'surface:306'],
      // mbnjv.3 (D8, AC4): the caller's own tab, CMUX_SURFACE_ID, is marked.
      [
        'rename-tab',
        '--workspace',
        WS,
        '--surface',
        SURF,
        '--',
        // home-base-9ihcl.10: the original of a chain names its successor's
        // number, and its own name carries no H mark.
        '↪ handed off to #1: [HANDOFF-REPO] migrate the db',
      ],
    ]);
    // AC4: no rename call targets any other surface (not the successor's).
    const renames = cmux.calls.filter((call) => call[0] === 'rename-tab');
    expect(renames).toHaveLength(1);
    expect(renames[0]?.[4]).toBe(w.env.CMUX_SURFACE_ID);
    expect(result.lines.join('\n')).toContain(
      'renamed "↪ handed off to #1: [HANDOFF-REPO] migrate the db"',
    );

    expect(bead(w).labels).toContain('handed-off');
    const block = readFileSync(blockPath, 'utf8');
    expect(block).toContain('🤝 **HANDOFF**');
    expect(block).toContain('pick up at step 3');

    const text = result.lines.join('\n');
    expect(text).toContain(blockPath);
    expect(text).toContain('surface:306 "[HANDOFF-REPO][#1] migrate the db"');
    // home-base-9ihcl.6: the next step, then the short summary, last.
    expect(result.lines.at(-3)).toBe(SUCCESSOR_STARTED_NEXT);
    expect(result.lines.at(-1)).toBe(
      [
        '🤝 **Handed off**',
        '',
        '- **This session:** the first session of its chain (no number)',
        `- **New tab:** #1 opened. Focus it: ${mdCommand(w, `thread focus ${w.beadId}`)}`,
        `- **Block file:** \`${blockPath}\``,
        '- **Requests:** none filed',
        `- **Full report:** ${mdCommand(w, `thread show ${w.beadId}`)}`,
      ].join('\n'),
    );
    expect(result.launch).toEqual({
      blockPath,
      caller: {paneId: PANE, surfaceId: SURF, workspaceId: WS},
      name,
      successor: {
        paneRef: 'pane:285',
        surfaceRef: 'surface:306',
        workspaceRef: 'workspace:191',
      },
    });
  });

  test('the permission mode comes from the knob', async () => {
    const w = world({permissionMode: 'acceptEdits', successor: true});
    const cmux = fakeCmux();
    const result = await threadHandoffCommand(
      opts(w),
      deps(cmux, gateOf(PASS)),
    );
    expect(result.exitCode).toBe(0);
    expect(cmux.calls[1]?.[8]).toStartWith(
      'claude --permission-mode acceptEdits --remote-control ',
    );
  });

  test('zsh receives every word of the claude line literally', () => {
    const tricky = `it's "$HOME" and \`date\` =ls`;
    const words = successorClaudeWords({
      kickoff: tricky,
      model: 'haiku',
      name: `[R] a 'quoted' $name`,
      permissionMode: 'auto',
    });
    const probe = successorCommand(words).replace(
      /^claude /u,
      `printf '%s\\n' `,
    );
    const printed = execFileSync('zsh', ['-f', '-c', probe], {
      encoding: 'utf8',
    });
    expect(printed).toBe(`${words.slice(1).join('\n')}\n`);
  });

  test('a dialog on screen: exit 1, the screen quoted, nothing answered', async () => {
    const w = world(ON);
    const cmux = fakeCmux({screens: [ZSH_BEFORE_CLAUDE, TRUST_DIALOG]});
    const result = await threadHandoffCommand(
      opts(w),
      deps(cmux, gateOf(PASS)),
    );
    expect(result.exitCode).toBe(1);
    const text = result.lines.join('\n');
    expect(text).toContain(
      'the successor tab surface:306 ("[HANDOFF-REPO][#1] migrate the db") is waiting on the folder-trust dialog',
    );
    expect(text).toContain('Nothing was answered and no key was sent');
    expect(text).toContain(
      '│  Quick safety check: Is this a project you created',
    );
    expect(text).toContain('│  ❯ No, exit');
    expect(text).toContain(`the block is in ${blockPathOf(w)}`);
    expect(text).toContain('🤝 **HANDOFF**');
    expect(result.lines.slice(-3)).toEqual([
      ...HANDOFF_STEP_FAILED_INSTRUCTIONS,
    ]);
    // new-surface is the only call that is not a read: no send, no send-key.
    expect(writeCalls(cmux.calls).map((args) => args[0])).toEqual([
      'new-surface',
    ]);
    expect(result.launch?.successor.surfaceRef).toBe('surface:306');
  });

  test('a screen that never shows Claude Code: exit 1, the last screen quoted', async () => {
    const w = world(ON);
    const cmux = fakeCmux({screens: [ZSH_BEFORE_CLAUDE]});
    const result = await threadHandoffCommand(
      opts(w),
      deps(cmux, gateOf(PASS)),
    );
    expect(result.exitCode).toBe(1);
    const text = result.lines.join('\n');
    expect(text).toContain(
      'could not confirm the successor started within 2 s (tab surface:306, "[HANDOFF-REPO][#1] migrate the db"): no Claude Code input box on the screen',
    );
    expect(text).toContain('The last screen:');
    expect(text).toContain('│ Last login:');
    // 0, 500, 1000, 1500, 2000 ms: five reads, then the time is up.
    const reads = cmux.calls.filter((args) => args[0] === 'read-screen');
    expect(reads).toHaveLength(5);
    expect(writeCalls(cmux.calls).map((args) => args[0])).toEqual([
      'new-surface',
    ]);
  });

  test('new-surface failing: exit 1, says the session WAS handed off and where the block is', async () => {
    const w = world(ON);
    const cmux = fakeCmux({
      newSurface: {
        kind: 'failed',
        reason: 'cmux new-surface --workspace x failed: Error: pane not found',
        timedOut: false,
      },
    });
    const result = await threadHandoffCommand(
      opts(w),
      deps(cmux, gateOf(PASS)),
    );
    expect(result.exitCode).toBe(1);
    const text = result.lines.join('\n');
    expect(text).toContain('the session WAS handed off');
    expect(text).toContain(`the block is in ${blockPathOf(w)}`);
    expect(text).toContain('Error: pane not found');
    expect(existsSync(blockPathOf(w))).toBe(true);
    expect(bead(w).labels).toContain('handed-off');
    expect(cmux.calls.filter((args) => args[0] === 'read-screen')).toEqual([]);
    expect(result.launch).toBeNull();
  });

  test('new-surface exiting 0 without a surface ref is a failure, not a start', async () => {
    const w = world(ON);
    const cmux = fakeCmux({newSurface: {kind: 'ok', stdout: ''}});
    const result = await threadHandoffCommand(
      opts(w),
      deps(cmux, gateOf(PASS)),
    );
    expect(result.exitCode).toBe(1);
    expect(result.lines.join('\n')).toContain('cmux printed ""');
  });
});

// home-base-en116: the successor keeps this session's model and effort.
describe('home-base-en116: the successor keeps the model and effort', () => {
  test('AC1: with no --model, the successor gets the model and effort of this session’s newest reply', async () => {
    const w = world(ON);
    writeOwnTranscript(w, 'claude-opus-5-5');
    const cmux = fakeCmux();
    const result = await threadHandoffCommand(
      opts(w),
      deps(cmux, gateOf(PASS)),
    );
    expect(result.exitCode).toBe(0);
    const line = typedLine(cmux);
    expect(line).toContain(
      `--model claude-opus-5-5 --effort xhigh "$(command cat -- ${kickoffPathOf(w)})"`,
    );
    // Not the subagent's, the advisor's, nor the earlier one.
    for (const other of [
      'haiku',
      'fable',
      'sonnet',
      'synthetic',
      '--effort low',
    ]) {
      expect(line).not.toContain(other);
    }
    const text = result.lines.join('\n');
    expect(text).toContain(
      "claude-opus-5-5, this session's own model (its newest reply, 2030-01-01T09:20:00.000Z)",
    );
    expect(text).toContain(
      "xhigh, this session's own effort (from its transcript)",
    );
    // AC3's record on the bead: the launch note names both.
    expect(bead(w).notes ?? '').toContain(
      'model claude-opus-5-5, effort xhigh',
    );
  });

  test('AC2: --model and --effort still win over this session’s own', async () => {
    const w = world(ON);
    writeOwnTranscript(w, 'claude-opus-5-5');
    const cmux = fakeCmux();
    const result = await threadHandoffCommand(
      opts(w, {effort: 'low', model: 'haiku'}),
      deps(cmux, gateOf(PASS)),
    );
    expect(result.exitCode).toBe(0);
    const line = typedLine(cmux);
    expect(line).toContain('--model haiku --effort low "$(command cat');
    expect(line).not.toContain('claude-opus-5-5');
    expect(line).not.toContain('xhigh');
    const text = result.lines.join('\n');
    expect(text).toContain('haiku, as --model asked');
    expect(text).toContain('low, as --effort asked');
  });

  test('AC5: CLAUDE_EFFORT, which Claude Code sets for the current turn, comes before the transcript', async () => {
    const w = world(ON);
    writeOwnTranscript(w, 'claude-opus-5-5');
    w.env.CLAUDE_EFFORT = 'max';
    const cmux = fakeCmux();
    const result = await threadHandoffCommand(
      opts(w),
      deps(cmux, gateOf(PASS)),
    );
    expect(result.exitCode).toBe(0);
    expect(typedLine(cmux)).toContain('--model claude-opus-5-5 --effort max ');
    expect(result.lines.join('\n')).toContain(
      "max, this session's own effort (from CLAUDE_EFFORT)",
    );
  });

  test('AC3: no transcript: no --model and no --effort, and the output says why, never a guessed name', async () => {
    const w = world(ON);
    // The root exists and holds no transcript of this session.
    mkdirSync(w.env.JUSTIN_THREADS_TRANSCRIPTS_ROOT ?? '', {recursive: true});
    const cmux = fakeCmux();
    const result = await threadHandoffCommand(
      opts(w),
      deps(cmux, gateOf(PASS)),
    );
    expect(result.exitCode).toBe(0);
    const line = typedLine(cmux);
    expect(line).not.toContain('--model');
    expect(line).not.toContain('--effort');
    const root = w.env.JUSTIN_THREADS_TRANSCRIPTS_ROOT ?? '';
    const text = result.lines.join('\n').replace(/\s+/gu, ' ');
    expect(text).toContain(
      `⚠️ none passed: this session's model could not be read (no transcript ${OLD}.jsonl was found under ${root}), so the successor starts on claude's own default model`,
    );
    expect(text).toContain(
      `⚠️ none passed: this session's effort could not be read (CLAUDE_EFFORT is not set, and no transcript ${OLD}.jsonl was found under ${root}), so the successor starts on claude's own default effort`,
    );
    expect(bead(w).notes ?? '').toContain(
      "model claude's default, effort claude's default",
    );
  });

  test('AC5: an --effort claude does not take is refused before anything is written', async () => {
    const w = world(ON);
    const cmux = fakeCmux();
    const gate = gateOf(PASS);
    const result = await threadHandoffCommand(
      opts(w, {effort: 'turbo'}),
      deps(cmux, gate),
    );
    expect(result.exitCode).toBe(2);
    expect(result.lines.join('\n')).toContain(
      '--effort "turbo" is not a level claude takes: low, medium, high, xhigh or max',
    );
    expect(gate.seen).toEqual([]);
    expect(cmux.calls).toEqual([]);
    expect(bead(w).labels).not.toContain('handed-off');
  });

  test('--effort with the knob off, or with --to, is refused like --model', async () => {
    const off = world(null);
    const refused = await threadHandoffCommand(
      opts(off, {effort: 'high'}),
      deps(fakeCmux(), gateOf(PASS)),
    );
    expect(refused.exitCode).toBe(2);
    expect(refused.lines.join('\n')).toContain(
      '--effort needs componentConfig.thread.handoff.successor on',
    );
    expect(bead(off).labels).not.toContain('handed-off');

    const on = world(ON);
    const linked = await threadHandoffCommand(
      opts(on, {effort: 'high', to: '0e400000-1111-4222-8333-00000000ffff'}),
      deps(fakeCmux(), gateOf(PASS)),
    );
    expect(linked.exitCode).toBe(2);
    expect(linked.lines.join('\n')).toContain(
      '--dry-run, --model and --effort do not apply',
    );
  });

  test('--dry-run names the model, the effort and the kickoff file, and writes none of them', async () => {
    const w = world(ON);
    writeOwnTranscript(w, 'claude-opus-5-5');
    const result = await threadHandoffCommand(
      opts(w, {dryRun: true}),
      deps(fakeCmux(), gateOf(PASS)),
    );
    expect(result.exitCode).toBe(0);
    const text = result.lines.join('\n').replace(/\s+/gu, ' ');
    expect(text).toContain(
      "claude-opus-5-5, this session's own model (its newest reply",
    );
    expect(text).toContain("xhigh, this session's own effort");
    expect(text).toContain(`${kickoffPathOf(w)} (not written: dry run)`);
    expect(text).toContain('--model claude-opus-5-5 --effort xhigh');
    expect(existsSync(kickoffPathOf(w))).toBe(false);
  });

  test('zsh hands claude the same words, the kickoff read back from its file', () => {
    const sb = createSandbox();
    sandboxes.push(sb);
    const file = join(sb.path, "it's a kickoff.md");
    const kickoff = `it's "$HOME" and \`date\` =ls — read the block`;
    writeFileSync(file, kickoff);
    const words = successorClaudeWords({
      effort: 'xhigh',
      kickoff,
      model: 'claude-opus-5-5',
      name: `[R] a 'quoted' $name`,
      permissionMode: 'auto',
    });
    const probe = successorCommand(words, {kickoffFile: file}).replace(
      /^claude /u,
      `printf '%s\\n' `,
    );
    const printed = execFileSync('zsh', ['-f', '-c', probe], {
      encoding: 'utf8',
    });
    expect(printed).toBe(`${words.slice(1).join('\n')}\n`);
  });

  test('AC6: the merged worst case stays far under the typed-line limit (it did not, typed inline)', () => {
    // Realistic worst case, measured 2026-12-05: an 80-character mayor title
    // in a chain, ordinary words with apostrophes and an em dash, autoPickup
    // on, the longest model id in use, an effort, and home-base-eckbt's
    // `--session-id <uuid>` for a private launcher, through the real builder.
    const uuid = '25a8e23f-8de4-4b22-856e-ff029361fda4';
    const env = {
      JUSTIN_THREADS_STATE_DIR: '/Users/someone/.local/state/justin-threads',
    };
    const beadId = 'audio-journal-1-abcde';
    const name = sessionName(
      'AUDIO-JOURNAL-1',
      "Make the triage app's list load fast — keep the answer he's typing when it's re-read",
      {chain: 'Cecil III', handoff: 27, mayor: true},
    );
    expect(Array.from(name)).toHaveLength(80);
    const kickoff = kickoffText(
      `/Users/someone/.local/state/justin-threads/handoffs/${uuid}.md`,
      beadId,
      MAYOR_SUCCESSOR_SENTENCE,
      {autoPickup: true},
    );
    const words = successorClaudeWords({
      continues: beadId,
      effort: 'medium',
      kickoff,
      model: 'claude-haiku-4-5-20251001',
      name,
      permissionMode: 'acceptEdits',
      sessionId: uuid,
    });
    expect(words.slice(-8, -1)).toEqual([
      name,
      '--session-id',
      uuid,
      '--model',
      'claude-haiku-4-5-20251001',
      '--effort',
      'medium',
    ]);
    const merged = words;
    const typed = successorCommand(merged, {
      kickoffFile: handoffKickoffPath(env, uuid),
    });
    expect(typedCommandTooLong(typed)).toBeNull();
    expect(typedCommandBytes(typed)).toBeLessThan(600);
    // The same line with the kickoff typed inline, as before home-base-en116,
    // is refused: the reason the kickoff moved to its file.
    expect(typedCommandBytes(successorCommand(merged))).toBeGreaterThanOrEqual(
      TYPED_COMMAND_BYTE_LIMIT,
    );
  });
});

// home-base-dfilh.8: the block is saved before the tab opens, saying the next
// session "is opening in a new tab". After an exit 1 at the tab-opening step
// the saved file (what Justin is sent) says no new session started and why.
describe('home-base-dfilh.8: the saved block says what became of the tab', () => {
  const OPENING =
    '- **Status:** 🤝 Handed off: the next session is opening in a new tab';
  const savedStatus = (w: World): string =>
    readFileSync(blockPathOf(w), 'utf8')
      .split('\n')
      .find((line) => line.startsWith('- **Status:** ')) ?? '(no Status line)';

  test('new-surface failing: the saved Status line says no new session started, and why', async () => {
    const w = world(ON);
    const cmux = fakeCmux({
      newSurface: {
        kind: 'failed',
        reason: 'cmux new-surface --workspace x failed: Error: pane not found',
        timedOut: false,
      },
    });
    const result = await threadHandoffCommand(
      opts(w),
      deps(cmux, gateOf(PASS)),
    );
    expect(result.exitCode).toBe(1);
    const status =
      '- **Status:** ⚠️ Handed off, but no new session started: the new tab did not open (cmux new-surface --workspace x failed: Error: pane not found). Start the next session from this block.';
    expect(savedStatus(w)).toBe(status);
    // The printed block says the same, and nothing says it is opening.
    const text = result.lines.join('\n');
    expect(text).toContain(status);
    expect(text).not.toContain(OPENING);
    expect(text).toContain(`The handoff block is saved in ${blockPathOf(w)}.`);
  });

  test('new-surface timing out: not confirmed either way, never "no new session"', async () => {
    const w = world(ON);
    const cmux = fakeCmux({
      newSurface: {kind: 'failed', reason: 'Command timed out', timedOut: true},
    });
    const result = await threadHandoffCommand(
      opts(w),
      deps(cmux, gateOf(PASS)),
    );
    expect(result.exitCode).toBe(1);
    expect(savedStatus(w)).toBe(
      '- **Status:** ⚠️ Handed off, but the next session was not confirmed started: cmux did not confirm that the new tab opened (Command timed out). Look at that tab before starting another session from this block.',
    );
  });

  test('a dialog in the new tab: the saved Status line names the tab and the dialog', async () => {
    const w = world(ON);
    const cmux = fakeCmux({screens: [ZSH_BEFORE_CLAUDE, TRUST_DIALOG]});
    const result = await threadHandoffCommand(
      opts(w),
      deps(cmux, gateOf(PASS)),
    );
    expect(result.exitCode).toBe(1);
    expect(savedStatus(w)).toBe(
      '- **Status:** ⚠️ Handed off, but the next session was not confirmed started: its tab surface:306 ("[HANDOFF-REPO][#1] migrate the db") is waiting on the folder-trust dialog, which Justin answers on the Mac. Look at that tab before starting another session from this block.',
    );
  });

  test('a launch record that cannot be written (exit 1): no new session started, and why', async () => {
    const w = world(ON);
    const result = await threadHandoffCommand(opts(w), {
      ...deps(fakeCmux(), gateOf(PASS)),
      recordLaunch: () => ({kind: 'failed', reason: 'br exited 2: disk full'}),
    });
    expect(result.exitCode).toBe(1);
    expect(savedStatus(w)).toBe(
      '- **Status:** ⚠️ Handed off, but no new session started: the launch record could not be written, so no tab was opened (br exited 2: disk full). Start the next session from this block.',
    );
  });

  test('a launch record refused by a locked database (exit 4): deferred, no new session started', async () => {
    const w = world(ON);
    const result = await threadHandoffCommand(opts(w), {
      ...deps(fakeCmux(), gateOf(PASS)),
      recordLaunch: () => ({kind: 'failed', reason: 'database is locked'}),
    });
    expect(result.exitCode).toBe(4);
    expect(savedStatus(w)).toBe(
      '- **Status:** ⏳ Handoff deferred (beadsLocked): no new session started; try the handoff again. the launch record could not be written (database is locked)',
    );
  });

  test('home-base-dfilh.13: the first save failing (exit 1): the printed block says no new session started, and nothing says it is opening', async () => {
    const w = world(ON);
    // A FILE where the handoffs folder belongs: the save must fail.
    mkdirSync(w.stateDir, {recursive: true});
    writeFileSync(handoffsDir(w), 'not a folder\n');
    const result = await threadHandoffCommand(
      opts(w),
      deps(fakeCmux(), gateOf(PASS)),
    );
    expect(result.exitCode).toBe(1);
    const text = result.lines.join('\n');
    expect(text).toContain(
      '- **Status:** ⚠️ Handed off, but no new session started: the block file could not be saved. Start the next session from this block.',
    );
    expect(text).not.toContain(OPENING);
    expect(text).toContain(
      `⚠️ The handoff block could NOT be saved to ${blockPathOf(w)}: `,
    );
    // Still a file, not a folder: nothing was saved on a second try.
    expect(readFileSync(handoffsDir(w), 'utf8')).toBe('not a folder\n');
    expect(bead(w).labels).toContain('handed-off');
  });

  test('exit 0: the saved Status line still says the next session is opening', async () => {
    const w = world(ON);
    const result = await threadHandoffCommand(
      opts(w),
      deps(fakeCmux(), gateOf(PASS)),
    );
    expect(result.exitCode).toBe(0);
    expect(savedStatus(w)).toBe(OPENING);
  });
});

describe('restatedBlock (home-base-dfilh.8)', () => {
  const from = {kind: 'newTab'} as const;
  const to = {detail: 'x', kind: 'notStarted'} as const;
  const line = `- **Status:** ${handoffBlockStatusWords(from)}`;

  test('changes the one Status line and nothing else', () => {
    const block = [
      '🤝 **HANDOFF**',
      '',
      '- **Session:** s',
      line,
      '- **Note:** n',
    ].join('\n');
    expect(restatedBlock(block, from, to)).toBe(
      block.replace(line, `- **Status:** ${handoffBlockStatusWords(to)}`),
    );
  });

  test('null when the line is missing or there twice: never a guess', () => {
    expect(restatedBlock('- **Session:** s', from, to)).toBeNull();
    expect(restatedBlock([line, line].join('\n'), from, to)).toBeNull();
  });
});

describe('home-base-9ihcl.10 and .6: the old tab names its own place, and the run ends with the short summary', () => {
  /** This session as the #2 of a mayor chain (the labels a link writes). */
  function h2Mayor(w: World): void {
    const written = brUpdate({cwd: w.repo}, w.beadId, {
      addLabels: ['continues:t-earlier', 'handoff-number:2', MAYOR_ROLE_LABEL],
    });
    if (written.kind === 'failed') throw new Error('br update failed');
  }

  test('exit 0 from #2: the old tab reads #2 handed off to #3, the new tab #3, and no two tabs share a number', async () => {
    const w = world(ON);
    h2Mayor(w);
    const cmux = fakeCmux();
    const result = await threadHandoffCommand(
      opts(w),
      deps(cmux, gateOf(PASS)),
    );
    expect(result.exitCode).toBe(0);
    const opened = cmux.calls.find((call) => call[0] === 'new-surface') ?? [];
    const command = opened[opened.indexOf('--command') + 1] ?? '';
    expect(command).toContain(
      "--name '[MAYOR][HANDOFF-REPO][#3] migrate the db'",
    );
    const renames = cmux.calls.filter((call) => call[0] === 'rename-tab');
    expect(renames).toEqual([
      [
        'rename-tab',
        '--workspace',
        WS,
        '--surface',
        SURF,
        '--',
        '↪ #2 handed off to #3: [MAYOR][HANDOFF-REPO] migrate the db',
      ],
    ]);
    // The negative-control target: the old title carries the successor's
    // name (and so its [#3]) if the successor's name is put back.
    const oldTitle = renames[0]?.at(-1) ?? '';
    expect(oldTitle).not.toContain('[#3] migrate the db');
    expect(oldTitle.match(/#\d+/gu)).toEqual(['#2', '#3']);
    expect(result.launch?.name).toBe(
      '[MAYOR][HANDOFF-REPO][#3] migrate the db',
    );

    // home-base-dfilh.6: exit 0 keeps its "Handed off" heading; dfilh.5 adds
    // the Block file line.
    expect(result.lines.at(-1)).toBe(
      [
        '🤝 **Handed off**',
        '',
        '- **This session:** #2',
        `- **New tab:** #3 opened. Focus it: ${mdCommand(w, `thread focus ${w.beadId}`)}`,
        `- **Block file:** \`${blockPathOf(w)}\``,
        '- **Requests:** none filed',
        `- **Full report:** ${mdCommand(w, `thread show ${w.beadId}`)}`,
      ].join('\n'),
    );
  });

  test('a session whose number cannot be established: #? on both sides, never a guess', async () => {
    const w = world(ON);
    // continues another bead, no number label, and that bead does not exist.
    const written = brUpdate({cwd: w.repo}, w.beadId, {
      addLabels: ['continues:t-missing'],
    });
    if (written.kind === 'failed') throw new Error('br update failed');
    const cmux = fakeCmux();
    const result = await threadHandoffCommand(
      opts(w),
      deps(cmux, gateOf(PASS)),
    );
    expect(result.exitCode).toBe(0);
    const renames = cmux.calls.filter((call) => call[0] === 'rename-tab');
    expect(renames[0]?.at(-1)).toBe(
      '↪ #? handed off to #?: [HANDOFF-REPO] migrate the db',
    );
    const summary = result.lines.at(-1) ?? '';
    expect(summary).toContain('- **This session:** #? (unknown: ');
    expect(summary).toContain('- **New tab:** #? opened.');
  });

  test('exit 4 (cmux too slow): the deferral, what to end the turn with, then the summary; requests counted', async () => {
    const w = world(ON);
    h2Mayor(w);
    const filed = await fileRequest({
      bead: null,
      cwd: w.repo,
      doneWhen: null,
      env: w.env,
      here: false,
      now: NOW,
      sessionId: OLD,
      title: 'Migrate the orders table',
    });
    if (filed.kind !== 'filed') throw new Error(JSON.stringify(filed));
    const detail = 'cmux did not answer ping within 60 s';
    const deferred: HandoffGateResult = {
      detail,
      kind: 'deferred',
      message: handoffDeferralMessage('cmuxSlow', detail),
      reason: 'cmuxSlow',
    };
    const cmux = fakeCmux();
    const result = await threadHandoffCommand(
      opts(w),
      deps(cmux, gateOf(deferred)),
    );
    expect(result.exitCode).toBe(4);
    expect(writeCalls(cmux.calls)).toEqual([]);
    expect(result.lines.slice(-5)).toEqual([
      deferred.message,
      '',
      HANDOFF_DEFERRED_SUMMARY_NEXT,
      '',
      [
        '⏳ **Handoff deferred: no new session started**',
        '',
        '- **This session:** #2, still the live one: no other session continues it. Try the handoff again later, keep working here, or start the next session from the block file.',
        `- **Why:** the handoff was recorded, then deferred (cmuxSlow): ${detail}. No tab was opened.`,
        `- **Block file:** \`${blockPathOf(w)}\``,
        '- **Requests:** 1 open of 1',
        `- **Full report:** ${mdCommand(w, `thread show ${w.beadId}`)}`,
      ].join('\n'),
    ]);
    expect(result.lines.join('\n')).not.toContain('🤝 **Handed off**');
    // home-base-dfilh.5 H1: a deferral saves the block too.
    const saved = readFileSync(blockPathOf(w), 'utf8');
    expect(saved).toContain('🤝 **HANDOFF**');
    expect(result.lines).toContain(saved.trimEnd());
    // Everything the handoff records is unchanged: labelled, and deferred.
    expect(bead(w).labels).toContain('handed-off');
    expect(bead(w).labels).toContain('handoff-deferred');
  });

  test('the handoff itself was not recorded: no summary', async () => {
    const w = world(ON);
    const cmux = fakeCmux();
    const result = await threadHandoffCommand(opts(w), {
      ...deps(cmux, gateOf(REFUSED)),
      handOff: () => Promise.resolve({kind: 'failed', reason: 'br exited 2'}),
    });
    expect(result.exitCode).toBe(3);
    const text = result.lines.join('\n');
    expect(text).toContain(
      '⚠️ The handoff itself was NOT recorded: br exited 2',
    );
    expect(text).not.toContain('🤝 **Handed off**');
    expect(text).not.toContain(HANDOFF_REFUSED_SUMMARY_NEXT);
    // Nothing was recorded, so there is no block to save.
    expect(existsSync(handoffsDir(w))).toBe(false);
  });

  test('a TTY gets the same four fields as bold labels, no markdown', async () => {
    const w = world(ON);
    h2Mayor(w);
    const result = await threadHandoffCommand(
      opts(w, {style: {color: true, width: null}}),
      deps(fakeCmux(), gateOf(PASS)),
    );
    const summary = result.lines.at(-1) ?? '';
    expect(summary).not.toContain('**');
    const plain = stripAnsi(summary);
    expect(summary).not.toBe(plain);
    expect(plain).toBe(
      [
        '  🤝 Handed off',
        '',
        '      This session:  #2',
        `      New tab:       #3 opened. Focus it: ${ttyCommand(w, `thread focus ${w.beadId}`)}`,
        `      Block file:    ${blockPathOf(w)}`,
        '      Requests:      none filed',
        `      Full report:   ${ttyCommand(w, `thread show ${w.beadId}`)}`,
      ].join('\n'),
    );
  });

  test('the pure summary: bare commands without a checkout, a quoted one with a space, and every request count', () => {
    const base = {
      blockFile: {kind: 'saved' as const, path: '/state/handoffs/s.md'},
      own: {kind: 'known' as const, number: 1},
      sessionBeadId: 't-1',
      tab: {kind: 'opened' as const},
    };
    const bare = handoffSummary(
      {
        ...base,
        focusRoot: focusRootOfCheckout(null),
        requests: {kind: 'counted', open: 0, total: 3},
      },
      PLAIN_STYLE,
    );
    expect(bare).toContain(
      "- **New tab:** #2 opened. Focus it: `bun run justin-sdk thread focus t-1` (run it in a repo with justin-sdk installed: this session's checkout is not known)",
    );
    expect(bare).toContain('- **Requests:** 0 open of 3');
    const spaced = handoffSummary(
      {
        ...base,
        focusRoot: {kind: 'found', root: '/a b'},
        requests: {kind: 'partial', open: 2, reason: 'x', total: 5},
      },
      PLAIN_STYLE,
    );
    expect(spaced).toContain(
      "- **Full report:** `bun run --cwd '/a b' justin-sdk thread show t-1`",
    );
    expect(spaced).toContain(
      '- **Requests:** 2 open of 5 (⚠️ not all counted: x)',
    );
    const unknown = handoffSummary(
      {
        ...base,
        focusRoot: focusRootOfCheckout(null),
        requests: {kind: 'unknown', reason: 'the bead export is behind'},
      },
      PLAIN_STYLE,
    );
    expect(unknown).toContain(
      '- **Requests:** unknown: the bead export is behind',
    );
  });
});

describe('knob on: --dry-run', () => {
  test('home-base-6n7my.2: a mayor`s dry run shows both marks and the mayor sentence, and writes nothing', async () => {
    const w = world(ON);
    const added = runBr(w.repo, [
      'update',
      w.beadId,
      '--add-label=session-role:mayor',
    ]);
    if (!added.ok) throw new Error(added.reason ?? 'br update failed');
    const before = bead(w).labels;
    const cmux = fakeCmux();
    const result = await threadHandoffCommand(
      opts(w, {dryRun: true}),
      deps(cmux, gateOf(PASS)),
    );
    expect(result.exitCode).toBe(0);
    const text = result.lines.join('\n');
    expect(text).toMatch(
      /Successor name:\s+\[MAYOR\]\[HANDOFF-REPO\]\[#1\] migrate the db/u,
    );
    // home-base-9ihcl.10: the dry run shows what this tab would be renamed to.
    expect(text).toMatch(
      /This tab after:\s+↪ handed off to #1: \[MAYOR\]\[HANDOFF-REPO\] migrate the db/u,
    );
    expect(text).not.toContain('🤝 **Handed off**');
    expect(text).toContain('load the mayor skill with the Skill tool');
    expect(text).toMatch(/Kickoff:\s+You are the successor of a handed-off/u);
    expect(bead(w).labels).toEqual(before);
    expect(existsSync(handoffsDir(w))).toBe(false);
  });

  test('prints the gate, the block path, the full argv and the kickoff; writes and opens nothing', async () => {
    const w = world(ON);
    const cmux = fakeCmux();
    const result = await threadHandoffCommand(
      opts(w, {dryRun: true}),
      deps(cmux, gateOf(PASS)),
    );
    expect(result.exitCode).toBe(0);
    const text = result.lines.join('\n');
    expect(text).toContain('Dry run: nothing written or opened');
    expect(text).toMatch(
      /Successor name:\s+\[HANDOFF-REPO\]\[#1\] migrate the db/u,
    );
    expect(text).not.toContain('mayor');
    expect(text).toMatch(/Gate:\s+passed/u);
    expect(text).toContain(blockPathOf(w));
    expect(text).toContain(`"--socket","${SOCK}","new-surface"`);
    expect(text).toContain(`"--pane","${PANE}"`);
    expect(text).toContain(`thread request --continues ${w.beadId}`);
    expect(writeCalls(cmux.calls)).toEqual([]);
    expect(existsSync(handoffsDir(w))).toBe(false);
    expect(bead(w).labels).not.toContain('handed-off');
  });

  test('home-base-npbse.1.2: the variable and the check-only kickoff come with autoPickup on, and neither without it', async () => {
    const dryText = async (handoff: Record<string, unknown>) => {
      const w = world(handoff);
      const result = await threadHandoffCommand(
        opts(w, {dryRun: true}),
        deps(fakeCmux(), gateOf(PASS)),
      );
      return {beadId: w.beadId, text: result.lines.join('\n')};
    };
    const on = await dryText({...ON, autoPickup: true});
    expect(on.text).toContain(`JUSTIN_SDK_CONTINUES=${on.beadId}`);
    expect(on.text).toContain('if it says the pickup is not done');
    expect(on.text).not.toContain('First run the command');
    const off = await dryText(ON);
    expect(off.text).not.toContain('JUSTIN_SDK_CONTINUES');
    expect(off.text).not.toContain('if it says the pickup is not done');
    expect(off.text).toContain('First run the command');
  });

  test('home-base-p05kz.3 item 8: the gate is told which kind of run this is', async () => {
    const dry = gateOf(PASS);
    await threadHandoffCommand(
      opts(world(ON), {dryRun: true}),
      deps(fakeCmux(), dry),
    );
    expect(dry.seen[0]).toMatchObject({dryRun: true});
    const real = gateOf(REFUSED);
    await threadHandoffCommand(
      opts(world(ON), {dryRun: false}),
      deps(fakeCmux(), real),
    );
    expect(real.seen[0]).toMatchObject({dryRun: false});
  });

  test('home-base-p05kz.3 item 8: a dry run with no valid pass says what a real run would do, and writes nothing', async () => {
    const w = world(ON);
    const cmux = fakeCmux();
    const note = 'no guard pass at /p.json';
    const result = await threadHandoffCommand(
      opts(w, {dryRun: true}),
      deps(
        cmux,
        gateOf({
          ...PASS,
          facts: {
            ...PASS.facts,
            guardPassNote: note,
          },
        } as HandoffGateResult),
      ),
    );
    expect(result.exitCode).toBe(0);
    const text = result.lines.join('\n');
    expect(text).toMatch(/Gate:\s+passed/u);
    expect(text).toContain(`A real run would refuse (guardNotSeen): ${note}`);
    expect(writeCalls(cmux.calls)).toEqual([]);
    expect(bead(w).labels).not.toContain('handed-off');
    expect(bead(w).labels).not.toContain('handoff-refused');
  });

  test('a refusing gate is printed, and still nothing is written', async () => {
    const w = world(ON);
    const cmux = fakeCmux();
    const result = await threadHandoffCommand(
      opts(w, {dryRun: true}),
      deps(cmux, gateOf(REFUSED)),
    );
    expect(result.exitCode).toBe(0);
    expect(result.lines.join('\n')).toContain('would refuse: usageHigh');
    expect(cmux.calls).toEqual([]);
    expect(bead(w).labels).not.toContain('handed-off');
    expect(bead(w).labels).not.toContain('handoff-refused');
  });
});

describe('thread handoff --help (AC6)', () => {
  test('exits 0, leads with the version header, and documents the knob, the exit codes and the bare call', () => {
    const w = world(null);
    const cliEntry = join(import.meta.dirname, '..', 'src', 'cli.ts');
    const env = Object.fromEntries(
      Object.entries({
        ...process.env,
        ...w.env,
        FORCE_COLOR: undefined,
        NO_COLOR: '1',
      }).filter((entry): entry is [string, string] => entry[1] != null),
    );
    const run = Bun.spawnSync(
      [process.execPath, cliEntry, 'thread', 'handoff', '--help'],
      {cwd: w.repo, env, stdin: 'ignore'},
    );
    expect(run.exitCode).toBe(0);
    const out = run.stdout.toString();
    expect(out.split('\n')[0]).toMatch(
      /^justin-sdk (?:v\d+\.\d+\.\d+|version unknown)/u,
    );
    const flat = out.replace(/\s+/gu, ' ');
    expect(flat).toContain(
      'THE KNOB. componentConfig.thread.handoff.successor, default false',
    );
    expect(flat).toContain(
      '0 Handed off, and the successor started. Write your final report now and end your turn.',
    );
    expect(flat).toContain('1 A step failed. The output says what WAS done');
    expect(flat).toContain('2 Nothing was written: the message says why.');
    // home-base-dfilh.5 H2 and dfilh.6 R1: no new session, and the block
    // goes to Justin as its file, never pasted from the cut output.
    expect(flat).toContain(
      '3 The gate refused. The session WAS handed off and the refusal is recorded; nothing was opened, so no new session started and this session is still the live one. This is final: your final message is the summary the output ends with, and you send the block file it names with SendUserFile.',
    );
    expect(flat).toContain(
      '4 Deferred: nothing was decided and nothing was opened.',
    );
    expect(flat).toContain(
      'RUN IT BARE, from the repository root, where node_modules is: ./node_modules/.bin/justin-sdk thread handoff --note',
    );
    expect(flat).toContain('a `cd X && …` prefix');
    expect(flat).toContain('run `cd <repository root>` as its own Bash call');
    expect(flat).not.toContain('bun run justin-sdk thread handoff');
    // home-base-en116 AC7: the new defaults and the --effort flag.
    expect(flat).toContain(
      '--model Knob on only: the successor’s model (`claude --model`, an alias such as opus or a full name). Default: this session’s own model, read from its transcript',
    );
    expect(flat).toContain(
      '--effort Knob on only: the successor’s effort (`claude --effort`): low, medium, high, xhigh or max. Default: this session’s own effort (CLAUDE_EFFORT, else its transcript)',
    );
    expect(flat).toContain(
      "THE MODEL AND EFFORT (home-base-en116): the successor keeps this session's own.",
    );
    expect(flat).toContain('"$(command cat -- <kickoff file>)"');
    // --help does nothing else.
    expect(bead(w).labels).not.toContain('handed-off');
  });

  test('home-base-en116 AC7: thread spawn --help documents --effort and that a spawn does not inherit the model', () => {
    const w = world(null);
    const cliEntry = join(import.meta.dirname, '..', 'src', 'cli.ts');
    const env = Object.fromEntries(
      Object.entries({...process.env, ...w.env, NO_COLOR: '1'}).filter(
        (entry): entry is [string, string] => entry[1] != null,
      ),
    );
    const run = Bun.spawnSync(
      [process.execPath, cliEntry, 'thread', 'spawn', '--help'],
      {cwd: w.repo, env, stdin: 'ignore'},
    );
    expect(run.exitCode).toBe(0);
    const flat = run.stdout.toString().replace(/\s+/gu, ' ');
    expect(flat).toContain(
      '--effort The new session’s effort (`claude --effort`): low, medium, high, xhigh or max; default: claude’s own default',
    );
    expect(flat).toContain(
      'A spawn starts new work, so it does not take this session’s model; thread handoff does',
    );
    expect(flat).toContain('[--model <m>] [--effort <level>]');
  });
});

describe('the pure parts', () => {
  test('parseNewSurface reads the measured answer and nothing less', () => {
    expect(parseNewSurface('OK surface:306 pane:285 workspace:191\n')).toEqual({
      paneRef: 'pane:285',
      surfaceRef: 'surface:306',
      workspaceRef: 'workspace:191',
    });
    expect(parseNewSurface('OK pane:285 workspace:191')).toBeNull();
    expect(parseNewSurface('ERROR surface:306')).toBeNull();
    expect(parseNewSurface('')).toBeNull();
  });

  test('the real M1 screens classify as measured', () => {
    expect(classifySuccessorScreen(TRUST_DIALOG)).toEqual({
      kind: 'dialog',
      label: 'the folder-trust dialog',
    });
    expect(classifySuccessorScreen(ZSH_BEFORE_CLAUDE)).toEqual({
      kind: 'notYet',
      why: 'no Claude Code input box on the screen',
    });
    expect(classifySuccessorScreen(CLAUDE_UP)).toEqual({kind: 'started'});
  });

  test('a box still holding typed text is not a start', () => {
    // The empty box's line is "❯" plus U+00A0; typed text also removes the
    // "← N agents" footer hint, which Claude Code draws only for an empty box.
    const typed = CLAUDE_UP.replace(
      new RegExp(`^❯${NO_BREAK_SPACE}?\\s*$`, 'mu'),
      '❯ some text left unsent',
    ).replace(' · ← 19 agents', '');
    expect(typed).not.toBe(CLAUDE_UP);
    expect(typed).toContain('❯ some text left unsent');
    expect(classifySuccessorScreen(typed)).toEqual({
      kind: 'notYet',
      why: 'the input box still holds text, so the kickoff may not have been submitted',
    });
    // The same box showing Claude Code's own suggestion (footer kept) is up.
    const suggested = CLAUDE_UP.replace(
      new RegExp(`^❯${NO_BREAK_SPACE}?\\s*$`, 'mu'),
      '❯ some suggestion',
    );
    expect(classifySuccessorScreen(suggested)).toEqual({kind: 'started'});
  });
});

describe('mbnjv.4: what happens to the old tab (predecessor keep, exit, close)', () => {
  const SUCC = 'FFFF0000-1111-4222-8333-0000000000f6';
  /** TREE plus the successor's tab, so its uuid can be read from its ref. */
  const TREE_WITH_SUCCESSOR = JSON.stringify({
    windows: [
      {
        workspaces: [
          {
            id: WS,
            panes: [
              {
                id: PANE,
                ref: 'pane:285',
                surfaces: [
                  {id: SURF, ref: 'surface:300'},
                  {id: SUCC, ref: 'surface:306'},
                ],
              },
            ],
            ref: 'workspace:191',
          },
        ],
      },
    ],
  });

  function watcher(
    start: WatcherStart = {
      kind: 'started',
      logError: null,
      pid: 4242,
      watchPath: '/w.json',
    },
  ) {
    const started: PredecessorWatch[] = [];
    const startWatcher = (watch: PredecessorWatch) => {
      started.push(watch);
      return start;
    };
    return {startWatcher, started};
  }

  async function handOffWith(
    mode: string | null,
    start?: WatcherStart,
    tree: string = TREE_WITH_SUCCESSOR,
  ) {
    const w = world(mode == null ? ON : {...ON, predecessor: mode});
    const cmux = fakeCmux({
      screens: [CLAUDE_UP],
      tree: {kind: 'ok', stdout: tree},
    });
    const spy = watcher(start);
    const result = await threadHandoffCommand(opts(w), {
      ...deps(cmux, gateOf(PASS)),
      startWatcher: spy.startWatcher,
    });
    return {cmux, result, spy, w};
  }

  test('keep (the default) never starts a watcher and prints nothing new', async () => {
    const {cmux, result, spy} = await handOffWith(null);
    expect(result.exitCode).toBe(0);
    expect(spy.started).toEqual([]);
    expect(result.lines.join('\n')).not.toContain('Old tab when done');
    expect(cmux.calls.filter((args) => args.includes('tree'))).toHaveLength(1);
  });

  test('keep, named explicitly, never starts a watcher either', async () => {
    const {spy} = await handOffWith('keep');
    expect(spy.started).toEqual([]);
  });

  test('exit: one watcher, on the tab CMUX_SURFACE_ID named, with the tombstone', async () => {
    const {result, spy, w} = await handOffWith('exit');
    expect(result.exitCode).toBe(0);
    expect(spy.started).toHaveLength(1);
    const watch = spy.started[0];
    if (watch == null) throw new Error('no watch');
    expect(watch.caller).toEqual({
      beadId: w.beadId,
      db: watch.caller.db,
      sessionId: OLD,
      surfaceId: SURF,
      workspaceId: WS,
    });
    expect(watch.caller.db).toContain('.beads');
    expect(watch.mode).toBe('exit');
    expect(watch.handedOffAt).toBe(NOW.toISOString());
    expect(watch.successor).toEqual({
      name: '[HANDOFF-REPO][#1] migrate the db',
      surfaceId: SUCC,
      surfaceRef: 'surface:306',
    });
    expect(watch.timeoutMs).toBe(20 * 60_000);
    expect(watch.logPath).toBe(join(w.stateDir, 'handoff-predecessor.jsonl'));
    expect(watch.tombstone).toContain(
      `      cmux focus-panel --panel ${SUCC} --workspace ${WS}`,
    );
    expect(watch.tombstone).toContain(`      claude --resume ${OLD}`);
    expect(watch.tombstone).toContain(
      '   Handed off to:   [HANDOFF-REPO][#1] migrate the db',
    );
    expect(
      predecessorWatchSchema.safeParse(JSON.parse(JSON.stringify(watch)))
        .success,
    ).toBe(true);
    const text = result.lines.join('\n');
    expect(text).toMatch(
      /Old tab when done:\s+Claude Code here exits and the tab shows a tombstone once the successor has linked/u,
    );
    expect(text).toContain('watcher pid 4242');
    // F19: the bead says a watcher runs, before any outcome.
    expect(bead(w).notes ?? '').toContain(
      `predecessor watcher started: this tab will exit once the successor in tab ${SUCC} links back and this session's turn has ended; watcher pid 4242`,
    );
  });

  test('F6/F10: the new tab id cannot be read: no watcher, no focus command, said and noted', async () => {
    // A tree without the successor's tab: its ref resolves to no uuid.
    const {result, spy, w} = await handOffWith(
      'exit',
      undefined,
      TREE_WITH_SUCCESSOR.replaceAll('surface:306', 'surface:999'),
    );
    expect(result.exitCode).toBe(0);
    expect(spy.started).toEqual([]);
    const text = result.lines.join('\n');
    expect(text).toContain("⚠️ kept: the new tab's id could not be read (");
    expect(text).toContain(
      "so the successor's link could not be verified and no focus command could be written",
    );
    expect(text).not.toContain('focus-panel');
    expect(bead(w).notes ?? '').toContain(
      "predecessor kept: no watcher was started: the new tab's id could not be read",
    );
  });

  test('F19: a started line that could not be logged is said and noted', async () => {
    const {result, w} = await handOffWith('close', {
      kind: 'started',
      logError: 'EACCES',
      pid: 7,
      watchPath: '/w.json',
    });
    expect(result.lines.join('\n')).toContain(
      '⚠️ the started line was NOT logged: EACCES',
    );
    expect(bead(w).notes ?? '').toContain('its started line was NOT logged');
  });

  test('close: the same capture, mode close', async () => {
    const {result, spy} = await handOffWith('close');
    expect(result.exitCode).toBe(0);
    expect(
      spy.started.map((watch) => [watch.mode, watch.caller.surfaceId]),
    ).toEqual([['close', SURF]]);
    expect(result.lines.join('\n')).toContain(
      'this tab closes once the successor has linked',
    );
  });

  test('a watcher that does not start keeps the tab: said, noted on the bead, exit 0', async () => {
    const {result, w} = await handOffWith('exit', {
      kind: 'failed',
      reason: 'spawn EPERM',
    });
    expect(result.exitCode).toBe(0);
    expect(result.lines.join('\n')).toContain(
      '⚠️ kept: the watcher that would exit it did not start: spawn EPERM',
    );
    expect(bead(w).notes ?? '').toContain(
      'predecessor kept: the watcher did not start: spawn EPERM',
    );
    const log = readFileSync(
      join(w.stateDir, 'handoff-predecessor.jsonl'),
      'utf8',
    );
    const record = JSON.parse(log.trim()) as {
      event: string;
      note: string;
      surfaceId: string;
    };
    expect(record).toMatchObject({
      event: 'startFailed',
      note: 'recorded',
      surfaceId: SURF,
    });
  });

  test('--dry-run says what would happen and starts nothing', async () => {
    const w = world({...ON, predecessor: 'close'});
    const cmux = fakeCmux();
    const spy = watcher();
    const result = await threadHandoffCommand(opts(w, {dryRun: true}), {
      ...deps(cmux, gateOf(PASS)),
      startWatcher: spy.startWatcher,
    });
    expect(result.exitCode).toBe(0);
    expect(spy.started).toEqual([]);
    expect(result.lines.join('\n')).toContain(
      '(no watcher is started by a dry run)',
    );
  });
});

describe('F11 (home-base-mbnjv.8): one successor per session', () => {
  function reasonOf(result: HandoffGateResult): string {
    return result.kind === 'refused' ? result.reason : 'pass';
  }

  /** The gate with every reader passing except the REAL launch record. */
  async function secondGate(w: World) {
    const selected = selectSession({
      env: w.env,
      selector: null,
      sessionIdOption: null,
    });
    if (selected.kind !== 'found') throw new Error(selected.kind);
    const {session} = selected;
    return await runHandoffGate({
      env: {CMUX_SURFACE_ID: SURF, CMUX_WORKSPACE_ID: WS},
      limits: {
        maxLiveSessions: 20,
        maxUnattendedHandoffs: 3,
        usage: {
          maxSampleAgeMinutes: 150,
          maxSessionPercent: 85,
          maxWeekPercent: 90,
        },
      },
      now: NOW,
      readers: {
        callerScreen: () => ({
          kind: 'unreadable',
          reason: 'not reached',
          timedOut: false,
        }),
        chain: null,
        guard: () => ({kind: 'registered', where: []}),
        guardPass: () => ({kind: 'valid', path: '/p'}),
        killSwitch: () => ({kind: 'off', path: '/k'}),
        launchRecord: () =>
          readLaunchRecord({
            beadId: session.bead.id,
            db: session.db,
            env: w.env,
          }),
        liveSessions: () => ({
          kind: 'failed',
          reason: 'not reached',
          timedOut: false,
        }),
        pingCmux: () => ({
          kind: 'failed',
          reason: 'not reached',
          timedOut: false,
        }),
        usage: () => ({kind: 'missing', path: '/u'}),
      },
    });
  }

  test('after exit 0 the bead carries the launch record, and a second handoff is refused (alreadyHandedOff)', async () => {
    const w = world(ON);
    expect(reasonOf(await secondGate(w))).toBe('cmuxUnreachable'); // before: goes past
    const cmux = fakeCmux({screens: [CLAUDE_UP]});
    const first = await threadHandoffCommand(opts(w), deps(cmux, gateOf(PASS)));
    expect(first.exitCode).toBe(0);
    expect(bead(w).labels ?? []).toContain('successor-started');
    expect(bead(w).notes ?? '').toContain(
      `successor launch started: from tab ${SURF} into pane ${PANE} of workspace ${WS}, successor "[HANDOFF-REPO][#1] migrate the db"`,
    );
    const second = await secondGate(w);
    expect(second.kind).toBe('refused');
    expect(second.kind === 'refused' && second.reason).toBe('alreadyHandedOff');
    expect(second.kind === 'refused' && second.detail).toContain(
      'Justin can start another by hand from the handoff block',
    );
  });

  test('after exit 1 with the tab opened (screen never confirmed), a second handoff is refused too', async () => {
    const w = world(ON);
    const cmux = fakeCmux({screens: [ZSH_BEFORE_CLAUDE]});
    const first = await threadHandoffCommand(opts(w), deps(cmux, gateOf(PASS)));
    expect(first.exitCode).toBe(1);
    expect(first.launch).not.toBeNull();
    expect(reasonOf(await secondGate(w))).toBe('alreadyHandedOff');
  });

  test('a launch record that cannot be written: exit 1 and new-surface is never called', async () => {
    const w = world(ON);
    const cmux = fakeCmux({screens: [CLAUDE_UP]});
    const result = await threadHandoffCommand(opts(w), {
      ...deps(cmux, gateOf(PASS)),
      recordLaunch: () => ({
        kind: 'failed',
        reason: 'br is locked',
        timedOut: false,
      }),
    });
    expect(result.exitCode).toBe(1);
    expect(result.lines.join('\n')).toContain(
      'the launch record could not be written (br is locked), so a second handoff could not be stopped; no successor was started',
    );
    expect(writeCalls(cmux.calls)).toEqual([]);
  });
});

describe('home-base-eckbt: a private session hands off to a private session', () => {
  const CHILD = 'cccccccc-3333-4333-8333-0000000000f1';
  const START = `claude --session-id ${CHILD}`;

  function privateWorld(handoff: Record<string, unknown> | null): World {
    const w = world(handoff);
    expect(markSessionPrivate(OLD, w.env).kind).toBe('marked');
    return w;
  }

  /** The cmux fake, noting whether the child's mark existed at new-surface. */
  function watched(w: World) {
    const cmux = fakeCmux({screens: [CLAUDE_UP]});
    const seen: {markAtNewSurface: boolean | null} = {markAtNewSurface: null};
    const run: typeof cmux.run = (args) => {
      if (args[0] === 'new-surface') {
        seen.markAtNewSurface = existsSync(privateMarkPath(CHILD, w.env));
      }
      return cmux.run(args);
    };
    return {calls: cmux.calls, run, seen};
  }

  function typed(calls: readonly string[][]): string {
    const call = calls.find((args) => args[0] === 'new-surface');
    if (call == null) return '';
    return call[call.indexOf('--command') + 1] ?? '';
  }

  test('new tab: the successor id is marked (naming its parent) before the tab opens, and typed after --name', async () => {
    const w = privateWorld(ON);
    const cmux = watched(w);
    const result = await threadHandoffCommand(opts(w), {
      ...deps(cmux, gateOf(PASS)),
      newSessionId: () => CHILD,
    });
    expect(result.exitCode).toBe(0);
    expect(cmux.seen.markAtNewSurface).toBe(true);
    const command = typed(cmux.calls);
    expect(command).toContain(
      `--name '[HANDOFF-REPO][#1] migrate the db' --session-id ${CHILD} `,
    );
    const mark = JSON.parse(
      readFileSync(privateMarkPath(CHILD, w.env), 'utf8'),
    ) as Record<string, unknown>;
    expect(mark).toMatchObject({inheritedFrom: OLD, sessionId: CHILD});
    expect(result.lines.join('\n')).toContain('**Private:**');

    // AC2: the successor's capture and the backfill write nothing.
    const kickoff = kickoffText(blockPathOf(w), w.beadId, null);
    const proof = await childWrites({
      cwd: w.repo,
      firstPrompt: kickoff,
      sessionId: CHILD,
      stateDir: w.stateDir,
    });
    expect(proof.capture).toBe('private');
    expect(proof.skippedPrivate).toBe(1);
    expect(proof.writes).toEqual([]);
  });

  test('CONTROL: a public session hands off exactly as before, and marks nothing', async () => {
    const w = world(ON);
    const cmux = watched(w);
    const result = await threadHandoffCommand(opts(w), {
      ...deps(cmux, gateOf(PASS)),
      newSessionId: () => CHILD,
    });
    expect(result.exitCode).toBe(0);
    expect(typed(cmux.calls)).not.toContain('--session-id');
    expect(result.lines.join('\n')).not.toContain('Private');
    expect(readFileSync(blockPathOf(w), 'utf8')).not.toContain('Private');
    expect(existsSync(privateSessionsDir(w.env))).toBe(false);
  });

  test('switch off: the block Justin starts by hand names the pre-marked id, and that session writes nothing', async () => {
    const w = privateWorld(null);
    const result = await threadHandoffCommand(opts(w), {
      newSessionId: () => CHILD,
    });
    expect(result.exitCode).toBe(0);
    const block = readFileSync(blockPathOf(w), 'utf8');
    expect(block).toContain(`\`${START}\``);
    expect(block.split('\n')[2]).toContain('🔒 **Private:**');
    expect(result.lines.join('\n')).toContain(`\`${START}\``);
    expect(
      JSON.parse(readFileSync(privateMarkPath(CHILD, w.env), 'utf8')),
    ).toMatchObject({inheritedFrom: OLD});

    // AC2: Justin pastes the block as the first message of that session.
    const proof = await childWrites({
      cwd: w.repo,
      firstPrompt: block,
      sessionId: CHILD,
      stateDir: w.stateDir,
    });
    expect(proof.capture).toBe('private');
    expect(proof.skippedPrivate).toBe(1);
    expect(proof.writes).toEqual([]);
    expect(proof.log).not.toContain('pick up at step 3');
  });

  test('gate refused (exit 3): the block names the pre-marked id too', async () => {
    const w = privateWorld(ON);
    const cmux = watched(w);
    const result = await threadHandoffCommand(opts(w), {
      ...deps(cmux, gateOf(REFUSED)),
      newSessionId: () => CHILD,
    });
    expect(result.exitCode).toBe(3);
    expect(readFileSync(blockPathOf(w), 'utf8')).toContain(`\`${START}\``);
    expect(existsSync(privateMarkPath(CHILD, w.env))).toBe(true);
    expect(writeCalls(cmux.calls)).toEqual([]);
  });

  test('AC3: a successor mark that cannot be written refuses with nothing written, switch on and off', async () => {
    for (const handoff of [ON, null]) {
      const w = world(handoff);
      // A FILE where the marks directory goes: the session's privacy cannot
      // be told (unknown is private), and no mark can be written.
      mkdirSync(w.stateDir, {recursive: true});
      writeFileSync(privateSessionsDir(w.env), 'not a directory\n');
      const cmux = watched(w);
      const result = await threadHandoffCommand(opts(w), {
        ...deps(cmux, gateOf(PASS)),
        newSessionId: () => CHILD,
      });
      expect(result.exitCode).toBe(2);
      expect(result.lines.join('\n')).toContain('could not be written');
      expect(writeCalls(cmux.calls)).toEqual([]);
      expect(existsSync(blockPathOf(w))).toBe(false);
      expect(bead(w).labels ?? []).not.toContain('handed-off');
    }
  });
});
