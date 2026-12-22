#!/usr/bin/env bun
/**
 * `bun run measure:prompt-context-off`: what `prompt-context hook` costs per
 * prompt when the every-message switch is off (home-base-5igc3.113.6), against
 * `quiet hook` (another every-prompt handler) and an empty bun. Each runs 30
 * times with a config home that holds no switch file; the medians are printed.
 * --help prints this and runs nothing.
 */
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

if (process.argv.includes('--help')) {
  console.log(
    'measure-prompt-context-off: median ms per run of prompt-context hook (switch off), quiet hook, and bun -e 0. Writes nothing.',
  );
  process.exit(0);
}

const cli = join(import.meta.dir, '..', 'src', 'cli.ts');
const home = mkdtempSync(join(tmpdir(), 'pc-off-'));
const env = {
  ...process.env,
  QUIET_STATE_DIR: join(home, 'quiet'),
  XDG_CONFIG_HOME: home,
};
const input = JSON.stringify({prompt: 'nature sounds', session_id: 'x'});

function median(argv: string[]): number {
  const times: number[] = [];
  for (let i = 0; i < 33; i += 1) {
    const started = performance.now();
    spawnSync(process.execPath, argv, {env, input});
    if (i >= 3) times.push(performance.now() - started);
  }
  times.sort((a, b) => a - b);
  return times[Math.floor(times.length / 2)] ?? Number.NaN;
}

for (const [name, argv] of [
  ['prompt-context hook (off)', [cli, 'prompt-context', 'hook']],
  ['quiet hook (no state)', [cli, 'quiet', 'hook']],
  ['bun -e 0', ['-e', '0']],
] as const) {
  console.log(`${name}: ${median([...argv]).toFixed(1)} ms median of 30`);
}
rmSync(home, {force: true, recursive: true});
