/**
 * `repo-status branch <name> --safe` (src/repo-status/branch-safety.ts,
 * home-base-qxz04.31). The proofs themselves are also driven, each with its
 * control, by the C2 cases of worktree-retire-checks.test.ts.
 */

import type {BranchSafety} from '../src/repo-status/branch-safety';
import type {Sandbox} from './sandbox';

import {afterEach, expect, test} from 'bun:test';
import {spawnSync} from 'child_process';
import {join} from 'path';

import {proveBranchSafe} from '../src/repo-status/branch-safety';
import {git, initPrimary, write} from './git-fixtures';
import {createSandbox} from './sandbox';

const sandboxes: Sandbox[] = [];
afterEach(() => {
  for (const sb of sandboxes.splice(0)) sb.cleanup();
});

function repo(): string {
  const sb = createSandbox();
  sandboxes.push(sb);
  return initPrimary(sb, {'a.txt': 'one\n'});
}

function branchWith(root: string, name: string, file: string): void {
  git(root, ['checkout', '-q', '-b', name, 'main']);
  write(root, file, `${file}\n`);
  git(root, ['add', file]);
  git(root, ['commit', '-qm', `add ${file}`]);
  git(root, ['checkout', '-q', 'main']);
}

function safe(root: string, name: string, format = '--json') {
  const out = spawnSync(
    process.execPath,
    [
      join(import.meta.dirname, '..', 'src', 'cli.ts'),
      ...['repo-status', 'branch', name, '--safe', format, '--repo', root],
    ],
    {encoding: 'utf-8'},
  );
  return {
    answer: (out.stdout.startsWith('{')
      ? JSON.parse(out.stdout)
      : null) as BranchSafety | null,
    code: out.status,
    err: out.stderr,
  };
}

test('--safe answers yes, no and unknown with exit 0, 1 and 3, and names what is not proven', () => {
  const root = repo();
  git(root, ['branch', 'merged']);
  branchWith(root, 'work', 'b.txt');
  expect(safe(root, 'merged')).toMatchObject({
    answer: {answer: 'yes', how: 'in main'},
    code: 0,
  });
  const no = safe(root, 'work');
  expect(no.code).toBe(1);
  expect(no.answer).toMatchObject({
    answer: 'no',
    how: null,
    unproven: [{subject: 'add b.txt'}],
  });
  git(root, ['remote', 'add', 'origin', join(root, 'no-such-remote')]);
  const unknown = safe(root, 'work');
  expect(unknown.code).toBe(3);
  expect(unknown.answer?.detail).toContain('the remote could not be asked');
  expect(safe(root, 'no-such')).toMatchObject({code: 3});
}, 60_000);

test('a baseline that cannot be read is unknown, never a yes', () => {
  const root = repo();
  const head = git(root, ['rev-parse', 'HEAD']).trim();
  const ask = (baselines: {ref: string; sha: string}[]) =>
    proveBranchSafe({baselines, branch: 'main', cwd: root, head}).answer;
  expect(ask([])).toBe('unknown');
  expect(ask([{ref: 'main', sha: 'f'.repeat(40)}])).toBe('unknown');
  expect(ask([{ref: 'main', sha: head}])).toBe('yes');
});
