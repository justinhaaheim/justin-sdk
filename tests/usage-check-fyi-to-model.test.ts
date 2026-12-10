/**
 * `componentConfig["usage-check"].fyiToModel` (home-base-jj6lf.6; epic
 * home-base-jj6lf D2, D5, and the coupling found 2026-12-09).
 *
 * Default true: every notice goes to the model and is mirrored to Justin,
 * byte for byte as before. False: a top-level session's FYI notice goes to
 * `systemMessage` only. The wind-down notice, the catch-up wind-down and every
 * subagent's notice still go to the model.
 *
 * The state read is the risk: usage-check finds its last notice in the
 * transcript. These tests run the real hook over a transcript that grows the
 * way Claude Code writes it (a `hook_additional_context` record only when the
 * output had additionalContext, a `hook_system_message` record only when it
 * had a systemMessage; measured 2026-12-10 for a PostToolBatch output with
 * only a systemMessage), so an FYI kept from the model must still stop the
 * next run from repeating it.
 */

import {afterEach, describe, expect, test} from 'bun:test';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'fs';
import {tmpdir} from 'os';
import {dirname, join} from 'path';

import {runUsageCheck, WRAP_UP_OPENING} from '../src/usage-check';
import {captureWriteStdout} from './capture-stdout';

const roots: string[] = [];
afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root != null) rmSync(root, {force: true, recursive: true});
  }
});

const AGENT = 'a0123456789abcdef';

interface World {
  env: Record<string, string>;
  root: string;
  /** The session's transcript; grows as the hook runs. */
  transcript: string;
}

function world(options: {
  project: Record<string, unknown>;
  user?: Record<string, unknown>;
}): World {
  const root = mkdtempSync(join(tmpdir(), 'fyi-to-model-'));
  roots.push(root);
  writeFileSync(
    join(root, 'justin-sdk.config.json'),
    JSON.stringify({componentConfig: {'usage-check': options.project}}),
  );
  if (options.user != null) {
    mkdirSync(join(root, 'xdg', 'justin-sdk'), {recursive: true});
    writeFileSync(
      join(root, 'xdg', 'justin-sdk', 'config.json'),
      JSON.stringify({componentConfig: {'usage-check': options.user}}),
    );
  }
  const transcript = join(root, 'session.jsonl');
  writeFileSync(transcript, '');
  return {
    env: {HOME: root, XDG_CONFIG_HOME: join(root, 'xdg')},
    root,
    transcript,
  };
}

function record(path: string, entry: unknown): void {
  appendFileSync(path, `${JSON.stringify(entry)}\n`);
}

function assistantAt(path: string, tokens: number, sidechain = false): void {
  record(path, {
    isSidechain: sidechain,
    message: {
      role: 'assistant',
      usage: {
        cache_creation_input_tokens: 1_000,
        cache_read_input_tokens: tokens - 1_002,
        input_tokens: 2,
        output_tokens: 10,
      },
    },
    type: 'assistant',
  });
}

interface Output {
  hookSpecificOutput?: {additionalContext?: string; hookEventName: string};
  systemMessage?: string;
}

interface Run {
  json: Output | null;
  stdout: string;
}

/**
 * Run the hook at `tokens`, then record its output in `transcriptPath` the
 * way Claude Code does, so the next run reads it back.
 */
function runAt(w: World, tokens: number, options: {agent?: boolean} = {}): Run {
  const agent = options.agent === true;
  const target = agent
    ? join(w.root, 'session', 'subagents', `agent-${AGENT}.jsonl`)
    : w.transcript;
  if (agent) mkdirSync(dirname(target), {recursive: true});
  assistantAt(target, tokens, agent);
  const out: string[] = [];
  const capture = captureWriteStdout((text) => out.push(text));
  try {
    runUsageCheck({
      env: w.env,
      stdin: JSON.stringify({
        cwd: w.root,
        hook_event_name: 'PostToolBatch',
        transcript_path: w.transcript,
        ...(agent ? {agent_id: AGENT, agent_type: 'player'} : {}),
      }),
    });
  } finally {
    capture.mockRestore();
  }
  const stdout = out.join('');
  const json = stdout === '' ? null : (JSON.parse(stdout) as Output);
  const context = json?.hookSpecificOutput?.additionalContext;
  if (context != null) {
    record(target, {
      attachment: {
        content: [context],
        hookName: 'PostToolBatch',
        type: 'hook_additional_context',
      },
      isSidechain: options.agent === true,
      type: 'attachment',
    });
  }
  if (json?.systemMessage != null) {
    record(target, {
      attachment: {
        content: json.systemMessage,
        hookName: 'PostToolBatch',
        type: 'hook_system_message',
      },
      isSidechain: options.agent === true,
      type: 'attachment',
    });
  }
  return {json, stdout};
}

