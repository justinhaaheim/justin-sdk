/**
 * The SDK installed in another repo (home-base-5igc3.116 M6): a real copy of
 * it under that repo's node_modules, run with a HOME that has no home-base,
 * then with one that has. Every other test runs it from inside home-base, where
 * the lookup cannot fail.
 */

import {afterAll, beforeAll, describe, expect, test} from 'bun:test';
import {spawnSync} from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {dirname, join} from 'node:path';

import {buildFixture, type Fixture} from './fixtures';

const SDK = join(import.meta.dir, '..', '..', '..');
const NOT_FOUND = 'home-base was not found on this machine';

let fx: Fixture;
let copy: string;
let home: string;

/** The folder a dependency of the SDK is installed in, from here upwards. */
function installed(name: string): string {
  for (let dir = SDK; dir !== dirname(dir); dir = dirname(dir)) {
    const path = join(dir, 'node_modules', name);
    if (existsSync(path)) return path;
  }
  throw new Error(`${name} is not installed`);
}

function run(args: string[]): {status: number | null; stdout: string} {
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    NO_COLOR: '1',
    // No cmux, claude or br: only git and ps, and the stand-in gh.
    PATH: `${fx.ghBin}:/usr/bin:/bin`,
    TMPDIR: process.env.TMPDIR,
  };
  const child = spawnSync(process.execPath, args, {
    cwd: fx.clone,
    encoding: 'utf8',
    env,
  });
  if (child.stderr !== '') console.error(child.stderr);
  return {status: child.status, stdout: child.stdout};
}

/** The three sources that need home-base, read by the copy. */
function readSources(): Record<string, {kind: string; reason?: string}> {
  const script = join(fx.root, 'read-sources.ts');
  writeFileSync(
    script,
    `const {realSources} = await import(${JSON.stringify(join(copy, 'src/repo-status/project-state/sources.ts'))});
const s = realSources();
console.log(JSON.stringify({
  brGate: await s.brGate(${JSON.stringify(fx.clone)}),
  threads: await s.threads(),
  triage: await s.triageLive(['aaaaaaaa-0000-4000-8000-000000000001']),
}));
`,
  );
  return JSON.parse(run([script]).stdout) as ReturnType<typeof readSources>;
}

beforeAll(() => {
  fx = buildFixture();
  home = join(fx.root, 'home');
  mkdirSync(home);
  const modules = join(fx.root, 'other-repo', 'node_modules');
  copy = join(modules, '@justinhaaheim', 'justin-sdk');
  mkdirSync(copy, {recursive: true});
  for (const part of ['src', 'templates', 'package.json']) {
    cpSync(join(SDK, part), join(copy, part), {recursive: true});
  }
  const {dependencies} = JSON.parse(
    readFileSync(join(SDK, 'package.json'), 'utf8'),
  ) as {dependencies: Record<string, string>};
  for (const name of Object.keys(dependencies)) {
    mkdirSync(dirname(join(modules, name)), {recursive: true});
    symlinkSync(installed(name), join(modules, name));
  }
});
afterAll(() => fx.cleanup());

describe('an SDK installed outside home-base', () => {
  test('[NC-home-base] with no home-base, each part that needs it could not be checked, and says why', () => {
    const read = readSources();
    expect(read.threads?.kind).toBe('failed');
    expect(read.triage?.kind).toBe('failed');
    expect(read.brGate?.kind).toBe('refused');
    for (const part of Object.values(read)) {
      expect(part.reason).toContain(NOT_FOUND);
    }
  });

  test('the command itself says it in READ FIRST, and still prints the rest', () => {
    const out = run([
      join(copy, 'src', 'repo-status', 'repo-status.ts'),
      'status',
      '--no-fetch',
    ]);
    expect(out.status).toBe(0);
    const first = out.stdout.slice(0, out.stdout.indexOf('🏠 MAIN'));
    expect(first).toContain(NOT_FOUND);
    expect(out.stdout).toContain('BRANCH LEDGER');
  });

  test('[NC-usual-place] with home-base under ~/Dev, its programs are run, from its own folder', () => {
    const root = join(home, 'Dev', 'home-base');
    const log = join(fx.root, 'ran-in.txt');
    const program = (answer: string): string =>
      `require('node:fs').appendFileSync(${JSON.stringify(log)}, process.cwd() + '\\n');
console.log(${JSON.stringify(answer)});
`;
    mkdirSync(join(root, 'src', 'threads-dash'), {recursive: true});
    mkdirSync(join(root, 'src', 'triage'), {recursive: true});
    writeFileSync(
      join(root, 'src', 'threads-dash', 'threads.ts'),
      program('{"version":1,"sessions":[]}'),
    );
    writeFileSync(
      join(root, 'src', 'triage', 'triage.ts'),
      program('{"version":1,"chains":[]}'),
    );
    const read = readSources();
    expect(read.threads?.kind).toBe('read');
    expect(read.triage?.kind).toBe('read');
    expect(readFileSync(log, 'utf8')).toBe(`${root}\n${root}\n`);
  });
});
