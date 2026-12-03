/**
 * The compaction delimiter (home-base-ej8ag.4). Justin, 2026-12-02: "let's add
 * something to the session start hook that prints a delimiter when a session
 * is "starting" from being compacted. It should do this as a system message on
 * a single line, so that I can see it but it doesn't get seen by the model."
 *
 * Pinned here, through `runSessionStart` in process (so the compaction
 * addition can be stubbed) with every state dir in a sandbox:
 *
 *  - on source `compact`, `systemMessage` is COMPACTION_DELIMITER, an empty
 *    line, then exactly what the same run prints on another source: in project
 *    mode with and without rule text for Claude, and in user-level mode in an
 *    unenrolled repo;
 *  - `additionalContext` is unchanged: equal when present, absent when absent;
 *  - `startup`, `resume`, `clear`, a payload with no source and no payload at
 *    all print no delimiter, and the first four print the same thing;
 *  - the delimiter prints even when the after-compaction context throws;
 *  - user-level mode in an enrolled repo stays silent on a compaction.
 *
 * Each run gets its own XDG_STATE_HOME: doctor's warn-once state and the
 * first-prompt marker live there, and a second run sharing them would print
 * less than the first.
 *
 * NEGATIVE CONTROLS (run by hand, recorded on home-base-ej8ag.4):
 *  - delete the `source === 'compact'` prepend in runSessionStart: every
 *    "compact" test fails on the systemMessage comparison;
 *  - prepend for every source: "other sources print no delimiter" fails;
 *  - move the prepend inside the compactAddition `try`, before the call: "the
 *    delimiter prints even when ... throws" fails;
 *  - prepend into forClaude instead: "additionalContext is unchanged" fails.
 */

import type {HookPayload} from '../src/first-prompt';

import {afterEach, describe, expect, test} from 'bun:test';
import {existsSync, mkdirSync, writeFileSync} from 'fs';
import {dirname, join} from 'path';

import {REPO_STATE_HOOK_COMMAND} from '../src/base-setup';
import {
  refreshCriticalRulesArtifact,
  refreshSucceeded,
} from '../src/critical-rules-setup';
import {COMPACTION_DELIMITER, runSessionStart} from '../src/session-start';
import {setQuiet} from '../src/setup-helpers';
import {USER_LEVEL_PROMPT_HOOK_COMMAND} from '../src/user-level-hook';
import {captureWriteStdout} from './capture-stdout';
import {git} from './git-fixtures';
import {createSandbox, type Sandbox} from './sandbox';

const SID = '44444444-5555-4666-8777-888888888888';
const INBOX_TRAY = String.fromCodePoint(0x1f4e5);
const HEADER = 'justin-sdk session-start · ';
const RUN_TIMEOUT_MS = 60_000;

const sandboxes: Sandbox[] = [];
afterEach(() => {
  while (sandboxes.length > 0) sandboxes.pop()?.cleanup();
  setQuiet(false);
});

function sandbox(): string {
  const sb = createSandbox();
  sandboxes.push(sb);
  return sb.path;
}

function initRepoAt(root: string, files: Record<string, string>): string {
  mkdirSync(root, {recursive: true});
  git(root, ['init', '-q', '-b', 'main', '.']);
  git(root, ['config', 'user.email', 'test@example.com']);
  git(root, ['config', 'user.name', 'Test']);
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(dirname(full), {recursive: true});
    writeFileSync(full, content);
  }
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'init']);
  return root;
}

function promptsFixture(): string {
  return initRepoAt(join(sandbox(), 'prompts'), {
    'src/rules/alpha.md': '# Alpha\n\nALPHA_RULE',
    'src/rules/index.md': '@./alpha.md',
  });
}

const PROJECT_SETTINGS = `${JSON.stringify(
  {
    hooks: {
      UserPromptSubmit: [
        {hooks: [{command: REPO_STATE_HOOK_COMMAND, type: 'command'}]},
      ],
    },
  },
  null,
  2,
)}\n`;

/**
 * An enrolled repo whose first prompt is armed. With `ownRules`, it carries
 * its own rules artifact, so session-start sends Claude nothing at all.
 */
