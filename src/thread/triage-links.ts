/**
 * The links that open a report's questions in the Triage app
 * (home-base-5igc3.124, TL3 to TL5). Justin, 2026-12-21: "When you provide me
 * with question numbers, can you include a deep link into the triage app where
 * I can answer them?"
 *
 * home-base's `triage links` decides which question has a link and makes it
 * (TL1); this module only runs it, once per report, and reads its answer. The
 * renderers are in ask-render.ts and get the result from the caller.
 *
 * Four outcomes, never one read as another (critical rule 7): `notSetUp` is no
 * home-base or no Triage app on this Mac, `off` is the switch, `failed` is
 * every throw, deadline and answer that cannot be read, and `read` is the
 * answer. It never throws, so a report or a handoff never fails for its links.
 *
 * Import it with `await import`: it loads zod.
 */

import type {HomeBase} from '../repo-status/project-state/home-base';
import type {TriageLink, TriageLinksLookup} from './ask-render';
import type {MessageQuestions} from './message-questions';
import type {EnvLike} from './paths';
import type {TreeIssue} from './session-tree';

import {spawn} from 'node:child_process';
import {z} from 'zod';

import {silencedChildEnv} from '../health-notices';
import {findHomeBase} from '../repo-status/project-state/home-base';
import {oneLine} from './ask-format';
import {sortAsks} from './ask-render';
import {resolveThreadConfig} from './config';
import {questionIdsShown} from './question-ids';

/**
 * `off` switches the lookup off for one command: the threads dashboard's report
 * view sets it (TL5), and so does every test run (tests/preload-test-env.ts).
 */
export const TRIAGE_LINKS_ENV_VAR = 'JUSTIN_SDK_TRIAGE_LINKS';

/** A load of the inbox took about 4 s on 2026-12-21. */
const DEADLINE_MS = 20_000;

/** A question to look up: its bead id, and the id its line shows (`Q107`). */
export interface TriageQuestion {
  beadId: string;
  id: string;
}

export interface TriageLinksInput {
  cwd: string;
  env: EnvLike;
  questions: readonly TriageQuestion[];
}

/** What a report's caller runs; tests pass their own. */
export type TriageLinksReader = (
  input: TriageLinksInput,
) => Promise<null | TriageLinksLookup>;

/**
 * TL4: the open questions of the session, then the open ones the message
 * names, in the order the report prints them. An answered or closed one is not
 * looked up.
 */
export function questionsToLink(
  open: readonly TreeIssue[],
  named: MessageQuestions | null,
): TriageQuestion[] {
  const ordered = sortAsks(open);
  const shown = questionIdsShown(ordered).byId;
  const all = [
    ...ordered.map((question) => ({
      beadId: question.id,
      id: shown.get(question.id)?.text ?? question.id,
    })),
    ...(named?.items ?? []).flatMap((item) =>
      item.kind === 'question' && item.state.kind === 'open'
        ? [{beadId: item.issue.id, id: item.shortId}]
        : [],
    ),
  ];
  return [...new Map(all.map((entry) => [entry.beadId, entry])).values()];
}

/** A link that ends where a markdown link's parentheses end. */
const linkUrl = z.string().regex(/^triage:\/\/[^\s()<>]+$/u);

const documentSchema = z.object({
  app: z.object({installed: z.boolean(), reason: z.string().nullable()}),
  focus: z
    .object({
      ids: z.array(z.string()),
      leftOut: z.number().int().nonnegative(),
      url: linkUrl,
    })
    .nullable(),
  links: z.array(
    z.union([
      z.object({id: z.string(), reason: z.null(), url: linkUrl}),
      z.object({id: z.string(), reason: z.string().min(1), url: z.null()}),
    ]),
  ),
  version: z.literal(1),
});

function failed(reason: string): TriageLinksLookup {
  return {kind: 'failed', reason: oneLine(reason)};
}

