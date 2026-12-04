/**
 * home-base-z2ynt.8: each chain-cost cache version has its own file, so repos
 * pinning different SDKs stop re-reading each other's members. v0.85.0 wrote
 * version 2 to `<session id>.json`; this SDK writes `<session id>.v3.json`.
 *
 * Negative control (scripts/chain-cost-controls.ts, "cache (z2ynt.8): every
 * version shares one file"): with the version left out of the name, each
 * version's write replaces the other's and these tests fail.
 */
import type {MemberWeekCost} from '../src/thread/chain-cost';

import {afterEach, describe, expect, test} from 'bun:test';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import {tmpdir} from 'os';
import {join} from 'path';

import {
  CHAIN_COST_CACHE_VERSION,
  fileMemberCostCache,
} from '../src/thread/chain-cost-cache';

const SID = '0f0f0f0f-1111-2222-3333-444455556666';
const COST: MemberWeekCost = {kind: 'nothing', read: true};
const dirs: string[] = [];

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'chain-cost-cache-version-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, {force: true, recursive: true});
});

describe('each cache version has its own file (home-base-z2ynt.8)', () => {
  test('a write of one version and a read of the other: each keeps its own hit', () => {
    const dir = scratch();
    const mine = fileMemberCostCache(dir);
    const other = fileMemberCostCache(dir, {
      version: CHAIN_COST_CACHE_VERSION + 1,
    });
    mine.write(SID, 'key-mine', [{cost: COST, startMs: 100}]);
    other.write(SID, 'key-other', [{cost: COST, startMs: 100}]);
    expect(mine.read(SID, 'key-mine', [100])).toEqual([COST]);
    expect(other.read(SID, 'key-other', [100])).toEqual([COST]);
    // And in the other order: this version's write leaves the other's hit.
    mine.write(SID, 'key-mine', [{cost: COST, startMs: 200}]);
    expect(other.read(SID, 'key-other', [100])).toEqual([COST]);
    expect(readdirSync(dir).sort()).toEqual(
      [
        `${SID}.v${CHAIN_COST_CACHE_VERSION}.json`,
        `${SID}.v${CHAIN_COST_CACHE_VERSION + 1}.json`,
      ].sort(),
    );
  });

  test("v0.85.0's file (version 2, no version in its name) never meets this version's", () => {
    const dir = scratch();
    const legacyPath = join(dir, `${SID}.json`);
    const legacy = `${JSON.stringify({filesKey: 'legacy', v: 2, windows: []})}\n`;
    writeFileSync(legacyPath, legacy);
    const mine = fileMemberCostCache(dir);
    mine.write(SID, 'key-mine', [{cost: COST, startMs: 100}]);
    // v0.85.0 runs again and rewrites its own file.
    writeFileSync(legacyPath, legacy);
    expect(mine.read(SID, 'key-mine', [100])).toEqual([COST]);
    // Old files are left alone: never deleted, never rewritten by this SDK.
    expect(existsSync(legacyPath)).toBe(true);
    expect(readFileSync(legacyPath, 'utf8')).toBe(legacy);
  });
});
