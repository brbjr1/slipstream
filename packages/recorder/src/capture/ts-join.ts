/**
 * Joins MPEG-TS files into one continuous stream with one picture and one sound track.
 *
 * An HLS channel is a row of small files. Where the programme changes to an ad and back, the
 * timestamps start over and the tracks may get other numbers (PIDs). ffmpeg reads such a file as
 * new tracks nobody asked for and writes nothing more, so every packet gets fixed track numbers
 * and timestamps that carry on where the last file ended.
 */

const PACKET = 188;
/** Timestamps count 90,000 a second in 33 bits. */
const WRAP = 2 ** 33;
export const SECOND = 90_000;

const PMT_PID = 0x1000;
const OUT_PID = { video: 0x100, audio: 0x101 } as const;
type Kind = keyof typeof OUT_PID;

const VIDEO_TYPES = new Set([0x01, 0x02, 0x1b, 0x24]);
const AUDIO_TYPES = new Set([0x03, 0x04, 0x0f, 0x11, 0x81, 0x87]);
/** Descriptors that say a private stream (type 6) is AC-3 or E-AC-3 sound. */
const AC3_DESCRIPTORS = new Set([0x6a, 0x7a]);

/** A track as the file's programme table lists it. */
interface Track {
  readonly pid: number;
  readonly type: number;
  readonly descriptors: Buffer;
}

/** The picture and sound tracks of one file. */
export interface TsTracks {
  readonly video: ReadonlyArray<Track>;
  readonly audio: ReadonlyArray<Track>;
}

/** How far apart the ends of picture and sound may be where a new row of files starts. */
export const SLACK = SECOND / 2;
/** A jump back up to this far is the provider sending something again, not a new clock. */
const RESENT = 60 * SECOND;
/** A jump ahead beyond this is a new clock, not missing files. */
const AHEAD = 10 * SECOND;
/** Offsets remembered for the other track to find. */
const OFFSETS_KEPT = 4;

const wrap = (time: number) => ((time % WRAP) + WRAP) % WRAP;

export const pidOf = (packet: Buffer) => packet.readUInt16BE(1) & 0x1fff;
export const startsUnit = (packet: Buffer) => (packet[1]! & 0x40) !== 0;
export const hasAdaptation = (packet: Buffer) => (packet[3]! & 0x20) !== 0;
export const hasPayload = (packet: Buffer) => (packet[3]! & 0x10) !== 0;
export const payloadOf = (packet: Buffer) =>
  packet.subarray(hasAdaptation(packet) ? Math.min(5 + packet[4]!, PACKET) : 4);

export function* packetsOf(file: Buffer): Generator<Buffer> {
  for (let at = 0; at + PACKET <= file.length; at += PACKET) {
    const packet = file.subarray(at, at + PACKET);
    if (packet[0] !== 0x47) throw new Error("a piece of the channel is not MPEG-TS");
    yield packet;
  }
}

/** A table (PAT, PMT) that fits in this packet, without its checksum; null when it doesn't. */
const sectionOf = (packet: Buffer): Buffer | null => {
  const payload = payloadOf(packet);
  const section = payload.subarray(1 + (payload[0] ?? 0));
  if (section.length < 12) return null;
  const end = 3 + (section.readUInt16BE(1) & 0xfff);
  return end > section.length ? null : section.subarray(0, end - 4);
};

const tracksIn = (pmt: Buffer): TsTracks => {
  const video: Array<Track> = [];
  const audio: Array<Track> = [];
  let at = 12 + (pmt.readUInt16BE(10) & 0xfff);
  while (at + 5 <= pmt.length) {
    const type = pmt[at]!;
    const next = at + 5 + (pmt.readUInt16BE(at + 3) & 0xfff);
    const descriptors = Buffer.from(pmt.subarray(at + 5, next));
    const track = { pid: pmt.readUInt16BE(at + 1) & 0x1fff, type, descriptors };
    if (VIDEO_TYPES.has(type)) video.push(track);
    else if (AUDIO_TYPES.has(type) || (type === 6 && AC3_DESCRIPTORS.has(descriptors[0] ?? 0))) {
      audio.push(track);
    }
    at = next;
  }
  return { video, audio };
};

/** The tracks of a file, from its first programme table. Throws when it has none. */
export const readTracks = (file: Buffer): TsTracks => {
  let pmtPid: number | null = null;
  for (const packet of packetsOf(file)) {
    if (!startsUnit(packet) || !hasPayload(packet)) continue;
    const pid = pidOf(packet);
    if (pid !== 0 && pid !== pmtPid) continue;
    const section = sectionOf(packet);
    if (section === null) continue;
    if (pid !== 0) return tracksIn(section);
    // Programme 0 names the network table, not a programme.
    for (let at = 8; at + 4 <= section.length; at += 4) {
      if (section.readUInt16BE(at) === 0) continue;
      pmtPid = section.readUInt16BE(at + 2) & 0x1fff;
      break;
    }
  }
  throw new Error("a piece of the channel names no tracks");
};

