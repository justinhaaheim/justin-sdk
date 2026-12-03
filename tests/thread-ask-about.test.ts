/**
 * `thread ask --about <session>` (home-base-zoaly D7): the question names the
 * other session it is about, checked when it is filed, and every rendering of
 * it prints `About the session:` and `Its tab:` under its title.
 *
 * Filing runs the REAL br in throwaway workspaces under $TMPDIR, with a temp
 * threads state dir (sessions index, chain-name registry, question counter),
 * as thread-session-asks.test.ts does. Nothing here reads or writes real
 * thread state.
 *
 * Negative controls: recorded in home-base-zoaly's notes.
 */

import type {FocusRoot} from '../src/thread/focus-command';
import type {Sandbox} from './sandbox';

import {afterEach, describe, expect, test} from 'bun:test';
import {
  appendFileSync,
  mkdirSync,
  renameSync,
  rmdirSync,
  writeFileSync,
} from 'fs';
import {join} from 'path';

import {brList, brShow, runBr} from '../src/beads/br';
import {stripAnsi} from '../src/check-runner';
import {PLAIN_STYLE} from '../src/cli-style';
import {sessionIndexPath} from '../src/thread/archive';
import {describeAskOutcome, fileAsk} from '../src/thread/ask';
import {
  ABOUT_SESSION_LABEL_PREFIX,
  aboutSessionLabel,
  renderAskDescription,
} from '../src/thread/ask-format';
import {renderAsks} from '../src/thread/ask-render';
import {chainNamesPath} from '../src/thread/chain-names';
import {ensureSessionBead} from '../src/thread/session-bead';
import {handoffBlock} from '../src/thread/session-handoff';
import {appendSessionSighting} from '../src/thread/session-index';
import {initRepo} from './git-fixtures';
import {needBr} from './pinned-br';
import {createSandbox} from './sandbox';

const SESSION = '5e551011-aaaa-4bbb-8ccc-0123456789ab';
/** The other session a question is about. */
const OTHER = '0d1e2f30-dddd-4eee-8fff-0123456789ab';

const ON = {enabled: true, sessionBeads: true};

const ROOT: FocusRoot = {kind: 'found', root: '/Users/x/Dev/home base'};
const pinned = (target: string): string =>
  `bun run --cwd '/Users/x/Dev/home base' justin-sdk thread focus ${target}`;

const sandboxes: Sandbox[] = [];
afterEach(() => {
  for (const sb of sandboxes.splice(0)) sb.cleanup();
});

interface World {
  env: Record<string, string | undefined>;
  /** The other session's bead, filed in the same repo. */
  otherBead: string;
  repo: string;
  sb: Sandbox;
  sessionBead: string;
}

/**
 * A state dir, the knobs, a beads repo, this session's bead and another
 * session's bead, both recorded in the sessions index.
 */
function world(): World {
  needBr();
  const sb = createSandbox();
  sandboxes.push(sb);
  const xdg = join(sb.path, 'xdg');
  mkdirSync(join(xdg, 'justin-sdk'), {recursive: true});
  writeFileSync(
    join(xdg, 'justin-sdk', 'config.json'),
    JSON.stringify({componentConfig: {thread: ON}}),
  );
  const env = {
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CLAUDE_CODE_SESSION_ID: SESSION,
    CMUX_SURFACE_ID: undefined,
    CMUX_WORKSPACE_ID: undefined,
    // CLAUDE.md: the runner's own launch variables must not read as the
    // test session's (the CLI spawns below copy process.env).
    JUSTIN_SDK_CHAIN_NAME_RESERVATION: '',
    JUSTIN_SDK_CONTINUES: '',
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_SDK_SPAWNED_BY_SESSION: '',
    JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state'),
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: join(sb.path, 'no-transcripts'),
    XDG_CONFIG_HOME: xdg,
  };
  const repo = initRepo(sb, 'about-repo', {'README.md': '# about-repo\n'});
  const init = runBr(repo, ['init', '--prefix', 't', '-q']);
  if (!init.ok) throw new Error(`br init failed: ${init.reason ?? '?'}`);
  const beadOf = (sessionId: string, text: string): string => {
    const filed = ensureSessionBead({
      cwd: repo,
      env: {...env, CLAUDE_CODE_SESSION_ID: sessionId},
      firstPrompt: {at: '2026-12-03T09:00:00.000Z', text},
      now: new Date('2026-12-03T09:00:01.000Z'),
      sessionId,
    });
    if (filed.kind !== 'created') {
      throw new Error(`session bead not filed: ${filed.detail}`);
    }
    return filed.beadId;
  };
  const otherBead = beadOf(OTHER, 'Sweep the SDK');
  const sessionBead = beadOf(SESSION, 'Run the mayor');
  return {env, otherBead, repo, sb, sessionBead};
}

