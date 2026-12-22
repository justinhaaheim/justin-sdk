/**
 * Sessions with no session bead on the dashboard (epic home-base-j8q3e.1
 * design D6; home-base-j8q3e.1.2). Two layers:
 *
 *  - PURE: `untrackedVerdict` over a fixture session — one test per evidence
 *    kind of D6 (unmerged branch, uncommitted files, working, out of context,
 *    an open blocking old-report question), the one-liner, and rule 10 for an
 *    unreadable checkout or a failed git call (critical rule 7).
 *  - END TO END: `readInbox` over real git repos under a fixture ~/Dev, real
 *    transcripts, a real session bead (br) and a fixture old-report export —
 *    discovery, exclusion of the tracked session, sessions outside the dev
 *    root, subagent transcripts, and the JSON.
 *
 * NEGATIVE CONTROLS: recorded in home-base-j8q3e.1.2's notes.
 */

import type {
  LiveSurface,
  PaneLookup,
  UnplacedKind,
} from '../src/thread/pane-join';
import type {UntrackedSession} from '../src/thread/session-untracked';
import type {Sandbox} from './sandbox';

import {afterAll, beforeAll, describe, expect, test} from 'bun:test';
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'fs';
import {dirname, join} from 'path';
import {stripVTControlCharacters} from 'util';

import {runBr} from '../src/beads/br';
import {PLAIN_STYLE} from '../src/cli-style';
import {messageLogPath} from '../src/thread/archive';
import {focusCommandOf} from '../src/thread/focus-command';
import {serializeMessageLine} from '../src/thread/message-log';
import {lookupPanes as realLookupPanes} from '../src/thread/pane-join';
import {ensureSessionBead} from '../src/thread/session-bead';
import {
  paneCommandOf,
  paneFactOf,
  paneLineParts,
} from '../src/thread/session-card';
import {
  BEFORE_RESTART_FACT_LABEL,
  inboxJson,
  type InboxRead,
  readInbox,
  renderBeforeRestartInbox,
  renderInbox,
} from '../src/thread/session-inbox';
import {
  attributeUncommitted,
  measured,
  uncommittedFromPorcelain,
  unmeasured,
} from '../src/thread/session-model';
import {
  untrackedAge,
  untrackedCard,
  untrackedLine,
  untrackedVerdict,
} from '../src/thread/session-untracked';
import {addLinkedWorktree, git, initRepo, write} from './git-fixtures';
import {needBr} from './pinned-br';
import {createSandbox} from './sandbox';

const NOW = new Date('2030-01-01T12:00:00.000Z');
const t = (hhmm: string): string => `2030-01-01T${hhmm}:00.000Z`;

/** No pane lookup (j8q3e.7 D6): every card says its pane is unknown. */
const NO_PANES: PaneLookup = {ok: false, reason: 'not looked up in this test'};
/** A lookup whose status-line source found nothing left to place. */
const NO_UNPLACED: Extract<PaneLookup, {ok: true}>['statusLine'] = {
  failure: null,
  unknownSessions: new Map(),
  unplaced: [],
};

// ---------------------------------------------------------------------------
// Pure: the verdict
// ---------------------------------------------------------------------------

function fixture(over: Partial<UntrackedSession> = {}): UntrackedSession {
  return {
    checkout: '/dev/alpha',
    contextTokens: measured(40_000),
    dirt: null,
    firstMessage: 'Speed up the importer',
    firstMessageAt: t('09:00'),
    git: {
      aheadOfDefault: measured(0),
      branch: measured('main'),
      defaultBranch: measured('main'),
      localDefaultBehind: measured(null),
      merged: measured('isDefault'),
      uncommitted: measured([]),
      unpushed: measured({kind: 'noUpstream'}),
    },
    helpers: measured([]),
    lastActivityAt: measured(t('10:00')),
    lastMessage: 'thanks',
    lastReply: 'The importer now streams rows.',
    messagesFrom: 'transcript',
    oldReport: measured(null),
    repo: 'alpha',
    repoResolvedBy: 'git',
    repoRoot: '/dev/alpha',
    repoTag: 'ALPHA',
    resume: "cd '/dev/alpha' && claude --resume s-1",
    scannedLastAt: t('10:00'),
    sessionId: 's-1',
    testDataMarker: false,
    transcriptPath: '/projects/-dev-alpha/s-1.jsonl',
    transcriptTouchedAt: null,
    wrapUpAt: 150_000,
    ...over,
  };
}

const RESUME = "cd '/dev/alpha' && claude --resume s-1";

describe('F4: the age says when the transcript was last written to', () => {
  const daysAgo = new Date(NOW.getTime() - 3 * 24 * 3600_000).toISOString();
  const hoursAgo = new Date(NOW.getTime() - 2 * 3600_000).toISOString();
  test('[NC-touched] last message 3 days old, last record 2 hours old: the age says both', () => {
    const session = fixture({
      lastActivityAt: measured(daysAgo),
      scannedLastAt: daysAgo,
      transcriptTouchedAt: hoursAgo,
    });
    const age = untrackedAge(session, NOW);
    expect(age).toContain('; transcript touched ');
    expect(age?.startsWith('3 days ago')).toBe(true);
  });
  test('a record within a day of the last message: the age alone', () => {
    const session = fixture({
      lastActivityAt: measured(daysAgo),
      scannedLastAt: daysAgo,
      transcriptTouchedAt: daysAgo,
    });
    expect(untrackedAge(session, NOW)).not.toContain('transcript touched');
  });
});

describe('D6 verdict: one line when nothing open is found', () => {
  test('a stopped session on a clean default branch is one line, "no request recorded" (j8q3e.7 D4)', () => {
    const session = fixture();
    const verdict = untrackedVerdict(session, NOW);
    expect(verdict).toEqual({
      action: {
        command: RESUME,
        rule: null,
        text: 'Read Claude\'s last reply: "The importer now streams rows."',
      },
      display: 'line',
      evidence: [],
      unmeasured: [],
    });
    const card = untrackedCard(session, verdict, NOW, NO_PANES);
    expect(
      untrackedLine(
        card,
        session.firstMessage,
        focusCommandOf(session.sessionId, {kind: 'notFound', reason: 'x'}),
      ),
    ).toBe(
      '❔ [ALPHA] Speed up the importer (2 hours ago) · no request recorded; whether it is finished is unknown',
    );
    expect(card.section).toBe('notTracked');
  });

  test('open questions in its old report that are not blocking are not evidence', () => {
    const verdict = untrackedVerdict(
      fixture({
        oldReport: measured({
          blockingAsks: 0,
          openAsks: 3,
          threadId: 'th-1',
          title: 'Importer speed-up',
        }),
      }),
      NOW,
    );
    expect(verdict.display).toBe('line');
  });
});

