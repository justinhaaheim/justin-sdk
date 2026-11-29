/**
 * The `sim-audio` yargs command group (epic home-base-be4eh D1): `status`, `check`,
 * `silence`, `restore` and `sweep`.
 *
 * Registered from cli-main.ts by reference. Each handler `await import`s run.ts, so
 * nothing new lands on the eager path every other command pays for, and `--help` on any
 * of them prints help and does nothing else (yargs answers it before a handler runs).
 */

import type {Argv, CommandModule} from 'yargs';

import {helpHeader, helpWrapWidth} from '../sdk-identity';

const HEADER = helpHeader('justin-sdk', import.meta.dirname);
const WRAP = helpWrapWidth(HEADER, Math.min(80, process.stdout.columns ?? 80));

const NARRATIVE = `
Keeps every iOS simulator's audio off the Mac's speakers by routing it to a
silent output device, and proves where it goes.

SILENT DEVICE  BlackHole 2ch (UID BlackHole2ch_UID; brew install blackhole-2ch),
       or SIM_SILENT_OUTPUT_UID when set. Every write first confirms through
       CoreAudio that the host has that device with an output stream, and
       refuses otherwise: a route to a missing device boots onto the speakers.

WHAT A WRITE CHANGES  Only sim_output_device_uid and useHostDefaultOutputDevice
       in <device>/data/var/run/com.apple.coresimulator.audio.plist. The input
       keys stay as they are. A simulator that has never booted (or was erased)
       gets a complete file whose input follows the host default.
       \`silence --input\`, for a simulator whose tests record, also puts its
       input on the silent device, so a recording then holds whatever plays
       into that device, never the microphone.

UNDO RECORD  One JSON line before every write, in
       $XDG_STATE_HOME/justin-sdk/sim-audio/route-changes.jsonl
       (~/.local/state/justin-sdk/sim-audio/route-changes.jsonl by default).
       \`sim-audio restore <udid>\` puts the recorded prior route back.

SWEEP  Routes every shut-down simulator that is not yet silent, and never
       shuts down, boots or erases one. A booted simulator is skipped: another
       session may be using it, so it is left for the next run and routed once
       it is shut down. --write-booted (by hand only) writes a booted one's
       route file instead, in effect from its next boot. Hourly through
       home-base's chores (job sim-audio-sweep), which never passes it.
       Off switch for the scheduled run:
       $XDG_CONFIG_HOME/justin-sdk/sim-audio.json (~/.config/… by default)
       holding {"sweep": false}; {"exclude": ["<udid>", …]} there leaves
       simulators alone. The last run is in
       $XDG_STATE_HOME/justin-sdk/sim-audio/last-sweep.json.

NEVER  Changes the host's default output, quits DeviceHub or Simulator, or
       shuts down a booted simulator without --allow-reboot.

NEEDS  The Claude Code sandbox OFF: xcrun simctl, swiftc, CoreAudio, and writes
       under ~/Library/Developer, ~/.local/state and ~/.cache.`;

const statusCommand: CommandModule = {
  builder: (y: Argv) =>
    y
      .wrap(WRAP)
      .usage(`${HEADER}\n\n$0 sim-audio status [--strict] [--json]`)
      .epilogue(NARRATIVE)
      .option('strict', {
        default: false,
        describe:
          'Also exit 1 when any simulator is not silent (never booted and silent-from-next-boot count as not silent).',
        type: 'boolean',
      })
      .option('json', {
        default: false,
        describe: 'Print one JSON document instead of the readable report.',
        type: 'boolean',
      }),
  command: 'status',
  describe:
    'Every simulator with its state, route file, applied copy (when not shut down) and a verdict: silent, silent from next boot, NOT silent, never booted or unreadable. Read-only. Exits 1 on anything it could not read.',
  handler: async (argv) => {
    const {runStatus} = await import('./run');
    process.exit(
      await runStatus({json: argv.json === true, strict: argv.strict === true}),
    );
  },
};

const checkCommand: CommandModule = {
  builder: (y: Argv) =>
    y
      .wrap(WRAP)
      .usage(`${HEADER}\n\n$0 sim-audio check [--udid <udid>]`)
      .epilogue(NARRATIVE)
      .option('udid', {
        describe:
          'Pin one simulator; it must exist in the device set. Pinned, only that simulator fails the check; other simulators and host apps are reported. Without --udid the check always judges every simulator: PRIMARY_SIMULATOR_ID is never read, so pass --udid "$PRIMARY_SIMULATOR_ID" to pin a repo\'s own. Any simulator process outputting anywhere but the silent device fails, and so does one from another device set (a test clone, a Previews device), pinned or not.',
        type: 'string',
      }),
  command: 'check',
  describe:
    'Ask CoreAudio which processes are running output right now, and fail on a simulator process outputting anywhere but the silent device, or on anything that could not be read. Read-only.',
  handler: async (argv) => {
    const {runCheck} = await import('./run');
    process.exit(
      runCheck({udid: typeof argv.udid === 'string' ? argv.udid : null}),
    );
  },
};