function enrolledRepo(prompts: string, ownRules: boolean): string {
  const repo = initRepoAt(join(sandbox(), 'repo'), {
    '.claude/settings.json': PROJECT_SETTINGS,
    'justin-sdk.config.json': `${JSON.stringify(
      {
        components: ownRules
          ? ['base-setup', 'critical-rules-setup']
          : ['base-setup'],
      },
      null,
      2,
    )}\n`,
    'package.json': `${JSON.stringify({name: 'fixture'}, null, 2)}\n`,
  });
  if (ownRules) {
    setQuiet(true);
    const outcome = refreshCriticalRulesArtifact(repo, {promptsDir: prompts});
    if (!refreshSucceeded(outcome)) {
      throw new Error(
        `fixture could not write the artifact: ${outcome.message}`,
      );
    }
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-qm', 'add rules artifact']);
  }
  return repo;
}

function unenrolledRepo(): string {
  return initRepoAt(join(sandbox(), 'plain'), {'README.md': 'x\n'});
}

interface Run {
  hookSpecificOutput: unknown;
  stdout: string;
  systemMessage: string;
  /** The run's JUSTIN_THREADS_STATE_DIR (home-base-ej8ag.5). */
  threadsDir?: string;
}

type CompactionStart = NonNullable<
  Parameters<typeof runSessionStart>[0]
>['compactionStart'];

type Addition = NonNullable<
  Parameters<typeof runSessionStart>[0]
>['compactAddition'];

const ADDS_NOTHING: Addition = () =>
  Promise.resolve({forClaude: null, forJustin: null});

function payloadFor(source: null | string): HookPayload {
  return {
    hook_event_name: 'SessionStart',
    session_id: SID,
    ...(source == null ? {} : {source}),
  };
}

/** One in-process session-start run, every state dir in a fresh sandbox. */
async function run(
  repo: string,
  prompts: string,
  options: {
    compactAddition?: Addition;
    compactionStart?: CompactionStart;
    payload: HookPayload | null;
    userLevel?: boolean;
  },
): Promise<Run> {
  const box = sandbox();
  const home = join(box, 'home');
  mkdirSync(join(home, '.claude'), {recursive: true});
  // The user-level prompt hook, so user-level mode arms the first prompt too.
  writeFileSync(
    join(home, '.claude', 'settings.json'),
    `${JSON.stringify({hooks: {UserPromptSubmit: [{hooks: [{command: USER_LEVEL_PROMPT_HOOK_COMMAND, type: 'command'}]}]}}, null, 2)}\n`,
  );
  const vars: Record<string, string> = {
    CLAUDE_CODE_REMOTE: '',
    CLAUDE_PROJECT_DIR: repo,
    HOME: home,
    JSDK_PRIME_PRETTIER: '0',
    JSDK_PROMPTS_DIR: prompts,
    JUSTIN_SDK_COMPACT_TRIAL: '',
    JUSTIN_SDK_COMPACT_TRIAL_OF: '',
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_THREADS_STATE_DIR: join(box, 'threads'),
    XDG_CONFIG_HOME: join(box, 'config'),
    XDG_STATE_HOME: join(box, 'state'),
  };
  const saved: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(vars)) {
    saved[key] = process.env[key];
    process.env[key] = value;
  }
  const out: string[] = [];
  const capture = captureWriteStdout((text) => out.push(text));
  try {
    await runSessionStart({
      ...(options.compactAddition != null
        ? {compactAddition: options.compactAddition}
        : {}),
      ...(options.compactionStart != null
        ? {compactionStart: options.compactionStart}
        : {}),
      cwd: repo,
      payload: options.payload,
      userLevel: options.userLevel === true,
    });
  } finally {
    capture.mockRestore();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  // Doctor prints how long it took; nothing else differs between runs.
  const stdout = out.join('').replace(/\[\d+ms\]/g, '[Nms]');
  if (stdout === '') {
    return {hookSpecificOutput: undefined, stdout, systemMessage: ''};
  }
  const parsed = JSON.parse(stdout) as {
    hookSpecificOutput?: unknown;
    systemMessage?: string;
  };
  return {
    hookSpecificOutput: parsed.hookSpecificOutput,
    stdout,
    systemMessage: parsed.systemMessage ?? '',
    threadsDir: vars.JUSTIN_THREADS_STATE_DIR,
  };
}