export const readTime = (at: Buffer) =>
  ((at[0]! >> 1) & 7) * 2 ** 30 + (at.readUInt16BE(1) >> 1) * 2 ** 15 + (at.readUInt16BE(3) >> 1);

const writeTime = (at: Buffer, time: number) => {
  at[0] = (at[0]! & 0xf0) | (Math.floor(time / 2 ** 30) << 1) | 1;
  at.writeUInt16BE(((Math.floor(time / 2 ** 15) & 0x7fff) << 1) | 1, 1);
  at.writeUInt16BE(((time % 2 ** 15) << 1) | 1, 3);
};

/** The timestamp fields of a packet that starts a unit; null when it has none. */
export const timesOf = (packet: Buffer): { readonly pts: Buffer; readonly dts: Buffer } | null => {
  if (!startsUnit(packet) || !hasPayload(packet)) return null;
  const unit = payloadOf(packet);
  // ponytail: needs the times in the unit's first packet, where every muxer puts them.
  if (unit.length < 14 || unit.readUIntBE(0, 3) !== 1) return null;
  const flags = unit[7]! >> 6;
  if ((flags & 2) === 0) return null;
  const pts = unit.subarray(9, 14);
  return { pts, dts: flags === 3 && unit.length >= 19 ? unit.subarray(14, 19) : pts };
};

/** Moves the clock in a packet that carries one. */
const shiftClock = (packet: Buffer, offset: number) => {
  if (!hasAdaptation(packet) || packet[4]! < 7 || (packet[5]! & 0x10) === 0) return;
  const time = wrap(packet.readUInt32BE(6) * 2 + (packet[10]! >> 7) + offset);
  packet.writeUInt32BE(Math.floor(time / 2), 6);
  packet[10] = ((time % 2) << 7) | (packet[10]! & 0x7f);
};

/** The checksum of MPEG tables (CRC-32/MPEG-2). */
const crc32 = (bytes: Buffer) => {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte << 24;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc < 0 || crc >= 0x80000000 ? (crc << 1) ^ 0x04c11db7 : crc << 1;
    }
  }
  return crc >>> 0;
};

const word = (value: number) => Buffer.from([value >> 8, value & 0xff]);

/** A packet holding one table: `id` and its bytes after the length field. */
const tablePacket = (pid: number, id: number, body: Buffer) => {
  const section = Buffer.concat([Buffer.from([id, 0, 0]), body, Buffer.alloc(4)]);
  if (section.length > PACKET - 5) throw new Error("the channel's track list is too long");
  section.writeUInt16BE(0xb000 | (section.length - 3), 1);
  section.writeUInt32BE(crc32(section.subarray(0, -4)), section.length - 4);
  const packet = Buffer.alloc(PACKET, 0xff);
  packet.set([0x47, 0x40 | (pid >> 8), pid & 0xff, 0x10, 0]);
  packet.set(section, 5);
  return packet;
};

/** Which tracks of a file to take. */
export type Take = "video" | "audio" | "both";

