/**
 * home-base-bomy5.7.1: each repo declares a short `projectTag` in its own
 * justin-sdk.config.json, and every session name says "[TAG] <title>".
 *
 * Four fixture repos, each with one tracked session, read through ONE inbox
 * whose caller sits in the HOME repo:
 *   home-base        projectTag "HOME"        → [HOME]
 *   audio-journal-1  projectTag "AJ"          → [AJ]   (plus an untracked session)
 *   plain            no projectTag            → [PLAIN]
 *   broken           projectTag "home base!"  → [BROKEN], and a config problem
 */
import type {InboxRead} from '../src/thread/session-inbox';
import type {Sandbox} from './sandbox';

import {afterAll, beforeAll, describe, expect, test} from 'bun:test';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'fs';
import {basename, dirname, join} from 'path';

import {runBr} from '../src/beads/br';
import {PLAIN_STYLE} from '../src/cli-style';
import {messageLogPath} from '../src/thread/archive';
import {
  primaryCheckoutOf,
  resolveRepoTag,
  resolveThreadConfig,
} from '../src/thread/config';
import {readMessagesLine} from '../src/thread/handoff-read-messages';
import {MAYOR_SUCCESSOR_SENTENCE} from '../src/thread/mayor-sentence';
import {serializeMessageLine} from '../src/thread/message-log';
import {partOneView, renderPartOne} from '../src/thread/part-one';
import {
  CONDUCTOR_ROLE_LABEL,
  ensureSessionBead,
  MAYOR_ROLE_LABEL,
} from '../src/thread/session-bead';
import {unreadableAction} from '../src/thread/session-card';
import {handoffBlock} from '../src/thread/session-handoff';
import {inboxJson, readInbox, renderInbox} from '../src/thread/session-inbox';
import {untrackedLine} from '../src/thread/session-untracked';
import {addLinkedWorktree, initRepo} from './git-fixtures';
import {needBr} from './pinned-br';
import {createSandbox} from './sandbox';

const NOW = new Date('2030-01-01T12:00:00.000Z');
const TZ = 'UTC';
const AT = '2030-01-01T10:00:00.000Z';

let sb: Sandbox;
let env: Record<string, string | undefined>;
const repos: Record<string, string> = {};
const ids: Record<string, string> = {};
const beads: Record<string, string> = {};
const UNTRACKED = '1b0c0000-1111-4222-8333-0000000000ff';

function writeFile(path: string, text: string): void {
  mkdirSync(dirname(path), {recursive: true});
  writeFileSync(path, text);
}

function transcript(id: string, cwd: string, text: string): void {
  const path = join(
    sb.path,
    'projects',
    cwd.replace(/[^a-zA-Z0-9]/g, '-'),
    `${id}.jsonl`,
  );
  writeFile(
    path,
    [
      {
        cwd,
        entrypoint: 'cli',
        message: {content: text, role: 'user'},
        sessionId: id,
        timestamp: AT,
        type: 'user',
        uuid: `${id}-u`,
      },
      {
        cwd,
        message: {
          role: 'assistant',
          usage: {
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 1000,
            input_tokens: 10,
          },
        },
        sessionId: id,
        timestamp: AT,
        type: 'assistant',
      },
    ]
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n',
  );
  // The scan windows by file time, so date it at NOW like its records.
  utimesSync(path, NOW, NOW);
}

/** A session bead, a message log and a transcript for one session in `repo`. */
function trackedSession(n: number, repo: string, title: string): void {
  const id = `1b0c0000-1111-4222-8333-${String(n).padStart(12, '0')}`;
  const filed = ensureSessionBead({
    cwd: repo,
    env: {...env, CLAUDE_CODE_SESSION_ID: id},
    firstPrompt: {at: AT, text: title},
    now: new Date(AT),
    sessionId: id,
  });
  if (filed.kind !== 'created') throw new Error(filed.detail);
  ids[title] = id;
  beads[title] = filed.beadId;
  writeFile(
    messageLogPath(id, env),
    serializeMessageLine({
      at: AT,
      cwd: repo,
      event: 'UserPromptSubmit',
      role: 'user',
      text: title,
    }),
  );
  transcript(id, repo, title);
}