/** What `triage links` printed, as a lookup. Pure. */
export function parseTriageLinks(
  stdout: string,
  questions: readonly TriageQuestion[],
): TriageLinksLookup {
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    return failed('what `triage links` printed is not JSON');
  }
  const parsed = documentSchema.safeParse(json);
  if (!parsed.success) {
    return failed('what `triage links` printed does not have the known shape');
  }
  const {app, focus, links} = parsed.data;
  if (!app.installed) {
    return {kind: 'notSetUp', reason: app.reason ?? 'the app is not installed'};
  }
  const byBead = new Map<string, TriageLink>();
  for (const [index, question] of questions.entries()) {
    const link = links[index];
    if (link?.id !== question.id) {
      return failed(`\`triage links\` gave no answer for ${question.id}`);
    }
    byBead.set(question.beadId, link);
  }
  return {
    focus:
      focus == null
        ? null
        : {
            count: focus.ids.length,
            notInIt:
              focus.leftOut + links.filter((link) => link.url == null).length,
            url: focus.url,
          },
    kind: 'read',
    links: byBead,
  };
}

/** The last line a failed command said, which is where its reason is. */
function lastLine(text: string): string | null {
  const line = text.trim().split('\n').at(-1)?.trim() ?? '';
  return line === '' ? null : line.slice(0, 300);
}

/** `triage links` in a process group of its own, killed whole at the deadline. */
async function runTriageLinks(
  home: Extract<HomeBase, {kind: 'found'}>,
  input: TriageLinksInput,
  deadlineMs: number,
): Promise<TriageLinksLookup> {
  return await new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    const child = spawn(
      process.execPath,
      [
        home.triage,
        'links',
        '--json',
        ...input.questions.map((question) => question.id),
      ],
      {
        cwd: home.root,
        detached: true,
        env: silencedChildEnv(input.env),
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    const timer = setTimeout(() => {
      try {
        if (child.pid != null) process.kill(-child.pid, 'SIGKILL');
      } catch {
        // The group ended by itself between the deadline and the kill.
      }
      child.stdout.destroy();
      child.stderr.destroy();
      resolve(
        failed(`\`triage links\` gave no answer in ${deadlineMs / 1000} s`),
      );
    }, deadlineMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve(failed(`\`triage links\` did not start: ${error.message}`));
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve(parseTriageLinks(stdout, input.questions));
        return;
      }
      const how =
        code == null ? `ended by ${signal ?? 'a signal'}` : `exit ${code}`;
      const why = lastLine(stderr);
      resolve(
        failed(
          `\`triage links\` failed (${how})${why == null ? '' : `: ${why}`}`,
        ),
      );
    });
  });
}

/**
 * The one lookup of a report. Null when it has no open question: then nothing
 * is looked up.
 */
export async function lookUpTriageLinks(
  input: TriageLinksInput,
  /** For tests: a stand-in home-base and a short deadline. */
  options: {deadlineMs?: number; home?: HomeBase} = {},
): Promise<null | TriageLinksLookup> {
  if (input.questions.length === 0) return null;
  try {
    const {[TRIAGE_LINKS_ENV_VAR]: forOne = process.env[TRIAGE_LINKS_ENV_VAR]} =
      input.env;
    if (
      forOne === 'off' ||
      !resolveThreadConfig({cwd: input.cwd, env: input.env}).triageLinks
    ) {
      return {kind: 'off'};
    }
    // A test that forgot the switch above must not read this Mac's inbox.
    if (options.home == null && process.env.NODE_ENV === 'test') {
      return failed('NODE_ENV is "test", and a test never reads the inbox');
    }
    const home = options.home ?? findHomeBase();
    if (home.kind === 'notFound') {
      return {kind: 'notSetUp', reason: home.reason};
    }
    return await runTriageLinks(home, input, options.deadlineMs ?? DEADLINE_MS);
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error));
  }
}