/** Joins the files of a channel whose tracks are `tracks`, as its first files have them. */
export const tsJoiner = (tracks: Partial<Record<Kind, Track>>) => {
  const kinds = (["video", "audio"] as const).filter((kind) => tracks[kind] !== undefined);
  // Transport stream 1, version 0, current, section 0 of 0; the clock goes with the first track.
  const head = Buffer.from([0, 1, 0xc1, 0, 0]);
  const tables = [
    tablePacket(0, 0, Buffer.concat([head, word(1), word(0xe000 | PMT_PID)])),
    tablePacket(
      PMT_PID,
      2,
      Buffer.concat([
        head,
        word(0xe000 | OUT_PID[kinds[0] ?? "video"]),
        word(0xf000),
        ...kinds.flatMap((kind) => {
          const { type, descriptors } = tracks[kind]!;
          const length = word(0xf000 | descriptors.length);
          return [Buffer.from([type]), word(0xe000 | OUT_PID[kind]), length, descriptors];
        }),
      ]),
    ),
  ];
  const counters = new Map<number, number>();
  /** Per track, in unwrapped output time: its newest timestamp and the step before it. */
  const last: Partial<Record<Kind, { readonly at: number; readonly step: number }>> = {};
  /** What was added to the timestamps of recent rows of files, newest first. */
  const offsets: Array<number> = [];
  let start = 0;

  const count = (packet: Buffer, pid: number) => {
    const step = hasPayload(packet) ? 1 : 0;
    const counter = ((counters.get(pid) ?? 15) + step) & 15;
    counters.set(pid, counter);
    packet[3] = (packet[3]! & 0xf0) | counter;
  };

  const endOf = (kind: Kind) => {
    const time = last[kind];
    return time === undefined ? undefined : time.at + time.step;
  };

  /**
   * What to add to a new row of files that starts at `first`. Picture and sound of one row share
   * their timestamps, so an offset the other track already uses wins when it fits here: that
   * keeps them in step. Rows can't be counted instead, because a short clip may be in one
   * playlist only.
   */
  const offsetFor = (kind: Kind, first: number) => {
    const own = endOf(kind);
    const newest = Math.max(...kinds.map((each) => endOf(each) ?? Number.NEGATIVE_INFINITY));
    if (newest === Number.NEGATIVE_INFINITY) {
      start = first;
      return 0;
    }
    // The picture never steps back; sound may overlap a little, which nobody hears.
    const from = own === undefined ? start - 10 * SECOND : kind === "video" ? own : own - SLACK / 2;
    const fits = (offset: number) => first + offset >= from && first + offset <= newest + SLACK;
    return offsets.find(fits) ?? (own ?? start) - first;
  };

  return {
    /** One playlist's files, of which `take` is used. */
    input: (take: Take) => {
      const main: Kind = take === "audio" || tracks.video === undefined ? "audio" : "video";
      let offset: number | null = null;
      let previous: Buffer | null = null;
      const input = {
        /** How far this playlist got, in output time. */
        at: Number.NEGATIVE_INFINITY,
        /**
         * The next file, rewritten; empty when the provider sent it before. `restarts`: its
         * timestamps don't follow the last file's.
         */
        add: (file: Buffer, seconds: number, restarts: boolean): Buffer => {
          // Pluto TV now and then lists a file twice, with or without calling it a new row.
          if (previous?.equals(file) === true) return Buffer.alloc(0);
          previous = file;
          const found = readTracks(file);
          const wanted = new Map<number, Kind>();
          for (const kind of ["video", "audio"] as const) {
            const track = found[kind][0];
            if ((take !== "both" && take !== kind) || track === undefined) continue;
            // Joined in the middle of a silent ad: a new run takes the sound too.
            if (tracks[kind] === undefined) throw new Error(`the channel's ${kind} came later`);
            if (track.type !== tracks[kind].type) throw new Error(`the channel's ${kind} changed`);
            wanted.set(track.pid, kind);
          }
          const packets = [...packetsOf(file)].filter((packet) => wanted.has(pidOf(packet)));
          const timed = packets.filter((packet) => timesOf(packet) !== null);
          const first = timed.find((packet) => wanted.get(pidOf(packet)) === main) ?? timed[0];
          if (first !== undefined) {
            const kind = wanted.get(pidOf(first))!;
            const time = readTime(timesOf(first)!.dts);
            const end = endOf(kind);
            let fresh = restarts || offset === null;
            if (!fresh && end !== undefined) {
              // Around the point where the 33 bits run out both ways lead to the same place.
              const jump = wrap(time + offset! - end + WRAP / 2) - WRAP / 2;
              if (jump < -SLACK && jump > -RESENT) return Buffer.alloc(0);
              fresh = jump < -SLACK || jump > AHEAD;
            }
            if (fresh) {
              offset = offsetFor(kind, time);
              if (!offsets.includes(offset)) offsets.unshift(offset);
              offsets.length = Math.min(offsets.length, OFFSETS_KEPT);
            }
          }
          const before = endOf(main);
          const out: Array<Buffer> = [];
          for (const table of tables) {
            const packet = Buffer.from(table);
            count(packet, pidOf(packet));
            out.push(packet);
          }
          for (const source of packets) {
            const kind = wanted.get(pidOf(source))!;
            const packet = Buffer.from(source);
            packet.writeUInt16BE((packet.readUInt16BE(1) & 0xe000) | OUT_PID[kind], 1);
            count(packet, OUT_PID[kind]);
            const times = timesOf(packet);
            if (offset !== null && times !== null) {
              const time = readTime(times.dts);
              const newest = last[kind]?.at ?? time + offset;
              // The 33 bits ran out within a row of files: about once a day.
              if (time + offset < newest - WRAP / 2) offset += WRAP;
              const at = time + offset;
              const step = at - newest;
              last[kind] = { at, step: step > 0 && step < SECOND ? step : 0 };
              writeTime(times.pts, wrap(readTime(times.pts) + offset));
              if (times.dts !== times.pts) writeTime(times.dts, wrap(at));
            }
            shiftClock(packet, offset ?? 0);
            out.push(packet);
          }
          // A file without the track still takes its time.
          const end = endOf(main);
          input.at = end === undefined || end === before ? input.at + seconds * SECOND : end;
          return Buffer.concat(out);
        },
      };
      return input;
    },
  };
};