function questions(w: World) {
  const listed = brList({cwd: w.repo}, {all: true, types: ['question']});
  if (listed.kind !== 'ok') throw new Error('br list failed');
  return listed.issues;
}

function labelsOf(w: World, id: string): string[] {
  const shown = brShow({cwd: w.repo}, id);
  if (shown.kind !== 'ok') throw new Error(`br show ${id}: ${shown.kind}`);
  return shown.issue.labels;
}

async function askAbout(
  w: World,
  about: null | string,
  more: {repeatedFlags?: string[]} = {},
) {
  return await fileAsk({
    about,
    approve: false,
    context: ['It stopped at its wind-down notice.'],
    cwd: w.repo,
    default: 'I leave it stopped.',
    do: false,
    env: w.env,
    header: null,
    options: [],
    priority: '3',
    question: 'Restart that session?',
    recommend: null,
    sessionId: null,
    to: null,
    ...more,
  });
}

/** A chain-name registry line naming `root`. */
function registerChain(w: World, name: string, root: string): void {
  const path = chainNamesPath(w.env);
  mkdirSync(join(path, '..'), {recursive: true});
  writeFileSync(
    path,
    `${JSON.stringify({assignedAt: '2026-12-03T09:00:02.000Z', name, root})}\n`,
  );
}

// ---------------------------------------------------------------------------

describe('thread ask --about: what it records (real br)', () => {
  test('a session bead id is recorded as about-session:<that bead>', async () => {
    const w = world();
    const outcome = await askAbout(w, w.otherBead);
    expect(outcome.kind).toBe('filed');
    if (outcome.kind !== 'filed') return;
    expect(labelsOf(w, outcome.id)).toContain(
      `${ABOUT_SESSION_LABEL_PREFIX}${w.otherBead}`,
    );
    expect(
      labelsOf(w, outcome.id).filter((label) =>
        label.startsWith(ABOUT_SESSION_LABEL_PREFIX),
      ),
    ).toEqual([aboutSessionLabel(w.otherBead)]);
    expect(outcome.aboutSession).toEqual({
      beadId: w.otherBead,
      via: {kind: 'sessionBead'},
    });
    // The parent is still this session's bead: --about is a label only.
    expect(outcome.parent).toBe(w.sessionBead);
  });

  test("a claude session id is recorded as its session bead, from the index's created sighting", async () => {
    const w = world();
    const outcome = await askAbout(w, OTHER);
    expect(outcome.kind).toBe('filed');
    if (outcome.kind !== 'filed') return;
    expect(
      labelsOf(w, outcome.id).filter((label) =>
        label.startsWith(ABOUT_SESSION_LABEL_PREFIX),
      ),
    ).toEqual([aboutSessionLabel(w.otherBead)]);
    expect(outcome.aboutSession).toEqual({
      beadId: w.otherBead,
      via: {kind: 'sessionId', sessionId: OTHER},
    });
  });

  test("a chain name, any case, is recorded as the chain's first session bead", async () => {
    const w = world();
    registerChain(w, 'Midgar', w.otherBead);
    const outcome = await askAbout(w, 'midgar');
    expect(outcome.kind).toBe('filed');
    if (outcome.kind !== 'filed') return;
    expect(
      labelsOf(w, outcome.id).filter((label) =>
        label.startsWith(ABOUT_SESSION_LABEL_PREFIX),
      ),
    ).toEqual([aboutSessionLabel(w.otherBead)]);
    expect(outcome.aboutSession).toEqual({
      beadId: w.otherBead,
      via: {kind: 'chain', name: 'Midgar'},
    });
    // The asking session's own output says what the name became.
    const printed = describeAskOutcome(outcome, PLAIN_STYLE).lines;
    expect(printed).toContain(
      `🔗 About: ${w.otherBead}, the first session of chain Midgar`,
    );
  });

  test('without --about, no about-session: label and no About line', async () => {
    const w = world();
    const outcome = await askAbout(w, null);
    expect(outcome.kind).toBe('filed');
    if (outcome.kind !== 'filed') return;
    expect(
      labelsOf(w, outcome.id).some((label) =>
        label.startsWith(ABOUT_SESSION_LABEL_PREFIX),
      ),
    ).toBe(false);
    const printed = describeAskOutcome(outcome, PLAIN_STYLE).lines.join('\n');
    expect(printed).not.toContain('About');
    expect(printed).not.toContain('Its tab');
  });
});

