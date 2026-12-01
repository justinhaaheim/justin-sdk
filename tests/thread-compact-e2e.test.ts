/**
 * Compaction, end to end through the two hooks it touches (home-base-13h2s.7.2
 * F3, closing dispatch 1's AC1(b) and AC1(c) gap).
 *
 *  - session-start: `runSessionStart` on a `compact` payload with the knob
 *    OFF prints exactly what it prints with the compaction code stubbed out
 *    (`compactAddition` returning nothing), so the knob-off output owes nothing
 *    to thread/compact.
 *  - usage-check: `runUsageCheck` on a transcript past wrapUpAt gives
 *    HANDOFF_WRAP_UP_DIRECTIVE with the knob off, even with a reader that says
 *    "mayor", and COMPACT_WRAP_UP_DIRECTIVE with the knob on and a mayor reader.
 *
 * NEGATIVE CONTROLS (run by hand, recorded on home-base-13h2s.7.2):
 *  - make compactSessionStartAddition add its context whatever the scope:
 *    "knob off: byte-identical" fails;
 *  - drop `layers.handoffCompact &&` from runUsageCheck's compactMayor:
 *    "knob off, a mayor reader: still the handoff directive" fails.
 */

import {afterEach, describe, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, writeFileSync} from 'fs';
import {tmpdir} from 'os';
import {join} from 'path';

import {runSessionStart} from '../src/session-start';
import {
  COMPACT_WRAP_UP_DIRECTIVE,
  HANDOFF_WRAP_UP_DIRECTIVE,
  runUsageCheck,
  USAGE_CHECK_CONFIG_KEY,
} from '../src/usage-check';
import {captureWriteStdout} from './capture-stdout';
import {git} from './git-fixtures';
import {createSandbox, type Sandbox} from './sandbox';

const SID = '22222222-3333-4444-8555-666666666666';

const sandboxes: Sandbox[] = [];
afterEach(() => {
  while (sandboxes.length > 0) sandboxes.pop()?.cleanup();
});

function initRepoAt(root: string, files: Record<string, string>): string {
  mkdirSync(root, {recursive: true});
  git(root, ['init', '-q', '-b', 'main', '.']);
  git(root, ['config', 'user.email', 'test@example.com']);
  git(root, ['config', 'user.name', 'Test']);
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(join(full, '..'), {recursive: true});
    writeFileSync(full, content);
  }
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'init']);
  return root;
}