describe('D6 verdict: a full card for each kind of evidence of open work', () => {
  test('a branch not merged into the default branch: full card, rule 6 merge', () => {
    const verdict = untrackedVerdict(
      fixture({
        git: {
          ...fixture().git,
          aheadOfDefault: measured(3),
          branch: measured('feature'),
          merged: measured('notMerged'),
        },
      }),
      NOW,
    );
    expect(verdict.display).toBe('card');
    expect(verdict.evidence).toEqual(['unmerged']);
    expect(verdict.action).toEqual({
      command: null,
      rule: 6,
      text: 'Land it: merge feature into main (3 commits)',
    });
  });

  test('uncommitted files in its checkout: full card, rule 6 commit', () => {
    const verdict = untrackedVerdict(
      fixture({
        git: {...fixture().git, uncommitted: measured(['a.ts', 'b.ts'])},
      }),
      NOW,
    );
    expect(verdict.display).toBe('card');
    expect(verdict.evidence).toEqual(['uncommitted']);
    expect(verdict.action).toEqual({
      command: null,
      rule: 6,
      text: 'Land it: commit the 2 uncommitted files on main',
    });
  });

  test('working now (last record a minute ago): full card, rule 2', () => {
    const verdict = untrackedVerdict(
      fixture({lastActivityAt: measured('2030-01-01T11:59:00.000Z')}),
      NOW,
    );
    expect(verdict.display).toBe('card');
    expect(verdict.evidence).toEqual(['working']);
    expect(verdict.action).toEqual({
      command: null,
      rule: 2,
      text: 'Nothing yet. Claude is working.',
    });
  });

  test('out of context (context at or above wrapUpAt): full card, rule 4', () => {
    const verdict = untrackedVerdict(
      fixture({contextTokens: measured(150_000)}),
      NOW,
    );
    expect(verdict.display).toBe('card');
    expect(verdict.evidence).toEqual(['outOfContext']);
    expect(verdict.action).toEqual({
      command: RESUME,
      rule: 4,
      text: 'Resume it and ask Claude for a handoff:',
    });
    // No threshold configured is a real answer: not out of context.
    expect(
      untrackedVerdict(
        fixture({contextTokens: measured(150_000), wrapUpAt: null}),
        NOW,
      ).display,
    ).toBe('line');
    const session = fixture({contextTokens: measured(150_000)});
    expect(
      untrackedCard(session, untrackedVerdict(session, NOW), NOW, NO_PANES)
        .status,
    ).toBe('🧯 Past wind-down notice (not tracked: it has no session bead)');
  });

  // home-base-o5atv.3 O2: out of context never displaces work waiting to land.
  test('out of context AND a branch not merged: rule 6 merge, and the card never says out of context', () => {
    const session = fixture({
      contextTokens: measured(160_000),
      git: {
        ...fixture().git,
        aheadOfDefault: measured(3),
        branch: measured('feature'),
        merged: measured('notMerged'),
      },
    });
    const verdict = untrackedVerdict(session, NOW);
    expect(verdict.display).toBe('card');
    expect(verdict.evidence).toEqual(['outOfContext', 'unmerged']);
    expect(verdict.action).toEqual({
      command: null,
      rule: 6,
      text: 'Land it: merge feature into main (3 commits)',
    });
    expect(untrackedCard(session, verdict, NOW, NO_PANES).status).not.toContain(
      'Past wind-down notice',
    );
  });

  test('out of context AND its own uncommitted files: rule 6 commit', () => {
    const verdict = untrackedVerdict(
      fixture({
        contextTokens: measured(160_000),
        git: {...fixture().git, uncommitted: measured(['a.ts'])},
      }),
      NOW,
    );
    expect(verdict.action).toEqual({
      command: null,
      rule: 6,
      text: 'Land it: commit the 1 uncommitted file on main',
    });
  });

  test('out of context AND a fact unmeasured: rule 10, and the card never says out of context', () => {
    const session = fixture({
      contextTokens: measured(160_000),
      git: {...fixture().git, merged: unmeasured('git merge-base failed')},
    });
    const verdict = untrackedVerdict(session, NOW);
    expect(verdict.action.rule).toBe(10);
    expect(untrackedCard(session, verdict, NOW, NO_PANES).status).not.toContain(
      'Past wind-down notice',
    );
  });

  test('an open blocking question in its old report: full card, read the last reply', () => {
    const session = fixture({
      oldReport: measured({
        blockingAsks: 1,
        openAsks: 2,
        threadId: 'th-1',
        title: 'Importer speed-up',
      }),
    });
    const verdict = untrackedVerdict(session, NOW);
    expect(verdict.display).toBe('card');
    expect(verdict.evidence).toEqual(['blockingAsks']);
    expect(verdict.action.rule).toBeNull();
    expect(verdict.action.text).toBe(
      'Read Claude\'s last reply: "The importer now streams rows."',
    );
    const card = untrackedCard(session, verdict, NOW, NO_PANES);
    expect(card.facts).toContainEqual({
      label: 'Old report',
      value: '2 open questions, 1 blocking (thread th-1)',
    });
    expect(card.title).toBe('Importer speed-up');
  });
});

describe('D6 verdict: what could not be measured is rule 10, never one line (critical rule 7)', () => {
  test('an unreadable checkout: full card, "Check it by hand" with the reason', () => {
    const reason = 'checkout unreadable: /dev/gone no longer exists';
    const session = fixture({
      git: {
        aheadOfDefault: unmeasured(reason),
        branch: unmeasured(reason),
        defaultBranch: unmeasured(reason),
        localDefaultBehind: unmeasured(reason),
        merged: unmeasured(reason),
        uncommitted: unmeasured(reason),
        unpushed: unmeasured(reason),
      },
    });
    const verdict = untrackedVerdict(session, NOW);
    expect(verdict.display).toBe('card');
    expect(verdict.unmeasured).toEqual([reason]);
    expect(verdict.action).toEqual({
      command: RESUME,
      rule: 10,
      text: `Check it by hand: ${reason}`,
    });
    expect(untrackedCard(session, verdict, NOW, NO_PANES).facts).toEqual([
      {label: 'Checkout', value: '⚠️ /dev/gone no longer exists'},
    ]);
  });

  test('a failed git call: full card, rule 10', () => {
    const reason =
      'git merge-base --is-ancestor feature main exited 128: fatal: bad object';
    const verdict = untrackedVerdict(
      fixture({git: {...fixture().git, merged: unmeasured(reason)}}),
      NOW,
    );
    expect(verdict.display).toBe('card');
    expect(verdict.action.rule).toBe(10);
    expect(verdict.action.text).toContain('exited 128');
  });

  test('rule 10 comes before every other rule, working included', () => {
    const verdict = untrackedVerdict(
      fixture({
        git: {...fixture().git, uncommitted: unmeasured('git status failed')},
        lastActivityAt: measured('2030-01-01T11:59:00.000Z'),
      }),
      NOW,
    );
    expect(verdict.action.rule).toBe(10);
  });

  test('j8q3e.6 AC5: uncommitted files that could not be attributed, alone, are rule 10 with the reason on the Uncommitted line', async () => {
    const shared = {
      aheadOfDefault: measured(0),
      branch: measured('main'),
      commonDir: '/dev/alpha/.git',
      defaultBranch: measured('main'),
      kind: 'measured' as const,
      localDefaultBehind: measured(null),
      merged: measured('isDefault' as const),
      repo: 'alpha',
      top: '/dev/alpha',
      uncommitted: measured(['a.ts']),
      unpushed: measured({kind: 'noUpstream' as const}),
      worktree: measured({kind: 'primary' as const}),
    };
    const dirt = await attributeUncommitted({
      cache: null,
      readWrites: () => ({ok: false, reason: 'could not read t.jsonl: EACCES'}),
      shared,
      transcript: {ok: true, path: '/projects/t.jsonl'},
    });
    const reason =
      'the uncommitted files in /dev/alpha could not be attributed to this session: could not read t.jsonl: EACCES';
    expect(dirt).toEqual({
      checkout: ['a.ts'],
      own: {ok: false, reason},
      top: '/dev/alpha',
    });
    const session = fixture({
      dirt,
      git: {...fixture().git, uncommitted: unmeasured(reason)},
    });
    const verdict = untrackedVerdict(session, NOW);
    expect(verdict.action).toEqual({
      command: RESUME,
      rule: 10,
      text: `Check it by hand: ${reason}`,
    });
    expect(untrackedCard(session, verdict, NOW, NO_PANES).facts).toContainEqual(
      {label: 'Uncommitted', value: `unknown (${reason})`},
    );
  });

  test('unknown last activity, or old reports that could not be read, are rule 10 too', () => {
    expect(
      untrackedVerdict(
        fixture({lastActivityAt: unmeasured('could not read the transcript')}),
        NOW,
      ).action.rule,
    ).toBe(10);
    expect(
      untrackedVerdict(
        fixture({oldReport: unmeasured('could not read issues.jsonl')}),
        NOW,
      ).action.rule,
    ).toBe(10);
  });
});

// ---------------------------------------------------------------------------
// End to end: readInbox over a fixture ~/Dev
// ---------------------------------------------------------------------------

