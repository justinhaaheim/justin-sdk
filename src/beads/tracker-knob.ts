/**
 * Which tracker a repo chose for its beads (home-base-5igc3.97 D3):
 * `componentConfig.thread.tracker`, read through the thread config resolver
 * (repo file over user file).
 *
 * Only `findBeadsDb` reads it, and only for a `.beads/` that holds no *.db
 * file: a br repo returns at the *.db check and never gets here.
 *
 * LOADED ON DEMAND. The resolver pulls in the whole config schema, about 20 ms
 * of imports (measured 2026-12-18: br.ts alone 4 ms, with thread/config 23 to
 * 30 ms), and 23 of the 49 modules that import br.ts do not load it otherwise.
 * A static import would charge every br repo for a knob only a bd repo reads,
 * so it is loaded with Bun's synchronous `import.meta.require` on the first
 * read.
 */
import type {resolveThreadConfig} from '../thread/config';

export type TrackerKnob =
  | {kind: 'failed'; reason: string}
  | {
      kind: 'read';
      source: 'default' | 'project' | 'user';
      tracker: 'bd' | 'br';
    };

export type TrackerKnobReader = (repoRoot: string) => TrackerKnob;

let resolver: typeof resolveThreadConfig | null = null;

function loadResolver(): typeof resolveThreadConfig {
  resolver ??= (
    import.meta.require('../thread/config') as {
      resolveThreadConfig: typeof resolveThreadConfig;
    }
  ).resolveThreadConfig;
  return resolver;
}

/**
 * The tracker `repoRoot` chose. `failed` when it cannot be told: a config file
 * that could not be read, or a value that is neither "br" nor "bd", may hide a
 * "bd", and that is never read as "br" (critical rule 7).
 */
export function readTrackerKnob(repoRoot: string): TrackerKnob {
  let config: ReturnType<typeof resolveThreadConfig>;
  try {
    config = loadResolver()({cwd: repoRoot});
  } catch (error) {
    return {
      kind: 'failed',
      reason: `componentConfig.thread.tracker for ${repoRoot} could not be read: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (config.trackerUnknown != null) {
    return {
      kind: 'failed',
      reason: `componentConfig.thread.tracker for ${repoRoot} could not be read: ${config.trackerUnknown}`,
    };
  }
  return {kind: 'read', source: config.trackerSource, tracker: config.tracker};
}
