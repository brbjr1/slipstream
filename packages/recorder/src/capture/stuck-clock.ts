/**
 * Notices a stream that sends one moment over and over. ffmpeg corrects its clock each time and
 * the picture hangs, until the stream is opened again.
 */
import type { StreamMemory } from "./resent.ts";

/**
 * This many corrections, going on for this many seconds in a row. An ordinary splice also gives a
 * few dozen, while old sound and new picture alternate, but it is over within a second or two.
 */
const JUMPS = 12;
const SECONDS = 4;
/** How long the run after a stuck one is left alone; twice as long after each more. */
const WAIT_MS = 10_000;
/** A run this long was good: the next stuck clock ends its run at once. */
const GOOD_MS = 5 * 60_000;

/** Told of every correction of a run; true when the run should end. */
export const stuckClock = (memory: StreamMemory, startedAtMs: number) => {
  let jumps: ReadonlyArray<number> = [];
  return (now: number): boolean => {
    jumps = [...jumps.filter((at) => now - at < SECONDS * 1000), now];
    const seconds = new Set(jumps.map((at) => Math.floor((now - at) / 1000)));
    if (jumps.length < JUMPS || seconds.size < SECONDS) return false;
    const ran = now - startedAtMs;
    if (ran > GOOD_MS) memory.clockWaitMs = 0;
    if (ran < memory.clockWaitMs) return false;
    memory.clockWaitMs = Math.max(WAIT_MS, 2 * memory.clockWaitMs);
    // What was stored meanwhile is not the broadcast.
    memory.stored = [];
    return true;
  };
};
