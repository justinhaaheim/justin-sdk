/** READ FIRST (D4) and --about matching (D6), as pure functions. */

import type {TreeIssue} from '../../thread/session-tree';
import type {
  BeadMatch,
  BeadsValue,
  BranchItem,
  PrItem,
  ProjectState,
  QuestionItem,
  ReadFirstItem,
  RepoSections,
  RepoState,
  WorktreeItem,
} from './types';

import {describe, expect, test} from 'bun:test';

import {hiddenByDefault} from './collect';
import {readFirstCoverage} from './coverage';
import {factsText} from './fixtures';
import {aboutHits, buildReadFirst, localTime, matchesAbout} from './read-first';
import {renderReadFirstOnly} from './render';
import {buildSessions} from './sessions';

const NONE: RepoSections = {
  beads: {kind: 'notApplicable', reason: 'no .beads directory'},
  branches: {
    kind: 'checked',
    value: {listed: [], merged: 0, mirrored: 0, prsNotChecked: null, total: 0},
  },
  device: {
    kind: 'notApplicable',
    reason: 'not an app: no eas.json and no mac-build config',
  },
  main: {
    kind: 'checked',
    value: {
      branch: 'main',
      more: 'git log',
      originAsOf: null,
      upstream: {ahead: 0, behind: 0, kind: 'tracked', ref: 'origin/main'},
    },
  },
  pullRequests: {
    kind: 'checked',
    value: {indexCount: 0, indexLimit: 300, prs: []},
  },
  sessions: {
    kind: 'checked',
    value: {
      notListed: [],
      notListedDisagreements: 0,
      shown: [],
      sources: {
        liveProcesses: {kind: 'read', tookMs: 1},
        scan: {kind: 'read', tookMs: 1},
        threads: {kind: 'read', tookMs: 1},
        triageLive: {kind: 'read', tookMs: 1},
      },
      windowDays: 14,
    },
  },
  worktrees: {kind: 'checked', value: {checkouts: [], failures: []}},
};

const FETCHED = {
  command: 'git fetch',
  durationMs: 1,
  kind: 'checked' as const,
  ranAt: '2026-12-21T10:00:00.000Z',
};

describe('matching', () => {
  test('[NC-about-unit] case-insensitive substring, no path-versus-word split', () => {
    expect(matchesAbout('src/rules/house-style.md', 'house-style')).toBe(true);
    expect(matchesAbout('src/rules/House-Style.md', 'HOUSE-style')).toBe(true);
    expect(matchesAbout('src/skills/x.md', 'src/skills')).toBe(true);
    expect(matchesAbout('src/rules/other.md', 'house')).toBe(false);
    expect(
      aboutHits(['house', 'nothing'], {
        files: ['a/house.md', 'b.md'],
        name: 'x',
        title: 'House time',
      }),
    ).toEqual([
      {about: 'house', files: ['a/house.md'], inName: false, inTitle: true},
    ]);
  });
});

