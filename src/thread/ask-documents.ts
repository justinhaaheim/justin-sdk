/**
 * The documents a question asks Justin to read (D-CHANGES C4 in the design of
 * home-base-5igc3.127; home-base-5igc3.127.1): copied when the question is
 * filed to `<data>/justin-threads/documents/<question bead id>/<file name>`,
 * folders 0700 and files 0600, never over a file that exists. The original
 * stays where it is, and may go: Q779 named a file under /private/tmp.
 *
 * The bead id is known only once the question is filed, so a document is
 * copied twice: first into `documents/.filing-<uuid>/`, which the question is
 * filed with, then into its own folder, after which the question is updated
 * and the first copy removed. At every moment the question names a file that
 * exists, and a disk that refuses the copy refuses it before anything is filed.
 *
 * The folder may hold private files: nothing publishes or prints its contents
 * but `thread changes`.
 */

import type {EnvLike} from './paths';

import {randomUUID} from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import {homedir} from 'node:os';
import {basename, extname, join, resolve} from 'node:path';

import {oneLine} from './ask-format';

const FOLDER_MODE = 0o700;
const FILE_MODE = 0o600;
const FILING_PREFIX = '.filing-';

export function documentsDir(env: EnvLike): string {
  const data = env.XDG_DATA_HOME;
  return join(
    data != null && data !== '' ? data : join(homedir(), '.local', 'share'),
    'justin-threads',
    'documents',
  );
}

/** `~` and `~/…`, for a path the shell did not expand. */
export function expandTilde(path: string): string {
  if (path === '~') return homedir();
  return path.startsWith('~/') ? join(homedir(), path.slice(2)) : path;
}

function why(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface DocumentToFile {
  bytes: Buffer;
  /** Its name in the question's folder, unique among the question's own. */
  name: string;
}

export type DocumentsRead =
  | {documents: DocumentToFile[]; kind: 'read'}
  | {kind: 'refused'; reason: string};

/** C2: each `--document` read whole, or why one is refused. Writes nothing. */
export function readDocuments(
  paths: readonly string[],
  options: {cwd: string; expand: (path: string) => string},
): DocumentsRead {
  const documents: DocumentToFile[] = [];
  const taken = new Set<string>();
  for (const typed of paths) {
    const refused = (reason: string): DocumentsRead => ({
      kind: 'refused',
      reason: `--document ${JSON.stringify(typed)} is refused: ${reason}. Give the path of a file you can read`,
    });
    if (typed.trim() === '') return refused('the path is empty');
    const path = resolve(options.cwd, options.expand(typed));
    let bytes: Buffer;
    try {
      if (!statSync(path).isFile()) return refused('it is not a regular file');
      bytes = readFileSync(path);
    } catch (error) {
      return refused(`it could not be read: ${why(error)}`);
    }
    // One line, as the context line that names it must be.
    const plain = oneLine(basename(path));
    const extension = extname(plain);
    const stem = plain.slice(0, plain.length - extension.length);
    let name = plain;
    for (let n = 2; taken.has(name.toLowerCase()); n += 1) {
      name = `${stem}-${n}${extension}`;
    }
    taken.add(name.toLowerCase());
    documents.push({bytes, name});
  }
  return {documents, kind: 'read'};
}

export type DocumentsWritten =
  | {folder: string; kind: 'written'; paths: string[]}
  | {kind: 'failed'; reason: string};

/**
 * Remove a filing folder this process wrote: its own files by path, then the
 * folder if it is then empty. A failure leaves a copy behind and harms nothing.
 */
export function removeFilingCopy(
  written: Extract<DocumentsWritten, {kind: 'written'}>,
): void {
  try {
    for (const path of written.paths) unlinkSync(path);
    rmdirSync(written.folder);
  } catch {
    // Left behind: an extra private copy, which nothing names.
  }
}

/** Write every document into `<documents>/<folder>`, creating, never replacing. */
export function writeDocuments(
  documents: readonly DocumentToFile[],
  folderName: string,
  env: EnvLike,
): DocumentsWritten {
  const folder = join(documentsDir(env), folderName);
  const paths: string[] = [];
  try {
    mkdirSync(folder, {mode: FOLDER_MODE, recursive: true});
    chmodSync(folder, FOLDER_MODE);
    for (const {bytes, name} of documents) {
      const path = join(folder, name);
      writeFileSync(path, bytes, {flag: 'wx', mode: FILE_MODE});
      paths.push(path);
    }
  } catch (error) {
    if (folderName.startsWith(FILING_PREFIX)) {
      removeFilingCopy({folder, kind: 'written', paths});
    }
    return {
      kind: 'failed',
      reason: `the document could not be copied to ${folder}: ${why(error)}`,
    };
  }
  return {folder, kind: 'written', paths};
}

/** A name for the folder the question is filed with, before it has an id. */
export function filingFolderName(): string {
  return `${FILING_PREFIX}${randomUUID()}`;
}
