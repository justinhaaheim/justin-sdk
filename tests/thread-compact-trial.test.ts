/**
 * The compaction TRIAL's hook side (home-base-13h2s.7.2 items 1 and 2): the
 * trial text, `thread compact-context --hook` in trial scope (knob OFF: a
 * trial must not need it), in scope (knob on, mayor or not since
 * home-base-5igc3.68.1) and out of scope (nothing),
 * and `thread compact-guidance --hook` giving a trial the same guidance as a
 * mayor session.
 */

import type {RoleRead} from '../src/thread/compact';

import {afterEach, describe, expect, test} from 'bun:test';
import {spawnSync} from 'child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import {tmpdir} from 'os';
import {join, resolve} from 'path';

import {
  compactHookLogPath,
  handoffBlockFilePath,
  runCompactContextHook,
  runCompactGuidanceHook,
  trialAfterCompactionContext,
} from '../src/thread/compact';
import {MAYOR_ROLE_LABEL} from '../src/thread/session-bead';

const CLI = resolve(import.meta.dirname, '..', 'src', 'cli.ts');
const FORK = '33333333-4444-4555-8666-777777777777';
const ORIGINAL = 'b3746fa1-9ecd-46ae-8cae-7dbab5619c59';
const TRIAL = '99999999-aaaa-4bbb-8ccc-dddddddddddd';
const MAYOR: RoleRead = {kind: 'read', labels: [MAYOR_ROLE_LABEL]};

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0)
    rmSync(dirs.pop() ?? '', {force: true, recursive: true});
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'compact-trial-'));
  dirs.push(dir);
  return dir;
}

/** A fresh state dir and env; `trial` adds the trial variables. */
function setUp(trial: boolean): {
  env: Record<string, string | undefined>;
  state: string;
  transcript: string;
} {
  const state = tempDir();
  const transcript = join(state, `${FORK}.jsonl`);
  writeFileSync(
    transcript,
    `${JSON.stringify({
      compactMetadata: {trigger: 'manual'},
      subtype: 'compact_boundary',
      timestamp: '2026-11-30T12:00:00Z',
      type: 'system',
    })}\n`,
  );
  return {
    env: {
      CLAUDE_CODE_SESSION_ID: FORK,
      JUSTIN_SDK_COMPACT_TRIAL: trial ? TRIAL : '',
      JUSTIN_SDK_COMPACT_TRIAL_OF: trial ? ORIGINAL : '',
      JUSTIN_SDK_CONTINUES: '',
      JUSTIN_THREADS_STATE_DIR: state,
    },
    state,
    transcript,
  };
}

function payload(
  transcript: string,
  extra: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    cwd: '/nowhere',
    hook_event_name: 'SessionStart',
    session_id: FORK,
    source: 'compact',
    transcript_path: transcript,
    ...extra,
  });
}

const NEVER_KNOB = (): boolean => {
  throw new Error('a trial must not read the knob');
};
const NEVER_ROLE = (): RoleRead => {
  throw new Error('a trial must not read the role');
};

describe('the trial text', () => {
  test('names the original, the marker, plan mode, the block file (when it exists) and the transcript', () => {
    const text = trialAfterCompactionContext({
      handoffBlock: {exists: true, path: '/s/handoffs/o.md'},
      transcriptPath: '/p/f.jsonl',
      trial: TRIAL,
      trialOf: ORIGINAL,
    });
    expect(text).toBe(
      `This session is a compaction trial copy of session ${ORIGINAL} [TEST_DATA_DELETABLE ${TRIAL} ]. It runs in plan mode, so nothing it plans is carried out. The handoff block the original session wrote is /s/handoffs/o.md. The transcript from before the compaction is /p/f.jsonl.`,
    );
  });

  test('a block file that does not exist is said not to exist, never named as the block', () => {
    const text = trialAfterCompactionContext({
      handoffBlock: {exists: false, path: '/s/handoffs/o.md'},
      transcriptPath: null,
      trial: TRIAL,
      trialOf: ORIGINAL,
    });
    expect(text).not.toContain('The handoff block the original session wrote');
    expect(text).toContain('/s/handoffs/o.md does not exist');
    expect(text).toContain('could not be located');
  });
});

