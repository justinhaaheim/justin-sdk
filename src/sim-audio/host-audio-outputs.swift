// host-audio-outputs.swift — what the HOST's CoreAudio says about output, as JSON lines.
//
// Bead nature-sounds-mh1c. A simulator app is a HOST process that opens host CoreAudio
// itself (measured 2026-09-23: the sim's app process shows up in CoreAudio's process
// list, outputting straight to a host device — the audio does not pass through
// DeviceHub). So the only way to KNOW whether a simulator is making sound on the Mac's
// speakers is to ask CoreAudio, which is what this probe does. justin-sdk's
// `src/sim-audio/probe.ts` compiles it into the XDG cache (sandbox off) and runs it; it is
// the only caller, and `src/sim-audio/check.ts` holds the verdict logic (home-base-be4eh,
// copied from nature-sounds scripts/host-audio-outputs.swift; only this comment changed).
//
// Modes (exactly one argument):
//   devices    every CoreAudio device: uid, name, number of OUTPUT streams, number of INPUT
//              streams, whether it is running somewhere, whether it is the system default
//              output. (`inputStreams`, home-base-be4eh.12 I1: `sim-audio silence --input`
//              puts a simulator's input on the silent device only when it has one. An
//              unreadable count is null and NOT counted in `unknown`, so it never fails
//              another caller; `silence --input` refuses on null itself.)
//   processes  every process CoreAudio lists (kAudioHardwarePropertyProcessObjectList,
//              macOS 14.2+) that is RUNNING OUTPUT, with its pid, executable path and the
//              UIDs of the output devices it uses.
//
// "Running output" (kAudioProcessPropertyIsRunningOutput) means the process has an output
// stream open and running — an idle, started AVAudioEngine counts. It is NOT proof that
// anything audible is being played; it is proof of WHERE the process would be heard.
//
// FAILURE IS NOT EMPTY (critical rule 7). Every property that could not be read is printed
// as JSON null and counted in the summary's `unknown`, and the probe then exits 3. A
// process whose running flag could not be read is printed too (it might be outputting).
// Nothing unreadable is ever skipped or turned into "nothing is playing". The top-level
// list itself being unreadable exits 2. Exit 0 means every COUNTED property was read.
//
// The one uncounted property is a device's `inputStreams` (home-base-be4eh.12): it is
// printed as null when unreadable but NOT counted in `unknown`, because only
// `sim-audio silence --input` reads it, and counting it would make every other caller
// (status, sweep, silence without --input) fail on a property it never uses. The null is
// still never "0": `silence --input` refuses on it (probe.ts `silentInputProblem`).
//
// The one exception is a process object that no longer exists: its reads fail because the
// process EXITED mid-probe, which a fresh read of the process list confirms. It is printed
// as `{"kind":"vanished",…}` and counted in the summary's `vanished`, not as unknown.
//
// Output: one JSON object per line. `{"kind":"device",…}` / `{"kind":"process",…}` records,
// then exactly one `{"kind":"summary",…}` as the LAST line (its absence = a crashed probe).
import CoreAudio
import Darwin
import Foundation

var unknownCount = 0

/// A value or JSON null, counting every null as an unreadable property.
func orUnknown(_ value: Any?) -> Any {
  if let value { return value }
  unknownCount += 1
  return NSNull()
}

/// A value or JSON null, NOT counted in `unknown`: only for a property that one opt-in
/// caller needs and refuses on null itself (`inputStreams`, read only by
/// `sim-audio silence --input`). Counting it would fail every other caller's strict
/// device listing on a Mac where just this property cannot be read (home-base-be4eh.12 I7).
func orNull(_ value: Any?) -> Any {
  value ?? NSNull()
}

func emit(_ record: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: record, options: [.sortedKeys]),
        let line = String(data: data, encoding: .utf8)
  else {
    // A record that cannot be serialized is an unreadable measurement, not a skipped one.
    FileHandle.standardError.write("host-audio-outputs: could not serialize a record\n".data(using: .utf8)!)
    exit(2)
  }
  print(line)
}

