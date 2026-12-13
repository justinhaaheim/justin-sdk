/**
 * home-base-5igc3.68.5: a non-mayor handoff by compaction is stopped by the
 * same chain limits as a tab handoff (D8), and a non-mayor whose
 * compact-handoff mod has not loaded takes the tab path (D9).
 *
 * - The route tests run `thread handoff` against a real br in a $TMPDIR
 *   world, with the real gate readers. A test replaces a reader only where
 *   the real one reads this machine's own history (usage, the quota).
 * - The count tests drive compactionsSinceJustinTyped over real files.
 *
 * NEGATIVE CONTROLS (run by hand, recorded on home-base-5igc3.68.5): remove
 * the gate call from compactionRoute and every "refuses" test fails; drop the
 * compactions term from the chain step and the unattended tests fail; remove
 * the two mod prompts from MACHINE_TEXT and the prompt tests fail; remove the
 * D9 check and "no marker: the tab path" fails.
 */

import type {OkSample, Sample, SamplesRead} from '../src/claude-usage-samples';
import type {ChainReaders} from '../src/thread/handoff-chain';
import type {HandoffRefusalReason} from '../src/thread/handoff-gate';
import type {CompactionGateReaders} from '../src/thread/handoff-successor';
import type {MessageLine} from '../src/thread/message-log';
import type {Sandbox} from './sandbox';

import {afterEach, describe, expect, test} from 'bun:test';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'fs';
import {join} from 'path';

import {brList, brShow, brUpdate, runBr} from '../src/beads/br';
import {messageLogPath} from '../src/thread/archive';
import {preparedStatePath, readPreparedState} from '../src/thread/compact';
import {compactionStartsPath} from '../src/thread/compaction-count';
import {compactionsSinceJustinTyped} from '../src/thread/compaction-unattended';
import {resolveThreadConfig} from '../src/thread/config';
import {
  classifyUserLine,
  walkUnattendedChain,
} from '../src/thread/handoff-chain';
import {
  COMPACT_DONE_COMMAND,
  COMPACTION_CONTINUE_PROMPT,
  modMarkerPath,
} from '../src/thread/handoff-compaction';
import {
  HANDOFF_REFUSAL_INSTRUCTIONS,
  killSwitchPath,
  runCompactionGate,
} from '../src/thread/handoff-gate';
import {
  compactionRoute,
  threadHandoffCommand,
} from '../src/thread/handoff-successor';
import {appendMessageLine} from '../src/thread/message-log';
import {WEEK_WINDOW_MS} from '../src/thread/pacing';
import {KICKOFF_OPENING} from '../src/thread/respawn';
import {ensureSessionBead, MAYOR_ROLE_LABEL} from '../src/thread/session-bead';
import {initRepo} from './git-fixtures';
import {needBr} from './pinned-br';
import {createSandbox} from './sandbox';

const SID = '0c0c0c0c-1111-4222-8333-000000000068';
const NOW = new Date('2030-01-01T12:00:00.000Z');
/**
 * The failure prompt's words, as failurePrompt() in home-base
 * mods/compact-handoff/hooks/decide.ts builds them (the SDK cannot import the
 * mod; home-base scripts/compact-handoff-mod.test.ts checks the real one).
 */
const FAILURE_PROMPT = `The compaction that thread handoff asked for did not start: the request file was missing. Run \`${COMPACT_DONE_COMMAND}\` with the sandbox off. It records this and asks Justin to type /compact in this tab.`;