let sb: Sandbox;
let env: Record<string, string | undefined>;
let devRoot: string;
let alpha: string;
let beta: string;
let trunk: string;
let feature: string;
let goneWorktree: string;
let elsewhere: string;

function sid(n: number): string {
  return `2c0d0000-1111-4222-8333-${String(n).padStart(12, '0')}`;
}

function writeFile(path: string, text: string): void {
  mkdirSync(dirname(path), {recursive: true});
  writeFileSync(path, text);
}

/**
 * A transcript for session `n`, run in `cwd`, dated so the window holds it.
 * `between` goes between the user record and the last reply (tool_use
 * records: `toolUse` builds them).
 */
function transcript(
  n: number,
  cwd: string,
  first: string,
  reply: string,
  lastAt: string,
  between: object[] = [],
  root: string = sb.path,
): string {
  const id = sid(n);
  const path = join(
    root,
    'projects',
    cwd.replace(/[^a-zA-Z0-9]/g, '-'),
    `${id}.jsonl`,
  );
  writeFile(
    path,
    `${[
      {
        cwd,
        entrypoint: 'cli',
        message: {content: first, role: 'user'},
        sessionId: id,
        timestamp: t('09:00'),
        type: 'user',
        uuid: `${id}-u`,
      },
      ...between,
      {
        cwd,
        message: {
          content: [{text: reply, type: 'text'}],
          role: 'assistant',
          usage: {
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 1000,
            input_tokens: 10,
          },
        },
        sessionId: id,
        timestamp: lastAt,
        type: 'assistant',
        uuid: `${id}-a`,
      },
    ]
      .map((record) => JSON.stringify(record))
      .join('\n')}\n`,
  );
  // Discovery skips a file whose mtime is older than the window (backfill's
  // pre-filter), and the window here is in 2030.
  utimesSync(path, NOW, NOW);
  return id;
}

let toolIds = 0;

/** An assistant record with one tool_use (j8q3e.6 D1's write evidence). */
function toolUse(
  name: 'Bash' | 'Edit' | 'MultiEdit' | 'NotebookEdit' | 'Write',
  input: Record<string, unknown>,
  at: string,
): object {
  toolIds += 1;
  return {
    message: {
      content: [{id: `toolu_${toolIds}`, input, name, type: 'tool_use'}],
      role: 'assistant',
    },
    timestamp: at,
    type: 'assistant',
  };
}

beforeAll(() => {
  needBr();
  sb = createSandbox();
  devRoot = join(sb.path, 'Dev');
  const xdg = join(sb.path, 'xdg');
  writeFile(
    join(xdg, 'justin-sdk', 'config.json'),
    JSON.stringify({
      componentConfig: {thread: {enabled: true, sessionBeads: true}},
    }),
  );
  env = {
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_THREADS_REPO_DIR: join(sb.path, 'threads'),
    JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state'),
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'projects'),
    XDG_CONFIG_HOME: xdg,
  };
  // A real repo commits `.claude/worktrees/` to .gitignore (home-base
  // CLAUDE.md); without it the linked worktrees below are untracked files of
  // alpha's main checkout.
  alpha = initRepo(sb, 'Dev/alpha', {
    '.gitignore': '.claude/worktrees/\n',
    'README.md': '# a\n',
  });
  beta = initRepo(sb, 'Dev/beta', {'README.md': '# b\n'});
  trunk = initRepo(sb, 'Dev/trunk', {'README.md': '# t\n'});
  git(trunk, ['branch', '-m', 'main', 'trunk']);
  elsewhere = initRepo(sb, 'elsewhere/probe', {'README.md': '# p\n'});
  feature = addLinkedWorktree(
    alpha,
    join(alpha, '.claude', 'worktrees', 'feature'),
    'feature',
  );
  write(feature, 'feature.ts', 'export const x = 1;\n');
  git(feature, ['add', '-A']);
  git(feature, ['commit', '-qm', 'feature work']);
  goneWorktree = addLinkedWorktree(
    alpha,
    join(alpha, '.claude', 'worktrees', 'gone'),
    'gone-branch',
  );
  write(beta, 'draft.md', 'not committed\n');
  const init = runBr(alpha, ['init', '--prefix', 'u', '-q']);
  if (!init.ok) throw new Error(`br init: ${init.reason ?? '?'}`);

  // 1 one line: alpha main, clean, stopped two hours ago
  transcript(
    1,
    alpha,
    'What does the importer do?',
    'It reads rows.',
    t('10:00'),
  );
  // 2 unmerged: the feature worktree, one commit main lacks
  transcript(2, feature, 'Build the feature', 'Built it.', t('09:30'));
  // 3 uncommitted: beta has a file not committed, which session 3 wrote
  // (j8q3e.6: only its own writes count); its message log says more
  const s3 = transcript(3, beta, 'Draft the notes', 'Drafted.', t('09:20'), [
    toolUse(
      'Write',
      {content: 'not committed\n', file_path: join(beta, 'draft.md')},
      t('09:10'),
    ),
  ]);
  writeFile(
    messageLogPath(s3, env),
    [
      serializeMessageLine({
        at: t('09:00'),
        cwd: beta,
        event: 'UserPromptSubmit',
        role: 'user',
        text: 'Draft the release notes (from the log)',
      }),
      serializeMessageLine({
        at: t('09:20'),
        cwd: beta,
        event: 'Stop',
        role: 'assistant',
        text: 'Drafted them in draft.md.',
      }),
    ].join(''),
  );
  // 4 working: alpha main, last record a minute ago
  transcript(4, alpha, 'Refactor the parser', 'Working on it.', t('11:59'));
  // 5 blocking old-report question: alpha main, clean
  const s5 = transcript(5, alpha, 'Pick a bucket', 'Which bucket?', t('08:00'));
  writeFile(
    join(sb.path, 'threads', '.beads', 'issues.jsonl'),
    `${[
      {
        id: 'th-1',
        issue_type: 'thread',
        metadata: {sessionId: s5},
        status: 'open',
        title: 'Export bucket choice',
      },
      {
        dependencies: [
          {depends_on_id: 'th-1', issue_id: 'th-1.1', type: 'parent-child'},
        ],
        id: 'th-1.1',
        issue_type: 'ask',
        metadata: {priority: 0, threadId: 'th-1'},
        priority: 0,
        status: 'open',
        title: 'Which bucket?',
      },
    ]
      .map((row) => JSON.stringify(row))
      .join('\n')}\n`,
  );
  // 6 unreadable checkout: its worktree was removed after it ran
  transcript(6, goneWorktree, 'Try the gone idea', 'Tried.', t('07:00'));
  rmSync(goneWorktree, {force: true, recursive: true});
  // 7 failed git measurement: trunk has no main and no origin/HEAD
  transcript(7, trunk, 'Tidy the trunk repo', 'Tidied.', t('06:00'));
  // 8 outside the dev root (a test probe in a temp directory)
  transcript(8, elsewhere, 'Probe something', 'Probed.', t('05:00'));
  // 9 tracked: a session bead in the index, so never Not tracked
  const s9 = transcript(9, alpha, 'Tracked work', 'Done.', t('04:00'));
  const filed = ensureSessionBead({
    cwd: alpha,
    env: {...env, CLAUDE_CODE_SESSION_ID: s9},
    firstPrompt: {at: t('04:00'), text: 'Tracked work'},
    now: new Date(t('04:00')),
    sessionId: s9,
  });
  if (filed.kind !== 'created') throw new Error(filed.detail);
  // 10 a subagent of session 1: never a session of its own
  const subagent = join(
    sb.path,
    'projects',
    alpha.replace(/[^a-zA-Z0-9]/g, '-'),
    sid(1),
    'subagents',
    'agent-abc.jsonl',
  );
  writeFile(
    subagent,
    `${JSON.stringify({
      cwd: alpha,
      isSidechain: true,
      message: {content: 'Subagent prompt', role: 'user'},
      sessionId: sid(1),
      timestamp: t('09:59'),
      type: 'user',
    })}\n`,
  );
  utimesSync(subagent, NOW, NOW);
});

