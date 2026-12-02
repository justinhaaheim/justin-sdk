/**
 * `thread handoff` by compaction and `thread compact --done` with the REAL
 * deps against a real br in a $TMPDIR workspace (home-base-13h2s.7.2 F2,
 * home-base-13h2s.7.9), the way tests/thread-handoff.test.ts drives
 * `thread handoff`. Each real write is exercised: fileAsk (a P0 `--do`
 * question, only when the mod has not loaded), brUpdate (the bead's notes),
 * handoffBlock (the block), the request file the mod reads, and
 * answerSessionQuestions (the answer).
 *
 * NEGATIVE CONTROLS (run by hand, recorded on home-base-13h2s.7.9): file the
 * question as an ordinary one (`do: false` in realCompactDeps.fileQuestion) and
 * the first test fails on the question's `Form: do`; make modLoaded always
 * false and "the mod loaded" fails on its question count.
 */

import type {Sandbox} from './sandbox';

import {afterEach, describe, expect, test} from 'bun:test';
import {mkdirSync, readFileSync, writeFileSync} from 'fs';
import {join} from 'path';

import {brList, brShow, brUpdate, runBr} from '../src/beads/br';
import {
  COMPACT_ANSWER,
  COMPACT_QUESTION,
  preparedStatePath,
  readPreparedState,
  runThreadCompact,
} from '../src/thread/compact';
import {
  COMPACTION_CONTINUE_PROMPT,
  modMarkerPath,
} from '../src/thread/handoff-compaction';
import {threadHandoffCommand} from '../src/thread/handoff-successor';
import {ensureSessionBead, MAYOR_ROLE_LABEL} from '../src/thread/session-bead';
import {initRepo} from './git-fixtures';
import {needBr} from './pinned-br';
import {createSandbox} from './sandbox';

const SID = '0c0c0c0c-1111-4222-8333-000000000077';
const NOW = new Date('2030-01-01T12:00:00.000Z');

const sandboxes: Sandbox[] = [];
afterEach(() => {
  for (const sb of sandboxes.splice(0)) sb.cleanup();
});

interface World {
  bead: string;
  env: Record<string, string | undefined>;
  repo: string;
  transcripts: string;
}

function world(): World {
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
          handoff: {compact: true},
          sessionBeads: true,
        },
      },
    }),
  );
  const transcripts = join(sb.path, 'projects');
  const env: Record<string, string | undefined> = {
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CLAUDE_CODE_SESSION_ID: SID,
    // This session's own launch variables must not leak in (CLAUDE.md Gotchas).
    JUSTIN_SDK_CHAIN_NAME_RESERVATION: '',
    JUSTIN_SDK_COMPACT_TRIAL: '',
    JUSTIN_SDK_COMPACT_TRIAL_OF: '',
    JUSTIN_SDK_CONTINUES: '',
    JUSTIN_SDK_HEALTH_NOTICES: 'off',
    JUSTIN_SDK_SPAWNED_BY_SESSION: '',
    JUSTIN_THREADS_STATE_DIR: join(sb.path, 'state'),
    JUSTIN_THREADS_TRANSCRIPTS_ROOT: transcripts,
    XDG_CONFIG_HOME: xdg,
  };
  const repo = initRepo(sb, 'compact-repo', {'README.md': '# c\n'});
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
  const labelled = brUpdate({cwd: repo}, filed.beadId, {
    addLabels: [MAYOR_ROLE_LABEL],
  });
  if (labelled.kind === 'failed') throw new Error('could not label the bead');
  return {bead: filed.beadId, env, repo, transcripts};
}

function shown(w: World, id: string) {
  const read = brShow({cwd: w.repo}, id);
  if (read.kind !== 'ok') throw new Error(`br show ${id}: ${read.kind}`);
  return read.issue;
}

function handOff(w: World) {
  return threadHandoffCommand({
    cwd: w.repo,
    dryRun: false,
    env: w.env,
    model: null,
    note: 'resume the sweep at repo 4',
    now: NOW,
    sessionId: null,
    style: {color: false, width: null},
    to: null,
  });
}