const CONFIGS: Record<string, object | null> = {
  'audio-journal-1': {projectTag: 'AJ'},
  broken: {projectTag: 'home base!'},
  'home-base': {projectTag: 'HOME'},
  plain: null,
};

const TITLES: Record<string, string> = {
  'audio-journal-1': 'Sort the voice memos',
  broken: 'Fix the broken tag',
  'home-base': 'Fix the login bug',
  plain: 'Tidy the plain repo',
};

beforeAll(() => {
  needBr();
  sb = createSandbox();
  const xdg = join(sb.path, 'xdg');
  writeFile(
    join(xdg, 'justin-sdk', 'config.json'),
    JSON.stringify({
      componentConfig: {thread: {enabled: true, sessionBeads: true}},
    }),
  );
  env = {
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CMUX_SURFACE_ID: undefined,
    CMUX_WORKSPACE_ID: undefined,
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state'),
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'projects'),
    XDG_CONFIG_HOME: xdg,
  };
  let n = 0;
  for (const [name, config] of Object.entries(CONFIGS)) {
    const files: Record<string, string> = {'README.md': `# ${name}\n`};
    if (config != null) {
      files['justin-sdk.config.json'] = `${JSON.stringify(config)}\n`;
    }
    const repo = initRepo(sb, name, files);
    const init = runBr(repo, ['init', '--prefix', 't', '-q']);
    if (!init.ok) throw new Error(`br init: ${init.reason ?? '?'}`);
    repos[name] = repo;
    n += 1;
    trackedSession(n, repo, TITLES[name] ?? name);
  }
  // A session in the AJ repo with no session bead: the ❔ Not tracked kind.
  transcript(UNTRACKED, repos['audio-journal-1'] ?? '', 'Export the memos');
});

afterAll(() => {
  sb.cleanup();
});

/** The inbox as the HOME repo's caller reads it. */
async function read(): Promise<InboxRead> {
  const result = await readInbox({
    cwd: repos['home-base'] ?? '',
    days: 30,
    devRoot: sb.path,
    env,
    now: NOW,
    repo: null,
  });
  if (result.kind !== 'read') throw new Error(result.reason);
  return result.read;
}

function rowOf(r: InboxRead, sessionId: string) {
  const row = r.rows.find((candidate) => candidate.sessionId === sessionId);
  if (row == null) throw new Error(`no row for ${sessionId}`);
  return row;
}

describe('projectTag resolution (home-base-bomy5.7.1)', () => {
  test('valid → the tag; absent → the folder uppercased; invalid → the folder uppercased AND a named problem', () => {
    const tagOf = (name: string): string =>
      resolveRepoTag({checkout: repos[name] ?? null, env, repo: name});
    expect(tagOf('home-base')).toBe('HOME');
    expect(tagOf('audio-journal-1')).toBe('AJ');
    expect(tagOf('plain')).toBe('PLAIN');
    expect(tagOf('broken')).toBe('BROKEN');

    const plain = resolveThreadConfig({cwd: repos.plain, env});
    expect(plain.projectTag).toBeNull();
    expect(plain.problems).toEqual([]);

    const broken = resolveThreadConfig({cwd: repos.broken, env});
    expect(broken.projectTag).toBeNull();
    expect(broken.problems).toHaveLength(1);
    expect(broken.problems[0]).toContain('projectTag');
    expect(broken.problems[0]).toContain('"home base!"');
    // The bad tag costs only the tag: the file's other settings still apply.
    expect(broken.enabled).toBe(true);
  });

  test('a user-level projectTag is ignored: the tag is per repo', () => {
    const xdg = join(sb.path, 'xdg-user-tag');
    writeFile(
      join(xdg, 'justin-sdk', 'config.json'),
      JSON.stringify({projectTag: 'USER'}),
    );
    expect(
      resolveRepoTag({
        checkout: repos.plain ?? null,
        env: {...env, XDG_CONFIG_HOME: xdg},
        repo: 'plain',
      }),
    ).toBe('PLAIN');
  });

  test('a checkout that is gone falls back to the folder name; an unknown repo has no tag', () => {
    expect(
      resolveRepoTag({checkout: join(sb.path, 'nowhere'), env, repo: 'gone'}),
    ).toBe('GONE');
    expect(resolveRepoTag({checkout: null, env, repo: null})).toBeNull();
  });
});