afterAll(() => {
  sb.cleanup();
});

async function read(
  lookupPanes?: () => Promise<PaneLookup>,
): Promise<InboxRead> {
  const result = await readInbox({
    cwd: alpha,
    days: 30,
    devRoot,
    env,
    // home-base-zoaly D1: a fixed root, so the Pane lines are exact.
    focusRoot: {kind: 'found', root: '/Users/x/Dev/hb'},
    lookupPanes,
    now: NOW,
    repo: null,
  });
  if (result.kind !== 'read') throw new Error(result.reason);
  return result.read;
}

function rowOf(r: InboxRead, n: number) {
  return r.rows.filter((row) => row.sessionId === sid(n));
}

describe('thread inbox lists every session under the dev root (D6, end to end)', () => {
  test('each untracked session is listed once, under Not tracked, as a card or one line by its evidence', async () => {
    const r = await read();
    const shape = (n: number) =>
      rowOf(r, n).map((row) => ({
        display: row.display,
        evidence: row.untracked?.verdict.evidence ?? null,
        rule: row.card.action.rule,
        section: row.section,
        tracked: row.tracked,
      }));
    expect({
      blocking: shape(5),
      failedGit: shape(7),
      gone: shape(6),
      oneLine: shape(1),
      uncommitted: shape(3),
      unmerged: shape(2),
      working: shape(4),
    }).toEqual({
      blocking: [
        {
          display: 'card',
          evidence: ['blockingAsks'],
          rule: null,
          section: 'notTracked',
          tracked: false,
        },
      ],
      failedGit: [
        {
          display: 'card',
          evidence: [],
          rule: 10,
          section: 'notTracked',
          tracked: false,
        },
      ],
      gone: [
        {
          display: 'card',
          evidence: [],
          rule: 10,
          section: 'notTracked',
          tracked: false,
        },
      ],
      oneLine: [
        {
          display: 'line',
          evidence: [],
          rule: null,
          section: 'notTracked',
          tracked: false,
        },
      ],
      uncommitted: [
        {
          display: 'card',
          evidence: ['uncommitted'],
          rule: 6,
          section: 'notTracked',
          tracked: false,
        },
      ],
      unmerged: [
        {
          display: 'card',
          evidence: ['unmerged'],
          rule: 6,
          section: 'notTracked',
          tracked: false,
        },
      ],
      working: [
        {
          display: 'card',
          evidence: ['working'],
          rule: 2,
          section: 'notTracked',
          tracked: false,
        },
      ],
    });
  });

  test('the words: rule 6 names the branch and commits, rule 10 the reason, and the message log wins over the transcript', async () => {
    const r = await read();
    expect(rowOf(r, 2)[0]?.card.action.text).toBe(
      'Land it: merge feature into main (1 commit)',
    );
    expect(rowOf(r, 6)[0]?.card.action.text).toMatch(
      /^Check it by hand: checkout unreadable: .*\/Dev\/alpha\/\.claude\/worktrees\/gone no longer exists$/,
    );
    expect(rowOf(r, 7)[0]?.card.action.text).toContain('no default branch');
    expect(rowOf(r, 3)[0]?.card.youAsked).toEqual({
      firstMessage: 'Draft the release notes (from the log)',
      kind: 'untracked',
    });
    expect(rowOf(r, 3)[0]?.untracked?.session.messagesFrom).toBe('messageLog');
    expect(rowOf(r, 6)[0]?.repo).toBe('alpha');
    expect(rowOf(r, 2)[0]?.repo).toBe('alpha');
  });

  test('a session with a session bead appears once, tracked, never under Not tracked', async () => {
    const r = await read();
    const rows = rowOf(r, 9);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.tracked).toBe(true);
    expect(rows[0]?.section).not.toBe('notTracked');
  });

  test('a session outside the dev root is not listed but counted; a subagent transcript is never a session', async () => {
    const r = await read();
    expect(rowOf(r, 8)).toHaveLength(0);
    expect(r.untracked.outsideRoot).toEqual({directories: 1, sessions: 1});
    expect(rowOf(r, 1)).toHaveLength(1);
    expect(
      r.rows.filter(
        (row) =>
          row.untracked?.session.transcriptPath.includes('/subagents/') ===
          true,
      ),
    ).toEqual([]);
    expect(r.rows.map((row) => row.sessionId).sort()).toEqual(
      [1, 2, 3, 4, 5, 6, 7, 9].map(sid).sort(),
    );
  });

  test('--json carries tracked false, the display, the evidence and the facts', async () => {
    const r = await read();
    const json = inboxJson(r) as {
      sessions: Record<string, unknown>[];
      untracked: {oldReports: unknown; outsideRoot: unknown};
    };
    const one = json.sessions.find((entry) => entry.sessionId === sid(1));
    expect(one).toMatchObject({
      display: 'line',
      section: 'notTracked',
      sessionBeadId: null,
      tracked: false,
      untracked: {
        checkout: alpha,
        evidence: [],
        firstMessage: 'What does the importer do?',
        lastReply: 'It reads rows.',
        line: '❔ [ALPHA] What does the importer do? (2 hours ago) · no request recorded; whether it is finished is unknown',
        messagesFrom: 'transcript',
        oldReport: {ok: true, value: null},
        repo: 'alpha',
        repoRoot: alpha,
        unmeasured: [],
      },
    });
    expect(
      json.sessions.find((entry) => entry.sessionId === sid(9))?.tracked,
    ).toBe(true);
    expect(json.untracked.oldReports).toMatchObject({
      corrupt: [],
      kind: 'read',
      sessions: 1,
    });
  });

  test('the printed inbox counts Not tracked in the summary and prints the one-liner', async () => {
    const r = await read();
    const text = renderInbox(r, {
      all: false,
      days: 30,
      now: NOW,
      order: 'recent',
      style: PLAIN_STYLE,
      timeZone: 'UTC',
    });
    expect(text).toContain(
      '- **❔ Not tracked:** 7 (6 with something open or unreadable, 1 with no request recorded)',
    );
    expect(text).toContain(
      '❔ [ALPHA] What does the importer do? (2 hours ago) · no request recorded; whether it is finished is unknown',
    );
    expect(text).toContain(
      'outside <dev> is not listed'.replace(
        '<dev>',
        devRoot.replace(process.env.HOME ?? '', '~'),
      ),
    );
  });
});

// ---------------------------------------------------------------------------
// j8q3e.7 D7/D8: the Pane line and the open-panes count (end to end)
// ---------------------------------------------------------------------------