describe('thread ask --about: refusals file nothing (exit 2)', () => {
  /** Every refusal: invalid, exit 2, its reason, and no question filed. */
  async function expectRefused(
    w: World,
    about: string,
    reason: string,
    more: {repeatedFlags?: string[]} = {},
  ): Promise<void> {
    const outcome = await askAbout(w, about, more);
    expect([about, outcome.kind]).toEqual([about, 'invalid']);
    const printed = describeAskOutcome(outcome, PLAIN_STYLE);
    expect(printed.exitCode).toBe(2);
    expect(printed.lines.join('\n')).toContain(reason);
    expect(questions(w)).toHaveLength(0);
  }

  test('a reference that names no known session: a bead id, a session id and a name the registry lacks', async () => {
    const w = world();
    registerChain(w, 'Midgar', w.otherBead);
    await expectRefused(
      w,
      't-nope',
      '--about t-nope names no known session: it is not a chain name in the registry, nor a session bead or a session id in the sessions index',
    );
    await expectRefused(
      w,
      '99999999-9999-4999-8999-999999999999',
      'names no known session',
    );
    await expectRefused(w, 'Zanarkand', 'names no known session');
    await expectRefused(w, '   ', '--about is empty');
  });

  test('an index line that cannot be read is named in the refusal: the session may be on it', async () => {
    const w = world();
    appendFileSync(sessionIndexPath(w.env), '{"event":"created","sessionId"\n');
    await expectRefused(
      w,
      't-nope',
      'could not be read, and it may be on it: line 3 (not JSON',
    );
  });

  test('a session whose index lines hold no created sighting: its session bead is not known', async () => {
    const w = world();
    const adopted = '1a2b3c4d-eeee-4fff-8aaa-0123456789ab';
    const appended = appendSessionSighting(
      {
        at: '2026-12-03T09:00:03.000Z',
        beadId: 't-adopted',
        beadsDir: join(w.repo, '.beads'),
        branch: 'main',
        checkoutPath: w.repo,
        event: 'adopted-in',
        repo: 'about-repo',
        sessionId: adopted,
      },
      w.env,
    );
    expect(appended.kind).toBe('appended');
    await expectRefused(
      w,
      adopted,
      'has no session bead for that session (no created sighting, only 1 adopted-in)',
    );
    // An adopted-in bead is not a session bead either.
    await expectRefused(w, 't-adopted', 'names no known session');
  });

  test('an unreadable sessions index refuses and names it; the same ask files once it is back', async () => {
    const w = world();
    const index = sessionIndexPath(w.env);
    renameSync(index, `${index}.kept`);
    mkdirSync(index);
    await expectRefused(
      w,
      w.otherBead,
      `--about ${w.otherBead} could not be checked: the sessions index`,
    );
    await expectRefused(w, OTHER, 'could not be read');
    // Control: the index back, the same reference files.
    rmdirSync(index);
    renameSync(`${index}.kept`, index);
    expect((await askAbout(w, w.otherBead)).kind).toBe('filed');
  });

  test('an unreadable chain-name registry refuses a name-shaped reference with why, never a guess', async () => {
    const w = world();
    mkdirSync(chainNamesPath(w.env), {recursive: true});
    await expectRefused(
      w,
      'Midgar',
      '--about Midgar: Midgar could be a chain name, but the chain-name registry could not be read',
    );
    // A bead id is not name-shaped, so the registry is not read for it.
    expect((await askAbout(w, w.otherBead)).kind).toBe('filed');
  });

  test('--about given twice is refused (the flag list thread ask checks)', async () => {
    const w = world();
    await expectRefused(
      w,
      w.otherBead,
      '--about was given more than once; give it once',
      {repeatedFlags: ['about']},
    );
  });
});

