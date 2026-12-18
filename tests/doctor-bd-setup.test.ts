/**
 * BD_SETUP, doctor's setup check for a repo whose tracker is "bd"
 * (home-base-5igc3.97 D11, dispatch home-base-5igc3.97.5), and BR_DB's line
 * for a bd worktree. bd is a fake here (JUSTIN_SDK_BD_BIN), printing what bd
 * 1.1.0 printed when measured on 2026-12-18.
 */

import type {Sandbox} from './sandbox';

import {afterEach, describe, expect, test} from 'bun:test';
import {chmodSync, mkdirSync, readFileSync, writeFileSync} from 'fs';
import {join} from 'path';

import {
  BD_TOOL_TYPES,
  bdSetupCheckResult,
  customTypesSetLine,
} from '../src/beads/bd-setup-check';
import {sharedStoreMessage} from '../src/doctor';
import {initRepo} from './git-fixtures';
import {createSandbox} from './sandbox';

const LIFE_TYPES = 'docs,question,source-email,source-message,thread,ask';
const LOCK_REFUSED =
  'Error: failed to open database: embeddeddolt: init schema: embeddeddolt: open db: failed to load database "jl": openat LOCK: operation not permitted';

const sandboxes: Sandbox[] = [];
afterEach(() => {
  for (const sb of sandboxes.splice(0)) sb.cleanup();
});

/** A repo whose tracker is bd, with a fake bd that logs its argv. */
function bdRepo(fake: {exit: number; stderr?: string; stdout?: string}): {
  env: Record<string, string>;
  log: string;
  root: string;
} {
  const sb = createSandbox();
  sandboxes.push(sb);
  const root = initRepo(sb, 'life', {
    'justin-sdk.config.json': JSON.stringify({
      componentConfig: {thread: {tracker: 'bd'}},
    }),
  });
  mkdirSync(join(root, '.beads', 'embeddeddolt'), {recursive: true});
  writeFileSync(
    join(root, '.beads', 'metadata.json'),
    JSON.stringify({backend: 'dolt', dolt_mode: 'embedded'}),
  );
  const log = join(sb.path, 'bd-argv.log');
  const bin = join(sb.path, 'fake-bd');
  writeFileSync(join(sb.path, 'stdout.txt'), fake.stdout ?? '');
  writeFileSync(join(sb.path, 'stderr.txt'), fake.stderr ?? '');
  writeFileSync(
    bin,
    [
      '#!/bin/sh',
      `echo "$*" >> '${log}'`,
      `cat '${join(sb.path, 'stdout.txt')}'`,
      `cat '${join(sb.path, 'stderr.txt')}' >&2`,
      `exit ${fake.exit}`,
      '',
    ].join('\n'),
  );
  chmodSync(bin, 0o755);
  return {env: {JUSTIN_SDK_BD_BIN: bin}, log, root};
}

function configJson(value: string): string {
  return JSON.stringify({key: 'types.custom', schema_version: 1, value});
}

describe('BD_SETUP', () => {
  test('the tool types are session, question and docs', () => {
    expect([...BD_TOOL_TYPES]).toEqual(['session', 'question', 'docs']);
  });

  test('life’s types without session: warns, and the set line keeps every existing type', () => {
    const repo = bdRepo({exit: 0, stdout: configJson(LIFE_TYPES)});
    const result = bdSetupCheckResult(repo.root, {env: repo.env});
    expect(result).not.toBeNull();
    expect(result?.pass).toBe(false);
    expect(result?.severity).toBe('warn');
    expect(result?.message).toContain('lacks session');
    expect(result?.fix).toContain(
      `\`bd config set types.custom ${LIFE_TYPES},session\``,
    );
    // Read only: one `config get`, never a `config set`.
    expect(readFileSync(repo.log, 'utf8')).toBe(
      'config get types.custom --json\n',
    );
  });

  test('no types set: the line adds all three', () => {
    const repo = bdRepo({exit: 0, stdout: configJson('')});
    const result = bdSetupCheckResult(repo.root, {env: repo.env});
    expect(result?.pass).toBe(false);
    expect(result?.fix).toContain(
      '`bd config set types.custom session,question,docs`',
    );
  });

  test('every tool type present: passes', () => {
    const repo = bdRepo({
      exit: 0,
      stdout: configJson(`${LIFE_TYPES},session`),
    });
    const result = bdSetupCheckResult(repo.root, {env: repo.env});
    expect(result?.pass).toBe(true);
  });

  test('a sandbox-refused LOCK warns "cannot check", never passes', () => {
    const repo = bdRepo({exit: 1, stderr: LOCK_REFUSED});
    const result = bdSetupCheckResult(repo.root, {env: repo.env});
    expect(result?.pass).toBe(false);
    expect(result?.severity).toBe('warn');
    expect(result?.message).toContain('cannot check');
    expect(result?.message).toContain('sandbox cannot open the bd store');
  });

  test('an answer it does not know warns "cannot check"', () => {
    const repo = bdRepo({exit: 0, stdout: '{"key":"types.custom"}'});
    const result = bdSetupCheckResult(repo.root, {env: repo.env});
    expect(result?.pass).toBe(false);
    expect(result?.message).toContain('cannot check');
  });

  test('no bd binary: warns naming bun install', () => {
    const repo = bdRepo({exit: 0, stdout: configJson('')});
    const result = bdSetupCheckResult(repo.root, {
      env: {JUSTIN_SDK_BD_BIN: join(repo.root, 'no-such-bd')},
    });
    expect(result?.pass).toBe(false);
    expect(result?.severity).toBe('warn');
    expect(result?.fix).toContain('bun install');
  });

  test('a br repo has no BD_SETUP check', () => {
    const sb = createSandbox();
    sandboxes.push(sb);
    const root = initRepo(sb, 'coding', {'justin-sdk.config.json': '{}'});
    expect(bdSetupCheckResult(root, {env: {}})).toBeNull();
  });

  test('an unreadable tracker knob warns "cannot check"', () => {
    const result = bdSetupCheckResult('/nowhere', {
      readKnob: () => ({kind: 'failed', reason: 'the config is not JSON'}),
    });
    expect(result?.pass).toBe(false);
    expect(result?.message).toContain('cannot check');
  });

  test('customTypesSetLine keeps the existing order, then adds the missing', () => {
    expect(customTypesSetLine(['ask', 'docs'], ['session', 'question'])).toBe(
      'bd config set types.custom ask,docs,session,question',
    );
  });
});

describe('BR_DB on a linked worktree', () => {
  test('a bd store no longer reads "br bd"', () => {
    const line = sharedStoreMessage('/x/life/.beads/embeddeddolt', 'bd');
    expect(line).not.toContain('br bd');
    expect(line).toContain('bd keeps one store');
  });

  test('a br database keeps its line, byte for byte', () => {
    expect(sharedStoreMessage('/x/hb/.beads/beads.db', '0.7.6')).toBe(
      "uses the primary checkout's database, /x/hb/.beads/beads.db: br 0.7.6 shares one database across a repo's worktrees",
    );
  });
});