describe('every card shows its pane from the live join (j8q3e.7, end to end)', () => {
  const live = (
    statusLine: Extract<PaneLookup, {ok: true}>['statusLine'] = NO_UNPLACED,
  ): (() => Promise<PaneLookup>) => {
    return () =>
      Promise.resolve({
        bySession: new Map([
          [
            sid(1),
            {source: 'hook-store', surfaceId: 'SF-1', workspaceId: 'WS-1'},
          ],
          // j8q3e.17 D2: a status-line pane prints the same way.
          [
            sid(2),
            {source: 'status-line', surfaceId: 'SF-2', workspaceId: 'WS-2'},
          ],
          [
            sid(9),
            {source: 'hook-store', surfaceId: 'SF-9', workspaceId: 'WS-9'},
          ],
        ]),
        ok: true,
        statusLine,
      });
  };

  test('a live pane prints its focus command on cards and lines (home-base-zoaly D4), and card.pane keeps select-workspace (F6); no pane says "none found by the pid/tty join or the status line"', async () => {
    const r = await read(live());
    const text = renderInbox(r, {
      all: false,
      days: 30,
      now: NOW,
      order: 'recent',
      style: PLAIN_STYLE,
      timeZone: 'UTC',
    });
    // An untracked full card (session 2) and a tracked one (session 9).
    expect(rowOf(r, 2)[0]?.card.paneFact).toEqual({
      kind: 'live',
      surfaceId: 'SF-2',
      workspaceId: 'WS-2',
    });
    expect(rowOf(r, 2)[0]?.card.pane).toBe(
      'cmux select-workspace --workspace WS-2',
    );
    expect(text).toContain(
      '- **Pane:** `bun run --cwd /Users/x/Dev/hb justin-sdk thread focus ' +
        sid(2) +
        '`',
    );
    expect(rowOf(r, 9)[0]?.card.paneFact.kind).toBe('live');
    // The one-liner (session 1) names its pane.
    expect(text).toContain(
      '❔ [ALPHA] What does the importer do? (2 hours ago) · no request recorded; whether it is finished is unknown · Pane: bun run --cwd /Users/x/Dev/hb justin-sdk thread focus ' +
        sid(1),
    );
    // A session the join did not find (session 4).
    expect(rowOf(r, 4)[0]?.card.paneFact).toEqual({kind: 'none'});
    expect(rowOf(r, 4)[0]?.card.pane).toBeNull();
    expect(text).toContain(
      '- **Pane:** none found by the pid/tty join or the status line',
    );
    // D8: untracked sessions 1 and 2 have live panes; tracked 9 is not counted.
    expect(text).toContain('- **🪟 Open panes with no request record:** 2');
    // Every Claude pane was placed, so no unplaced-panes line.
    expect(text).not.toContain('Claude panes no source could place');
    expect(inboxJson(r)).toMatchObject({
      openPanesWithoutRequest: {count: 2, ok: true},
      panes: {ok: true, sessions: 3, statusLineSessions: 1, unplaced: []},
    });
  });

  test('j8q3e.17 D3: a session whose pane screen could not be read is unknown, never none; the unplaced panes are counted', async () => {
    const pane = (ref: number, kind: UnplacedKind, detail: string) => ({
      detail,
      fileSessionId: null,
      kind,
      screenSessionId: null,
      surface: {
        id: `SF-${ref}`,
        paneRef: `pane:${ref}`,
        ref: `surface:${ref}`,
        title: null,
        tty: `ttys${ref}`,
        type: 'terminal',
        workspaceId: 'WS-X',
        workspaceRef: 'workspace:1',
        workspaceTitle: null,
      },
    });
    const why =
      "the screen of surface:40, where cmux's session file puts it, could not be read";
    const r = await read(
      live({
        failure: null,
        unknownSessions: new Map([[sid(4), why]]),
        unplaced: [
          pane(40, 'unreadableScreen', 'cmux could not read the screen: x'),
          pane(41, 'unconfirmedId', 'the status line shows a, but b'),
          pane(42, 'unconfirmedId', 'the status line shows c, but d'),
        ],
      }),
    );
    const text = renderInbox(r, {
      all: false,
      days: 30,
      now: NOW,
      order: 'recent',
      style: PLAIN_STYLE,
      timeZone: 'UTC',
    });
    expect(rowOf(r, 4)[0]?.card.paneFact).toEqual({
      kind: 'unknown',
      reason: `the pid/tty join found none, and the status line could not be checked: ${why}`,
      recorded: null,
    });
    expect(text).toContain(
      `- **Pane:** unknown (the pid/tty join found none, and the status line could not be checked: ${why})`,
    );
    expect(text).toContain(
      "- **🪟 Claude panes no source could place:** 3: 2 with an id cmux's session file does not confirm, 1 whose screen could not be read",
    );
  });

  test('j8q3e.17 D3: a session file that cannot be read makes every unplaced session unknown, never none', async () => {
    const failure =
      'cmux session file: no cmux session file at /x/session.json';
    const r = await read(
      live({failure, unknownSessions: new Map(), unplaced: []}),
    );
    const text = renderInbox(r, {
      all: false,
      days: 30,
      now: NOW,
      order: 'recent',
      style: PLAIN_STYLE,
      timeZone: 'UTC',
    });
    expect(text).not.toContain('none found');
    expect(rowOf(r, 4)[0]?.card.paneFact).toMatchObject({kind: 'unknown'});
    expect(rowOf(r, 2)[0]?.card.paneFact.kind).toBe('live');
  });

  test('p05kz.3 item 5: a failed lookup is said once, in the summary; each card says unknown and points there, never "none found" (rule 7)', async () => {
    const reason =
      'ps refused: Operation not permitted, as inside the Claude Code sandbox';
    const r = await read(() => Promise.resolve({ok: false, reason}));
    const cardCount = r.rows.filter((row) => row.display === 'card').length;
    expect(cardCount).toBeGreaterThan(1);
    const plain = renderInbox(r, {
      all: false,
      days: 30,
      now: NOW,
      order: 'recent',
      style: PLAIN_STYLE,
      timeZone: 'UTC',
    });
    expect(plain).not.toContain('none found');
    expect(plain).toContain(
      `- **🪟 Open panes with no request record:** unknown (${reason})`,
    );
    expect(plain.split(reason).length - 1).toBe(1);
    expect(
      plain.split('- **Pane:** unknown (see the summary)').length - 1,
    ).toBe(cardCount);
    // The terminal's renderer, wrapping off so the reason stays one string.
    const ansi = renderInbox(r, {
      all: false,
      days: 30,
      now: NOW,
      order: 'recent',
      style: {color: true, width: null},
      timeZone: 'UTC',
    });
    expect(ansi.split(reason).length - 1).toBe(1);
    expect(ansi.split('unknown (see the summary)').length - 1).toBe(cardCount);
    // The model and the JSON keep the full reason on every session.
    for (const row of r.rows) {
      expect(row.card.paneFact).toMatchObject({kind: 'unknown', reason});
    }
    const json = JSON.stringify(inboxJson(r));
    expect(json.split(reason).length - 1).toBeGreaterThan(r.rows.length);
    expect(json).not.toContain('see the summary');
  });
});

