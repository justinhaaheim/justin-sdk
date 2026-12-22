/**
 * SESSIONS and BEADS AND QUESTIONS (home-base-5igc3.113.4) on fixtures: an
 * invented issues.jsonl, invented transcripts, and stand-ins for threads
 * --json, triage live, readLiveSessions and findHolders. Every [NC-…] tag has
 * a negative control in negative-controls.ts.
 */

import type {SessionSources, SourcesFixture, VersionRead} from './sources';
import type {RepoSections, SessionItem} from './types';

import {afterAll, beforeAll, describe, expect, test} from 'bun:test';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {readRepoBeads} from './beads';
import {checkLiveRead, collectSessionsAndBeads} from './collect-sessions';
import {readFirstCoverage} from './coverage';
import {factsText, git} from './fixtures';
import {buildReadFirst, isActive, liveWords} from './read-first';
import {
  decideBrGate,
  fixtureSources,
  parseTriageLive,
  readBrPin,
  readThreads,
  readTriageLive,
  realSources,
} from './sources';

const NOW = new Date('2026-12-21T20:00:00.000Z');
const A = 'aaaaaaaa-0000-4000-8000-000000000001'; // working, in the worktree
const B = 'bbbbbbbb-0000-4000-8000-000000000002'; // stopped, waiting on you
const C = 'cccccccc-0000-4000-8000-000000000003'; // threads: working; triage: closed

let root: string;
let repo: string;
let wt: string;

function bead(fields: Record<string, unknown>): string {
  return JSON.stringify({
    created_at: '2026-11-07T21:34:00Z',
    issue_type: 'task',
    priority: 2,
    status: 'open',
    ...fields,
  });
}

function sections(): RepoSections {
  const notCollected = {
    command: null,
    kind: 'couldNotCheck' as const,
    reason: 'x',
  };
  return {
    beads: notCollected,
    branches: {
      kind: 'checked',
      value: {
        listed: [
          {
            aheadOfMain: 1,
            behindMain: 0,
            changedFiles: ['src/charts/chart-edit.ts'],
            disposition: 'review',
            hiddenByDefault: null,
            hits: [],
            lastCommitDate: '2026-12-21T00:00:00Z',
            lastWork: null,
            more: 'x',
            name: 'feature-chart',
            origin: {kind: 'none'},
            prs: [],
            where: 'local',
            worktree: wt,
          },
        ],
        merged: 0,
        mirrored: 0,
        prsNotChecked: null,
        total: 2,
      },
    },
    device: {kind: 'notApplicable', reason: 'not an app'},
    main: {
      kind: 'checked',
      value: {
        branch: 'main',
        more: 'x',
        originAsOf: null,
        upstream: {ahead: 0, behind: 0, kind: 'tracked', ref: 'origin/main'},
      },
    },
    pullRequests: {
      kind: 'checked',
      value: {indexCount: 0, indexLimit: 300, prs: []},
    },
    sessions: notCollected,
    worktrees: {
      kind: 'checked',
      value: {
        checkouts: [
          {
            branch: 'main',
            exists: true,
            failures: [],
            hits: [],
            isPrimary: true,
            more: 'x',
            path: repo,
            uncommitted: ['notes.md'],
            uncommittedReason: null,
            upstream: null,
          },
          {
            branch: 'feature-chart',
            exists: true,
            failures: [],
            hits: [],
            isPrimary: false,
            more: 'x',
            path: wt,
            uncommitted: ['src/charts/draft.ts'],
            uncommittedReason: null,
            upstream: null,
          },
        ],
        failures: [],
      },
    },
  };
}

function chain(state: string): Record<string, unknown> {
  return {
    cutOffAt: null,
    helpersRunning: 0,
    newestRecordAt: null,
    reason: state === 'unknown' ? 'why' : null,
    state,
    turnEndedAt: null,
    windowSeenAt: null,
  };
}