describe('the dashboard shows each session its OWN repo tag (AC 2)', () => {
  test('thread inbox --json: card.repoTag and model.repoTag per repo; card.repo stays the folder', async () => {
    const json = inboxJson(await read());
    const byId = new Map(json.sessions.map((s) => [s.sessionId, s]));
    for (const [name, want] of [
      ['home-base', 'HOME'],
      ['audio-journal-1', 'AJ'],
      ['plain', 'PLAIN'],
      ['broken', 'BROKEN'],
    ] as const) {
      const s = byId.get(ids[TITLES[name] ?? ''] ?? '');
      expect({name, repo: s?.card.repo, tag: s?.card.repoTag}).toEqual({
        name,
        repo: name,
        tag: want,
      });
      expect(s?.model?.repoTag).toBe(want);
    }
    expect(byId.get(UNTRACKED)?.card.repoTag).toBe('AJ');
  });

  test('the printed inbox heads each card "[TAG] <title>"', async () => {
    const text = renderInbox(await read(), {
      all: true,
      days: 30,
      now: NOW,
      order: 'recent',
      style: PLAIN_STYLE,
      timeZone: TZ,
    });
    expect(text).toContain('[HOME] Fix the login bug');
    expect(text).toContain('[AJ] Sort the voice memos');
    expect(text).toContain('[PLAIN] Tidy the plain repo');
    expect(text).toContain('[BROKEN] Fix the broken tag');
    expect(text).not.toContain('[HOME-BASE]');
    expect(text).not.toContain('[AUDIO-JOURNAL-1]');
  });

  test('the untracked one-liner says "[AJ] <his first message>"', async () => {
    const row = rowOf(await read(), UNTRACKED);
    expect(
      untrackedLine(row.card, 'Export the memos', {
        caveat: null,
        command: 'bun run --cwd /r justin-sdk thread focus x',
      }),
    ).toStartWith('❔ [AJ] Export the memos');
  });
});

