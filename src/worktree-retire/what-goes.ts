/**
 * WHAT GOES WITH A WORKTREE (home-base-qxz04.31.8, K7): where its commits are,
 * the repositories inside it, what is copied or archived first and what is lost for good.
 * Pure, from the evidence alone. The dry run of `finish` and the page of `plan
 * --report` both print this one answer, so neither can leave out a line that the
 * other has. It is asked only of a worktree that goes, so every hold on it was
 * accepted.
 */

import type {Decision} from './accept';
import type {ArchiveOutlook} from './archive';
import type {WorktreeEvidence} from './evidence-types';

import {formatBytes, formatCount} from '../worktree-salvage/save';
import {archivedPaths} from './archive';
import {isUnder, repositoryOf, withoutSlash} from './contents';
import {keysOf} from './key-files';

/** Files under one path. Null: they could not be counted. */
export interface GoingFiles {
  bytes: number | null;
  files: number | null;
  /**
   * tmp: scratch of a worktree Claude Code made. generated: the user config says
   * so. results: test results in a folder that can be made again. judged: a hold
   * was accepted. key: it can hold keys, so it is never archived.
   */
  kind: 'generated' | 'judged' | 'key' | 'results' | 'tmp';
  path: string;
}

export interface WhatGoes {
  /** Cloned to the archive first (archive.ts). Empty when that is switched off. */
  archived: GoingFiles[];
  /** `in main`, `content in main`, `on the remote`, or null when it was not read. */
  commits: 'content in main' | 'in main' | 'nowhere' | 'on the remote' | null;
  /** The files that are copied into the record first, but its beads files. */
  copied: string[];
  /** With no copy anywhere. */
  lost: GoingFiles[];
  /**
   * `safe`: a submodule, clean and pushed, or one that is archived with its commits.
   * Any other one goes with its commits.
   */
  repositories: {safe: boolean; text: string}[];
}

const IN_TMP = /^.+\/ is a git repository of its own, in tmp\/$/su;

/** `archiving`: whether the user config lets the archive be made (archiveRoot). */
export function whatGoes(
  evidence: WorktreeEvidence,
  archiving: boolean,
): WhatGoes {
  const ignored = evidence.ignored?.ok === true ? evidence.ignored.value : null;
  const keys = ignored == null ? [] : keysOf(ignored);
  const copiedFirst = (ignored?.copied ?? []).filter(
    (file) => !keys.some((key) => key.path === file.path),
  );
  /** What of `path` is copied first, so it is not lost (L14). */
  const copiedIn = (path: string) =>
    copiedFirst.filter((file) => isUnder(file.path, withoutSlash(path)));
  const submodules =
    evidence.submodules?.ok === true ? evidence.submodules.value : [];
  const tmp: GoingFiles[] = (ignored?.tmp ?? []).map(
    ({bytes, files, path}) => ({bytes, files, kind: 'tmp', path}),
  );
  const lost: GoingFiles[] =
    ignored == null
      ? []
      : [
          ...(archiving
            ? keys.map(({bytes, path}) => ({
                bytes,
                files: 1,
                kind: 'key' as const,
                path,
              }))
            : tmp),
          ...ignored.declared.map(({bytes, files, path}) => ({
            bytes,
            files,
            kind: 'generated' as const,
            path,
          })),
          ...[
            ...ignored.rebuildable.map(({list, path}) => ({
              list: list.filter((file) => copiedIn(file.path).length === 0),
              path,
            })),
            ...submodules.map(({path, results = []}) => ({
              list: results,
              path: `${path}/`,
            })),
          ]
            .filter((folder) => folder.list.length > 0)
            .map(({list, path}) => ({
              bytes: list.reduce((sum, file) => sum + file.bytes, 0),
              files: list.length,
              kind: 'results' as const,
              path,
            })),
          // One folder can be held for more than one reason.
          ...[
            ...Map.groupBy(
              archiving ? [] : ignored.held,
              (entry) => entry.path,
            ),
          ].flatMap(([path, [first]]) => {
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
          }),
        ];
  /** All of it but the key files: also what is copied into the record. */
  const held = [
    ...new Map(ignored?.held.map((entry) => [entry.path, entry])).values(),
  ].map(
    ({bytes, files, path}): GoingFiles => ({
      bytes,
      files,
      kind: 'judged',
      path,
    }),
  );
  const archived = (archiving ? [...tmp, ...held] : []).flatMap((one) => {
    const own = keys.filter((key) => isUnder(key.path, withoutSlash(one.path)));
    const files = one.files == null ? null : one.files - own.length;
    const bytes =
      one.bytes == null || own.some((key) => key.bytes == null)
        ? null
        : one.bytes - own.reduce((sum, key) => sum + (key.bytes ?? 0), 0);
    return files === 0 ? [] : [{...one, bytes, files}];
  });
  const places =
    archiving && ignored != null ? archivedPaths(ignored, evidence.holds) : [];
  /** A repository inside, which the archive takes whole or nothing does. */
  const repository = (text: string, path: string) =>
    places.some((place) => isUnder(path, place))
      ? {safe: true, text: `${text}. It is archived first, its commits too`}
      : {safe: false, text};
  return {
    archived,
    commits: evidence.commits?.ok === true ? evidence.commits.value.kind : null,
    copied: [
      ...evidence.privateFiles.map((file) => file.name),
      ...copiedFirst.map((file) => file.path),
    ],
    lost,
    repositories: [
      ...evidence.holds
        .filter((entry) => entry.check === 'C7')
        .map((entry) => repository(entry.detail, repositoryOf(entry) ?? '')),
      ...evidence.notes
        .filter((note) => IN_TMP.test(note))
        .map((text) =>
          repository(
            text,
            text.replace(/\/ is a git repository of its own.*$/su, ''),
          ),
        ),
      ...submodules
        .filter((state) => state.initialized)
        .map((state) => ({
          safe: true,
          text: `${state.path}/ is a submodule, clean and pushed`,
        })),
    ],
  };
}

const LOST_WHY: Record<GoingFiles['kind'], string> = {
  generated: ', which the user config calls generated',
  judged: ', by the accepted hold',
  key: ', because it can hold keys and is never copied',
  results: ', the test results in it',
  tmp: '',
};

/** Where the files are, or will be, in words. */
export function archiveWords({
  bytes,
  files,
  found,
  place,
}: ArchiveOutlook): string {
  const what = `${formatCount(files, 'file')}, ${formatBytes(bytes)}`;
  return found == null
    ? `${what}, to a new folder in ${place}/`
    : `${what}, found there already and the same: ${found}`;
}

/**
 * What a removal would do, for a dry run. `outlook`: what archiveOutlook read of it;
 * null when there is nothing to archive, or archiving is off.
 */
export function stepsFor(
  evidence: WorktreeEvidence,
  decision: Extract<Decision, {go: true}>,
  archiving: boolean,
  outlook: ArchiveOutlook | null,
): string[] {
  const goes = whatGoes(evidence, archiving);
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
  if (outlook != null) steps.push(`archive first: ${archiveWords(outlook)}`);
  steps.push(
    ...goes.archived.map(
      ({files, path}) =>
        `delete ${path} (${files ?? 'an unknown number of'} files), archived first`,
    ),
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