describe('buildReadFirst', () => {
  test('a quiet repo with no --about: only the line saying none was given', () => {
    const items = buildReadFirst({about: [], fetch: FETCHED, sections: NONE});
    expect(items.map((i) => i.kind)).toEqual(['noAbout']);
  });

  test('with --about and nothing matching: a checked-none line, not silence', () => {
    const items = buildReadFirst({
      about: ['x'],
      fetch: FETCHED,
      sections: NONE,
    });
    expect(items.map((i) => i.kind)).toEqual(['noMatch']);
  });

  test('main ahead, a skipped fetch and a section that failed, in that order', () => {
    const sections: RepoSections = {
      ...NONE,
      main: {
        kind: 'checked',
        value: {
          branch: 'main',
          more: 'git -C /r log --oneline --left-right origin/main...main',
          originAsOf: 'as of the last fetch, 2026-12-21 10:35',
          upstream: {ahead: 2, behind: 0, kind: 'tracked', ref: 'origin/main'},
        },
      },
      pullRequests: {
        command: 'gh pr list',
        kind: 'couldNotCheck',
        reason: 'gh timed out',
      },
    };
    const items = buildReadFirst({
      about: [],
      fetch: {
        kind: 'skipped',
        lastFetch: {at: '2026-12-21T18:35:00.000Z', kind: 'fetched'},
        why: 'noFetchFlag',
      },
      sections,
    });
    expect(items.map((i) => i.kind)).toEqual([
      'origin',
      'fetch',
      'noAbout',
      'couldNotCheck',
    ]);
    expect(items[0]?.text).toContain(
      '2 commits ahead of origin/main (not pushed)',
    );
    expect(items[0]?.text).toContain('as of the last fetch');
    expect(items[0]?.more).toContain('origin/main...main');
    expect(items[3]?.text).toContain(
      'PULL REQUESTS could not be checked: gh timed out',
    );
  });

  test('a branch whose files could not be read is a could-not-check, never a miss', () => {
    const sections: RepoSections = {
      ...NONE,
      branches: {
        kind: 'checked',
        value: {
          listed: [
            {
              aheadOfMain: null,
              behindMain: null,
              changedFiles: null,
              disposition: 'review',
              hiddenByDefault: null,
              hits: [],
              lastCommitDate: '2026-12-01T00:00:00Z',
              lastWork: null,
              more: 'bun run justin-sdk repo-status branch b --repo /r',
              name: 'b',
              origin: {kind: 'none'},
              prs: null,
              where: 'local',
              worktree: null,
            },
          ],
          merged: 0,
          mirrored: 0,
          prsNotChecked: 'gh timed out',
          total: 1,
        },
      },
    };
    const items = buildReadFirst({about: ['x'], fetch: FETCHED, sections});
    expect(items.map((i) => i.kind)).toEqual(['noMatch', 'couldNotCheck']);
    expect(items[1]?.text).toContain(
      'Could not check whether branch b touches "x"',
    );
  });
});

describe('hiddenByDefault: repo-status own rule (F3)', () => {
  const recent = new Date().toISOString();
  const old = new Date(Date.now() - 200 * 24 * 60 * 60 * 1000).toISOString();
  test('[NC-shared-filter] archive/ and the 90-day window hide a branch; a worktree exempts it', () => {
    const row = (over: Partial<Parameters<typeof hiddenByDefault>[0]>) =>
      hiddenByDefault({
        isRemoteOnly: false,
        lastCommitDate: recent,
        name: 'feature',
        worktree: null,
        ...over,
      });
    expect(row({})).toBeNull();
    expect(row({name: 'archive/x'})).toBe('archive');
    expect(row({isRemoteOnly: true, name: 'origin/archive/x'})).toBe('archive');
    expect(row({lastCommitDate: old})).toBe('older than 90 days');
    expect(row({lastCommitDate: old, worktree: '/wt'})).toBeNull();
    expect(row({name: 'archive/x', worktree: '/wt'})).toBeNull();
  });
});