function baseFixture(): SourcesFixture {
  const thread = (
    id: string,
    over: Record<string, unknown>,
  ): Record<string, unknown> => ({
    beadId: `s-${id.slice(0, 1)}`,
    endingKind: 'replied',
    lastActivityAt: '2026-12-21T19:00:00.000Z',
    openQuestions: 0,
    repo: 'repo',
    requests: 1,
    section: 'stoppedOpen',
    sessionId: id,
    status: '⚠️ Open work, no blocker',
    title: `Session ${id.slice(0, 1)}`,
    ...over,
  });
  return {
    holders: {
      'repo-chart1': {
        bead: {
          db: 'x',
          id: 'repo-chart1',
          isRequest: true,
          notesFirstLine: null,
          stages: [],
          status: 'in_progress',
          title: 'Chart editing',
        },
        holders: [
          {
            problem: null,
            sessionBeadId: 's-b',
            sessionId: B,
            status: {kind: 'working'} as never,
            thisSession: false,
            title: 'Session b',
          },
        ],
        kind: 'found',
      },
      'repo-chart2': {kind: 'failed', reason: 'br: database is locked'},
    },
    liveProcesses: {kind: 'read', sessionIds: [A, C]},
    scan: {
      failures: [],
      kind: 'read',
      sessions: [
        {
          branch: 'feature-chart',
          cwd: wt,
          firstUserMessage: 'Build chart editing',
          lastTimestamp: '2026-12-21T19:50:00.000Z',
          resumeCommand: `cd '${wt}' && claude --resume ${A}`,
          sessionId: A,
        },
      ],
      tookMs: 1,
    },
    threads: {
      kind: 'read',
      sessions: [
        thread(A, {section: 'working', status: '🏃 Working'}) as never,
        thread(B, {
          lastActivityAt: '2026-12-13T10:35:01.000Z',
          section: 'needsYou',
          status: '🛑 Waiting on you (1 blocking question)',
        }) as never,
        thread(C, {
          endingKind: 'workingNow',
          section: 'working',
          status: '🏃 Working',
        }) as never,
      ],
      tookMs: 1,
    },
    transcripts: {
      [B]: {
        cwd: repo,
        firstUserMessage: 'b',
        kind: 'found',
        lastTimestamp: '2026-12-01T10:00:00.000Z',
        repoRoot: repo,
        resumeCommand: `claude --resume ${B}`,
      },
    },
    triage: {
      chains: {
        [A]: chain('working'),
        [B]: chain('closed'),
        [C]: chain('closed'),
      } as never,
      kind: 'read',
    },
    workingDirs: {[A]: {dirs: [repo, wt], kind: 'read'}},
  };
}

async function run(
  fixture: SourcesFixture,
  about: string[] = [],
  edit?: (s: SessionSources) => SessionSources,
): Promise<{
  readFirst: ReturnType<typeof buildReadFirst>;
  sections: RepoSections;
  text: string;
}> {
  const base = fixtureSources(fixture);
  const sources = edit == null ? base : edit(base);
  const repoSections = sections();
  const [out] = await collectSessionsAndBeads({
    about,
    beadsAt: new Map(),
    now: NOW,
    repos: [{root: repo, sections: repoSections}],
    sources,
    started: {live: sources.liveProcesses(), threads: sources.threads()},
  });
  if (out == null) throw new Error('no output');
  repoSections.sessions = out.sessions;
  repoSections.beads = out.beads;
  const readFirst = buildReadFirst({
    about,
    fetch: null,
    sections: repoSections,
  });
  const text = factsText({
    about,
    beadsAt: [],
    fetch: false,
    fixtureData: [],
    generatedAt: NOW.toISOString(),
    repos: [
      {
        fetch: null,
        input: 'repo',
        path: repo,
        readFirst,
        readFirstCoverage: readFirstCoverage({
          about,
          fetch: null,
          sections: repoSections,
        }),
        root: repo,
        sections: repoSections,
        tookMs: 1,
      },
    ],
    version: 1,
  });
  return {readFirst, sections: repoSections, text};
}

function shown(s: RepoSections): SessionItem[] {
  if (s.sessions.kind !== 'checked')
    throw new Error(JSON.stringify(s.sessions));
  return s.sessions.value.shown;
}