// ---------------------------------------------------------------------------

describe('the About lines in the shared renderer (pure)', () => {
  const view = (labels: string[]) => ({
    description: renderAskDescription({
      context: ['It stopped at its wind-down notice.'],
      default: {kind: 'text', text: 'I leave it stopped.'},
      form: 'answer',
      header: null,
      options: [],
      recommended: null,
    }),
    id: 't-q.1',
    labels,
    priority: 3,
    title: 'Restart that session?',
  });
  const about = [aboutSessionLabel('t-sess')];

  test('markdown: under the title, each its own paragraph, the command pinned to the root', () => {
    const text = renderAsks([view(about)], {
      about: {focusRoot: ROOT},
      ids: new Map([['t-q.1', 'Q131']]),
      itemGap: 2,
      style: PLAIN_STYLE,
    });
    expect(text.split('\n').slice(0, 7)).toEqual([
      '1. [Q131] ⚪ P3 · [Answer] **Restart that session?** (t-q.1)',
      '',
      '   **About the session:** t-sess',
      '',
      `   **Its tab:** \`${pinned('t-sess')}\``,
      '',
      '   - It stopped at its wind-down notice.',
    ]);
  });

  test('a title the caller has is shown with the bead id; no root gives the bare command and where to run it', () => {
    const text = renderAsks([view(about)], {
      about: {sessionTitles: new Map([['t-sess', 'Sweep the SDK']])},
      itemGap: 2,
      style: PLAIN_STYLE,
    });
    expect(text).toContain('   **About the session:** Sweep the SDK (t-sess)');
    expect(text).toContain(
      "   **Its tab:** `bun run justin-sdk thread focus t-sess` (run it in a repo with justin-sdk installed: this output did not resolve the SDK's checkout)",
    );
  });

  test('on a TTY: the same two lines, labels bold and the command cyan', () => {
    const text = renderAsks([view(about)], {
      about: {focusRoot: ROOT},
      style: {color: true, width: 200},
    });
    expect(text).toContain('\u001B[1mAbout the session:\u001B[');
    expect(text).toContain(`\u001B[36m${pinned('t-sess')}\u001B[`);
    const lines = stripAnsi(text)
      .split('\n')
      .map((line) => line.trim());
    expect(lines.slice(0, 5)).toEqual([
      '1. ⚪ P3 · [Answer] Restart that session? (t-q.1)',
      '',
      'About the session: t-sess',
      '',
      `Its tab: ${pinned('t-sess')}`,
    ]);
  });

  test('no about-session: label, no lines; a compact (unchanged) question stays one line', () => {
    expect(
      renderAsks([view([])], {about: {focusRoot: ROOT}, style: PLAIN_STYLE}),
    ).not.toContain('About the session');
    const compact = renderAsks([view(about)], {
      about: {focusRoot: ROOT},
      shown: new Map([['t-q.1', {compact: true, mark: null}]]),
      style: PLAIN_STYLE,
    });
    expect(compact.split('\n')).toHaveLength(1);
  });

  test('two different about-session: labels name no one session, and say so', () => {
    const text = renderAsks(
      [view([aboutSessionLabel('t-one'), aboutSessionLabel('t-two')])],
      {about: {focusRoot: ROOT}, style: PLAIN_STYLE},
    );
    expect(text).toContain(
      '**About the session:** t-one, t-two (it carries more than one about-session: label)',
    );
    expect(text).toContain(
      '**Its tab:** not known (it names 2 sessions, so which one is not known)',
    );
    expect(text).not.toContain('thread focus');
  });
});

// ---------------------------------------------------------------------------