describe('session-start counts a compaction (home-base-ej8ag.5 I2, I6)', () => {
  test(
    'switch off in the repo: the real counter writes no starts file',
    async () => {
      const prompts = promptsFixture();
      const repo = enrolledRepo(prompts, false);
      const compact = await run(repo, prompts, {
        compactAddition: ADDS_NOTHING,
        payload: payloadFor('compact'),
      });
      expect(
        compact.systemMessage.startsWith(`\n${COMPACTION_DELIMITER}\n\n`),
      ).toBe(true);
      expect(compact.systemMessage).not.toContain('not counted');
      expect(
        existsSync(
          join(compact.threadsDir ?? '', 'compactions', `${SID}.starts.jsonl`),
        ),
      ).toBe(false);
    },
    RUN_TIMEOUT_MS,
  );

  test(
    'a counter that fails is one line for Justin, and session-start names no session (home-base-ej8ag.5.1 F2)',
    async () => {
      const prompts = promptsFixture();
      const repo = enrolledRepo(prompts, false);
      const compact = await run(repo, prompts, {
        compactAddition: ADDS_NOTHING,
        compactionStart: () =>
          Promise.resolve({
            forJustin: '⚠️ compaction: this compaction was not counted: disk',
          }),
        payload: payloadFor('compact'),
      });
      expect(
        compact.systemMessage.startsWith(`\n${COMPACTION_DELIMITER}\n\n`),
      ).toBe(true);
      expect(compact.systemMessage).toContain(
        '⚠️ compaction: this compaction was not counted: disk',
      );
      expect(compact.stdout).not.toContain('sessionTitle');
    },
    RUN_TIMEOUT_MS,
  );

  test(
    'a counter that throws never stops the start: one line, the delimiter, no name',
    async () => {
      const prompts = promptsFixture();
      const repo = enrolledRepo(prompts, false);
      const compact = await run(repo, prompts, {
        compactAddition: ADDS_NOTHING,
        compactionStart: () => Promise.reject(new Error('boom')),
        payload: payloadFor('compact'),
      });
      expect(
        compact.systemMessage.startsWith(`\n${COMPACTION_DELIMITER}\n\n`),
      ).toBe(true);
      expect(compact.systemMessage).toContain(
        '⚠️ compaction: this compaction was not counted: boom',
      );
      expect(JSON.stringify(compact.hookSpecificOutput ?? {})).not.toContain(
        'sessionTitle',
      );
    },
    RUN_TIMEOUT_MS,
  );
});

// home-base-ej8ag.5: an empty first line, so Claude Code's "SessionStart:compact
// says:" label sits on its own line above the delimiter (live run 20261203T080244Z).
const PREFIX = `\n${COMPACTION_DELIMITER}\n\n`;

describe('COMPACTION_DELIMITER', () => {
  test('is eight U+1F4E5 and nothing else', () => {
    expect([...COMPACTION_DELIMITER].map((c) => c.codePointAt(0))).toEqual(
      Array.from({length: 8}, () => 0x1f4e5),
    );
  });
});