/** Run `fn` with these process.env keys set, then put them back. */
async function withEnv<T>(
  vars: Record<string, string>,
  fn: () => Promise<T>,
): Promise<T> {
  const saved: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(vars)) {
    saved[key] = process.env[key];
    process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

describe('session-start on a compact payload (F3, AC1(b))', () => {
  test('knob off: byte-identical to the same call with the compaction code stubbed out', async () => {
    const sb = createSandbox();
    sandboxes.push(sb);
    const prompts = initRepoAt(join(sb.path, 'prompts'), {
      'src/rules/alpha.md': '# Alpha\n\nALPHA_RULE',
      'src/rules/index.md': '@./alpha.md',
    });
    const repo = initRepoAt(join(sb.path, 'repo'), {
      // The knob is absent: off (D1).
      'justin-sdk.config.json': `${JSON.stringify({components: ['base-setup']}, null, 2)}\n`,
      'package.json': `${JSON.stringify({name: 'fixture'}, null, 2)}\n`,
    });
    const transcript = join(sb.path, `${SID}.jsonl`);
    writeFileSync(
      transcript,
      `${JSON.stringify({
        compactMetadata: {trigger: 'manual'},
        subtype: 'compact_boundary',
        timestamp: '2026-11-30T12:00:00Z',
        type: 'system',
      })}\n`,
    );
    const home = join(sb.path, 'home');
    mkdirSync(join(home, '.claude'), {recursive: true});
    const payload = {
      cwd: repo,
      hook_event_name: 'SessionStart',
      session_id: SID,
      source: 'compact',
      transcript_path: transcript,
    };

    const run = (stubbed: boolean): Promise<string> =>
      withEnv(
        {
          CLAUDE_CODE_SESSION_ID: SID,
          CLAUDE_PROJECT_DIR: repo,
          HOME: home,
          JSDK_PRIME_PRETTIER: '0',
          JSDK_PROMPTS_DIR: prompts,
          JUSTIN_SDK_COMPACT_TRIAL: '',
          JUSTIN_SDK_COMPACT_TRIAL_OF: '',
          JUSTIN_THREADS_STATE_DIR: join(sb.path, 'threads'),
          XDG_CONFIG_HOME: join(home, 'config'),
          XDG_STATE_HOME: join(sb.path, 'state'),
        },
        async () => {
          const out: string[] = [];
          const capture = captureWriteStdout((text) => out.push(text));
          try {
            await runSessionStart({
              ...(stubbed
                ? {
                    compactAddition: () =>
                      Promise.resolve({forClaude: null, forJustin: null}),
                  }
                : {}),
              cwd: repo,
              payload,
            });
          } finally {
            capture.mockRestore();
          }
          // Doctor prints how long it took; nothing else differs by run.
          return out.join('').replace(/\[\d+ms\]/g, '[Nms]');
        },
      );

    const stubbed = await run(true);
    const real = await run(false);
    expect(stubbed).not.toBe('');
    expect(JSON.parse(real)).toBeTruthy();
    expect(real).toBe(stubbed);
    expect(real).not.toContain('continued by compaction');
  }, 30_000);
});

// ---------------------------------------------------------------------------

type Env = Record<string, string | undefined>;

function usageFixture(compact: boolean): {env: Env; root: string} {
  const box = mkdtempSync(join(tmpdir(), 'compact-usage-'));
  const root = join(box, 'project');
  mkdirSync(root, {recursive: true});
  writeFileSync(
    join(root, 'justin-sdk.config.json'),
    JSON.stringify({
      componentConfig: {
        [USAGE_CHECK_CONFIG_KEY]: {enabled: true, wrapUpAt: 100_000},
        thread: {handoff: {compact, successor: true}},
      },
      components: ['base-setup'],
    }),
  );
  return {env: {XDG_CONFIG_HOME: join(box, 'xdg')}, root};
}

function directiveAt(input: {compact: boolean; mayor: boolean}): {
  directive: null | string;
  readerCalls: number;
} {
  const fx = usageFixture(input.compact);
  const transcript = join(fx.root, `${SID}.jsonl`);
  writeFileSync(
    transcript,
    `${JSON.stringify({
      isSidechain: false,
      message: {
        role: 'assistant',
        usage: {
          cache_creation_input_tokens: 1_000,
          cache_read_input_tokens: 150_000 - 1_002,
          input_tokens: 2,
          output_tokens: 500,
        },
      },
      timestamp: '2026-11-30T00:00:00.000Z',
      type: 'assistant',
    })}\n`,
  );
  let readerCalls = 0;
  const out: string[] = [];
  const capture = captureWriteStdout((text) => out.push(text));
  try {
    expect(
      runUsageCheck({
        env: fx.env,
        readCompactMayor: () => {
          readerCalls += 1;
          return input.mayor;
        },
        stdin: JSON.stringify({
          cwd: fx.root,
          hook_event_name: 'PostToolBatch',
          session_id: SID,
          transcript_path: transcript,
        }),
      }),
    ).toBe(0);
  } finally {
    capture.mockRestore();
  }
  const stdout = out.join('');
  if (stdout === '') return {directive: null, readerCalls};
  const parsed = JSON.parse(stdout) as {
    hookSpecificOutput?: {additionalContext?: string};
  };
  return {
    directive:
      parsed.hookSpecificOutput?.additionalContext?.split('\n')[1] ?? null,
    readerCalls,
  };
}

describe('usage-check past wrapUpAt (F3, AC1(c))', () => {
  test('knob off, a mayor reader: still the handoff directive, and the role is never read', () => {
    const run = directiveAt({compact: false, mayor: true});
    expect(run.directive).toBe(HANDOFF_WRAP_UP_DIRECTIVE);
    expect(run.readerCalls).toBe(0);
  });

  test('knob on, a mayor reader: the compaction directive', () => {
    const run = directiveAt({compact: true, mayor: true});
    expect(run.directive).toBe(COMPACT_WRAP_UP_DIRECTIVE);
    expect(run.readerCalls).toBe(1);
  });

  test('knob on, not a mayor: the handoff directive', () => {
    expect(directiveAt({compact: true, mayor: false}).directive).toBe(
      HANDOFF_WRAP_UP_DIRECTIVE,
    );
  });
});