beforeAll(() => {
  // Real path: git prints /private/tmp/… for macOS's /tmp/… symlink.
  root = realpathSync(mkdtempSync(join(tmpdir(), 'project-state-sb-')));
  repo = join(root, 'repo');
  wt = join(repo, '.claude', 'worktrees', 'chart');
  mkdirSync(join(repo, '.beads'), {recursive: true});
  writeFileSync(
    join(repo, '.beads', 'issues.jsonl'),
    `${[
      bead({
        id: 'repo-q1',
        issue_type: 'question',
        labels: ['ask', `sid:${B}`],
        priority: 0,
        title: 'Which change should I build now?',
      }),
      bead({
        created_at: '2026-12-20T10:00:00Z',
        id: 'repo-q2',
        issue_type: 'question',
        labels: ['ask', `sid:${A}`],
        priority: 2,
        title: 'A later question',
      }),
      bead({
        description: 'Keep CHARTS after a restart',
        id: 'repo-chart1',
        labels: ['request', `sid:${B}`],
        status: 'in_progress',
        title: 'Show a legend',
      }),
      bead({
        id: 'repo-chart2',
        labels: ['request'],
        status: 'in_progress',
        title: 'Chart list order',
      }),
      bead({id: 'repo-old', status: 'closed', title: 'Chart done long ago'}),
      bead({
        id: 'repo-other',
        labels: ['request'],
        status: 'in_progress',
        title: 'Unrelated',
      }),
    ].join('\n')}\n`,
  );
});
afterAll(() => rmSync(root, {force: true, recursive: true}));