describe('the About lines in the handoff block', () => {
  test("an open question about another session gets them, with the command pinned to this repo's checkout", async () => {
    const w = world();
    const plain = await askAbout(w, null);
    expect(plain.kind).toBe('filed');
    const block = async () => {
      const built = await handoffBlock({
        cwd: w.repo,
        env: w.env,
        note: null,
        now: new Date('2026-12-03T10:00:00.000Z'),
        pickupMessages: false,
        readMessages: false,
        sessionBeadId: w.sessionBead,
        sessionId: SESSION,
        timeZone: 'UTC',
      });
      if (!built.ok) throw new Error(built.reason);
      return built.text;
    };
    // Control: no question about another session, no About lines.
    expect(await block()).not.toContain('About the session');

    // The checkout holds the SDK's bin, so the root resolves to it.
    mkdirSync(join(w.repo, 'node_modules', '.bin'), {recursive: true});
    writeFileSync(join(w.repo, 'node_modules', '.bin', 'justin-sdk'), '');
    const about = await askAbout(w, w.otherBead);
    expect(about.kind).toBe('filed');
    const lines = (await block()).split('\n').map((line) => line.trim());
    expect(lines).toContain(`**About the session:** ${w.otherBead}`);
    const tab = lines.find((line) => line.startsWith('**Its tab:**')) ?? '';
    expect(tab).toMatch(
      new RegExp(
        `^\\*\\*Its tab:\\*\\* \`bun run --cwd \\S*about-repo justin-sdk thread focus ${w.otherBead}\`$`,
      ),
    );
  });
});

describe('thread ask --about: the CLI', () => {
  function cli(w: World, args: string[]) {
    const cliEntry = join(import.meta.dirname, '..', 'src', 'cli.ts');
    const env = Object.fromEntries(
      Object.entries({...process.env, ...w.env}).filter(
        (entry): entry is [string, string] => entry[1] != null,
      ),
    );
    const run = Bun.spawnSync([process.execPath, cliEntry, 'thread', ...args], {
      cwd: w.repo,
      env,
      stdin: 'ignore',
    });
    return {
      code: run.exitCode,
      err: run.stderr.toString(),
      out: run.stdout.toString(),
    };
  }

  const ASK = [
    'ask',
    'Restart that session?',
    '--priority',
    '3',
    '--default',
    'I leave it stopped.',
  ];

  test('thread ask --help names --about: what it takes, that it is checked when filed, and what the report prints', () => {
    const w = world();
    const help = cli(w, ['ask', '--help']);
    expect(help.code).toBe(0);
    // Collapsed: yargs wraps piped help at a width set by the checkout's path.
    const text = help.out.replace(/\s+/g, ' ');
    expect(text).toContain('--about');
    expect(text).toContain(
      'a claude session id, a session bead id or a chain name. Checked when the question is filed',
    );
    expect(text).toContain(
      'Recorded as the label about-session:<session bead id>',
    );
    expect(text).toContain(
      'the report then prints About the session: and Its tab:, the thread focus command for that session’s tab',
    );
    expect(text).toContain(
      'ABOUT ANOTHER SESSION (home-base-zoaly D7): --about <session> names the session a question is about',
    );
    expect(text).toContain(
      '--about given twice, empty, or naming no known session',
    );
  });

  test('--about twice exits 2 and files nothing; once, it files and prints both lines', () => {
    const w = world();
    const twice = cli(w, [...ASK, '--about', w.otherBead, '--about', OTHER]);
    expect(twice.code).toBe(2);
    expect(twice.err).toContain(
      '--about was given more than once; give it once',
    );
    expect(questions(w)).toHaveLength(0);

    const unknown = cli(w, [...ASK, '--about', 't-nope']);
    expect(unknown.code).toBe(2);
    expect(unknown.err).toContain('--about t-nope names no known session');
    expect(questions(w)).toHaveLength(0);

    const once = cli(w, [...ASK, '--about', OTHER]);
    expect(once.code).toBe(0);
    const [filed] = questions(w);
    expect(filed?.labels).toContain(aboutSessionLabel(w.otherBead));
    expect(once.out).toContain(
      `🔗 About: ${w.otherBead}, the session bead of session ${OTHER}`,
    );
    expect(once.out).toContain(`**About the session:** ${w.otherBead}`);
    // The fixture repo has no node_modules, so the command is the bare one,
    // with where to run it (D1: never a path that was not checked).
    const out = once.out.replace(/\s+/g, ' ');
    expect(out).toContain(
      `**Its tab:** \`bun run justin-sdk thread focus ${w.otherBead}\` (run it in a repo with justin-sdk installed:`,
    );
  });
});