describe('thread compact-context --hook', () => {
  test('trial scope, knob OFF and never read: the trial text, naming the block file that exists', async () => {
    const {env, state, transcript} = setUp(true);
    const block = handoffBlockFilePath(env, ORIGINAL);
    expect(block).toBe(join(state, 'handoffs', `${ORIGINAL}.md`));
    mkdirSync(join(state, 'handoffs'), {recursive: true});
    writeFileSync(block, '🤝 **HANDOFF** block\n');
    const message = await runCompactContextHook({
      env,
      readKnob: NEVER_KNOB,
      readRole: NEVER_ROLE,
      stdin: payload(transcript),
    });
    expect(message?.event).toBe('SessionStart');
    expect(message?.forClaude).toContain(
      `compaction trial copy of session ${ORIGINAL} [TEST_DATA_DELETABLE ${TRIAL} ]`,
    );
    expect(message?.forClaude).toContain(
      `The handoff block the original session wrote is ${block}.`,
    );
    expect(message?.forClaude).toContain(transcript);
    // Writes nothing: the state dir holds only what the test put there.
    expect(existsSync(join(state, 'compactions'))).toBe(false);
  });

  test('trial scope, no block file: says so', async () => {
    const {env, transcript} = setUp(true);
    const message = await runCompactContextHook({
      env,
      readKnob: () => false,
      stdin: payload(transcript),
    });
    expect(message?.forClaude).toContain('does not exist');
    expect(message?.forClaude).not.toContain(
      'The handoff block the original session wrote',
    );
  });

  test('mayor scope, knob on: what session-start adds after a compaction', async () => {
    const {env, transcript} = setUp(false);
    const message = await runCompactContextHook({
      env,
      readKnob: () => true,
      readRole: () => MAYOR,
      stdin: payload(transcript),
      timeZone: 'UTC',
    });
    expect(message?.forClaude).toContain(
      'This session continued by compaction #1 at',
    );
    expect(message?.forClaude).toContain('thread compact --done');
    expect(message?.forClaude).not.toContain('TEST_DATA_DELETABLE');
  });

  test('not a mayor, knob on (home-base-5igc3.68.1): the same context as a mayor', async () => {
    const {env, transcript} = setUp(false);
    const notMayor: RoleRead = {kind: 'read', labels: []};
    const asMayor = await runCompactContextHook({
      env,
      readKnob: () => true,
      readRole: () => MAYOR,
      stdin: payload(transcript),
      timeZone: 'UTC',
    });
    const message = await runCompactContextHook({
      env,
      readKnob: () => true,
      readRole: () => notMayor,
      stdin: payload(transcript),
      timeZone: 'UTC',
    });
    expect(message?.forClaude).toContain(
      'This session continued by compaction #1 at',
    );
    expect(message).toEqual(asMayor);
  });

  test('out of scope: nothing (knob off; knob on and a bead that cannot be read; another source; a subagent; bad stdin)', async () => {
    const {env, transcript} = setUp(false);
    expect(
      await runCompactContextHook({
        env,
        readKnob: () => false,
        readRole: () => MAYOR,
        stdin: payload(transcript),
      }),
    ).toBeNull();
    expect(
      await runCompactContextHook({
        env,
        readKnob: () => true,
        readRole: () => ({kind: 'unreadable', reason: 'br is locked'}),
        stdin: payload(transcript),
      }),
    ).toBeNull();
    const trialEnv = setUp(true).env;
    expect(
      await runCompactContextHook({
        env: trialEnv,
        stdin: payload(transcript, {source: 'startup'}),
      }),
    ).toBeNull();
    expect(
      await runCompactContextHook({
        env: trialEnv,
        stdin: payload(transcript, {agent_id: 'a1'}),
      }),
    ).toBeNull();
    expect(
      await runCompactContextHook({env: trialEnv, stdin: 'not json'}),
    ).toBeNull();
  });

  test('the CLI: one JSON object in a trial, nothing out of scope, exit 0 both ways', () => {
    const run = (trial: boolean) => {
      const {env, transcript} = setUp(trial);
      return spawnSync(
        process.execPath,
        [CLI, 'thread', 'compact-context', '--hook'],
        {
          encoding: 'utf8',
          env: {...process.env, ...env, JUSTIN_SDK_HEALTH_NOTICES: 'off'},
          input: payload(transcript),
        },
      );
    };
    const trial = run(true);
    expect(trial.status).toBe(0);
    const parsed = JSON.parse(trial.stdout) as {
      hookSpecificOutput?: {additionalContext?: string; hookEventName?: string};
    };
    expect(parsed.hookSpecificOutput?.hookEventName).toBe('SessionStart');
    expect(parsed.hookSpecificOutput?.additionalContext).toContain(
      `[TEST_DATA_DELETABLE ${TRIAL} ]`,
    );
    const off = run(false);
    expect(off.status).toBe(0);
    expect(off.stdout).toBe('');
  }, 60_000);
});

describe('thread compact-guidance --hook in a trial', () => {
  test('knob OFF: the same guidance as a mayor session, and a log line marked as test data', async () => {
    const trial = setUp(true);
    const mayor = setUp(false);
    const pre = JSON.stringify({
      custom_instructions: null,
      cwd: '/nowhere',
      hook_event_name: 'PreCompact',
      session_id: FORK,
      transcript_path: trial.transcript,
      trigger: 'manual',
    });
    const inTrial = await runCompactGuidanceHook({
      env: trial.env,
      now: new Date('2026-11-30T12:00:00Z'),
      readKnob: NEVER_KNOB,
      readRole: NEVER_ROLE,
      stdin: pre,
    });
    const asMayor = await runCompactGuidanceHook({
      env: mayor.env,
      readKnob: () => true,
      readRole: () => MAYOR,
      stdin: pre,
    });
    expect(inTrial.stdout).not.toBe('');
    expect(inTrial.stdout).toBe(asMayor.stdout);
    expect(
      JSON.parse(
        readFileSync(compactHookLogPath(trial.env, FORK), 'utf8').trim(),
      ),
    ).toEqual({
      at: '2026-11-30T12:00:00.000Z',
      hadCustomInstructions: false,
      testData: `[TEST_DATA_DELETABLE ${TRIAL} ]`,
      trialOf: ORIGINAL,
      trigger: 'manual',
    });
  });
});