const FYI_AT_100K =
  '[Automated Usage Check] This session has used 103,000 tokens of context. FYI only, sent every 100,000 tokens. The wind-down notice comes at 400,000 tokens; do not wind down or hand off before it unless explicitly told to. (notice-at=100000)';

describe('fyiToModel true (the default) is today’s output, byte for byte', () => {
  for (const project of [
    {enabled: true, wrapUpAt: 400_000},
    {enabled: true, fyiToModel: true, wrapUpAt: 400_000},
  ]) {
    test(`project block ${JSON.stringify(project)}`, () => {
      const run = runAt(world({project}), 103_000);
      // captureWriteStdout drops the final newline the hook writes.
      expect(run.stdout).toBe(
        JSON.stringify({
          hookSpecificOutput: {
            additionalContext: FYI_AT_100K,
            hookEventName: 'PostToolBatch',
          },
          systemMessage: FYI_AT_100K,
        }),
      );
    });
  }
});

describe('fyiToModel false', () => {
  const project = {enabled: true, fyiToModel: false, wrapUpAt: 400_000};

  test('an FYI goes to systemMessage only, is not repeated, and the wind-down still reaches the model once', () => {
    const w = world({project});

    const first = runAt(w, 103_000);
    expect(first.stdout).toBe(JSON.stringify({systemMessage: FYI_AT_100K}));

    // The state read finds the Justin-only notice: no repeat.
    expect(runAt(w, 150_000).stdout).toBe('');

    const second = runAt(w, 205_000);
    expect(second.json?.hookSpecificOutput).toBeUndefined();
    expect(second.json?.systemMessage).toContain('(notice-at=200000)');
    expect(runAt(w, 250_000).stdout).toBe('');

    const windDown = runAt(w, 410_000);
    const context = windDown.json?.hookSpecificOutput?.additionalContext ?? '';
    expect(context).toContain('(notice-at=400000)');
    expect(context).toContain(WRAP_UP_OPENING);
    expect(windDown.json?.systemMessage).toBe(context);

    // Told once.
    expect(runAt(w, 420_000).stdout).toBe('');
  });

  test('the catch-up wind-down for a session already past wrapUpAt reaches the model', () => {
    // Its last notice, at 400,000, was an FYI kept from the model: no
    // threshold was set then. Now one is.
    const w = world({project: {enabled: true, fyiToModel: false}});
    const fyi = runAt(w, 405_000);
    expect(fyi.json?.hookSpecificOutput).toBeUndefined();
    expect(fyi.json?.systemMessage).toContain('(notice-at=400000)');

    writeFileSync(
      join(w.root, 'justin-sdk.config.json'),
      JSON.stringify({componentConfig: {'usage-check': project}}),
    );
    const catchUp = runAt(w, 406_000);
    const context = catchUp.json?.hookSpecificOutput?.additionalContext ?? '';
    expect(context).toContain(WRAP_UP_OPENING);
    expect(runAt(w, 407_000).stdout).toBe('');
  });

  test('a subagent’s FYI still goes to the model (D5)', () => {
    const w = world({project});
    const run = runAt(w, 103_000, {agent: true});
    const context = run.json?.hookSpecificOutput?.additionalContext ?? '';
    expect(context).toContain('This player subagent has used 103,000 tokens');
    expect(context).toContain('FYI only');
  });
});

describe('fyiToModel layers user file under project file', () => {
  test('false in the user file reaches a repo whose block does not say', () => {
    const w = world({
      project: {enabled: true, wrapUpAt: 400_000},
      user: {fyiToModel: false},
    });
    expect(runAt(w, 103_000).stdout).toBe(
      JSON.stringify({systemMessage: FYI_AT_100K}),
    );
  });

  test('true in the project file wins over false in the user file', () => {
    const w = world({
      project: {enabled: true, fyiToModel: true, wrapUpAt: 400_000},
      user: {fyiToModel: false},
    });
    expect(runAt(w, 103_000).json?.hookSpecificOutput?.additionalContext).toBe(
      FYI_AT_100K,
    );
  });

  test('anything but a boolean says nothing: the default, to the model', () => {
    const w = world({
      project: {enabled: true, fyiToModel: 'no', wrapUpAt: 400_000},
    });
    expect(runAt(w, 103_000).json?.hookSpecificOutput?.additionalContext).toBe(
      FYI_AT_100K,
    );
  });
});