describe('the Pane line words (j8q3e.7 D7, pure)', () => {
  /** home-base-zoaly D4: the focus command the line prints, from a found root. */
  const FOCUS = focusCommandOf('hb-s1', {
    kind: 'found',
    root: '/Users/x/Dev/hb',
  });
  const FOCUS_TEXT =
    'bun run --cwd /Users/x/Dev/hb justin-sdk thread focus hb-s1';

  test("p05kz.3 item 5: only the summary's own reason is shortened", () => {
    const failed: PaneLookup = {ok: false, reason: 'no socket'};
    const recorded = paneFactOf(failed, 's-1', {
      surface: 'SF-R',
      workspace: 'WS-R',
    });
    expect(paneLineParts(recorded, FOCUS, 'no socket')).toEqual({
      after: '',
      before: 'unknown (see the summary); this looks again when you run it: ',
      command: FOCUS_TEXT,
    });
    // A reason of the card's own keeps its words, as does an absent summary.
    const own = {
      kind: 'unknown' as const,
      reason: 'two sessions on one pane',
      recorded: null,
    };
    expect(paneLineParts(own, FOCUS, 'no socket').before).toBe(
      'unknown (two sessions on one pane); this looks again when you run it: ',
    );
    expect(paneLineParts(recorded, FOCUS).before).toStartWith(
      'unknown (no socket)',
    );
    expect(paneLineParts(recorded, FOCUS, null).before).toStartWith(
      'unknown (no socket)',
    );
  });

  test('home-base-zoaly D4: live, unknown and none, each as the card prints it', () => {
    const live = paneLineParts(
      {kind: 'live', surfaceId: 'SF-L', workspaceId: 'WS-L'},
      FOCUS,
    );
    // Live: the focus command, which names the live tab when it runs; no
    // workspace-only command (home-base-9fp8c.9).
    expect(live).toEqual({after: '', before: '', command: FOCUS_TEXT});
    // Unknown: the reason, then the focus command, never the workspace the
    // session bead recorded at its start.
    const unknown = paneLineParts(
      paneFactOf({ok: false, reason: 'ps refused'}, 's-1', {
        surface: 'SF-R',
        workspace: 'WS-R',
      }),
      FOCUS,
    );
    expect(unknown).toEqual({
      after: '',
      before: 'unknown (ps refused); this looks again when you run it: ',
      command: FOCUS_TEXT,
    });
    expect(JSON.stringify(unknown)).not.toContain('WS-R');
    // None: unchanged, no command.
    expect(paneLineParts({kind: 'none'}, FOCUS)).toEqual({
      after: '',
      before: 'none found by the pid/tty join or the status line',
      command: null,
    });
    // A root that could not be checked prints the bare command and says where
    // to run it, never a guessed path.
    const bare = paneLineParts(
      {kind: 'live', surfaceId: 'SF-L', workspaceId: 'WS-L'},
      focusCommandOf('hb-s1', {kind: 'notFound', reason: 'no git here'}),
    );
    expect(bare).toEqual({
      after: ' (run it in a repo with justin-sdk installed: no git here)',
      before: '',
      command: 'bun run justin-sdk thread focus hb-s1',
    });
  });

  test("home-base-zoaly F6: the JSON's `pane` field keeps the exact select-workspace form", () => {
    // The threads TUI's `o` and the Triage app's Pane button parse it.
    expect(
      paneCommandOf({kind: 'live', surfaceId: 'SF-L', workspaceId: 'WS-L'}),
    ).toBe('cmux select-workspace --workspace WS-L');
    expect(
      paneCommandOf(
        paneFactOf({ok: false, reason: 'no socket'}, 's-1', {
          surface: 'SF-R',
          workspace: 'WS-R',
        }),
      ),
    ).toBe('cmux select-workspace --workspace WS-R');
    expect(paneCommandOf({kind: 'none'})).toBeNull();
  });

  test('a lookup that worked ignores the (stale) recorded labels', () => {
    expect(
      paneFactOf(
        {bySession: new Map(), ok: true, statusLine: NO_UNPLACED},
        's-1',
        {
          surface: 'SF-R',
          workspace: 'WS-R',
        },
      ),
    ).toEqual({kind: 'none'});
  });
});

describe('j8q3e.13 F10: a rename takes the newer of its two sides last commits', () => {
  test("a rename entry whose old side was committed after the session's write is not blamed; a later write still is", async () => {
    const box = createSandbox();
    try {
      const repo = initRepo(box, 'Dev/renamed', {'README.md': '# r\n'});
      write(repo, 'old.txt', 'v1\n');
      git(repo, ['add', 'old.txt']);
      git(repo, ['commit', '-qm', 'old']);
      // Another session renames it; the new side was never committed.
      git(repo, ['mv', 'old.txt', 'new.txt']);
      const entries = uncommittedFromPorcelain(
        git(repo, ['status', '--porcelain']),
      );
      expect(entries).toEqual(['old.txt -> new.txt']);
      const shared = {
        aheadOfDefault: measured(0),
        branch: measured('main'),
        commonDir: join(repo, '.git'),
        defaultBranch: measured('main'),
        kind: 'measured' as const,
        localDefaultBehind: measured(null),
        merged: measured('isDefault' as const),
        repo: 'renamed',
        top: repo,
        uncommitted: measured(entries),
        unpushed: measured({kind: 'noUpstream' as const}),
        worktree: measured({kind: 'primary' as const}),
      };
      // This session wrote old.txt, dated before the commit (git dated it now).
      const wroteOldAt = async (writtenAt: string) =>
        await attributeUncommitted({
          cache: null,
          readWrites: () => ({
            evidence: {
              commands: [],
              files: ['t.jsonl'],
              paths: [
                {file: 't.jsonl', path: join(repo, 'old.txt'), writtenAt},
              ],
              unparsedLines: 0,
            },
            ok: true,
          }),
          shared,
          transcript: {ok: true, path: 't.jsonl'},
        });
      expect((await wroteOldAt('2020-01-01T00:00:00.000Z'))?.own).toEqual(
        measured([]),
      );
      expect((await wroteOldAt('2999-01-01T00:00:00.000Z'))?.own).toEqual(
        measured(['old.txt -> new.txt']),
      );
    } finally {
      box.cleanup();
    }
  });
});

describe('j8q3e.13 F8: two stored sessions on one pid count one pane at most (end to end, the real lookupPanes)', () => {
  // Untracked sessions 1 and 2 both name pid 4242, the claude on surface:42
  // (one claude process after a /clear).
  const tree = {
    windows: [
      {
        ref: 'window:1',
        workspaces: [
          {
            id: 'WS-42',
            panes: [
              {
                ref: 'pane:42',
                surfaces: [
                  {
                    id: 'SF-42',
                    ref: 'surface:42',
                    title: 'Claude Code',
                    tty: 'ttys042',
                    type: 'terminal',
                  },
                ],
              },
            ],
            ref: 'workspace:42',
            title: 'alpha',
          },
        ],
      },
    ],
  };
  const lookupFor =
    (screen: string | null) => async (): Promise<PaneLookup> => {
      sb.writeFile(
        'f8-store.json',
        JSON.stringify({
          sessions: {
            [sid(1)]: {pid: 4242, sessionId: sid(1), workspaceId: 'WS-42'},
            [sid(2)]: {pid: 4242, sessionId: sid(2), workspaceId: 'WS-42'},
          },
        }),
      );
      return await realLookupPanes({
        cmux: (args) =>
          Promise.resolve(
            args[0] !== 'read-screen'
              ? {kind: 'ok', stdout: JSON.stringify(tree)}
              : screen == null
                ? {
                    kind: 'failed',
                    reason: 'Failed to read terminal text',
                    timedOut: false,
                  }
                : {kind: 'ok', stdout: screen},
          ),
        hookStorePath: join(sb.path, 'f8-store.json'),
        ps: () =>
          Promise.resolve({
            kind: 'ok',
            stdout:
              '  PID  PPID TTY      ELAPSED COMMAND\n 4242     1 ttys042    09:00 /Users/x/.local/bin/claude',
          }),
        sessionFilePath: join(sb.path, 'f8-no-session-file.json'),
      });
    };

  test('a screen that names neither: both cards are unknown and the open-panes count is 0, not 2', async () => {
    const r = await read(lookupFor(null));
    expect(inboxJson(r).openPanesWithoutRequest).toEqual({count: 0, ok: true});
    expect(rowOf(r, 1)[0]?.card.paneFact.kind).toBe('unknown');
    expect(rowOf(r, 2)[0]?.card.paneFact.kind).toBe('unknown');
  });

  test('a screen whose ⌗ id is session 1: only session 1 holds the pane, and the count is 1', async () => {
    const screen = readFileSync(
      join(import.meta.dir, 'fixtures', 'pane-screen-s24-0655.txt'),
      'utf8',
    ).replace('b7a11012-82a6-45ad-ae5d-a9e4c7c673e1', sid(1));
    const r = await read(lookupFor(screen));
    expect(rowOf(r, 1)[0]?.card.paneFact).toEqual({
      kind: 'live',
      surfaceId: 'SF-42',
      workspaceId: 'WS-42',
    });
    expect(rowOf(r, 2)[0]?.card.paneFact).toEqual({kind: 'none'});
    expect(inboxJson(r)).toMatchObject({
      openPanesWithoutRequest: {count: 1, ok: true},
    });
  });
});

// ---------------------------------------------------------------------------
// j8q3e.6: an untracked card names only the files its own session wrote
// ---------------------------------------------------------------------------

