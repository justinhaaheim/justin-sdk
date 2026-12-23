/**
 * WHAT GOES WITH A WORKTREE (home-base-qxz04.31.8, K7): where its commits are,
 * the repositories inside it, what is copied first and what is lost for good.
 * Pure, from the evidence alone. The dry run of `finish` and the page of `plan
 * --report` both print this one answer, so neither can leave out a line that the
 * other has. It is asked only of a worktree that goes, so every hold on it was
 * accepted.
 */

import type {Decision} from './accept';
import type {WorktreeEvidence} from './evidence-types';

import {isUnder, withoutSlash} from './contents';

/** Files that go with no copy. Null: they could not be counted. */
export interface LostFiles {
  bytes: number | null;
  files: number | null;
  /**
   * tmp: scratch of a worktree Claude Code made. generated: the user config says
   * so. results: test results in a folder that can be made again. judged: a hold
   * was accepted.
   */
  kind: 'generated' | 'judged' | 'results' | 'tmp';
  path: string;
}

export interface WhatGoes {
  /** `in main`, `content in main`, `on the remote`, or null when it was not read. */
  commits: 'content in main' | 'in main' | 'nowhere' | 'on the remote' | null;
  /** The files that are copied into the record first, but its beads files. */
  copied: string[];
  lost: LostFiles[];
  /** `safe`: a submodule, clean and pushed. Any other one goes with its commits. */
  repositories: {safe: boolean; text: string}[];
}

const IN_TMP = /^.+\/ is a git repository of its own, in tmp\/$/su;

export function whatGoes(evidence: WorktreeEvidence): WhatGoes {
  const ignored = evidence.ignored?.ok === true ? evidence.ignored.value : null;
  /** What of `path` is copied first, so it is not lost (L14). */
  const copiedIn = (path: string) =>
    (ignored?.copied ?? []).filter((file) =>
      isUnder(file.path, withoutSlash(path)),
    );
  const submodules =
    evidence.submodules?.ok === true ? evidence.submodules.value : [];
  const lost: LostFiles[] =
    ignored == null
      ? []
      : [
          ...ignored.tmp.map(({bytes, files, path}) => ({
            bytes,
            files,
            kind: 'tmp' as const,
            path,
          })),
          ...ignored.declared.map(({bytes, files, path}) => ({
            bytes,
            files,
            kind: 'generated' as const,
            path,
          })),
          ...ignored.rebuildable
            .map(({list, path}) => ({
              list: list.filter((file) => copiedIn(file.path).length === 0),
              path,
            }))
            .filter((folder) => folder.list.length > 0)
            .map(({list, path}) => ({
              bytes: list.reduce((sum, file) => sum + file.bytes, 0),
              files: list.length,
              kind: 'results' as const,
              path,
            })),
          // One folder can be held for more than one reason.
          ...[...Map.groupBy(ignored.held, (entry) => entry.path)].flatMap(
            ([path, [first]]) => {
              const {bytes = null, files = null} = first ?? {};
              const copied = copiedIn(path);
              const saved = copied.reduce((sum, file) => sum + file.bytes, 0);
              return files != null && files === copied.length
                ? []
                : [
                    {
                      bytes: bytes == null ? null : bytes - saved,
                      files: files == null ? null : files - copied.length,
                      kind: 'judged' as const,
                      path,
                    },
                  ];
            },
          ),
        ];
  return {
    commits: evidence.commits?.ok === true ? evidence.commits.value.kind : null,
    copied: [
      ...evidence.privateFiles.map((file) => file.name),
      ...(ignored?.copied ?? []).map((file) => file.path),
    ],
    lost,
    repositories: [
      ...evidence.holds
        .filter((entry) => entry.check === 'C7')
        .map((entry) => ({safe: false, text: entry.detail})),
      ...evidence.notes
        .filter((note) => IN_TMP.test(note))
        .map((text) => ({safe: false, text})),
      ...submodules
        .filter((state) => state.initialized)
        .map((state) => ({
          safe: true,
          text: `${state.path}/ is a submodule, clean and pushed`,
        })),
    ],
  };
}

const LOST_WHY: Record<LostFiles['kind'], string> = {
  generated: ', which the user config calls generated',
  judged: ', by the accepted hold',
  results: ', the test results in it',
  tmp: '',
};

/** What a removal would do, for a dry run. */
export function stepsFor(
  evidence: WorktreeEvidence,
  decision: Extract<Decision, {go: true}>,
): string[] {
  const goes = whatGoes(evidence);
  const steps = decision.accepted.map(
    ({hold}) => `accept ${hold.check}: ${hold.detail}`,
  );
  if (decision.accepted.some(({hold}) => hold.check === 'C6')) {
    steps.push('copy the uncommitted change into the record');
  }
  steps.push(
    ...evidence.preparations.map((entry) => `${entry.kind}: ${entry.detail}`),
  );
  if (goes.copied.length > 0) {
    steps.push(
      `copy ${goes.copied.length} files a person may have written into the record: ${goes.copied.join(', ')}`,
    );
  }
  const beads = evidence.beads?.ok === true ? evidence.beads.value.length : 0;
  if (beads > 0) steps.push(`copy its beads files (${beads})`);
  steps.push(
    ...goes.lost.map(
      ({files, kind, path}) =>
        `delete ${path} (${files ?? 'an unknown number of'} files) unsaved${LOST_WHY[kind]}`,
    ),
    ...goes.repositories.map(
      ({safe, text}) =>
        `delete a repository inside it${safe ? '' : ', commits included'}: ${text}`,
    ),
    ...(goes.commits === 'on the remote'
      ? ['NOT MERGED: its commits are only on the remote and on its branch']
      : []),
    `remove the folder, keep the branch ${evidence.branch ?? '(detached)'}`,
  );
  return steps;
}