func address(_ selector: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> AudioObjectPropertyAddress {
  AudioObjectPropertyAddress(mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
}

func readUInt32(_ id: AudioObjectID, _ selector: AudioObjectPropertySelector) -> UInt32? {
  var addr = address(selector)
  var value: UInt32 = 0
  var size = UInt32(MemoryLayout<UInt32>.size)
  return AudioObjectGetPropertyData(id, &addr, 0, nil, &size, &value) == noErr ? value : nil
}

func readString(_ id: AudioObjectID, _ selector: AudioObjectPropertySelector) -> String? {
  var addr = address(selector)
  var cf: Unmanaged<CFString>?
  var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
  guard AudioObjectGetPropertyData(id, &addr, 0, nil, &size, &cf) == noErr, let s = cf?.takeRetainedValue() else { return nil }
  return s as String
}

/// An AudioObjectID array property, or nil when it could not be read.
func readObjectList(_ id: AudioObjectID, _ selector: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> [AudioObjectID]? {
  var addr = address(selector, scope)
  var size: UInt32 = 0
  guard AudioObjectGetPropertyDataSize(id, &addr, 0, nil, &size) == noErr else { return nil }
  if size == 0 { return [] }
  var ids = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
  guard AudioObjectGetPropertyData(id, &addr, 0, nil, &size, &ids) == noErr else { return nil }
  return Array(ids.prefix(Int(size) / MemoryLayout<AudioObjectID>.size))
}

let system = AudioObjectID(kAudioObjectSystemObject)

func listDevices() -> Int32 {
  guard let ids = readObjectList(system, kAudioHardwarePropertyDevices) else {
    FileHandle.standardError.write("host-audio-outputs: could not read kAudioHardwarePropertyDevices\n".data(using: .utf8)!)
    return 2
  }
  var defaultOut = AudioObjectID(0)
  var defaultAddr = address(kAudioHardwarePropertyDefaultOutputDevice)
  var defaultSize = UInt32(MemoryLayout<AudioObjectID>.size)
  let defaultKnown = AudioObjectGetPropertyData(system, &defaultAddr, 0, nil, &defaultSize, &defaultOut) == noErr
  for id in ids {
    let running = readUInt32(id, kAudioDevicePropertyDeviceIsRunningSomewhere).map { $0 != 0 }
    emit([
      "kind": "device",
      "object": Int(id),
      "uid": orUnknown(readString(id, kAudioDevicePropertyDeviceUID)),
      "name": orUnknown(readString(id, kAudioObjectPropertyName)),
      "outputStreams": orUnknown(readObjectList(id, kAudioDevicePropertyStreams, kAudioObjectPropertyScopeOutput)?.count),
      "inputStreams": orNull(readObjectList(id, kAudioDevicePropertyStreams, kAudioObjectPropertyScopeInput)?.count),
      "runningSomewhere": orUnknown(running),
      "defaultOutput": orUnknown(defaultKnown ? (id == defaultOut) : nil),
    ])
  }
  emit(["kind": "summary", "mode": "devices", "objects": ids.count, "unknown": unknownCount])
  return unknownCount == 0 ? 0 : 3
}

func listOutputtingProcesses() -> Int32 {
  guard let ids = readObjectList(system, kAudioHardwarePropertyProcessObjectList) else {
    FileHandle.standardError.write("host-audio-outputs: could not read kAudioHardwarePropertyProcessObjectList\n".data(using: .utf8)!)
    return 2
  }
  var outputting = 0
  var vanished = 0
  for id in ids {
    let unknownBefore = unknownCount
    let running = readUInt32(id, kAudioProcessPropertyIsRunningOutput)
    // Not running output: nothing to report. An UNREADABLE flag falls through and is
    // printed, with runningOutput null — it might be outputting.
    if running == 0 { continue }
    if running != nil { outputting += 1 }
    var pid: pid_t = 0
    var pidAddr = address(kAudioProcessPropertyPID)
    var pidSize = UInt32(MemoryLayout<pid_t>.size)
    let pidKnown = AudioObjectGetPropertyData(id, &pidAddr, 0, nil, &pidSize, &pid) == noErr
    var path: String?
    if pidKnown {
      var buffer = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
      if proc_pidpath(pid, &buffer, UInt32(buffer.count)) > 0 { path = String(cString: buffer) }
    }
    // The output devices this process uses. An empty list from a process that says it
    // is running output is not "no device" — it is a measurement we cannot interpret.
    var deviceUids: [Any]?
    if let devices = readObjectList(id, kAudioProcessPropertyDevices, kAudioObjectPropertyScopeOutput), !devices.isEmpty {
      deviceUids = devices.map { orUnknown(readString($0, kAudioDevicePropertyDeviceUID)) }
    }
    let record: [String: Any] = [
      "kind": "process",
      "object": Int(id),
      "runningOutput": orUnknown(running.map { $0 != 0 }),
      "pid": orUnknown(pidKnown ? Int(pid) : nil),
      "path": orUnknown(path),
      "outputDevices": orUnknown(deviceUids),
    ]
    // A process that EXITED between the list read and these property reads (the Detox
    // gate relaunches the app constantly) leaves nulls that do not mean "unreadable".
    // Tell the two apart by re-reading the list: an object that is no longer in it is
    // reported as vanished — it is not outputting, because it no longer exists. One that
    // is still listed keeps its nulls and counts as unknown.
    if unknownCount > unknownBefore, let fresh = readObjectList(system, kAudioHardwarePropertyProcessObjectList), !fresh.contains(id) {
      unknownCount = unknownBefore
      if running != nil && running != 0 { outputting -= 1 }
      vanished += 1
      emit(["kind": "vanished", "object": Int(id), "pid": pidKnown ? Int(pid) : NSNull()])
      continue
    }
    emit(record)
  }
  emit(["kind": "summary", "mode": "processes", "objects": ids.count, "runningOutput": outputting, "unknown": unknownCount, "vanished": vanished])
  return unknownCount == 0 ? 0 : 3
}

let args = CommandLine.arguments.dropFirst()
switch args.first {
case "devices" where args.count == 1: exit(listDevices())
case "processes" where args.count == 1: exit(listOutputtingProcesses())
default:
  FileHandle.standardError.write("usage: host-audio-outputs devices|processes\n".data(using: .utf8)!)
  exit(64)
}