describe('uncommitted files are attributed to the session that wrote them (j8q3e.6, end to end)', () => {
  let sb2: Sandbox;
  let env2: Record<string, string | undefined>;
  let dev2: string;
  let shared: string;
  let agent: string;
  const A = 11; // wrote notes.md (never committed)
  const B = 12; // wrote nothing in the checkout
  const C = 13; // wrote config.json BEFORE it was committed
  const D = 14; // wrote config.json AFTER it was committed
  const E = 15; // its transcript cannot be read for writes
  const F = 16; // only READ config.json (cat, jq, git diff), after its commit

  beforeAll(() => {
    sb2 = createSandbox();
    dev2 = join(sb2.path, 'Dev');
    const xdg = join(sb2.path, 'xdg');
    writeFile(
      join(xdg, 'justin-sdk', 'config.json'),
      JSON.stringify({
        componentConfig: {thread: {enabled: true, sessionBeads: true}},
      }),
    );
    env2 = {
      CLAUDE_CODE_ENTRYPOINT: 'cli',
      JUSTIN_SDK_HEALTH_NOTICES: 'off',
      JUSTIN_THREADS_REPO_DIR: join(sb2.path, 'threads'),
      JUSTIN_THREADS_STATE_DIR: join(sb2.path, 'state'),
      JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb2.path, 'projects'),
      XDG_CONFIG_HOME: xdg,
    };
    shared = initRepo(sb2, 'Dev/shared', {'README.md': '# s\n'});
    // C's write is dated before the commit below, which git dates now.
    transcript(
      C,
      shared,
      'Seed the config',
      'Seeded.',
      t('08:30'),
      [
        toolUse(
          'Write',
          {content: '{}\n', file_path: join(shared, 'config.json')},
          '2020-01-01T00:00:00.000Z',
        ),
      ],
      sb2.path,
    );
    write(shared, 'config.json', '{}\n');
    git(shared, ['add', 'config.json']);
    git(shared, ['commit', '-qm', 'config']);
    // Dirty again, by D (dated after the commit), never by C.
    write(shared, 'config.json', '{"a": 1}\n');
    transcript(
      D,
      shared,
      'Tune the config',
      'Tuned.',
      t('08:40'),
      [
        toolUse(
          'Edit',
          {
            file_path: join(shared, 'config.json'),
            new_string: '{"a": 1}',
            old_string: '{}',
          },
          t('08:35'),
        ),
      ],
      sb2.path,
    );
    // j8q3e.13 F3: F read config.json after its commit and wrote nothing.
    transcript(
      F,
      shared,
      'Show me the config',
      'Here it is.',
      t('08:50'),
      [
        toolUse('Bash', {command: 'cat config.json'}, t('08:45')),
        toolUse(
          'Bash',
          {command: 'jq . config.json && git diff config.json'},
          t('08:46'),
        ),
      ],
      sb2.path,
    );
    write(shared, 'notes.md', 'mine\n');
    transcript(
      A,
      shared,
      'Write the notes',
      'Wrote them.',
      t('08:20'),
      [
        toolUse(
          'Write',
          {content: 'mine\n', file_path: join(shared, 'notes.md')},
          t('08:10'),
        ),
      ],
      sb2.path,
    );
    transcript(
      B,
      shared,
      'What is in this repo?',
      'A readme.',
      t('08:15'),
      [toolUse('Bash', {command: 'ls -la'}, t('08:12'))],
      sb2.path,
    );
    // A file no session wrote: the checkout's own note, not anyone's card.
    write(shared, 'other.txt', 'whose?\n');
    transcript(E, shared, 'Look around', 'Looked.', t('08:05'), [], sb2.path);
    agent = join(
      sb2.path,
      'projects',
      shared.replace(/[^a-zA-Z0-9]/g, '-'),
      sid(E),
      'subagents',
      'agent-x.jsonl',
    );
    writeFile(agent, '{}\n');
    chmodSync(agent, 0o000);
  });

  afterAll(() => {
    chmodSync(agent, 0o600);
    sb2.cleanup();
  });

  async function read2(): Promise<InboxRead> {
    const result = await readInbox({
      cwd: shared,
      days: 30,
      devRoot: dev2,
      env: env2,
      now: NOW,
      repo: null,
    });
    if (result.kind !== 'read') throw new Error(result.reason);
    return result.read;
  }

  const rowFor = (r: InboxRead, n: number) =>
    r.rows.find((row) => row.sessionId === sid(n));

  test('AC2: the session that wrote the dirty file is told to commit it; the other session in the same checkout is not', async () => {
    const r = await read2();
    // B first: being blamed for another session's file is the defect.
    expect(rowFor(r, B)?.untracked?.session.git.uncommitted).toEqual({
      ok: true,
      value: [],
    });
    expect(rowFor(r, B)?.untracked?.verdict.evidence).toEqual([]);
    expect(rowFor(r, B)?.display).toBe('line');
    expect(rowFor(r, A)?.card.action).toEqual({
      command: null,
      rule: 6,
      text: 'Land it: commit the 1 uncommitted file on main',
    });
    expect(rowFor(r, A)?.untracked?.session.git.uncommitted).toEqual({
      ok: true,
      value: ['notes.md'],
    });
  });

  test("AC3: a write older than the path's last commit is not blamed; a newer one is", async () => {
    const r = await read2();
    expect(rowFor(r, C)?.untracked?.session.git.uncommitted).toEqual({
      ok: true,
      value: [],
    });
    expect(rowFor(r, C)?.display).toBe('line');
    expect(rowFor(r, D)?.untracked?.session.git.uncommitted).toEqual({
      ok: true,
      value: ['config.json'],
    });
    expect(rowFor(r, D)?.card.action.rule).toBe(6);
  });

  test('j8q3e.13 F3: a session that only ran cat, jq and git diff on the file after its commit is not blamed; the one that edited it is', async () => {
    const r = await read2();
    expect(rowFor(r, F)?.untracked?.session.git.uncommitted).toEqual({
      ok: true,
      value: [],
    });
    expect(rowFor(r, F)?.display).toBe('line');
    expect(rowFor(r, D)?.untracked?.session.git.uncommitted).toEqual({
      ok: true,
      value: ['config.json'],
    });
  });

  test('the dirt no transcript names is one note on the checkout, after the list; it claims only what the transcripts say (j8q3e.13 F4)', async () => {
    const r = await read2();
    expect(r.untracked.unattributed).toEqual([
      {checkout: shared, paths: ['other.txt'], unchecked: 1},
    ]);
    const text = renderInbox(r, {
      all: false,
      days: 30,
      now: NOW,
      order: 'recent',
      style: PLAIN_STYLE,
      timeZone: 'UTC',
    });
    expect(text).toContain(
      `${shared.replace(process.env.HOME ?? '', '~')}: 1 uncommitted file that no listed session's transcript names (other.txt); 1 session there could not be checked.`,
    );
    // F4: never a claim that no session wrote the files.
    expect(text).toContain('transcript names');
    expect(text).not.toMatch(/no session (?:under Not tracked )?wrote/u);
  });

  test('AC5: a transcript that cannot be read never yields "nothing written": the files are unattributed and it is Check it by hand', async () => {
    const r = await read2();
    const e = rowFor(r, E);
    expect(e?.card.action.rule).toBe(10);
    const uncommitted = e?.untracked?.session.git.uncommitted;
    expect(uncommitted?.ok).toBe(false);
    expect(uncommitted?.ok === false ? uncommitted.reason : '').toMatch(
      /^the uncommitted files in .*\/Dev\/shared could not be attributed to this session: could not read .*agent-x\.jsonl/,
    );
    const fact = e?.card.facts.find((entry) => entry.label === 'Uncommitted');
    expect(fact?.value).toMatch(/^unknown \(the uncommitted files in /);
  });

  test('AC4: an unrelated edit in the checkout between two runs leaves every untracked card the same', async () => {
    const before = await read2();
    write(shared, 'scratch-by-another-session.txt', 'live edit\n');
    try {
      const after = await read2();
      const cards = (r: InboxRead) =>
        Object.fromEntries(
          r.rows
            .filter((row) => !row.tracked)
            .map((row) => [row.sessionId, row.card]),
        );
      expect(cards(after)).toEqual(cards(before));
      // Only the checkout's note moved.
      expect(after.untracked.unattributed[0]?.paths).toEqual([
        'other.txt',
        'scratch-by-another-session.txt',
      ]);
    } finally {
      rmSync(join(shared, 'scratch-by-another-session.txt'), {force: true});
    }
  });
});