describe('session-start on a compaction (home-base-ej8ag.4)', () => {
  test(
    'project mode: the delimiter, an empty line, then what it printed before; additionalContext is unchanged',
    async () => {
      const prompts = promptsFixture();
      const repo = enrolledRepo(prompts, false);
      const before = await run(repo, prompts, {payload: payloadFor('resume')});
      const compact = await run(repo, prompts, {
        compactAddition: ADDS_NOTHING,
        payload: payloadFor('compact'),
      });
      expect(before.systemMessage.startsWith(HEADER)).toBe(true);
      expect(compact.systemMessage).toBe(`${PREFIX}${before.systemMessage}`);
      const [label, first, second] = compact.systemMessage.split('\n');
      expect(label).toBe('');
      expect(first).toBe(COMPACTION_DELIMITER);
      expect(second).toBe('');
      // Rule text goes to Claude here, so additionalContext is present…
      expect(before.hookSpecificOutput).toBeDefined();
      // …and the compaction changes none of it.
      expect(compact.hookSpecificOutput).toEqual(before.hookSpecificOutput);
      expect(JSON.stringify(compact.hookSpecificOutput)).not.toContain(
        INBOX_TRAY,
      );
    },
    RUN_TIMEOUT_MS,
  );

  test(
    'project mode, nothing for Claude: additionalContext stays absent',
    async () => {
      const prompts = promptsFixture();
      const repo = enrolledRepo(prompts, true);
      const before = await run(repo, prompts, {payload: payloadFor('resume')});
      const compact = await run(repo, prompts, {
        compactAddition: ADDS_NOTHING,
        payload: payloadFor('compact'),
      });
      expect(before.hookSpecificOutput).toBeUndefined();
      expect(compact.hookSpecificOutput).toBeUndefined();
      expect(compact.systemMessage).toBe(`${PREFIX}${before.systemMessage}`);
    },
    RUN_TIMEOUT_MS,
  );

  test(
    'the delimiter prints even when the after-compaction context throws',
    async () => {
      const prompts = promptsFixture();
      const repo = enrolledRepo(prompts, false);
      const compact = await run(repo, prompts, {
        compactAddition: () => Promise.reject(new Error('no context today')),
        payload: payloadFor('compact'),
      });
      expect(compact.systemMessage.startsWith(`${PREFIX}${HEADER}`)).toBe(true);
      expect(compact.systemMessage).toContain(
        '⚠️ compaction: the after-compaction context could not be built: no context today',
      );
    },
    RUN_TIMEOUT_MS,
  );

  test(
    'what the compaction adds for Claude never carries the delimiter, and Justin sees it once',
    async () => {
      const prompts = promptsFixture();
      const repo = enrolledRepo(prompts, false);
      const before = await run(repo, prompts, {payload: payloadFor('resume')});
      const compact = await run(repo, prompts, {
        compactAddition: () =>
          Promise.resolve({
            forClaude: 'AFTER_COMPACTION_CONTEXT',
            forJustin: 'AFTER_COMPACTION_NOTE',
          }),
        payload: payloadFor('compact'),
      });
      const context = (
        compact.hookSpecificOutput as {additionalContext?: string} | undefined
      )?.additionalContext;
      const beforeContext = (
        before.hookSpecificOutput as {additionalContext?: string} | undefined
      )?.additionalContext;
      expect(context).toBe(
        `${beforeContext ?? ''}\n\nAFTER_COMPACTION_CONTEXT`,
      );
      expect(context).not.toContain(INBOX_TRAY);
      expect(compact.systemMessage.startsWith(`${PREFIX}${HEADER}`)).toBe(true);
      expect(compact.systemMessage.split(COMPACTION_DELIMITER)).toHaveLength(2);
      expect(compact.systemMessage).toContain('AFTER_COMPACTION_NOTE');
    },
    RUN_TIMEOUT_MS,
  );

  test(
    'other sources print no delimiter, and startup, resume, clear and no source print the same thing',
    async () => {
      const prompts = promptsFixture();
      const repo = enrolledRepo(prompts, false);
      const compact = await run(repo, prompts, {
        compactAddition: ADDS_NOTHING,
        payload: payloadFor('compact'),
      });
      expect(
        compact.systemMessage.startsWith(`\n${COMPACTION_DELIMITER}\n\n`),
      ).toBe(true);
      const withoutDelimiter = compact.systemMessage.slice(PREFIX.length);
      for (const source of ['startup', 'resume', 'clear', null]) {
        const other = await run(repo, prompts, {payload: payloadFor(source)});
        expect(other.stdout).not.toContain(INBOX_TRAY);
        expect(other.systemMessage.startsWith(HEADER)).toBe(true);
        expect(other.systemMessage).toBe(withoutDelimiter);
        expect(other.hookSpecificOutput).toEqual(compact.hookSpecificOutput);
      }
      // No payload at all (a hand-typed run): nothing is armed, so its header
      // differs; it carries no delimiter either.
      const none = await run(repo, prompts, {payload: null});
      expect(none.stdout).not.toContain(INBOX_TRAY);
      expect(none.systemMessage.startsWith(HEADER)).toBe(true);
    },
    RUN_TIMEOUT_MS * 2,
  );

  test(
    'user-level mode in an unenrolled repo: the delimiter, then what it printed before',
    async () => {
      const prompts = promptsFixture();
      const repo = unenrolledRepo();
      const before = await run(repo, prompts, {
        payload: payloadFor('resume'),
        userLevel: true,
      });
      const compact = await run(repo, prompts, {
        payload: payloadFor('compact'),
        userLevel: true,
      });
      expect(before.systemMessage.startsWith(HEADER)).toBe(true);
      expect(compact.systemMessage).toBe(`${PREFIX}${before.systemMessage}`);
      expect(before.hookSpecificOutput).toBeDefined();
      expect(compact.hookSpecificOutput).toEqual(before.hookSpecificOutput);
    },
    RUN_TIMEOUT_MS,
  );

  test(
    'user-level mode in an enrolled repo stays silent on a compaction',
    async () => {
      const prompts = promptsFixture();
      const repo = enrolledRepo(prompts, false);
      const compact = await run(repo, prompts, {
        payload: payloadFor('compact'),
        userLevel: true,
      });
      expect(compact.stdout).toBe('');
    },
    RUN_TIMEOUT_MS,
  );
});