const silenceCommand: CommandModule = {
  builder: (y: Argv) =>
    y
      .wrap(WRAP)
      .usage(
        `${HEADER}\n\n$0 sim-audio silence <udid> [--allow-reboot] [--input]`,
      )
      .epilogue(NARRATIVE)
      .positional('udid', {
        demandOption: true,
        describe: 'The simulator to route to the silent device.',
        type: 'string',
      })
      .option('allow-reboot', {
        default: false,
        describe:
          'Allow shutting down a BOOTED simulator to rewrite its route, then booting it again. Pass it only for a simulator that is yours to restart.',
        type: 'boolean',
      })
      .option('input', {
        default: false,
        describe:
          "Also route the simulator's INPUT to the silent device (sim_input_device_uid and useHostDefaultInputDevice = false), for a simulator whose tests record. The silent device loops back whatever any simulator or host app plays into it, so the recording holds that, never the microphone. Refused unless the silent device has an input stream. `restore` puts the prior input keys back.",
        type: 'boolean',
      }),
  command: 'silence <udid>',
  describe:
    'Route one simulator to the silent device. No-op when it already is; a shut-down simulator is rewritten and stays shut down; a booted one is refused unless --allow-reboot.',
  handler: async (argv) => {
    const {runSilence} = await import('./run');
    process.exit(
      runSilence({
        allowReboot: argv.allowReboot === true,
        input: argv.input === true,
        udid: String(argv.udid),
      }),
    );
  },
};

const sweepCommandModule: CommandModule = {
  builder: (y: Argv) =>
    y
      .wrap(WRAP)
      .usage(
        `${HEADER}\n\n$0 sim-audio sweep [--dry-run] [--exclude <udid>]… [--scheduled | --write-booted] [--json]`,
      )
      .epilogue(NARRATIVE)
      .option('dry-run', {
        default: false,
        describe:
          'Print the plan for every simulator and write nothing: no route file, no undo line, no state file.',
        type: 'boolean',
      })
      .option('exclude', {
        array: true,
        default: [],
        describe:
          "Leave this simulator alone (repeatable). Adds to the config file's exclude list.",
        type: 'string',
      })
      .option('scheduled', {
        default: false,
        describe:
          'The chore\'s run: it does nothing, and says so, while the config file says {"sweep": false}. It never writes under a booted simulator: with --write-booted it exits 2 and reads nothing.',
        type: 'boolean',
      })
      .option('write-booted', {
        default: false,
        describe:
          'By hand only: also write the route file of a BOOTED simulator that is not silent, in effect from its next boot (it is not shut down). Without it a booted simulator is left for the next run.',
        type: 'boolean',
      })
      .option('json', {
        default: false,
        describe:
          "Print one JSON document (the state file's) instead of the readable report.",
        type: 'boolean',
      }),
  command: 'sweep',
  describe:
    'Route every shut-down simulator that is not yet silent to the silent device, and report every one it could not route. A booted simulator is left for the next run (unless --write-booted). Never shuts down, boots or erases a simulator. Writes the last run to $XDG_STATE_HOME/justin-sdk/sim-audio/last-sweep.json. Exits 1 on any failure, 2 on --scheduled --write-booted.',
  handler: async (argv) => {
    const {runSweep} = await import('./run');
    const exclude = Array.isArray(argv.exclude)
      ? argv.exclude.map((udid) => String(udid))
      : [];
    process.exit(
      await runSweep({
        dryRun: argv.dryRun === true,
        exclude,
        json: argv.json === true,
        scheduled: argv.scheduled === true,
        writeBooted: argv.writeBooted === true,
      }),
    );
  },
};

const restoreCommand: CommandModule = {
  builder: (y: Argv) =>
    y
      .wrap(WRAP)
      .usage(`${HEADER}\n\n$0 sim-audio restore <udid>`)
      .epilogue(NARRATIVE)
      .positional('udid', {
        demandOption: true,
        describe: 'The shut-down simulator whose last recorded change to undo.',
        type: 'string',
      }),
  command: 'restore <udid>',
  describe:
    'Put back the route a shut-down simulator had before its most recent recorded change (an absent file is restored by removing the one this tool created), and record the restore.',
  handler: async (argv) => {
    const {runRestore} = await import('./run');
    process.exit(runRestore({udid: String(argv.udid)}));
  },
};

export const simAudioCommand: CommandModule = {
  builder: (y: Argv) =>
    y
      .wrap(WRAP)
      .usage(`${HEADER}\n\n$0 sim-audio <command>`)
      .epilogue(NARRATIVE)
      .command(statusCommand)
      .command(checkCommand)
      .command(silenceCommand)
      .command(restoreCommand)
      .command(sweepCommandModule)
      .demandCommand(
        1,
        'Name a sim-audio command: status, check, silence, restore or sweep.',
      ),
  command: 'sim-audio',
  describe:
    'Simulator audio (home-base-be4eh): route simulators to a silent output device and check where their audio goes: status, check, silence, restore, sweep.',
  handler: () => {
    // demandCommand prints the help when no subcommand is given.
  },
};