describe('home-base-kwand.2: the before-restart fact on untracked sessions', () => {
  test('an untracked session in the record is listed with its fact; one with no row still appears', async () => {
    const fact = (state: 'restoreFailed' | 'notRestored', tab: string) => ({
      reason: 'synthetic',
      restartAt: new Date(NOW.getTime() - 60 * 60 * 1000).toISOString(),
      restartKind: 'cmux launch' as const,
      source: {kind: 'launch record' as const, savedAt: NOW.toISOString()},
      state,
      tab: {
        carried: false,
        id: tab,
        title: `synthetic ${tab}`,
        windowIndex: 0,
        workspaceId: 'ws-synthetic',
        workspaceTitle: null,
      },
    });
    const result = await readInbox({
      beforeRestart: async () =>
        await Promise.resolve({
          agentsFailure: null,
          facts: new Map([
            [sid(1), fact('restoreFailed', 'T-1')],
            ['no-such-session', fact('notRestored', 'T-x')],
          ]),
          ok: true as const,
          outside: [],
          restartAt: new Date(NOW.getTime() - 60 * 60 * 1000).toISOString(),
          restartKind: 'cmux launch' as const,
          screens: {ms: 0, read: 0, unreadable: 0},
          source: {kind: 'launch record' as const, savedAt: NOW.toISOString()},
          tabsWithSession: 2,
          unplaced: [],
        }),
      cwd: alpha,
      days: 30,
      devRoot,
      env,
      now: NOW,
      repo: null,
    });
    if (result.kind !== 'read') throw new Error(result.reason);
    const [row] = rowOf(result.read, 1);
    expect(row?.tracked).toBe(false);
    expect(row?.beforeRestart?.state).toBe('restoreFailed');
    expect(row?.card.facts.map((f) => f.label)).toContain(
      BEFORE_RESTART_FACT_LABEL,
    );
    const json = inboxJson(result.read).beforeRestart;
    if (!json.ok) throw new Error(json.reason);
    expect(
      json.sessions.map((s) => ({id: s.sessionId, inInbox: s.inInbox})),
    ).toEqual([
      {id: sid(1), inInbox: true},
      {id: 'no-such-session', inInbox: false},
    ]);
    expect(json.counts).toEqual({notRestored: 1, restoreFailed: 1});
    const text = renderBeforeRestartInbox(result.read, {
      now: NOW,
      style: PLAIN_STYLE,
    });
    expect(text).toContain('restore failed (1)');
    expect(text).toContain('synthetic T-x — not in this inbox');
    // Without a reader, no row carries a fact and the read says why.
    const plain = await read();
    expect(plain.rows.every((r) => r.beforeRestart == null)).toBe(true);
    expect(plain.beforeRestart.ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// home-base-9fp8c.1 B: a live card names its pane as cmux shows it
// ---------------------------------------------------------------------------

describe('home-base-9fp8c.1 B: a live card names its cmux workspace and tab, verbatim', () => {
  const tab = (
    n: number,
    workspaceTitle: string | null,
    title: string | null,
  ): LiveSurface => ({
    id: `SF-${n}`,
    paneRef: `pane:${n}`,
    ref: `surface:${n}`,
    title,
    tty: `ttys0${n}`,
    type: 'terminal',
    workspaceId: `WS-${n}`,
    workspaceRef: `workspace:${n}`,
    workspaceTitle,
  });
  const BACKFILL = '[ALPHA][Rex III] thread backfill green';
  const BACKFILL_TAB =
    '[ALPHA] The hourly thread backfill job runs green again';
  const IMPORTER = '[ALPHA] Importer "fast path"';
  const withTree = (): Promise<PaneLookup> =>
    Promise.resolve({
      bySession: new Map([
        [
          sid(2),
          {source: 'status-line', surfaceId: 'SF-2', workspaceId: 'WS-2'},
        ],
        [
          sid(9),
          {source: 'hook-store', surfaceId: 'SF-9', workspaceId: 'WS-9'},
        ],
      ]),
      live: {
        procs: [],
        // WS-3 has WS-2's name: the card says two open workspaces have it.
        surfaces: [
          tab(9, BACKFILL, BACKFILL_TAB),
          tab(2, IMPORTER, null),
          tab(3, IMPORTER, 'an older tab'),
        ],
      },
      ok: true,
      statusLine: NO_UNPLACED,
    });
  const renderPlain = (r: InboxRead): string =>
    renderInbox(r, {
      all: false,
      days: 30,
      now: NOW,
      order: 'recent',
      style: PLAIN_STYLE,
      timeZone: 'UTC',
    });

  test('a live card prints the workspace name and tab title under the Pane line, and --json carries them', async () => {
    const r = await read(withTree);
    const backfill = {
      tab: BACKFILL_TAB,
      workspace: BACKFILL,
      workspacesWithName: 1,
    };
    // A tracked full card (session 9) and an untracked one (session 2).
    expect(rowOf(r, 9)[0]?.card.paneNames).toEqual(backfill);
    expect(rowOf(r, 2)[0]?.card.paneNames).toEqual({
      tab: null,
      workspace: IMPORTER,
      workspacesWithName: 2,
    });
    const json = inboxJson(r);
    expect(
      json.sessions.find((entry) => entry.sessionId === sid(9))?.card.paneNames,
    ).toEqual(backfill);
    const text = renderPlain(r);
    expect(text).toContain(
      [
        '- **Pane:** `bun run --cwd /Users/x/Dev/hb justin-sdk thread focus ' +
          (rowOf(r, 9)[0]?.sessionBeadId ?? 'missing') +
          '`',
        `  - **cmux workspace:** "${BACKFILL}"`,
        `  - **cmux tab:** "${BACKFILL_TAB}"`,
      ].join('\n'),
    );
    expect(text).toContain(
      [
        '- **Pane:** `bun run --cwd /Users/x/Dev/hb justin-sdk thread focus ' +
          sid(2) +
          '`',
        `  - **cmux workspace:** "${IMPORTER}" (2 open workspaces have this name)`,
        '  - **cmux tab:** (cmux shows none)',
      ].join('\n'),
    );
    // Only the two live full cards name a pane.
    expect(text.split('**cmux workspace:**').length - 1).toBe(2);
    const ansi = stripVTControlCharacters(
      renderInbox(r, {
        all: false,
        days: 30,
        now: NOW,
        order: 'recent',
        style: {color: true, width: 400},
        timeZone: 'UTC',
      }),
    );
    expect(ansi).toContain(`cmux workspace: "${BACKFILL}"`);
    expect(ansi).toContain(`cmux tab: "${BACKFILL_TAB}"`);
    expect(ansi).toContain(
      `cmux workspace: "${IMPORTER}" (2 open workspaces have this name)`,
    );
  });

  test('a card whose pane is not live, or not known, prints no names', async () => {
    const r = await read(withTree);
    // Session 4: the join found no pane.
    expect(rowOf(r, 4)[0]?.card.paneFact).toEqual({kind: 'none'});
    expect(rowOf(r, 4)[0]?.card.paneNames).toBeNull();
    const failed = await read(() =>
      Promise.resolve({ok: false, reason: 'cmux refused'}),
    );
    expect(failed.rows.every((row) => row.card.paneNames == null)).toBe(true);
    expect(renderPlain(failed)).not.toContain('cmux workspace:');
    // A lookup that carries no tree read names nothing either.
    const noTree = await read(async () => {
      const lookup = await withTree();
      return lookup.ok ? {...lookup, live: undefined} : lookup;
    });
    expect(rowOf(noTree, 9)[0]?.card.paneFact.kind).toBe('live');
    expect(rowOf(noTree, 9)[0]?.card.paneNames).toBeNull();
    expect(renderPlain(noTree)).not.toContain('cmux workspace:');
  });
});