const sandboxes: Sandbox[] = [];
afterEach(() => {
  for (const sb of sandboxes.splice(0)) sb.cleanup();
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function window(pct: number) {
  return {pct, resetsAt: null, resetsAtError: null, resetsText: null};
}

function okSample(input: {minutesAgo: number; week?: number}): OkSample {
  return {
    ok: true,
    raw: 'panel',
    sampledAt: new Date(
      NOW.getTime() - input.minutesAgo * 60_000,
    ).toISOString(),
    schema: 1,
    session: window(16),
    week: window(input.week ?? 60),
    weekByModel: {},
  };
}

/** 80 % used half way through the week: 30 points ahead, hold level. */
function holdLevel(): OkSample {
  const sampledMs = NOW.getTime() - 30 * 60_000;
  return {
    ok: true,
    raw: 'panel',
    sampledAt: new Date(sampledMs).toISOString(),
    schema: 1,
    session: null,
    week: {
      pct: 80,
      resetsAt: new Date(sampledMs + WEEK_WINDOW_MS * 0.5).toISOString(),
      resetsAtError: null,
      resetsText: null,
    },
    weekByModel: {},
  };
}

function history(...samples: Sample[]): SamplesRead {
  return {
    kind: 'ok',
    lastLineUnreadable: false,
    path: '/fake/samples.jsonl',
    samples,
    unreadable: [],
  };
}

function userLine(at: string, text: string): MessageLine {
  return {at, cwd: null, event: 'UserPromptSubmit', role: 'user', text};
}

interface World {
  bead: string;
  env: Record<string, string | undefined>;
  repo: string;
  state: string;
  transcripts: string;
}

/**
 * A session bead in a real br, Justin's first prompt at 09:00 in its message
 * log, the knob on in the user config, and (unless `marker: false`) the
 * compact-handoff mod's marker.
 */
function world(
  options: {
    handoff?: Record<string, unknown>;
    marker?: boolean;
    mayor?: boolean;
  } = {},
): World {
  needBr();
  const sb = createSandbox();
  sandboxes.push(sb);
  const xdg = join(sb.path, 'xdg');
  mkdirSync(join(xdg, 'justin-sdk'), {recursive: true});
  writeFileSync(
    join(xdg, 'justin-sdk', 'config.json'),
    JSON.stringify({
      componentConfig: {
        thread: {
          enabled: true,
          handoff: {compact: true, ...options.handoff},
          sessionBeads: true,
        },
      },
    }),
  );
  const state = join(sb.path, 'state');
  const transcripts = join(sb.path, 'projects');
  const env: Record<string, string | undefined> = {
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CLAUDE_CODE_SESSION_ID: SID,
    // Not in a cmux pane: the tab-only checks would refuse a tab handoff.
    CMUX_SURFACE_ID: '',
    CMUX_WORKSPACE_ID: '',
    JUSTIN_SDK_CHAIN_NAME_RESERVATION: '',
    JUSTIN_SDK_COMPACT_TRIAL: '',
    JUSTIN_SDK_COMPACT_TRIAL_OF: '',
    JUSTIN_SDK_CONTINUES: '',
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_SDK_SPAWNED_BY_SESSION: '',
    JUSTIN_THREADS_STATE_DIR: state,
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: transcripts,
    XDG_CONFIG_HOME: xdg,
    // Never this machine's real /usage history.
    XDG_DATA_HOME: join(sb.path, 'data'),
  };
  const repo = initRepo(sb, 'compact-gate-repo', {'README.md': '# g\n'});
  const init = runBr(repo, ['init', '--prefix', 't', '-q']);
  if (!init.ok) throw new Error(`br init failed: ${init.reason ?? '?'}`);
  const filed = ensureSessionBead({
    cwd: repo,
    env,
    firstPrompt: {at: '2030-01-01T09:00:00.000Z', text: 'run the chain'},
    now: new Date('2030-01-01T09:00:00.000Z'),
    sessionId: SID,
  });
  if (filed.kind !== 'created') throw new Error(filed.detail);
  appendMessageLine(
    messageLogPath(SID, env),
    userLine('2030-01-01T09:00:00.000Z', 'run the chain'),
  );
  if (options.mayor === true) {
    const labelled = brUpdate({cwd: repo}, filed.beadId, {
      addLabels: [MAYOR_ROLE_LABEL],
    });
    if (labelled.kind === 'failed') throw new Error('could not label');
  }
  if (options.marker !== false) {
    mkdirSync(join(state, 'compactions', 'mod'), {recursive: true});
    writeFileSync(modMarkerPath(env, SID), '{}\n');
  }
  return {bead: filed.beadId, env, repo, state, transcripts};
}

/**
 * `times` compactions of this session: session-start's starts lines, the main
 * transcript's boundaries, and after each the mod's continue prompt in the
 * message log (it reaches the log as a typed user line).
 */
function compacted(w: World, times: readonly string[]): void {
  const starts = compactionStartsPath(w.env, SID);
  mkdirSync(join(w.state, 'compactions'), {recursive: true});
  writeFileSync(
    starts,
    times.map((at) => `${JSON.stringify({at})}\n`).join(''),
  );
  const projectDir = join(w.transcripts, '-fixture');
  mkdirSync(projectDir, {recursive: true});
  writeFileSync(
    join(projectDir, `${SID}.jsonl`),
    times
      .map(
        (at) =>
          `${JSON.stringify({
            compactMetadata: {trigger: 'manual'},
            subtype: 'compact_boundary',
            timestamp: at,
            type: 'system',
          })}\n`,
      )
      .join(''),
  );
  for (const at of times) {
    const after = new Date(Date.parse(at) + 30_000).toISOString();
    appendMessageLine(
      messageLogPath(SID, w.env),
      userLine(after, COMPACTION_CONTINUE_PROMPT),
    );
  }
}

function shown(w: World) {
  const read = brShow({cwd: w.repo}, w.bead);
  if (read.kind !== 'ok') throw new Error(`br show: ${read.kind}`);
  return read.issue;
}

function openOthers(w: World): string[] {
  const open = brList({cwd: w.repo}, {all: false, labels: []});
  if (open.kind === 'failed') throw new Error('br list failed');
  return open.issues.map((issue) => issue.id).filter((id) => id !== w.bead);
}

const OPTIONS = {
  dryRun: false,
  model: null,
  note: 'resume the sweep at repo 4',
  now: NOW,
  sessionId: null,
  style: {color: false, width: null},
  to: null,
} as const;

/** `thread handoff` through threadHandoffCommand, every reader real. */
async function handOff(w: World, dryRun = false) {
  return await threadHandoffCommand({
    ...OPTIONS,
    cwd: w.repo,
    dryRun,
    env: w.env,
  });
}

/** The route with some gate readers replaced, and the knob's limits changed. */
async function routed(
  w: World,
  input: {
    readers?: Partial<CompactionGateReaders>;
    usage?: Record<string, unknown>;
  } = {},
) {
  const limits = resolveThreadConfig({cwd: w.repo, env: w.env}).handoff;
  const outcome = await compactionRoute({
    cwd: w.repo,
    env: w.env,
    gateReaders: {
      // A fresh reading under the ceilings unless the test says otherwise.
      usage: () => history(okSample({minutesAgo: 30})),
      ...input.readers,
    },
    limits: {...limits, usage: {...limits.usage, ...input.usage}},
    options: {...OPTIONS, cwd: w.repo, env: w.env},
  });
  if (outcome.kind !== 'handled') {
    throw new Error(`the route did not handle it: ${outcome.kind}`);
  }
  return outcome.result;
}

/** Exit 3, the gate's words and record, the block saved, nothing compacts. */
function expectRefusedCompaction(
  w: World,
  result: {exitCode: number; lines: string[]},
  reason: HandoffRefusalReason,
  detailPart: string,
): void {
  const text = result.lines.join('\n');
  expect(result.exitCode).toBe(3);
  expect(text).toContain(`handoff refused: ${reason}: `);
  expect(text).toContain(detailPart);
  for (const instruction of HANDOFF_REFUSAL_INSTRUCTIONS) {
    expect(text).toContain(instruction);
  }
  expect(text).toContain('⛔ **Handoff refused: no new session started**');
  expect(text).not.toContain('Handed off by compaction**');
  const bead = shown(w);
  expect(bead.labels ?? []).toContain('handoff-refused');
  expect(bead.notes ?? '').toContain(`handoff refused: ${reason} — `);
  expect(bead.notes ?? '').not.toContain('handed off by compaction');
  // No compaction request, so the mod compacts nothing, and no question.
  expect(readPreparedState(preparedStatePath(w.env, SID)).kind).toBe('none');
  expect(openOthers(w)).toEqual([]);
  // The block, saved for Justin, says it was refused.
  const block = readFileSync(join(w.state, 'handoffs', `${SID}.md`), 'utf8');
  expect(block).toContain(`⛔ Handoff refused (${reason})`);
}

/** Exit 0, handed off by compaction, the request written. */
function expectCompacted(result: {exitCode: number; lines: string[]}): void {
  const text = result.lines.join('\n');
  expect(text).not.toContain('handoff refused');
  expect(result.exitCode).toBe(0);
  expect(text).toContain('🤝 **Handed off by compaction**');
}

// ---------------------------------------------------------------------------
// D8: each chain-level refusal, and the same session with its cause removed
// ---------------------------------------------------------------------------

describe('a non-mayor handoff by compaction meets the chain-level gate (D8)', () => {
  test('the kill switch on refuses; off, it compacts', async () => {
    const w = world();
    mkdirSync(w.state, {recursive: true});
    writeFileSync(killSwitchPath(w.env), 'paused for the night\n');
    expectRefusedCompaction(
      w,
      await routed(w),
      'killSwitch',
      'paused for the night',
    );

    const clear = world();
    expectCompacted(await routed(clear));
    expect(readPreparedState(preparedStatePath(clear.env, SID)).kind).toBe(
      'read',
    );
  }, 60_000);

  test('usage over its ceiling refuses; under it, it compacts', async () => {
    const high = () => history(okSample({minutesAgo: 30, week: 95}));
    const w = world();
    expectRefusedCompaction(
      w,
      await routed(w, {readers: {usage: high}}),
      'usageHigh',
      'the week window is at 95 %',
    );
    expectCompacted(await routed(world()));
  }, 60_000);

  test('usage unknown with onUnknown refuse refuses; known, it compacts', async () => {
    const missing = (): SamplesRead => ({kind: 'missing', path: '/x'});
    const w = world();
    expectRefusedCompaction(
      w,
      await routed(w, {
        readers: {usage: missing},
        usage: {onUnknown: 'refuse'},
      }),
      'usageUnknown',
      '',
    );
    expectCompacted(await routed(world(), {usage: {onUnknown: 'refuse'}}));
  }, 60_000);

  test('the pacing hold on, at hold level, refuses; at an even pace, it compacts', async () => {
    const w = world();
    expectRefusedCompaction(
      w,
      await routed(w, {
        readers: {usage: () => history(holdLevel())},
        usage: {paceHold: true},
      }),
      'paceHold',
      '30.0 points ahead of an even pace',
    );
    const even = holdLevel();
    even.week = {...even.week, pct: 50};
    expectCompacted(
      await routed(world(), {
        readers: {usage: () => history(even)},
        usage: {paceHold: true},
      }),
    );
  }, 60_000);

  test('the spend quota in enforce, spent, refuses; in observe, it compacts', async () => {
    const spent = (mode: 'enforce' | 'observe') => () => ({
      facts: null,
      kind: 'measured' as const,
      mode,
      purpose: 'handoff' as const,
      sessionId: SID,
      verdict: {
        attended: false,
        kind: 'over' as const,
        over: [
          {
            atLeast: false,
            limit: 'chain' as const,
            limitPercent: 5,
            spentPercent: 5.4,
          },
        ],
        unknown: [],
      },
    });
    const logged: Record<string, unknown>[] = [];
    const quotaLog = (line: Record<string, unknown>) => {
      logged.push(line);
      return null;
    };
    const w = world();
    expectRefusedCompaction(
      w,
      await routed(w, {readers: {quota: spent('enforce'), quotaLog}}),
      'quotaChainSpent',
      'limit 5 %',
    );
    expectCompacted(
      await routed(world(), {readers: {quota: spent('observe'), quotaLog}}),
    );
    expect(logged.length).toBe(2);
  }, 60_000);

  test('the unattended count: the walk plus this session’s compactions since Justin typed reaches the limit and refuses; under it, it compacts', async () => {
    // Justin typed at 09:00; three compactions after it, each followed by the
    // mod's continue prompt, which is not his. The walk counts 0 (the first
    // session of its chain), so the total is 3.
    const times = [
      '2030-01-01T10:00:00.000Z',
      '2030-01-01T10:30:00.000Z',
      '2030-01-01T11:00:00.000Z',
    ];
    const w = world({handoff: {maxUnattendedHandoffs: 3}});
    compacted(w, times);
    expectRefusedCompaction(
      w,
      await routed(w),
      'tooManyUnattendedHandoffs',
      '0 handoffs in a row since Justin last typed in this chain',
    );
    expect(shown(w).notes ?? '').toContain(
      'plus 3 compactions of this session since he last typed in it (2030-01-01T09:00:00.000Z): 3 in all; the limit is 3',
    );

    const under = world({handoff: {maxUnattendedHandoffs: 4}});
    compacted(under, times);
    expectCompacted(await routed(under));
  }, 60_000);

  test('Justin typing after the compactions starts the count again', async () => {
    const w = world({handoff: {maxUnattendedHandoffs: 3}});
    compacted(w, [
      '2030-01-01T10:00:00.000Z',
      '2030-01-01T10:30:00.000Z',
      '2030-01-01T11:00:00.000Z',
    ]);
    appendMessageLine(
      messageLogPath(SID, w.env),
      userLine('2030-01-01T11:30:00.000Z', 'keep going, thanks'),
    );
    expectCompacted(await routed(w));
  }, 60_000);
});

// ---------------------------------------------------------------------------
// The mayor, and the tab-only checks
// ---------------------------------------------------------------------------

describe('what the compaction gate never does', () => {
  test('a mayor runs no gate: the kill switch on still compacts it (D3)', async () => {
    const w = world({mayor: true});
    mkdirSync(w.state, {recursive: true});
    writeFileSync(killSwitchPath(w.env), 'paused\n');
    const result = await handOff(w);
    expectCompacted(result);
    expect(shown(w).labels ?? []).not.toContain('handoff-refused');
  }, 60_000);

  test('the tab-only checks never refuse: no cmux pane, no guard, no pass, over maxLiveSessions, and it compacts', async () => {
    // Real readers throughout: the env has no CMUX ids, no settings file
    // registers the guard, no guard pass was written, and the limit on live
    // sessions is 1 on a machine where this test itself runs in one.
    const w = world({handoff: {maxLiveSessions: 1}});
    expect(
      resolveThreadConfig({cwd: w.repo, env: w.env}).handoff.maxLiveSessions,
    ).toBe(1);
    expectCompacted(await handOff(w));
  }, 60_000);
});

// ---------------------------------------------------------------------------
// D9: no marker, not a mayor: the tab path
// ---------------------------------------------------------------------------

describe('D9: the mod not recorded as loaded', () => {
  test('a non-mayor takes the tab path, and the compaction route writes nothing', async () => {
    const w = world({marker: false});
    const result = await handOff(w);
    const text = result.lines.join('\n');
    // The successor switch is off in this world: the tab path's no-tab ending.
    expect(result.exitCode).toBe(0);
    expect(text).toContain('🤝 **Handed off, no new tab**');
    expect(text).not.toContain('Handed off by compaction');
    expect(text).not.toContain('type /compact');
    expect(shown(w).labels ?? []).toContain('handed-off');
    expect(shown(w).notes ?? '').not.toContain('handed off by compaction');
    expect(readPreparedState(preparedStatePath(w.env, SID)).kind).toBe('none');
    expect(openOthers(w)).toEqual([]);
  }, 60_000);

  test('a mayor still files the P0 question asking Justin to type /compact', async () => {
    const w = world({marker: false, mayor: true});
    const result = await handOff(w);
    expect(result.exitCode).toBe(0);
    expect(result.lines.join('\n')).toContain('asks Justin to type /compact');
    expect(openOthers(w).length).toBe(1);
  }, 60_000);

  test('a non-mayor with the marker still hands off by compaction', async () => {
    const w = world();
    expectCompacted(await handOff(w));
    expect(shown(w).labels ?? []).not.toContain('handed-off');
  }, 60_000);
});

// ---------------------------------------------------------------------------
// The dry run
// ---------------------------------------------------------------------------

describe('thread handoff --dry-run on the compaction route', () => {
  test('a non-mayor: which checks ran and what each found; nothing written', async () => {
    const w = world();
    const passed = (await handOff(w, true)).lines.join('\n');
    expect(passed).toContain(
      '- Gate: the chain-level checks, in order: kill switch, usage, unattended count, spend quota (the pacing hold is off',
    );
    expect(passed).toContain('  - kill switch: off');
    expect(passed).toContain(
      '  - unattended count: 0 handoffs in a row in the chain, plus 0 compactions of this session since Justin last typed in it (2030-01-01T09:00:00.000Z): 0, under the limit of',
    );
    expect(passed).toContain('- Gate result: passed');

    writeFileSync(killSwitchPath(w.env), 'paused\n');
    const result = await handOff(w, true);
    const refused = result.lines.join('\n');
    expect(result.exitCode).toBe(0);
    expect(refused).toContain(
      '  - kill switch: a real run would refuse (exit 3): killSwitch: paused',
    );
    expect(refused).toContain('  - usage: not reached');
    expect(refused).toContain('(a real run would not write it');
    expect(shown(w).notes ?? '').not.toContain('handoff refused');
    expect(readPreparedState(preparedStatePath(w.env, SID)).kind).toBe('none');
  }, 60_000);

  test('a mayor: no gate', async () => {
    const w = world({mayor: true});
    expect((await handOff(w, true)).lines.join('\n')).toContain(
      '- Gate: none.',
    );
  }, 60_000);

  test('a non-mayor without the marker: says it falls back to the tab handoff', async () => {
    const w = world({marker: false});
    const text = (await handOff(w, true)).lines.join('\n');
    expect(text).toContain(
      '- Not by compaction: the compact-handoff mod has not recorded that it loaded in this session',
    );
    expect(text).toContain('hands off in a new tab as before');
  }, 60_000);
});

// ---------------------------------------------------------------------------
// The count, and the mod's prompts
// ---------------------------------------------------------------------------

describe('the mod’s prompts are not Justin typing', () => {
  test('classifyUserLine reads the continue prompt and the failure prompt as a machine’s', () => {
    expect(classifyUserLine(COMPACTION_CONTINUE_PROMPT)).toBe('machine');
    expect(classifyUserLine(FAILURE_PROMPT)).toBe('machine');
    // CONTROL: Justin's own words about a compaction are still his.
    expect(classifyUserLine('Compaction finished? then carry on')).toBe(
      'typed',
    );
  });

  test('the walk: a successor whose log holds only its kickoff and the mod’s prompts is unattended', () => {
    const logs: Record<string, MessageLine[]> = {
      a: [
        userLine('2030-01-01T09:00:00Z', `${KICKOFF_OPENING} the block`),
        userLine('2030-01-01T10:00:00Z', COMPACTION_CONTINUE_PROMPT),
        userLine('2030-01-01T11:00:00Z', FAILURE_PROMPT),
      ],
      b: [userLine('2030-01-01T08:00:00Z', 'start the sweep')],
    };
    const readers: ChainReaders = {
      readLog: (sessionId) => ({
        failures: [],
        kind: 'read',
        lines: logs[sessionId] ?? [],
        path: `/fake/${sessionId}.jsonl`,
      }),
      showBead: (beadId) =>
        beadId === 't-a'
          ? {kind: 'found', labels: ['sid:a', 'continues:t-b']}
          : {kind: 'found', labels: ['sid:b']},
    };
    const walked = walkUnattendedChain('t-a', readers);
    expect(walked.kind).toBe('counted');
    if (walked.kind !== 'counted') return;
    expect(walked.unattendedHandoffs).toBe(1);
    expect(walked.links[0]?.attendance).toBe('unattended');
  });

  test('the compaction count: the prompts after each compaction do not reset it', () => {
    const sb = createSandbox();
    sandboxes.push(sb);
    const state = join(sb.path, 'state');
    const env = {
      JUSTIN_THREADS_STATE_DIR: state,
      JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'projects'),
    };
    const w: World = {
      bead: 't-x',
      env,
      repo: sb.path,
      state,
      transcripts: join(sb.path, 'projects'),
    };
    appendMessageLine(
      messageLogPath(SID, env),
      userLine('2030-01-01T09:00:00.000Z', 'run the chain'),
    );
    compacted(w, [
      '2030-01-01T08:00:00.000Z',
      '2030-01-01T10:00:00.000Z',
      '2030-01-01T11:00:00.000Z',
    ]);
    appendMessageLine(
      messageLogPath(SID, env),
      userLine('2030-01-01T11:10:00.000Z', FAILURE_PROMPT),
    );
    // 08:00 is before he typed; 10:00 and 11:00 are after it.
    expect(compactionsSinceJustinTyped({env, sessionId: SID})).toEqual({
      count: 2,
      kind: 'counted',
      since: '2030-01-01T09:00:00.000Z',
    });
  });

  test('the compaction count: never typed counts all; a subagent’s compaction does not count; an unreadable starts file is unknown', () => {
    const sb = createSandbox();
    sandboxes.push(sb);
    const state = join(sb.path, 'state');
    const env = {
      JUSTIN_THREADS_STATE_DIR: state,
      JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'projects'),
    };
    const w: World = {
      bead: 't-x',
      env,
      repo: sb.path,
      state,
      transcripts: join(sb.path, 'projects'),
    };
    compacted(w, ['2030-01-01T10:00:00.000Z', '2030-01-01T11:00:00.000Z']);
    expect(compactionsSinceJustinTyped({env, sessionId: SID})).toEqual({
      count: 2,
      kind: 'counted',
      since: null,
    });
    // A subagent's compaction appends a starts line but writes no boundary
    // into the main transcript (I9 of home-base-ej8ag.5.2).
    const starts = compactionStartsPath(env, SID);
    writeFileSync(
      starts,
      `${readFileSync(starts, 'utf8')}${JSON.stringify({at: '2030-01-01T11:30:00.000Z'})}\n`,
    );
    expect(compactionsSinceJustinTyped({env, sessionId: SID})).toEqual({
      count: 2,
      kind: 'counted',
      since: null,
    });
    writeFileSync(starts, 'not json\n');
    expect(compactionsSinceJustinTyped({env, sessionId: SID}).kind).toBe(
      'unknown',
    );
    expect(existsSync(starts)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// runCompactionGate on its own
// ---------------------------------------------------------------------------

describe('runCompactionGate', () => {
  const LIMITS = {
    maxUnattendedHandoffs: 3,
    usage: {
      maxSampleAgeMinutes: 150,
      maxSessionPercent: 85,
      maxWeekPercent: 90,
    },
  };
  const passing = {
    chain: () => ({kind: 'counted' as const, links: [], unattendedHandoffs: 1}),
    compactions: () => ({count: 1, kind: 'counted' as const, since: null}),
    killSwitch: () => ({kind: 'off' as const, path: '/fake/handoff-off'}),
    usage: () => history(okSample({minutesAgo: 30})),
  };

  test('passes under the limit, with what each check found', async () => {
    const result = await runCompactionGate({
      limits: LIMITS,
      now: NOW,
      readers: passing,
    });
    expect(result.kind).toBe('pass');
    if (result.kind !== 'pass') return;
    expect(result.facts.compactions).toEqual({
      count: 1,
      kind: 'counted',
      since: null,
    });
  });

  test('the walk and the compactions add up to the limit', async () => {
    const result = await runCompactionGate({
      limits: LIMITS,
      now: NOW,
      readers: {
        ...passing,
        compactions: () => ({count: 2, kind: 'counted', since: null}),
      },
    });
    expect(result.kind).toBe('refused');
    if (result.kind !== 'refused') return;
    expect(result.reason).toBe('tooManyUnattendedHandoffs');
    expect(result.detail).toContain(
      'plus 2 compactions of this session since he never typed in it: 3 in all; the limit is 3',
    );
  });

  test('a count that cannot be established refuses as chainUnknown', async () => {
    const result = await runCompactionGate({
      limits: LIMITS,
      now: NOW,
      readers: {
        ...passing,
        compactions: () => ({kind: 'unknown', reason: 'starts unreadable'}),
      },
    });
    expect(result.kind).toBe('refused');
    if (result.kind !== 'refused') return;
    expect(result.reason).toBe('chainUnknown');
    expect(result.detail).toContain('starts unreadable');
  });
});
