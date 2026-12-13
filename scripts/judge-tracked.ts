#!/usr/bin/env bun
/**
 * home-base-5igc3.80.1: judge by hand whether one session is fully tracked,
 * with the close tool's own rule (session-tracked.ts, D1 and D2), and print
 * the verdict JSON and the times. It reads only: it writes no verdict file.
 * Run from pkg/justin-sdk: `bun run judge:tracked [session id]`, or from any
 * folder by path: `bun <path>/pkg/justin-sdk/scripts/judge-tracked.ts <id>`.
 */

const HELP = `bun run judge:tracked [session id]   (from pkg/justin-sdk)

Judges whether one session is fully tracked, so safe to close and resume, by
the rule thread close uses (home-base-5igc3.80 D1, D2), and prints the
verdict JSON with the import and judge times. Writes nothing. Default
session: CLAUDE_CODE_SESSION_ID. The inbox read runs in the current folder.
Run it with the Claude Code sandbox off. --help prints this and does nothing
else.`;

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(HELP);
    return 0;
  }
  const sessionId = args[0] ?? process.env.CLAUDE_CODE_SESSION_ID ?? '';
  if (sessionId === '') {
    console.error('no session id: pass one, or set CLAUDE_CODE_SESSION_ID');
    return 2;
  }
  const importStarted = performance.now();
  const {judgeSessionTracked} = await import('../src/thread/session-tracked');
  const importMs = Math.round(performance.now() - importStarted);
  const judgeStarted = performance.now();
  const {sessionBeadsOn, verdict} = await judgeSessionTracked({
    cwd: process.cwd(),
    env: process.env,
    now: new Date(),
    sessionId,
  });
  const judgeMs = Math.round(performance.now() - judgeStarted);
  console.log(
    JSON.stringify(
      {
        cwd: process.cwd(),
        importMs,
        judgeMs,
        sessionBeadsOn,
        sessionId,
        verdict,
      },
      null,
      2,
    ),
  );
  return 0;
}

process.exit(await main());
