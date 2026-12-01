/**
 * Whether a session started in a directory will claim the chain name `thread
 * spawn` reserves for it (home-base-9fp8c.2, folding in home-base-9fp8c.5).
 *
 * The claim is made by the new session's capture, which runs the SDK the hook
 * dispatcher resolves from the directory claude starts in: `bun run --cwd
 * "${CLAUDE_PROJECT_DIR:-.}" justin-sdk hook <Event>`. A repo pinned to an SDK
 * from before the claim ignores the reservation and names the chain itself,
 * so its launch name and its inbox name would differ. Spawn reserves only
 * where this probe says the claim will happen.
 *
 * THE PROBE, by capability, never by version: `<dir>/node_modules/
 * @justinhaaheim/justin-sdk`, symlinks followed (in home-base it links to
 * pkg/justin-sdk), then its `src/thread/session-bead.ts`, the file that
 * defines CHAIN_NAME_RESERVATION_ENV, must assign the string
 * 'JUSTIN_SDK_CHAIN_NAME_RESERVATION'. Why this check:
 *
 * - It reads the very source the hook runs: the package's bin is
 *   `src/cli.ts`, run by bun with no build step, and `files` ships `src`.
 * - A version number cannot answer it: home-base's workspace member has no
 *   pin, and a dev checkout can be ahead of every release.
 * - The defining file is the one place the name is spelled, and only an
 *   assignment of the string counts, so a comment that mentions the name in
 *   some later SDK that dropped the claim does not.
 * - It runs no code from the target repo.
 *
 * A SECOND CHECK, the same way (home-base-13h2s.9): the SDK's
 * `src/thread/chain-names.ts` must assign the string of CHAIN_NAMES_FILE, the
 * registry file this SDK reserves in. An SDK from before the Final Fantasy
 * pool reads only the Simpsons pool's file, so it would never find the
 * reservation, and would name the chain itself.
 *
 * Only `<dir>/node_modules` is looked at, not a parent's: a directory without
 * its own install is reported, never guessed at.
 *
 * FAILURE IS NOT EMPTY (critical rule 7): no install, a link that cannot be
 * followed, a file that is missing or cannot be read, each is a `cannot` with
 * its reason, and a `cannot` reserves nothing, which is today's unmarked
 * launch. Never throws.
 */

import type {EnvLike} from './paths';

import {readFileSync, realpathSync} from 'node:fs';
import {join} from 'node:path';

import {captureNamesChains, CHAIN_NAMES_FILE} from './chain-names';
import {probeErrorMessage} from './paths';
import {CHAIN_NAME_RESERVATION_ENV} from './session-bead';

/** Where the dispatcher finds the SDK, relative to the directory claude starts in. */
export const SDK_INSTALL_PATH = join(
  'node_modules',
  '@justinhaaheim',
  'justin-sdk',
);

/** The file that defines CHAIN_NAME_RESERVATION_ENV, relative to the SDK. */
export const RESERVATION_DEFINING_FILE = join(
  'src',
  'thread',
  'session-bead.ts',
);

/** An assignment of the variable's name as a string literal. */
const DECLARATION = new RegExp(
  String.raw`=\s*(['"])${CHAIN_NAME_RESERVATION_ENV}\1`,
  'u',
);

/**
 * The file that defines CHAIN_NAMES_FILE, relative to the SDK
 * (home-base-13h2s.9).
 */
export const REGISTRY_DEFINING_FILE = join('src', 'thread', 'chain-names.ts');

/** An assignment of the registry file's name as a string literal. */
const REGISTRY_DECLARATION = new RegExp(
  String.raw`=\s*(['"])${CHAIN_NAMES_FILE.replaceAll('.', String.raw`\.`)}\1`,
  'u',
);

export type ChainNameClaimProbe =
  | {kind: 'can'; sdk: string}
  | {kind: 'cannot'; reason: string};

function errorCode(error: unknown): null | string {
  return error != null && typeof error === 'object' && 'code' in error
    ? String((error as {code: unknown}).code)
    : null;
}

/** Whether the SDK installed for `dir` claims a reserved chain name. */
export function probeChainNameClaim(dir: string): ChainNameClaimProbe {
  const install = join(dir, SDK_INSTALL_PATH);
  let sdk: string;
  try {
    sdk = realpathSync(install);
  } catch (error) {
    return {
      kind: 'cannot',
      reason:
        errorCode(error) === 'ENOENT'
          ? `no justin-sdk is installed at ${install}, so nothing would claim a reserved name there`
          : `${install} could not be followed: ${probeErrorMessage(error)}`,
    };
  }
  const file = join(sdk, RESERVATION_DEFINING_FILE);
  let source: string;
  try {
    source = readFileSync(file, 'utf8');
  } catch (error) {
    return {
      kind: 'cannot',
      reason:
        errorCode(error) === 'ENOENT'
          ? `the SDK at ${sdk} has no ${RESERVATION_DEFINING_FILE}, so it cannot be shown to claim a reserved name`
          : `${file} could not be read, so whether the SDK at ${sdk} claims a reserved name is unknown: ${probeErrorMessage(error)}`,
    };
  }
  if (!DECLARATION.test(source)) {
    return {
      kind: 'cannot',
      reason: `the SDK at ${sdk} cannot claim a reserved name (it predates home-base-9fp8c.2)`,
    };
  }
  // home-base-13h2s.9: and it must read the file the name is reserved in.
  const registry = join(sdk, REGISTRY_DEFINING_FILE);
  let registrySource: string;
  try {
    registrySource = readFileSync(registry, 'utf8');
  } catch (error) {
    return {
      kind: 'cannot',
      reason:
        errorCode(error) === 'ENOENT'
          ? `the SDK at ${sdk} has no ${REGISTRY_DEFINING_FILE}, so it cannot be shown to read ${CHAIN_NAMES_FILE}`
          : `${registry} could not be read, so whether the SDK at ${sdk} reads ${CHAIN_NAMES_FILE} is unknown: ${probeErrorMessage(error)}`,
    };
  }
  return REGISTRY_DECLARATION.test(registrySource)
    ? {kind: 'can', sdk}
    : {
        kind: 'cannot',
        reason: `the SDK at ${sdk} does not read ${CHAIN_NAMES_FILE}, where the name would be reserved (it predates the Final Fantasy names, home-base-13h2s.9), so it names the chain itself`,
      };
}

export type ChainNameClaimVerdict =
  /** The repo's capture names no chains: nothing to reserve, as before. */
  {kind: 'off'} | ChainNameClaimProbe;

/**
 * What `thread spawn` decides for a first session in `dir`: the probe first,
 * and only where it says `can`, off when the repo's capture names no chains
 * (captureNamesChains).
 *
 * The probe comes first (home-base-9fp8c.6, found in a real spawn into a repo
 * on v0.76.8): captureNamesChains reads the target's knobs with THIS SDK's
 * resolver, which is right only when the target runs this SDK. There it read
 * nameWorkspaces as off, so spawn printed nothing, while the target's own
 * older capture named the chain anyway. After `can`, the target runs code
 * that reads its knobs the way this resolver does.
 */
export function chainNameClaimVerdict(
  dir: string,
  env: EnvLike,
): ChainNameClaimVerdict {
  let probe: ChainNameClaimProbe;
  try {
    probe = probeChainNameClaim(dir);
  } catch (error) {
    return {
      kind: 'cannot',
      reason: `the claim probe threw: ${probeErrorMessage(error)}`,
    };
  }
  if (probe.kind === 'cannot') return probe;
  return captureNamesChains(dir, env) ? probe : {kind: 'off'};
}