describe('Part 1 and the handoff block (AC 1)', () => {
  test('Part 1 Session line: [HOME], [AJ], [PLAIN], [BROKEN]', async () => {
    const r = await read();
    for (const [name, want] of [
      ['home-base', '[HOME] Fix the login bug'],
      ['audio-journal-1', '[AJ] Sort the voice memos'],
      ['plain', '[PLAIN] Tidy the plain repo'],
      ['broken', '[BROKEN] Fix the broken tag'],
    ] as const) {
      const row = rowOf(r, ids[TITLES[name] ?? ''] ?? '');
      if (row.loaded == null) throw new Error(`${name} did not load`);
      const text = renderPartOne(
        partOneView({
          // Only the Session line is checked; the action line is a stand-in.
          action: unreadableAction('not checked here'),
          counts: row.loaded.counts,
          model: row.loaded.model,
          now: NOW,
          optional: null,
          status: row.loaded.status,
          timeZone: TZ,
        }),
        PLAIN_STYLE,
      );
      const session = text
        .split('\n')
        .find((line) => line.includes('Session:'));
      expect({name, session}).toEqual({
        name,
        session: expect.stringContaining(want) as string,
      });
    }
  });

  // home-base-n1qy7.16: componentConfig.thread.handoff.readMessages is on by
  // default for every session (E1, E2), in the same place as before (E3), and
  // false is the off switch (E4). The AJ fixture's configs never set it.
  const reading = () => {
    const title = TITLES['audio-journal-1'] ?? '';
    const beadId = beads[title] ?? '';
    const repo = repos['audio-journal-1'] ?? '';
    const sessionId = ids[title] ?? '';
    const call = async (readMessages?: boolean) => {
      const block = await handoffBlock({
        cwd: repo,
        env,
        note: null,
        now: NOW,
        readMessages,
        sessionBeadId: beadId,
        sessionId,
        timeZone: TZ,
      });
      if (!block.ok) throw new Error(block.reason);
      return block.text;
    };
    return {
      beadId,
      call,
      continuesLine: `- Run \`bun run justin-sdk thread request --continues ${beadId}\` to receive the handoff from a previous session.`,
      line: `- ${readMessagesLine(beadId)}`,
      projectConfig: join(repo, 'justin-sdk.config.json'),
      repo,
      sessionId,
      userConfig: join(env.XDG_CONFIG_HOME ?? '', 'justin-sdk', 'config.json'),
    };
  };

  /** Runs `body` with `handoff` as the file's componentConfig.thread.handoff. */
  async function withHandoffConfig(
    file: string,
    handoff: Record<string, unknown>,
    body: () => Promise<void>,
  ): Promise<void> {
    const before = readFileSync(file, 'utf8');
    const config = JSON.parse(before) as {
      componentConfig?: {thread?: Record<string, unknown>};
    };
    writeFileSync(
      file,
      JSON.stringify({
        ...config,
        componentConfig: {
          ...config.componentConfig,
          thread: {...config.componentConfig?.thread, handoff},
        },
      }),
    );
    try {
      await body();
    } finally {
      writeFileSync(file, before);
    }
  }

  async function withRole(
    repo: string,
    beadId: string,
    label: string,
    body: () => Promise<void>,
  ): Promise<void> {
    const added = runBr(repo, ['label', 'add', beadId, '-l', label]);
    if (!added.ok) throw new Error(`br label add: ${added.reason ?? '?'}`);
    try {
      await body();
    } finally {
      runBr(repo, ['label', 'remove', beadId, '-l', label]);
    }
  }

  test('with no readMessages in any config, an ordinary session`s block gets the reading line right after the --continues line', async () => {
    const {beadId, call, continuesLine, line, sessionId} = reading();
    const plainDefault = await call();
    expect(plainDefault).toContain(line);
    expect(plainDefault).toContain(
      `\`bun run justin-sdk thread messages --chain ${beadId} --sessions 3 --annotate\``,
    );
    // The whole pick-up list, in order: the line is the second item.
    expect(plainDefault.slice(plainDefault.indexOf('**To pick it up:**'))).toBe(
      [
        '**To pick it up:**',
        continuesLine,
        line,
        '- Every open request and question above carries over to the new session. The note is the order to take them in, not the whole scope.',
        `- To read the old session: \`claude --resume ${sessionId}\` or \`bun run justin-sdk thread show ${beadId}\``,
      ].join('\n'),
    );
    expect(await call(true)).toBe(plainDefault);
  });

  test('readMessages false, passed in or in the project or user config, leaves an ordinary session`s block without the line, and nothing else changes', async () => {
    const {call, line, projectConfig, userConfig} = reading();
    const on = await call();
    const off = await call(false);
    expect(off).not.toContain('--sessions 3');
    expect(on.replace(`\n${line}`, '')).toBe(off);

    await withHandoffConfig(projectConfig, {readMessages: false}, async () => {
      expect(await call()).toBe(off);
      // An argument still wins over the config.
      expect(await call(true)).toBe(on);
    });
    await withHandoffConfig(userConfig, {readMessages: false}, async () => {
      expect(await call()).toBe(off);
      // The project layer wins over the user layer.
      await withHandoffConfig(projectConfig, {readMessages: true}, async () => {
        expect(await call()).toBe(on);
      });
    });
  });

  test("a mayor's block has the line right after the mayor-skill line by default; false gives the block without it", async () => {
    const {beadId, call, line, projectConfig, repo} = reading();
    await withRole(repo, beadId, MAYOR_ROLE_LABEL, async () => {
      const mayorDefault = await call();
      const mayorOff = await call(false);
      expect(mayorDefault).toContain(
        `- ${MAYOR_SUCCESSOR_SENTENCE}\n${line}\n`,
      );
      expect(mayorOff).toContain(MAYOR_SUCCESSOR_SENTENCE);
      expect(mayorOff).not.toContain('--sessions 3');
      expect(mayorDefault.replace(`\n${line}`, '')).toBe(mayorOff);
      await withHandoffConfig(
        projectConfig,
        {readMessages: false},
        async () => {
          expect(await call()).toBe(mayorOff);
        },
      );
    });
  });

  test("a conductor's block is an ordinary session's block: the line right after the --continues line by default, none with false", async () => {
    const {beadId, call, continuesLine, line, projectConfig, repo} = reading();
    const plainDefault = await call();
    const plainOff = await call(false);
    await withRole(repo, beadId, CONDUCTOR_ROLE_LABEL, async () => {
      const conductorDefault = await call();
      const conductorOff = await call(false);
      expect(conductorDefault).toContain(`${continuesLine}\n${line}\n`);
      expect(conductorDefault).not.toContain(MAYOR_SUCCESSOR_SENTENCE);
      // E2: the role label is not read, so the blocks are the plain ones.
      expect(conductorDefault).toBe(plainDefault);
      expect(conductorOff).toBe(plainOff);
      await withHandoffConfig(
        projectConfig,
        {readMessages: false},
        async () => {
          expect(await call()).toBe(plainOff);
        },
      );
    });
  });

  test('the handoff block names the session "[AJ] <title>", called from the HOME repo', async () => {
    const title = TITLES['audio-journal-1'] ?? '';
    const block = await handoffBlock({
      cwd: repos['audio-journal-1'] ?? '',
      env,
      note: null,
      now: NOW,
      sessionBeadId: beads[title] ?? '',
      sessionId: ids[title] ?? '',
      timeZone: TZ,
    });
    if (!block.ok) throw new Error(block.reason);
    expect(block.text).toContain(
      `- **Session:** [AJ] ${title} (${beads[title] ?? ''})`,
    );
  });

  // home-base-z7o2m D7: componentConfig.thread.handoff.pickupMessages.
  test("the pickupMessages knob adds his typed messages; off, the block is byte-for-byte the default's", async () => {
    const title = TITLES['audio-journal-1'] ?? '';
    const call = (pickupMessages?: boolean) =>
      handoffBlock({
        cwd: repos['audio-journal-1'] ?? '',
        env,
        note: null,
        now: NOW,
        pickupMessages,
        sessionBeadId: beads[title] ?? '',
        sessionId: ids[title] ?? '',
        timeZone: TZ,
      });
    const unset = await call();
    const off = await call(false);
    const on = await call(true);
    if (!unset.ok || !off.ok || !on.ok) throw new Error('no block');
    expect(off.text).toBe(unset.text);
    expect(off.text).not.toContain("Justin's messages in this session");
    const id = `${(ids[title] ?? '').slice(0, 8)}.1`;
    expect(on.text).toContain(
      `**Justin's messages in this session** — his words only, as he typed them; Claude's replies are not included:\n\n- \`${id}\``,
    );
    expect(on.text).toContain(`   ${title}`);
    expect(on.text).toContain('thread messages --context <id>');
    // The section sits before the pickup steps, which stay last.
    expect(on.text.indexOf("Justin's messages")).toBeLessThan(
      on.text.indexOf('**To pick it up:**'),
    );
  });
});

