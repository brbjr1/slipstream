/**
 * Leaves out what a provider sends again. After a reconnect many send the last 20 to 45 seconds
 * once more; it would be shown and recorded twice.
 *
 * A new run repeats the last one when a key frame it starts with is a stored one: the same picture at
 * the same time of the provider's clock. The clock alone proves nothing, as some sources start it
 * over for every connection.
 */
import { createHash, type Hash } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  hasAdaptation,
  hasPayload,
  packetsOf,
  payloadOf,
  pidOf,
  readTime,
  SECOND,
  startsUnit,
  timesOf,
} from "./ts-join.ts";

/** Providers send up to 45 seconds again; segments older than this are not compared. */
const COMPARED_SEC = 120;
/** The longest time between two pictures. */
const PICTURE = SECOND / 10;

const isPicture = (unit: Buffer) => (unit[3]! & 0xf0) === 0xe0;

/** A stored segment; `clock` is the provider's time at its run's zero, all in seconds. */
interface StoredPiece {
  readonly path: string;
  readonly clock: number;
  readonly startSec: number;
  readonly endSec: number;
}

/** What is known of a stream from one run to the next. */
export interface StreamMemory {
  /** The newest segments, oldest first. */
  stored: ReadonlyArray<StoredPiece>;
  /** When the last of them ended (epoch ms). */
  endMs: number;
  /** How long a run must have lasted before a stuck clock ends it. */
  clockWaitMs: number;
}

export const newStreamMemory = (): StreamMemory => ({ stored: [], endMs: 0, clockWaitMs: 0 });

/** Adds a stored segment and forgets those too old to come again. */
export const remember = (memory: StreamMemory, piece: StoredPiece, endMs: number) => {
  const oldest = piece.clock + piece.endSec - COMPARED_SEC;
  memory.stored = [...memory.stored.filter((old) => old.clock + old.endSec > oldest), piece];
  memory.endMs = endMs;
};

/** A key frame with the pictures up to the next one. */
interface Group {
  /** Its first packet in the file. */
  readonly index: number;
  readonly pts: number;
  /** Of the key frame alone, and of all pictures. */
  readonly key: string;
  readonly all: string;
}

/** The groups of pictures in a segment, and the time of its newest picture. */
const picturesIn = (file: Buffer) => {
  const groups: Array<Group> = [];
  let newest = Number.NEGATIVE_INFINITY;
  let open: { index: number; pts: number; pid: number; hash: Hash; key?: string } | undefined;
  const closeKey = () => {
    if (open !== undefined) open.key ??= open.hash.copy().digest("hex");
  };
  const closeGroup = () => {
    closeKey();
    if (open !== undefined) {
      const { index, pts, key = "", hash } = open;
      groups.push({ index, pts, key, all: hash.digest("hex") });
    }
    open = undefined;
  };
  let index = -1;
  for (const packet of packetsOf(file)) {
    index += 1;
    if (!hasPayload(packet)) continue;
    const payload = payloadOf(packet);
    if (!startsUnit(packet)) {
      if (open?.pid === pidOf(packet)) open.hash.update(payload);
      continue;
    }
    const times = timesOf(packet);
    if (times === null || !isPicture(payload)) continue;
    const pts = readTime(times.pts);
    newest = Math.max(newest, pts);
    if (hasAdaptation(packet) && packet[4]! > 0 && (packet[5]! & 0x40) !== 0) {
      closeGroup();
      open = { index, pts, pid: pidOf(packet), hash: createHash("md5") };
    } else {
      closeKey();
    }
    open?.hash.update(payload.subarray(9 + payload[8]!));
  }
  closeGroup();
  return { groups, newest };
};

/** What a new run sends again. */
export interface Repeat {
  /** The stored groups of pictures, by what is in them. */
  readonly known: ReadonlySet<string>;
  /** Where what is stored ends, as a time in the new run's segments. */
  readonly until: number;
}

/**
 * What of the stored video a new run sends again; null when nothing. `first` is its first
 * segment, `clock` the provider's time at its zero.
 */
export const findRepeat = async (
  memory: StreamMemory,
  first: Buffer,
  clock: number,
  startSec: number,
): Promise<Repeat | null> => {
  const at = clock + startSec;
  const near = ({ clock: zero, startSec: start, endSec }: StoredPiece) =>
    zero + start < at + 1 && zero + endSec > at - 1;
  if (!memory.stored.some(near)) return null;
  const { groups } = picturesIn(first);
  const known = new Set<string>();
  let shift: number | undefined;
  let until = Number.NEGATIVE_INFINITY;
  for (const piece of memory.stored) {
    if (shift === undefined && !near(piece)) continue;
    const stored = picturesIn(await readFile(piece.path));
    const offset = (piece.clock - clock) * SECOND;
    // ffmpeg may start a run's time some pictures later, so the two clocks differ a little.
    shift ??= groups
      .flatMap((group) =>
        stored.groups
          .filter((old) => old.key === group.key)
          .map((old) => group.pts - old.pts - offset),
      )
      .find((off) => Math.abs(off) < SECOND);
    if (shift === undefined) continue;
    for (const group of stored.groups) known.add(group.all);
    until = stored.newest + offset + shift;
  }
  return shift === undefined ? null : { known, until };
};

/**
 * What of a segment is new: null when all of it is stored, else the segment from the first group
 * of pictures that is not, and how many seconds were cut. Times alone never decide that something
 * is stored: after a jump of the clock they say so of video nobody has seen.
 */
export const newPart = (
  file: Buffer,
  { known, until }: Repeat,
): { readonly file: Buffer; readonly cutSec: number } | null => {
  const { groups } = picturesIn(file);
  const fresh = groups.findIndex(({ all, pts }) => !known.has(all) || pts > until + PICTURE);
  if (fresh === -1 && groups.length > 0) return null;
  const from = groups[fresh];
  if (from === undefined || fresh === 0) return { file, cutSec: 0 };
  const packets = [...packetsOf(file)];
  const timed = new Set(packets.filter((packet) => timesOf(packet) !== null).map(pidOf));
  const started = new Set<number>();
  const kept = packets.filter((packet, index) => {
    const pid = pidOf(packet);
    if (!timed.has(pid) || started.has(pid)) return true;
    const times = timesOf(packet);
    if (times === null) return false;
    const starts = isPicture(payloadOf(packet))
      ? index >= from.index
      : readTime(times.pts) >= from.pts;
    if (starts) started.add(pid);
    return starts;
  });
  return { file: Buffer.concat(kept), cutSec: (from.pts - groups[0]!.pts) / SECOND };
};
