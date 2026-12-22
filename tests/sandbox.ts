/**
 * Test sandbox helpers.
 *
 * Each test gets a fresh temp directory in $TMPDIR (e.g., /var/folders/... on
 * macOS, /tmp on Linux). Cleanup is automatic via afterEach.
 */

import {execFileSync} from 'child_process';
import {mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'fs';
import {tmpdir} from 'os';
import {join} from 'path';

// `br` is installed as a mise tool and resolved via mise shims. mise refuses to
// evaluate a directory's mise.toml unless that directory is trusted, which would
// make `br --version` fail in our ephemeral sandboxes and send the setup code
// down a redundant (lock-contending) install path. Trust the whole tmp base
// once — mise's trusted_config_paths prefix-matches, so this covers every
// sandbox we create under it. We mutate process.env here; setup-helpers' exec()
// passes the live env to children, so this reaches `br` even under Bun (whose
// execSync otherwise snapshots env at startup and ignores later mutations).
const TMP_BASE = realpathSync(tmpdir());
const existingTrust = process.env.MISE_TRUSTED_CONFIG_PATHS;
process.env.MISE_TRUSTED_CONFIG_PATHS =
  existingTrust != null && existingTrust.length > 0
    ? `${existingTrust}:${TMP_BASE}`
    : TMP_BASE;

// Health notices (home-base-uxwc) reach for the network — `git ls-remote`
// against the SDK repo — and write a state file under $XDG_STATE_HOME. NEITHER
// belongs in a test run: a suite that quietly makes 60 network calls is slow,
// flaky offline, and no longer measuring what it claims to. Set here, at module
// load, because every child the tests spawn inherits process.env (the same
// reason MISE_TRUSTED_CONFIG_PATHS is set above).
//
// Tests that need notices ON build their own env object and pass it explicitly
// rather than mutating this one — see tests/health-notices-cli.test.ts, which
// also pre-seeds the state file so the fetch is never attempted.
process.env.JUSTIN_SDK_HEALTH_NOTICES = 'off';

export interface Sandbox {
  /** Clean up the sandbox (called automatically via afterEach) */
  cleanup: () => void;
  /** Create an empty directory inside the sandbox */
  mkdir: (relativePath: string) => void;
  /** Absolute path to the sandbox directory */
  path: string;
  /** Write a file inside the sandbox (creates parent dirs) */
  writeFile: (relativePath: string, content: string) => void;
}

export function createSandbox(): Sandbox {
  // realpathSync so the canonical (/private/... on macOS) form is used — it must
  // sit under the trusted TMP_BASE prefix set at module load, and mise
  // canonicalizes paths when matching, so a /var symlink form wouldn't match.
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'justin-sdk-test-')));

  return {
    cleanup: () => {
      rmSync(path, {force: true, recursive: true});
    },
    mkdir: (relativePath: string) => {
      mkdirSync(join(path, relativePath), {recursive: true});
    },
    path,
    writeFile: (relativePath: string, content: string) => {
      const fullPath = join(path, relativePath);
      const dir = fullPath.substring(0, fullPath.lastIndexOf('/'));
      if (dir !== '' && dir !== path) {
        mkdirSync(dir, {recursive: true});
      }
      writeFileSync(fullPath, content);
    },
  };
}

/**
 * Create a sandbox that simulates a fresh project with a minimal
 * package.json and optional CLAUDE.md.
 */
export function createProjectSandbox(options?: {
  claudeMd?: string;
  justinSdkConfig?: Record<string, unknown>;
  packageJson?: Record<string, unknown>;
}): Sandbox {
  const sandbox = createSandbox();
  sandbox.writeFile(
    'package.json',
    JSON.stringify(
      options?.packageJson ?? {name: 'test-project', version: '0.0.1'},
      null,
      2,
    ) + '\n',
  );
  if (options?.claudeMd !== undefined) {
    sandbox.writeFile('CLAUDE.md', options.claudeMd);
  }
  if (options?.justinSdkConfig != null) {
    sandbox.writeFile(
      'justin-sdk.config.json',
      JSON.stringify(options.justinSdkConfig, null, 2) + '\n',
    );
  }
  return sandbox;
}

/**
 * Keep every object of a test repo loose, for a test that deletes one by path.
 *
 * git commit starts automatic maintenance, which guesses the number of loose
 * objects from the folder objects/17. In git 2.54 one object whose id starts
 * with 17 makes it pack a repo of a few commits (measured 2026-12-21), and the
 * ids follow the second the test ran in, so such a test failed now and then.
 */
export function keepObjectsLoose(repo: string): void {
  execFileSync('git', ['config', 'maintenance.auto', 'false'], {
    cwd: repo,
    stdio: 'pipe',
  });
}