describe('sessions and beads from stand-ins', () => {
  test('[NC-p0-no-about] an open P0 question is in READ FIRST with no --about, with its age and session', async () => {
    const {readFirst} = await run(baseFixture());
    const q = readFirst.find((i) => i.kind === 'question');
    expect(q?.text).toContain('Open P0 question repo-q1');
    expect(q?.text).toContain('44 days old');
    expect(q?.text).toContain('"Session b"');
    expect(readFirst.filter((i) => i.kind === 'question')).toHaveLength(1);
  });

  test('[NC-about-description] --about finds a bead by a substring of its description, in progress first', async () => {
    const {readFirst, sections: s} = await run(baseFixture(), ['chart']);
    if (s.beads.kind !== 'checked') throw new Error(JSON.stringify(s.beads));
    expect(s.beads.value.matches.map((m) => m.id)).toEqual([
      'repo-chart1',
      'repo-chart2',
    ]);
    const item = readFirst.find((i) => i.text.startsWith('Bead repo-chart1 '));
    expect(item?.details?.[0]).toContain('held by s-b "Session b"');
    expect(item?.details?.[0]).toContain('closed (no window open)');
    expect(s.beads.value.unmatchedInProgressRequests.count).toBe(1);
  });

  test('[NC-holders-failed] a failed holders lookup says so for that bead, never "no holder"', async () => {
    const {readFirst, text} = await run(baseFixture(), ['chart']);
    const item = readFirst.find((i) => i.text.startsWith('Bead repo-chart2 '));
    expect(item?.details).toEqual([
      'holders could not be checked: br: database is locked',
    ]);
    expect(text).toContain(
      'holders could not be checked: br: database is locked',
    );
  });

  test('[NC-br-gate] a repo pinned to another br than home-base: no holder lookup opens its database, and READ FIRST names thread holders in that repo', async () => {
    const lookedUp: string[] = [];
    const fixture = baseFixture();
    fixture.brVersions = {
      homeBase: {kind: 'read', text: '0.7.6'},
      pinned: {kind: 'read', text: '0.1.37'},
      wouldRun: {kind: 'read', text: '0.1.37'},
    };
    const {readFirst, text} = await run(fixture, ['chart'], (s) => ({
      ...s,
      holders: async (id, at, db) => {
        lookedUp.push(`${id} ${db}`);
        return await s.holders(id, at, db);
      },
    }));
    expect(lookedUp).toEqual([]);
    const item = readFirst.find((i) => i.text.startsWith('Bead repo-chart1 '));
    expect(item?.details).toEqual([
      'holders not checked: this repo pins br 0.1.37 and home-base runs br 0.7.6; opening its database would migrate it (home-base-owau7)',
      `run in that repo: cd ${repo} && bun run justin-sdk thread holders repo-chart1`,
    ]);
    expect(text).toContain(
      'this repo pins br 0.1.37 and home-base runs br 0.7.6',
    );
  });

  test('holder lookups are given the repo own database, never null (F7)', async () => {
    const dbs: string[] = [];
    await run(baseFixture(), ['chart'], (s) => ({
      ...s,
      holders: async (id, at, db) => {
        dbs.push(db);
        return await s.holders(id, at, db);
      },
    }));
    expect(dbs).toEqual([
      join(repo, '.beads', 'beads.db'),
      join(repo, '.beads', 'beads.db'),
    ]);
  });

  test('decideBrGate: every version read and equal, or refused with why', () => {
    const v = (text: string): VersionRead => ({kind: 'read', text});
    expect(
      decideBrGate({
        homeBase: v('0.7.6'),
        pinned: v('0.7.6'),
        repoRoot: '/r',
        wouldRun: v('0.7.6'),
      }),
    ).toEqual({kind: 'ok'});
    expect(
      decideBrGate({
        homeBase: v('0.7.6'),
        pinned: v('0.7.6'),
        repoRoot: '/r',
        wouldRun: v('0.1.37'),
      }),
    ).toEqual({
      kind: 'refused',
      reason:
        'this repo pins br 0.7.6, but the br that runs in it is 0.1.37; opening its database would migrate it (home-base-owau7)',
    });
    const unread = decideBrGate({
      homeBase: v('0.7.6'),
      pinned: {kind: 'failed', reason: 'no mise.toml in /r'},
      repoRoot: '/r',
      wouldRun: v('0.7.6'),
    });
    expect(unread.kind).toBe('refused');
    expect(JSON.stringify(unread)).toContain(
      'the br version this repo pins could not be read: no mise.toml in /r',
    );
  });

  test('readBrPin reads the beads_rust pin from mise.toml, and fails without one', () => {
    const dir = join(root, 'pin');
    mkdirSync(dir, {recursive: true});
    expect(readBrPin(dir)).toEqual({
      kind: 'failed',
      reason: `no mise.toml in ${dir}`,
    });
    writeFileSync(
      join(dir, 'mise.toml'),
      '[tools]\n"github:Dicklesworthstone/beads_rust" = { version = "0.1.37", exe = "br" }\n',
    );
    expect(readBrPin(dir)).toEqual({kind: 'read', text: '0.1.37'});
    writeFileSync(join(dir, 'mise.toml'), '[tools]\nbun = "1.4.5"\n');
    expect(readBrPin(dir).kind).toBe('failed');
  });

  test('sessions: working, waiting on you, what their checkouts touch, the fixed last active', async () => {
    const {readFirst, sections: s, text} = await run(baseFixture(), ['chart']);
    const [a, b] = shown(s);
    expect(a?.sessionId).toBe(A);
    expect(a?.footprints.map((f) => [f.checkout, f.isLast])).toEqual([
      [wt, true],
      [repo, false],
    ]);
    expect(a?.hits[0]?.files).toEqual([
      'src/charts/draft.ts',
      'src/charts/chart-edit.ts',
    ]);
    expect(b?.sessionId).toBe(B);
    expect(b?.waitingOnYou).toBe(true);
    expect(b?.lastActive).toEqual({
      at: '2026-12-01T10:00:00.000Z',
      source: 'transcript',
    });
    expect(
      readFirst.some(
        (i) => i.kind === 'session' && i.text.includes('is working now'),
      ),
    ).toBe(true);
    expect(
      readFirst.some(
        (i) => i.kind === 'session' && i.text.includes('waiting on you'),
      ),
    ).toBe(true);
    expect(text).toContain('(shared with the primary checkout) notes.md');
    expect(text).not.toContain('last active:     2026-12-13');
  });

  test('[NC-stacked-session] a READ FIRST session item stacks its facts, one labelled field per line; the JSON text stays one sentence', async () => {
    const {readFirst, text} = await run(baseFixture(), ['chart']);
    const item = readFirst.find(
      (i) => i.kind === 'session' && i.text.includes('is working now'),
    );
    // The one sentence the JSON keeps.
    expect(item?.text).toContain(`in ${wt}, branch`);
    const lines = text.split('\n');
    const head = lines.findIndex((l) =>
      /^\s*\d+\. Session "Session a" \(/u.test(l),
    );
    expect(head).toBeGreaterThan(-1);
    const block = lines.slice(head, head + 10).join('\n');
    expect(lines[head]).not.toContain('working now');
    expect(block).toMatch(/\n\s+state: +working now/u);
    expect(block).toMatch(/\n\s+questions: +1 open question \(0 P0\)/u);
    expect(block).toMatch(
      new RegExp(`\\n\\s+checkouts: +${wt}  feature-chart\\n`, 'u'),
    );
    expect(block).toContain(
      `${repo}  main (primary: its uncommitted paths are shared with every session there) (worked there earlier)`,
    );
    expect(block).toMatch(/\n\s+touches: +"chart": src\/charts\/draft\.ts/u);
    // Question and bead items stack too.
    expect(text).toMatch(/\d+\. Open P0 question repo-q1: Which change/u);
    expect(text).toMatch(/\n\s+age: +44 days old/u);
    expect(text).toMatch(
      /\d+\. Bead repo-chart1: Show a legend\n\s+status: +in progress, a request/u,
    );
  });

  test('[NC-disagree] sources that disagree are printed, not resolved', async () => {
    const {sections: s, text} = await run(baseFixture());
    const c = shown(s).find((x) => x.sessionId === C);
    expect(c?.disagreements).toContain(
      'threads --json says "🏃 Working" (ending: workingNow); triage live says closed',
    );
    expect(c?.disagreements).toContain(
      'a claude process runs it, but triage live says closed',
    );
    expect(
      c?.disagreements.some((d) =>
        d.startsWith("repo-status's 14-day scan does not list it"),
      ),
    ).toBe(true);
    const b = shown(s).find((x) => x.sessionId === B);
    expect(
      b?.disagreements.some((d) =>
        d.startsWith('threads --json stores its last activity as 2026-12-13'),
      ),
    ).toBe(true);
    expect(text).toContain('triage live says closed');
  });

  test('[NC-least-reassuring] a session a claude process runs is on the first screen, every source quoted on one line, never "closed" or "stopped"', async () => {
    const {readFirst, text} = await run(baseFixture());
    const item = readFirst.find(
      (i) => i.kind === 'session' && i.text.includes('"Session c"'),
    );
    expect(item?.text).toContain(
      'a claude process is running it; threads --json says "🏃 Working" (ending: workingNow); triage live says closed',
    );
    expect(item?.text).not.toContain('stopped');
    expect(item?.text).not.toContain('closed (no window open)');
    const state = item?.display?.fields.find((f) => f.label === 'state');
    expect(state?.value.split('\n')[0]).toBe(
      'a claude process is running it; threads --json says "🏃 Working" (ending: workingNow); triage live says closed',
    );
    expect(text).toContain(
      'state:      a claude process is running it; threads --json says',
    );
  });

  test('[NC-window] a session older than the scan window is no disagreement; one inside it is', async () => {
    const {sections: s} = await run(baseFixture());
    const b = shown(s).find((x) => x.sessionId === B);
    expect(
      b?.disagreements.some((d) => d.startsWith("repo-status's 14-day scan")),
    ).toBe(false);
    const c = shown(s).find((x) => x.sessionId === C);
    expect(
      c?.disagreements.some((d) => d.startsWith("repo-status's 14-day scan")),
    ).toBe(true);
  });

  test('[NC-threads-fail] threads --json failing is could-not-check for its part, never "none"', async () => {
    const fx = baseFixture();
    fx.threads = {
      command: 'bun run threads --json',
      kind: 'failed',
      reason: 'threads --json failed (exit 1), printing nothing',
    };
    const {readFirst, sections: s} = await run(fx);
    if (s.sessions.kind !== 'checked') throw new Error('sessions');
    expect(s.sessions.value.sources.threads).toMatchObject({
      kind: 'couldNotCheck',
    });
    expect(
      readFirst.some(
        (i) =>
          i.kind === 'couldNotCheck' &&
          i.text.includes('threads --json could not be read'),
      ),
    ).toBe(true);
    expect(shown(s).map((x) => x.sessionId)).toContain(A);
  });

  test('[NC-triage-fail] triage live failing makes every state could-not-check, never closed', async () => {
    const fx = baseFixture();
    fx.triage = {
      command: 'triage live',
      kind: 'failed',
      reason: 'triage live --json failed (exit 1)',
    };
    const {readFirst, sections: s} = await run(fx);
    for (const x of shown(s)) expect(x.live.kind).toBe('couldNotCheck');
    expect(
      readFirst.some((i) =>
        i.text.includes('triage live --json could not be read'),
      ),
    ).toBe(true);
  });

  test('[NC-live-fail] a failed live-process read is could-not-check; one that misses this session is too', async () => {
    const fx = baseFixture();
    fx.liveProcesses = {
      command: 'ps',
      kind: 'failed',
      reason: 'cmux socket refused',
    };
    const {readFirst, sections: s} = await run(fx);
    for (const x of shown(s)) expect(x.liveProcess).toBeNull();
    expect(
      readFirst.some((i) =>
        i.text.includes(
          'The live-process read (readLiveSessions) could not be read',
        ),
      ),
    ).toBe(true);
    const partial = checkLiveRead(
      {kind: 'read', sessionIds: new Set([A]), tookMs: 1},
      'ffffffff-self',
    );
    expect(partial.kind).toBe('failed');
    expect(
      checkLiveRead({kind: 'read', sessionIds: new Set([A]), tookMs: 1}, A)
        .kind,
    ).toBe('read');
  });

  test('scan and threads both failing: SESSIONS could not check', async () => {
    const fx = baseFixture();
    fx.threads = {command: 't', kind: 'failed', reason: 'threads down'};
    fx.scan = {command: 's', kind: 'failed', reason: 'scan down'};
    const {readFirst, sections: s} = await run(fx);
    expect(s.sessions.kind).toBe('couldNotCheck');
    expect(
      readFirst.some((i) => i.text.startsWith('SESSIONS could not be checked')),
    ).toBe(true);
  });
});

describe('readers on fixtures', () => {
  test('[NC-threads-reader] a threads --json that exits 1 with nothing printed is a failure', async () => {
    const script = join(root, 'threads-fail.sh');
    writeFileSync(script, '#!/bin/sh\nexit 1\n');
    chmodSync(script, 0o755);
    const read = await readThreads([script]);
    expect(read).toMatchObject({kind: 'failed'});
    if (read.kind === 'failed')
      expect(read.reason).toContain('printing nothing');
  });

  test('[NC-live-states] triage live gets the contract on stdin, naming the states it may answer with', async () => {
    const script = join(root, 'triage.sh');
    writeFileSync(
      script,
      `#!/bin/sh\ncat > '${join(root, 'stdin.json')}'\necho '{"version":1,"checkedAt":"x","heartbeat":{},"chains":[{"key":"${A}","sessionId":"${A}","state":"idle","reason":null,"windowSeenAt":null,"newestRecordAt":null,"turnEndedAt":null,"cutOffAt":null,"helpersRunning":0}]}'\n`,
    );
    chmodSync(script, 0o755);
    const read = await readTriageLive([A], [script]);
    expect(read.kind === 'read' ? read.bySessionId.get(A)?.state : null).toBe(
      'idle',
    );
    const sent = JSON.parse(
      await Bun.file(join(root, 'stdin.json')).text(),
    ) as Record<string, unknown>;
    expect(sent).toEqual({
      chains: [{key: A, sessionId: A}],
      states: ['waking', 'paused', 'asking'],
      version: 1,
    });
  });

  test('[NC-live-asking] a session at a pop-up reads as waiting on you with its question, never waiting on background work (home-base-5igc3.123.1 A6)', () => {
    const entry = {
      ask: {
        questions: [
          {
            header: 'Kettle',
            multiSelect: false,
            options: ['Copper', 'Steel'],
            question: 'Which kettle goes on the stove?',
          },
        ],
        since: '2026-01-02T10:00:00.000Z',
        tool: 'AskUserQuestion',
        waitingFor: 'input needed',
      },
      key: A,
      sessionId: A,
      state: 'asking',
    };
    const parsed = parseTriageLive(
      JSON.stringify({chains: [entry], version: 1}),
    );
    if (!parsed.ok) throw new Error(parsed.reason);
    const read = parsed.bySessionId.get(A);
    const words = liveWords(read == null ? null : {kind: 'read', ...read});
    expect(words).toStartWith('waiting on you: a question in its tab since ');
    expect(words).toContain(
      'Kettle: Which kettle goes on the stove? (Copper / Steel)',
    );
    expect(words).not.toContain('background work');
    expect(isActive('asking')).toBe(true);
  });

  test('[NC-live-unknown] a state this code does not know is read, and shown as itself', () => {
    const entry = {key: A, sessionId: A, state: 'hibernating'};
    const parsed = parseTriageLive(
      JSON.stringify({chains: [entry], version: 1}),
    );
    if (!parsed.ok) throw new Error(parsed.reason);
    const read = parsed.bySessionId.get(A);
    expect(read?.state).toBe('hibernating');
    const words = liveWords(read == null ? null : {kind: 'read', ...read});
    expect(words).toStartWith('hibernating');
    expect(words).not.toMatch(/idle|closed|unknown/u);
  });

  test('waking and paused have words of their own, never idle or closed', () => {
    const at = (state: string): string =>
      liveWords({
        cutOffAt: null,
        helpersRunning: 0,
        kind: 'read',
        newestRecordAt: null,
        reason: null,
        state,
        turnEndedAt: null,
        windowSeenAt: null,
      });
    expect(at('waking')).toContain('will wake it');
    expect(at('paused')).toStartWith('paused');
    expect(isActive('waking') && isActive('paused')).toBe(true);
    expect(isActive('idle') || isActive('hibernating')).toBe(false);
  });

  test('invented transcripts: the scan and every working directory', async () => {
    const top = join(root, 'tx-repo');
    mkdirSync(join(top, '.claude', 'worktrees', 'w'), {recursive: true});
    git(top, ['init', '-q', '-b', 'main']);
    const projects = join(root, 'projects');
    const dir = join(projects, top.replace(/[^a-zA-Z0-9]/gu, '-'));
    mkdirSync(dir, {recursive: true});
    const id = 'dddddddd-0000-4000-8000-000000000004';
    const rec = (type: string, at: string, cwd: string, text: string): string =>
      JSON.stringify({
        cwd,
        message: {content: text, role: type},
        sessionId: id,
        timestamp: at,
        type,
        uuid: at,
      });
    writeFileSync(
      join(dir, `${id}.jsonl`),
      `${[
        rec('user', '2026-12-21T10:00:00.000Z', top, 'Start the chart work'),
        rec(
          'assistant',
          '2026-12-21T10:01:00.000Z',
          join(top, '.claude', 'worktrees', 'w'),
          'In the worktree',
        ),
        rec('user', '2026-12-21T10:02:00.000Z', top, 'Back in the primary'),
        JSON.stringify({
          content: 'reloaded',
          cwd: top,
          sessionId: id,
          subtype: 'informational',
          timestamp: '2026-12-21T12:00:00.000Z',
          type: 'system',
        }),
      ].join('\n')}\n`,
    );
    const sources = realSources({
      ...process.env,
      JUSTIN_THREADS_TRANSCRIPTS_ROOT: projects,
    });
    const dirs = await sources.workingDirs(id);
    expect(dirs).toEqual({
      dirs: [join(top, '.claude', 'worktrees', 'w'), top],
      kind: 'read',
    });
    const scan = await sources.scan(top, new Date('2026-12-21T13:00:00.000Z'));
    if (scan.kind !== 'read') throw new Error(scan.reason);
    expect(scan.sessions.map((s) => [s.sessionId, s.lastTimestamp])).toEqual([
      [id, '2026-12-21T10:02:00.000Z'],
    ]);
  });

  test('[NC-beads-at] --beads-at reads the export at that commit, and says which rev', () => {
    const top = join(root, 'at-repo');
    mkdirSync(join(top, '.beads'), {recursive: true});
    git(top, ['init', '-q', '-b', 'main']);
    writeFileSync(
      join(top, '.beads', 'issues.jsonl'),
      `${bead({id: 'at-q', issue_type: 'question', labels: ['ask'], priority: 0, title: 'Then'})}\n`,
    );
    git(top, ['add', '.beads/issues.jsonl']);
    git(top, [
      '-c',
      'user.email=t@e',
      '-c',
      'user.name=T',
      'commit',
      '-q',
      '-m',
      'then',
    ]);
    writeFileSync(
      join(top, '.beads', 'issues.jsonl'),
      `${bead({id: 'at-q', issue_type: 'question', labels: ['ask'], priority: 0, status: 'closed', title: 'Now'})}\n`,
    );
    const then = readRepoBeads(top, 'HEAD');
    const now = readRepoBeads(top, null);
    if (then.kind !== 'read' || now.kind !== 'read') throw new Error('read');
    expect(then.source).toEqual({
      kind: 'git',
      path: '.beads/issues.jsonl',
      rev: 'HEAD',
    });
    expect(then.records[0]?.status).toBe('open');
    expect(now.records[0]?.status).toBe('closed');
    expect(readRepoBeads(top, 'no-such-rev').kind).toBe('couldNotCheck');
  });
});