describe('WORKTREES: clean merged checkouts are one line each (F1)', () => {
  const wt = (over: Partial<WorktreeItem>): WorktreeItem => ({
    branch: 'done-branch',
    exists: true,
    failures: [],
    hits: [],
    isPrimary: false,
    more: 'git status',
    path: '/r/.claude/worktrees/done',
    uncommitted: [],
    uncommittedReason: null,
    upstream: 'none',
    ...over,
  });
  test('[NC-clean-worktrees] a clean checkout on a merged branch is one line; one with work keeps its block', () => {
    const sections: RepoSections = {
      ...NONE,
      branches: {
        kind: 'checked',
        value: {
          listed: [
            {
              aheadOfMain: 1,
              behindMain: 0,
              changedFiles: ['a.ts'],
              disposition: 'unmerged',
              hiddenByDefault: null,
              hits: [],
              lastCommitDate: '2026-12-20T10:00:00Z',
              lastWork: null,
              more: 'repo-status branch busy',
              name: 'busy',
              origin: {kind: 'none'},
              prs: [],
              where: 'local',
              worktree: '/r/.claude/worktrees/busy',
            },
          ],
          merged: 1,
          mirrored: 0,
          prsNotChecked: null,
          total: 2,
        },
      },
      worktrees: {
        kind: 'checked',
        value: {
          checkouts: [
            wt({
              branch: 'main',
              isPrimary: true,
              path: '/r',
              upstream: {
                ahead: 0,
                behind: 0,
                kind: 'tracked',
                ref: 'origin/main',
              },
            }),
            wt({}),
            wt({branch: 'busy', path: '/r/.claude/worktrees/busy'}),
            wt({path: '/r/.claude/worktrees/dirty', uncommitted: ['a.ts']}),
          ],
          failures: [],
        },
      },
    };
    const text = factsText({
      about: [],
      beadsAt: [],
      fetch: false,
      fixtureData: [],
      generatedAt: '2026-12-21T12:00:00Z',
      repos: [
        {
          fetch: null,
          input: 'r',
          path: '/r',
          readFirst: [],
          readFirstCoverage: readFirstCoverage({
            about: [],
            fetch: null,
            sections,
          }),
          root: '/r',
          sections,
          tookMs: 1,
        },
      ],
      version: 1,
    });
    const at = text.indexOf('WORKTREES');
    const block = text.slice(at, text.indexOf('BRANCHES', at));
    expect(block).toContain('Clean, nothing unmerged: 2');
    expect(block).toMatch(/\n\s+\/r \(primary\) {2}main\n/u);
    expect(block).toMatch(
      /\n\s+\/r\/\.claude\/worktrees\/done {2}done-branch/u,
    );
    expect(block).toContain('/r/.claude/worktrees/busy\n');
    expect(block).toContain('/r/.claude/worktrees/dirty\n');
    expect(block.match(/uncommitted:/gu)).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// home-base-5igc3.113.12: V3 (counted lines), V5 (questions below P0 and the
// blocking rule), V8 (the fixture header). Controls: negative-controls.ts.
// ---------------------------------------------------------------------------

function branch(over: Partial<BranchItem>): BranchItem {
  return {
    aheadOfMain: 1,
    behindMain: 0,
    changedFiles: ['README.md'],
    disposition: 'review',
    hiddenByDefault: null,
    hits: [],
    lastCommitDate: '2026-12-01T00:00:00Z',
    lastWork: null,
    more: 'x',
    name: 'b',
    origin: {kind: 'none'},
    prs: [],
    where: 'local',
    worktree: null,
    ...over,
  };
}

function pr(over: Partial<PrItem>): PrItem {
  return {
    base: 'main',
    files: [],
    filesAgainst: {kind: 'main', main: 'main'},
    head: 'h',
    headInClone: true,
    hits: [],
    isDraft: false,
    more: 'gh pr view',
    number: 1,
    title: 't',
    url: 'https://github.com/owner/fixture/pull/1',
    ...over,
  };
}

describe('V3: open PRs and hidden unmerged branches, counted, whatever --about says', () => {
  const sections: RepoSections = {
    ...NONE,
    branches: {
      kind: 'checked',
      value: {
        listed: [
          branch({hiddenByDefault: 'archive', name: 'archive/a'}),
          branch({hiddenByDefault: 'archive', name: 'archive/b'}),
          branch({hiddenByDefault: 'archive', name: 'archive/c'}),
          branch({hiddenByDefault: 'archive', name: 'archive/d'}),
          branch({
            aheadOfMain: null,
            hiddenByDefault: 'older than 90 days',
            name: 'old-one',
          }),
          // Hidden, but listed only because origin holds more: no unmerged work.
          branch({
            aheadOfMain: 0,
            hiddenByDefault: 'older than 90 days',
            name: 'old-merged',
          }),
          branch({name: 'shown-one'}),
        ],
        merged: 3,
        mirrored: 0,
        prsNotChecked: null,
        total: 10,
      },
    },
    pullRequests: {
      kind: 'checked',
      value: {
        indexCount: 12,
        indexLimit: 300,
        prs: [
          pr({
            base: 'worktree-first-part',
            isDraft: true,
            number: 10,
            url: 'https://github.com/owner/fixture/pull/10',
          }),
          pr({number: 9, url: 'https://github.com/owner/fixture/pull/9'}),
          pr({number: 7, url: 'https://github.com/owner/fixture/pull/7'}),
        ],
      },
    },
  };

  test('[NC-counted-lines] one line for the PRs and one for the hidden branches, with an --about that matches neither', () => {
    const items = buildReadFirst({
      about: ['nothing-matches-this'],
      fetch: FETCHED,
      root: '/r',
      sections,
    });
    const prs = items.find((i) => i.kind === 'pullRequests');
    expect(prs?.text).toBe(
      '3 open PRs: #7, #9, draft #10 into worktree-first-part',
    );
    expect(prs?.more).toBe('gh pr list -R owner/fixture');
    const hidden = items.find((i) => i.kind === 'hiddenBranches');
    expect(hidden?.text).toBe(
      '5 branches repo-status hides by default hold unmerged work: archive/a (archive), archive/b (archive), archive/c (archive), archive/d (archive), old-one (older than 90 days, commits not on main unknown)',
    );
    expect(hidden?.more).toBe(
      'bun run justin-sdk repo-status status --ledger-only --all --repo /r',
    );
    // Both come before the --about results.
    expect(items.map((i) => i.kind).slice(0, 2)).toEqual([
      'pullRequests',
      'hiddenBranches',
    ]);
  });

  test('no open PR and no hidden branch: neither line', () => {
    const items = buildReadFirst({about: [], fetch: FETCHED, sections: NONE});
    expect(items.some((i) => i.kind === 'pullRequests')).toBe(false);
    expect(items.some((i) => i.kind === 'hiddenBranches')).toBe(false);
  });
});

function question(over: Partial<QuestionItem>): QuestionItem {
  return {
    ageDays: 3,
    blocking: null,
    createdAt: '2026-12-18T10:00:00Z',
    id: 'q',
    priority: 2,
    sessionId: null,
    sessionTitle: null,
    status: 'open',
    title: 'A question',
    ...over,
  };
}

function match(id: string, title: string): BeadMatch {
  return {
    about: ['chart'],
    holders: null,
    id,
    isRequest: false,
    priority: 1,
    status: 'open',
    title,
  };
}

describe('V5: questions below P0, and waiting on you by the blocking rule', () => {
  test('[NC-question-about] an open P1 or P2 question that matches --about is in READ FIRST; one that does not is not', () => {
    const beads: BeadsValue = {
      matches: [
        match('q-p1', 'Which chart order?'),
        match('q-p2', 'Chart colours?'),
      ],
      openQuestions: [
        question({id: 'q-p0', priority: 0, title: 'Unrelated P0'}),
        question({
          blocking: {group: 'blocking', rule: 'B1', why: 'open at P1'},
          id: 'q-p1',
          priority: 1,
          title: 'Which chart order?',
        }),
        question({id: 'q-p2', priority: 2, title: 'Chart colours?'}),
        question({id: 'q-p3', priority: 3, title: 'Unrelated P3'}),
      ],
      source: {kind: 'export', modifiedAt: '2026-12-21T00:00:00Z', path: 'x'},
      unmatchedInProgressRequests: {command: 'x', count: 0},
      unparsed: {count: 0, firstReason: null},
    };
    const items = buildReadFirst({
      about: ['chart'],
      fetch: FETCHED,
      sections: {...NONE, beads: {kind: 'checked', value: beads}},
    });
    const questions = items.filter((i) => i.kind === 'question');
    expect(
      questions.map((i) => /^Open (P\d) question ([\w-]+)/u.exec(i.text)?.[0]),
    ).toEqual([
      'Open P0 question q-p0',
      'Open P1 question q-p1',
      'Open P2 question q-p2',
    ]);
    expect(questions[1]?.text).toContain(
      'matches "chart", 3 days old (filed 2026-12-18',
    );
    expect(questions[1]?.text).toContain(
      'it holds its session back: open at P1 (B1)',
    );
    expect(questions[2]?.text).toContain('it does not hold its session back');
  });

  test('[NC-blocking-rule] an open P1 question makes its session wait on you, by blockingOf', () => {
    const D = 'dddddddd-0000-4000-8000-000000000004';
    const notRead = {
      command: null,
      kind: 'couldNotCheck' as const,
      reason: 'x',
    };
    const records: TreeIssue[] = [
      {
        beadsDir: '/r/.beads',
        closeReason: null,
        closedAt: null,
        createdAt: '2026-12-20T10:00:00Z',
        description: null,
        id: 'r-q1',
        issueType: 'question',
        labels: ['ask', `sid:${D}`],
        notes: null,
        parentIds: [],
        priority: 1,
        status: 'open',
        title: 'Which one?',
        updatedAt: null,
      },
    ];
    const built = buildSessions({
      about: [],
      branches: notRead,
      live: {kind: 'read', sessionIds: new Set(), tookMs: 1},
      liveRepoOf: new Map(),
      mainBranch: 'main',
      now: new Date('2026-12-21T20:00:00Z'),
      records,
      repoRoot: '/r',
      scan: {
        failures: [],
        kind: 'read',
        sessions: [
          {
            branch: 'main',
            cwd: '/r',
            firstUserMessage: 'Build it',
            lastTimestamp: '2026-12-21T19:00:00Z',
            resumeCommand: null,
            sessionId: D,
          },
        ],
        tookMs: 1,
      },
      threads: {kind: 'read', sessions: [], tookMs: 1},
      transcripts: new Map(),
      triage: {
        bySessionId: new Map([
          [
            D,
            {
              cutOffAt: null,
              helpersRunning: 0,
              newestRecordAt: null,
              reason: null,
              state: 'closed',
              turnEndedAt: null,
              windowSeenAt: null,
            },
          ],
        ]),
        kind: 'read',
        tookMs: 1,
      },
      windowDays: 14,
      workingDirs: new Map(),
      worktrees: notRead,
    });
    if (built.kind !== 'checked') throw new Error(JSON.stringify(built));
    const d = built.value.shown.find((s) => s.sessionId === D);
    expect(d?.openQuestions[0]?.blocking).toEqual({
      group: 'blocking',
      rule: 'B1',
      why: 'open at P1',
    });
    expect(d?.waitingOnYou).toBe(true);
    const items = buildReadFirst({
      about: [],
      fetch: FETCHED,
      sections: {...NONE, sessions: built},
    });
    expect(items.find((i) => i.kind === 'session')?.text).toContain(
      'is stopped, waiting on you: 1 open question (0 P0, 1 P1)',
    );
  });
});

// ---------------------------------------------------------------------------
// READ FIRST's closing lines (home-base-5igc3.116.2): what was read, and
// "nothing else there matches" only when all of it was.
// ---------------------------------------------------------------------------

describe('what this command read', () => {
  const ABOUT = 'oven-timer';
  const HIT = {
    about: ABOUT,
    files: ['src/oven-timer.ts'],
    inName: false,
    inTitle: false,
  };
  const checkout = (over: Partial<WorktreeItem>): WorktreeItem => ({
    branch: 'main',
    exists: true,
    failures: [],
    hits: [],
    isPrimary: false,
    more: 'git status',
    path: '/r',
    uncommitted: ['notes.md'],
    uncommittedReason: null,
    upstream: 'none',
    ...over,
  });
  type Input = Parameters<typeof readFirstCoverage>[0];
  type Part<K extends 'branches' | 'pullRequests' | 'worktrees'> = Extract<
    RepoSections[K],
    {kind: 'checked'}
  >['value'];
  const LISTED = [
    branch({changedFiles: ['src/oven-timer.ts'], hits: [HIT], name: 'timers'}),
    branch({hiddenByDefault: 'archive', name: 'archive/a'}),
    branch({
      hiddenByDefault: 'archive',
      name: 'origin/archive/b',
      where: 'remote-only',
    }),
    branch({
      hiddenByDefault: 'older than 90 days',
      name: 'origin/old',
      where: 'remote-only',
    }),
  ];
  const BRANCHES: Part<'branches'> = {
    listed: LISTED,
    merged: 5,
    mirrored: 0,
    prsNotChecked: null,
    total: 9,
  };
  const PRS: Part<'pullRequests'> = {
    indexCount: 12,
    indexLimit: 300,
    prs: [pr({hits: [HIT], number: 4}), pr({number: 5})],
  };
  const CHECKOUTS: Part<'worktrees'> = {
    checkouts: [checkout({}), checkout({branch: 'timers', path: '/r2'})],
    failures: [],
  };
  const sections = (over: {
    branches?: Partial<Part<'branches'>>;
    checkouts?: WorktreeItem[];
    prs?: Partial<Part<'pullRequests'>>;
    whole?: Partial<RepoSections>;
  }): RepoSections => ({
    ...NONE,
    branches: {kind: 'checked', value: {...BRANCHES, ...over.branches}},
    pullRequests: {kind: 'checked', value: {...PRS, ...over.prs}},
    worktrees: {
      kind: 'checked',
      value: {...CHECKOUTS, checkouts: over.checkouts ?? CHECKOUTS.checkouts},
    },
    ...over.whole,
  });
  /** The closing lines, the same in the short form and the full one. */
  const closing = (over: Partial<Input>): string[] => {
    const input = {
      about: [ABOUT],
      fetch: FETCHED,
      sections: sections({}),
      ...over,
    };
    const state: ProjectState = {
      about: [...input.about],
      beadsAt: [],
      fetch: true,
      fixtureData: [],
      generatedAt: '2026-12-21T12:00:00Z',
      repos: [
        {
          fetch: input.fetch,
          input: 'r',
          path: '/r',
          readFirst: buildReadFirst(input),
          readFirstCoverage: readFirstCoverage(input),
          root: '/r',
          sections: input.sections,
          tookMs: 1,
        },
      ],
      version: 1,
    };
    const style = {color: false, width: null} as never;
    const [short, full] = [
      renderReadFirstOnly(state, 'repo-status test', style, 'x'),
      factsText(state),
    ].map((text) => {
      const from = text.slice(text.indexOf('What this command read'));
      return from.slice(0, from.indexOf('\n\n')).split('\n');
    });
    expect(short).toEqual(full ?? []);
    expect(short?.length).toBeLessThanOrEqual(4);
    return (short ?? []).map((l) => l.trim().replace(/: {2,}/u, ': '));
  };
  const matchesLine = (over: Partial<Input>): string =>
    closing(over).at(-1) ?? '';
  const failed = {command: 'x', kind: 'couldNotCheck' as const, reason: 'x'};

  test('[NC-cover-claim] everything read: the time, the counts, and nothing else there matches', () => {
    expect(closing({})).toEqual([
      'What this command read',
      `origin: fetched by this command at ${localTime(FETCHED.ranAt)}`,
      'compared: with --about: the changed files of 4 unmerged branches (2 archived, 1 older than 90 days, 2 only on a remote; left out: 5 merged) and 2 open PRs; the uncommitted paths of 2 checkouts',
      'matches: 1 branch, 1 open PR, uncommitted paths in 0 checkouts; nothing else there matches',
    ]);
  });

  test('nothing matching: it says so, without "else"; mirrored branches are named as left out', () => {
    const lines = closing({
      about: ['zebra'],
      sections: sections({
        branches: {
          listed: LISTED.map((b) => ({...b, hits: []})),
          mirrored: 1,
        },
        prs: {prs: []},
      }),
    });
    expect(lines[2]).toContain(
      'left out: 5 merged, 1 kept whole in an archive/ branch)',
    );
    expect(lines[3]).toBe(
      'matches: 0 branches, 0 open PRs, uncommitted paths in 0 checkouts; nothing there matches',
    );
  });

  test('a match only on origin copy of a branch is counted', () => {
    const copy = branch({
      name: 'b',
      origin: {
        files: ['src/oven-timer.ts'],
        kind: 'differs',
        localOnly: 0,
        originOnly: 1,
        ref: 'origin/b',
      },
    });
    expect(
      matchesLine({sections: sections({branches: {listed: [copy]}})}),
    ).toStartWith('matches: 1 branch, ');
  });

  test('[NC-cover-no-about] without --about: what was read, and no word on matches', () => {
    expect(closing({about: []}).slice(1)).toEqual([
      `origin: fetched by this command at ${localTime(FETCHED.ranAt)}`,
      'read: the changed files of 4 unmerged branches (2 archived, 1 older than 90 days, 2 only on a remote; left out: 5 merged) and 2 open PRs; the uncommitted paths of 2 checkouts',
    ]);
    expect(
      matchesLine({
        about: [],
        sections: sections({whole: {worktrees: failed}}),
      }),
    ).toBe('not read: the uncommitted paths of every checkout');
  });

  test('a repo that could not be read: nothing was fetched or read, and no zero is printed', () => {
    const lines = closing({
      fetch: null,
      sections: sections({
        whole: {
          branches: failed,
          main: failed,
          pullRequests: failed,
          worktrees: failed,
        },
      }),
    });
    expect(lines.slice(1)).toEqual([
      'origin: not fetched: the repo could not be read',
      'compared: with --about: nothing',
      'matches: none known; not compared, so unknown: what origin holds now; how the default branch compares with origin; every branch; the open PRs; the uncommitted paths of every checkout',
    ]);
  });

  // One case for each way a match could have been missed. Each has its own
  // negative control: without its line in coverage.ts, the claim comes back.
  const lastFetch = {at: '2026-12-20T10:00:00.000Z', kind: 'fetched' as const};
  const MISSED: [string, string, Partial<Input>, string][] = [
    [
      'NC-cover-fetch',
      'a fetch skipped by --no-fetch',
      {fetch: {kind: 'skipped', lastFetch, why: 'noFetchFlag'}},
      'what origin holds now',
    ],
    [
      'NC-cover-fetch',
      'a fetch that failed',
      {
        fetch: {
          command: 'git fetch',
          fetchHead: 'put back',
          kind: 'couldNotCheck',
          lastFetch,
          ranAt: FETCHED.ranAt,
          reason: 'fetch failed: no network',
          refused: false,
        },
      },
      'what origin holds now',
    ],
    [
      'NC-cover-main',
      'main not compared with origin',
      {sections: sections({whole: {main: failed}})},
      'how the default branch compares with origin',
    ],
    [
      'NC-cover-behind',
      "commits of origin's main that main lacks",
      {
        sections: sections({
          whole: {
            main: {
              kind: 'checked',
              value: {
                branch: 'main',
                more: 'git log',
                originAsOf: null,
                upstream: {
                  ahead: 0,
                  behind: 2,
                  kind: 'tracked',
                  ref: 'origin/main',
                },
              },
            },
          },
        }),
      },
      '2 commits on origin/main that main lacks',
    ],
    [
      'NC-cover-branches',
      'the branches',
      {sections: sections({whole: {branches: failed}})},
      'every branch',
    ],
    [
      'NC-cover-branch-files',
      'the files of some branches',
      {
        sections: sections({
          branches: {
            listed: ['a', 'b', 'c', 'd', 'e'].map((name) =>
              branch({changedFiles: null, name}),
            ),
          },
        }),
      },
      'the changed files of 5 branches (a, b, c and 2 more)',
    ],
    [
      'NC-cover-origin-copy',
      "a branch's copy on origin",
      {
        sections: sections({
          branches: {
            listed: [
              branch({
                name: 'a',
                origin: {command: 'x', kind: 'unknown', reason: 'x'},
              }),
              branch({
                name: 'b',
                origin: {
                  files: null,
                  kind: 'differs',
                  localOnly: 0,
                  originOnly: 1,
                  ref: 'origin/b',
                },
              }),
            ],
          },
        }),
      },
      "what origin's copy adds to 2 branches (a, b)",
    ],
    [
      'NC-cover-prs',
      'the open PRs',
      {sections: sections({whole: {pullRequests: failed}})},
      'the open PRs',
    ],
    [
      'NC-cover-pr-files',
      'the files of one open PR',
      {sections: sections({prs: {prs: [pr({files: null, number: 10})]}})},
      'the changed files of 1 open PR (#10)',
    ],
    [
      'NC-cover-pr-limit',
      "a PR list cut off at gh's limit",
      {sections: sections({prs: {indexCount: 300}})},
      'open PRs older than the 300 PRs gh listed',
    ],
    [
      'NC-cover-checkouts',
      'the checkouts',
      {sections: sections({whole: {worktrees: failed}})},
      'the uncommitted paths of every checkout',
    ],
    [
      'NC-cover-uncommitted',
      'the uncommitted paths of one checkout',
      {
        sections: sections({
          checkouts: [checkout({}), checkout({path: '/r2', uncommitted: null})],
        }),
      },
      'the uncommitted paths of 1 checkout (/r2)',
    ],
    [
      'NC-cover-folders',
      'an untracked folder, which git names without its files',
      {sections: sections({checkouts: [checkout({uncommitted: ['new/']})]})},
      'the files inside 1 untracked folder (/r/new/)',
    ],
    [
      'NC-cover-detached',
      'a detached HEAD, whose commits are on no branch',
      {sections: sections({checkouts: [checkout({branch: null})]})},
      'the commits of 1 checkout on a detached HEAD (/r)',
    ],
  ];
  for (const [tag, what, over, named] of MISSED) {
    test(`[${tag}] not read: ${what}. It is named, and nothing is said about the rest`, () => {
      const line = matchesLine(over);
      expect(line).toEndWith(`; not compared, so unknown: ${named}`);
      expect(line).not.toContain('nothing');
    });
  }

  test('[NC-cover-zero] a source that could not be read has no count, never 0', () => {
    for (const [whole, word] of [
      [{branches: failed}, 'branch'],
      [{pullRequests: failed}, 'open PR'],
      [{worktrees: failed}, 'checkout'],
    ] as const) {
      const lines = closing({sections: sections({whole})});
      const counted = (lines[3] ?? '').split('; not compared')[0] ?? '';
      expect(counted).not.toContain(word);
      expect(lines[2]).not.toMatch(
        new RegExp(`\\d+ (?:unmerged )?${word}`, 'u'),
      );
    }
  });
});

describe('V8: test-only fixture variables announce themselves', () => {
  const state = (fixtureData: string[]): ProjectState => ({
    about: [],
    beadsAt: [],
    fetch: false,
    fixtureData,
    generatedAt: '2026-12-21T12:00:00Z',
    repos: [],
    version: 1,
  });
  const plain = {color: false, width: null} as never;

  test('[NC-short] the short form cuts long kinds and says so, and never cuts a could not check', () => {
    const many = (kind: 'couldNotCheck' | 'question'): ReadFirstItem[] =>
      Array.from({length: 7}, (_, i) => ({
        files: [],
        kind,
        more: null,
        text: `${kind} number ${i + 1}`,
      }));
    const files = Array.from({length: 11}, (_, i) => `src/f${i}.ts`);
    const repo = {
      input: 'recipe-box',
      readFirst: [
        ...many('question'),
        ...many('couldNotCheck'),
        {files, kind: 'match', more: null, text: 'a branch matches'},
      ],
      readFirstCoverage: readFirstCoverage({
        about: [],
        fetch: FETCHED,
        sections: NONE,
      }),
      tookMs: 0,
    } as unknown as RepoState;
    const out = renderReadFirstOnly(
      {...state([]), repos: [repo]},
      'repo-status test',
      plain,
      'repo-tool',
    );
    expect(out).toContain('question number 5');
    expect(out).not.toContain('question number 6');
    expect(out).toContain(
      '2 more open questions not shown here: see BEADS AND QUESTIONS in the full output',
    );
    expect(out).toContain('couldNotCheck number 7');
    expect(out).toContain('src/f7.ts');
    expect(out).not.toContain('src/f8.ts');
    expect(out).toContain('and 3 more files');
    expect(out).toContain('Everything else: repo-tool recipe-box');
  });

  test('no fixture variable: no FIXTURE DATA line', () => {
    expect(factsText(state([]))).not.toContain('FIXTURE DATA');
  });

  test('a fixture variable: the first line of the text and of READ FIRST only says FIXTURE DATA', () => {
    const one = state(['PROJECT_STATE_SOURCES_FIXTURE=/x.json: canned']);
    for (const out of [
      factsText(one),
      renderReadFirstOnly(one, 'repo-status test', plain, 'x'),
    ]) {
      expect(out.split('\n')[0]).toBe(
        'FIXTURE DATA: this output is not real. PROJECT_STATE_SOURCES_FIXTURE=/x.json: canned',
      );
    }
  });
});