describe('thread handoff by compaction with the real deps and a real br (F2, 7.9)', () => {
  test('the mod loaded: no question, the request it reads, the summary, no handed-off label', async () => {
    const w = world();
    mkdirSync(
      join(w.env.JUSTIN_THREADS_STATE_DIR ?? '', 'compactions', 'mod'),
      {
        recursive: true,
      },
    );
    writeFileSync(modMarkerPath(w.env, SID), '{}\n');
    const result = await handOff(w);
    const text = result.lines.join('\n');
    expect(result.exitCode).toBe(0);
    expect(result.launch).toBeNull();
    expect(text).toContain('🤝 **Handed off by compaction**');
    expect(text).toContain('this tab compacts when this turn ends');
    expect(text).toContain('🤝 **HANDOFF**');
    const open = brList({cwd: w.repo}, {all: false, labels: []});
    if (open.kind === 'failed') throw new Error('br list failed');
    expect(open.issues.filter((issue) => issue.id !== w.bead)).toEqual([]);
    const bead = shown(w, w.bead);
    expect(bead.labels ?? []).not.toContain('handed-off');
    expect(bead.notes ?? '').toMatch(
      /handed off by compaction — resume the sweep at repo 4$/,
    );
    const request = JSON.parse(
      readFileSync(preparedStatePath(w.env, SID), 'utf8'),
    ) as Record<string, unknown>;
    expect(request.kind).toBe('compaction-request');
    expect(request.sessionId).toBe(SID);
    expect(request.askId).toBeNull();
    expect(request.continuePrompt).toBe(COMPACTION_CONTINUE_PROMPT);
    // home-base-13h2s.7.12: the prompt the mod submits says how to run --done.
    expect(String(request.continuePrompt)).toContain(
      'thread compact --done` with the sandbox off',
    );
    expect(String(request.instructions)).toContain('8. Identifiers.');
    expect(String(request.instructions)).toContain(
      'resume the sweep at repo 4',
    );
  }, 60_000);

  test('the mod not loaded: files a P0 --do question, notes the bead, saves the request, prints the block; --done answers it and notes #1', async () => {
    const w = world();

    const handed = await handOff(w);
    const prepared = {
      exitCode: handed.exitCode,
      stdout: handed.lines.join('\n'),
    };
    expect(prepared.exitCode).toBe(0);
    expect(prepared.stdout).toContain('asks Justin to type /compact');

    // fileAsk: one open question, P0, a --do, with the question's text.
    const state = readPreparedState(preparedStatePath(w.env, SID));
    if (state.kind !== 'read') throw new Error(`state: ${state.kind}`);
    const askId = state.state.askId ?? '';
    const ask = shown(w, askId);
    expect(ask.title).toContain(COMPACT_QUESTION);
    expect(ask.priority).toBe(0);
    // ask-format writes the form into the description: `Form: do`.
    expect(ask.description ?? '').toMatch(/^Form: do$/m);
    expect(ask.status).not.toBe('closed');

    // brUpdate: the dated note on the session bead.
    expect(shown(w, w.bead).notes ?? '').toMatch(
      /handed off by compaction — resume the sweep at repo 4$/,
    );
    // handoffBlock: the real block, with the note.
    expect(prepared.stdout).toContain('🤝 **HANDOFF**');
    expect(prepared.stdout).toContain('resume the sweep at repo 4');

    // The compaction itself: a transcript where findTranscript looks.
    const projectDir = join(w.transcripts, '-fixture');
    mkdirSync(projectDir, {recursive: true});
    writeFileSync(
      join(projectDir, `${SID}.jsonl`),
      `${JSON.stringify({
        compactMetadata: {trigger: 'manual'},
        subtype: 'compact_boundary',
        timestamp: '2030-01-01T12:05:00Z',
        type: 'system',
      })}\n`,
    );

    const done = await runThreadCompact({
      cwd: w.repo,
      done: true,
      env: w.env,
      note: null,
      now: NOW,
      sessionId: SID,
    });
    expect(done.stderr).toBe('');
    expect(done.exitCode).toBe(0);
    expect(done.stdout).toContain(`with "${COMPACT_ANSWER}"`);
    expect(done.stdout).toContain('🤝 **HANDOFF**');

    // answerSessionQuestions: the question no longer waits for an answer.
    const open = brList({cwd: w.repo}, {all: false, labels: []});
    if (open.kind === 'failed') throw new Error('br list failed');
    expect(open.issues.map((issue) => issue.id)).not.toContain(askId);
    expect(shown(w, w.bead).notes ?? '').toMatch(
      /continued by compaction #1 \(manual\)$/,
    );
    expect(readPreparedState(preparedStatePath(w.env, SID)).kind).toBe('none');
  }, 60_000);
});