/**
 * home-base-bomy5.7.2: a worktree that branched before its repo committed the
 * tag has no `projectTag` in its own config, and must still show the repo's
 * tag. The tag comes from the PRIMARY checkout; the session's own checkout and
 * then the folder name are the fallbacks.
 */
describe('a worktree shows its PRIMARY checkout tag (home-base-bomy5.7.2)', () => {
  const wt: Record<string, string> = {};
  const IN_WORKTREE = '1b0c0000-1111-4222-8333-0000000000ee';

  /** A linked worktree whose own justin-sdk.config.json is `config` (null: none). */
  function worktree(primary: string, dest: string, config: object | null) {
    addLinkedWorktree(primary, dest, basename(dest));
    const file = join(dest, 'justin-sdk.config.json');
    rmSync(file, {force: true});
    if (config != null) writeFile(file, `${JSON.stringify(config)}\n`);
    return dest;
  }

  beforeAll(() => {
    const home = repos['home-base'] ?? '';
    const aj = repos['audio-journal-1'] ?? '';
    const plain = repos.plain ?? '';
    const broken = repos.broken ?? '';
    // The live case: branched before the tag commit, so its own file lacks it.
    wt.underClaude = worktree(
      home,
      join(home, '.claude', 'worktrees', 'old-branch'),
      {componentConfig: {thread: {enabled: true}}},
    );
    // Never created: a session whose worktree was removed.
    wt.gone = join(aj, '.claude', 'worktrees', 'gone-branch');
    // A linked worktree outside .claude/worktrees: only its .git file knows.
    wt.elsewhere = worktree(aj, join(sb.path, 'elsewhere', 'aj-side'), {});
    wt.plainOwnTag = worktree(
      plain,
      join(plain, '.claude', 'worktrees', 'own-tag'),
      {projectTag: 'PW'},
    );
    wt.plainNoTag = worktree(
      plain,
      join(plain, '.claude', 'worktrees', 'no-tag'),
      null,
    );
    wt.brokenOwnTag = worktree(
      broken,
      join(broken, '.claude', 'worktrees', 'own-tag'),
      {projectTag: 'BRK'},
    );
    // An untracked session that ran in the HOME worktree.
    transcript(IN_WORKTREE, wt.underClaude, 'Work in the old branch');
  });

  const tagOf = (checkout: string, repo: string): string =>
    resolveRepoTag({checkout, env, repo});

  test('a worktree under <primary>/.claude/worktrees whose own config lacks the key shows the primary tag', () => {
    const own = resolveThreadConfig({cwd: wt.underClaude, env});
    // The fixture is what the test claims: its own file declares no tag.
    expect(own.projectRoot).toBe(wt.underClaude ?? '');
    expect(own.projectTag).toBeNull();
    expect(tagOf(wt.underClaude ?? '', 'home-base')).toBe('HOME');
  });

  test('a gone worktree path under .claude/worktrees shows the primary tag', () => {
    expect(existsSync(wt.gone ?? '')).toBe(false);
    expect(primaryCheckoutOf(wt.gone ?? '')).toBe(
      repos['audio-journal-1'] ?? '',
    );
    expect(tagOf(wt.gone ?? '', 'audio-journal-1')).toBe('AJ');
  });

  test('a worktree outside .claude/worktrees is traced through its .git file to the primary', () => {
    const dotGit = readFileSync(join(wt.elsewhere ?? '', '.git'), 'utf8');
    expect(dotGit).toStartWith('gitdir: ');
    expect(dotGit).toContain(join('.git', 'worktrees'));
    expect(primaryCheckoutOf(wt.elsewhere ?? '')).toBe(
      repos['audio-journal-1'] ?? '',
    );
    expect(tagOf(wt.elsewhere ?? '', 'audio-journal-1')).toBe('AJ');
  });

  test('a primary checkout is its own primary; a submodule-style gitdir is not traced', () => {
    expect(primaryCheckoutOf(repos['home-base'] ?? '')).toBe(
      repos['home-base'] ?? '',
    );
    const fake = join(sb.path, 'fake-submodule');
    writeFile(join(fake, '.git'), 'gitdir: ../plain/.git/modules/fake\n');
    expect(primaryCheckoutOf(fake)).toBe(fake);
  });

  test('a primary without the key falls back to the checkout config, then the folder name', () => {
    expect(tagOf(wt.plainOwnTag ?? '', 'plain')).toBe('PW');
    expect(tagOf(wt.plainNoTag ?? '', 'plain')).toBe('PLAIN');
    // An INVALID primary tag is skipped the same way, and still reported.
    expect(tagOf(wt.brokenOwnTag ?? '', 'broken')).toBe('BRK');
    expect(
      resolveThreadConfig({cwd: repos.broken, env}).problems.join('\n'),
    ).toContain('"home base!"');
  });

  test('one cache reads each primary once', () => {
    const cache = new Map<string, string | null>();
    expect(
      resolveRepoTag({cache, checkout: wt.underClaude ?? '', env, repo: 'x'}),
    ).toBe('HOME');
    expect([...cache]).toEqual([[repos['home-base'] ?? '', 'HOME']]);
    // A cached answer is used as is: the file is not read again.
    cache.set(repos['home-base'] ?? '', 'CACHED');
    expect(
      resolveRepoTag({cache, checkout: wt.underClaude ?? '', env, repo: 'x'}),
    ).toBe('CACHED');
  });

  test('thread inbox --json: the session in the HOME worktree carries HOME, not HOME-BASE', async () => {
    const json = inboxJson(await read());
    const session = json.sessions.find((s) => s.sessionId === IN_WORKTREE);
    expect(session?.card.repo).toBe('home-base');
    expect(session?.card.repoTag).toBe('HOME');
  });
});
