import type { ContinueKept } from "@slipstream/api";
import { type ChannelId, HOUR, type KeptShow, type KeptShowId, MINUTE } from "@slipstream/domain";
import { DateTime } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { caughtUpWithLive, makePauseKeeper, programmeStartTarget } from "./kept.ts";

const at = DateTime.makeUnsafe;
const show: KeptShow = {
  id: "k1" as KeptShowId,
  channelId: "c1" as ChannelId,
  from: at(0),
  to: at(2 * HOUR),
  spot: at(HOUR),
  pausedAt: at(HOUR),
  keepUntil: at(100 * HOUR),
};
const NOW = 1000 * HOUR;
const kept: ContinueKept = { _tag: "Kept", show };

type PauseIo = Parameters<typeof makePauseKeeper>[0];

/** A keeper whose server answers `keep` and `goOn` this way. */
const setUp = (
  keep: () => Promise<KeptShow | null> = () => Promise.resolve(show),
  goOn: () => Promise<ContinueKept> = () => Promise.resolve(kept),
) => {
  const io = { keep: vi.fn<PauseIo["keep"]>(keep), continue: vi.fn<PauseIo["continue"]>(goOn) };
  return { io, keeper: makePauseKeeper(io) };
};
const refused = () => Promise.reject(new Error("offline"));

/** What Play after a pause of 15 minutes comes to with this answer. */
const playedLate = (goOn: () => Promise<ContinueKept>) => {
  const { keeper } = setUp(undefined, goOn);
  keeper.paused(NOW, NOW);
  keeper.tick(NOW + 15 * MINUTE);
  return keeper.played();
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const never = () => new Promise<never>(() => undefined);
afterEach(() => vi.useRealTimers());

describe("makePauseKeeper", () => {
  it("keeps a pause of 15 minutes, once, at the spot it was paused at", () => {
    const { io, keeper } = setUp();
    keeper.paused(NOW - MINUTE, NOW);
    keeper.tick(NOW + 15 * MINUTE - 1);
    expect(io.keep).not.toHaveBeenCalled();
    keeper.tick(NOW + 15 * MINUTE);
    keeper.tick(NOW + 16 * MINUTE);
    keeper.background(NOW + 17 * MINUTE);
    expect(io.keep.mock.calls).toEqual([[NOW - MINUTE]]);
  });

  it("keeps at once near the end of the rewind window, and when the app leaves the screen", () => {
    const far = setUp();
    far.keeper.paused(NOW - 3.5 * HOUR, NOW);
    far.keeper.tick(NOW);
    expect(far.io.keep).toHaveBeenCalledOnce();
    const left = setUp();
    left.keeper.paused(NOW, NOW);
    left.keeper.background(NOW + 1000);
    expect(left.io.keep).toHaveBeenCalledOnce();
  });

  it("keeps the place moved to while paused, until it is kept", () => {
    const { io, keeper } = setUp();
    keeper.moved(NOW - 5 * MINUTE, NOW);
    keeper.paused(NOW, NOW);
    keeper.moved(NOW - 10 * MINUTE, NOW + MINUTE);
    keeper.tick(NOW + 15 * MINUTE);
    expect(io.keep.mock.calls).toEqual([[NOW - 10 * MINUTE]]);
  });

  it("keeps another place picked in the kept show", async () => {
    const { io, keeper } = setUp();
    keeper.paused(HOUR, HOUR);
    keeper.tick(1.25 * HOUR);
    await settle();
    keeper.moved(0.5 * HOUR, 1.5 * HOUR);
    expect(io.keep.mock.calls).toEqual([[HOUR], [0.5 * HOUR]]);
    expect(await keeper.played()).toBe(show);
  });

  it("plays on from a place picked outside the kept show, which stays kept", async () => {
    const { io, keeper } = setUp();
    keeper.paused(HOUR, HOUR);
    keeper.tick(1.25 * HOUR);
    await settle();
    keeper.moved(12 * HOUR, 12 * HOUR);
    keeper.tick(12 * HOUR + 14 * MINUTE);
    expect(await keeper.played()).toBe("live");
    expect(io.keep).toHaveBeenCalledOnce();
    expect(io.continue).not.toHaveBeenCalled();
  });

  it("does nothing when played before, and starts afresh with the next pause", async () => {
    const { io, keeper } = setUp();
    keeper.paused(NOW, NOW);
    expect(await keeper.played()).toBe("live");
    keeper.tick(NOW + HOUR);
    keeper.background(NOW + HOUR);
    expect(io.keep).not.toHaveBeenCalled();
    expect(io.continue).not.toHaveBeenCalled();
    keeper.paused(NOW + HOUR, NOW + HOUR);
    keeper.tick(NOW + HOUR + 14 * MINUTE);
    expect(io.keep).not.toHaveBeenCalled();
    keeper.tick(NOW + HOUR + 15 * MINUTE);
    expect(io.keep.mock.calls).toEqual([[NOW + HOUR]]);
  });

  it("goes on with the kept show where the server says so", async () => {
    const { io, keeper } = setUp();
    keeper.paused(NOW, NOW);
    keeper.tick(NOW + 5 * HOUR);
    // Pressed twice while the server answers: one question, one answer.
    expect(await Promise.all([keeper.played(), keeper.played()])).toEqual([show, show]);
    expect(io.continue.mock.calls).toEqual([["k1"]]);
  });

  it("plays on live where the house keeps none, or the server says so", async () => {
    const answers: [Parameters<typeof setUp>, number][] = [
      [[() => Promise.resolve(null)], 0],
      [[refused], 0],
      [[undefined, () => Promise.resolve({ _tag: "Live" })], 1],
    ];
    for (const [server, asked] of answers) {
      const { io, keeper } = setUp(...server);
      keeper.paused(NOW, NOW);
      keeper.tick(NOW + 15 * MINUTE);
      expect(await keeper.played()).toBe("live");
      expect(io.continue).toHaveBeenCalledTimes(asked);
    }
  });

  it("asks again for a while until the server answers, then plays on live", async () => {
    vi.useFakeTimers();
    // The network is back a moment after the TV woke up; one request never gets an answer.
    const answers = [refused, never, refused];
    const waking = playedLate(() => (answers.shift() ?? (() => Promise.resolve(kept)))());
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await waking).toBe(show);
    for (const goOn of [refused, never]) {
      const played = playedLate(goOn);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(await played).toBe("live");
    }
  });

  it("doesn't wait for ever for a report without an answer", async () => {
    vi.useFakeTimers();
    const { keeper } = setUp(never);
    keeper.paused(NOW, NOW);
    keeper.tick(NOW + 15 * MINUTE);
    const played = keeper.played();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await played).toBe("live");
  });

  it("tries again a minute after the server could not be reached", async () => {
    const { io, keeper } = setUp(refused);
    keeper.paused(NOW, NOW);
    keeper.tick(NOW + 15 * MINUTE);
    await settle();
    keeper.tick(NOW + 15.5 * MINUTE);
    expect(io.keep).toHaveBeenCalledTimes(1);
    keeper.tick(NOW + 16 * MINUTE);
    expect(io.keep).toHaveBeenCalledTimes(2);
  });
});

describe("caughtUpWithLive", () => {
  const end = NOW + 20 * MINUTE;
  it("is true at the live edge of a show still on air", () => {
    expect(caughtUpWithLive({ currentTime: 3590, seekableDuration: 3600 }, NOW, end)).toBe(true);
    expect(caughtUpWithLive({ currentTime: 3000, seekableDuration: 3600 }, NOW, end)).toBe(false);
  });

  it("is false before the player knows its place, and for a show that is over", () => {
    expect(caughtUpWithLive(undefined, NOW, end)).toBe(false);
    expect(caughtUpWithLive({ currentTime: 0, seekableDuration: 0 }, NOW, end)).toBe(false);
    expect(caughtUpWithLive({ currentTime: 3590, seekableDuration: 3600 }, end, end)).toBe(false);
  });
});

describe("programmeStartTarget", () => {
  it("is the start of the show on air, as far back as the window goes, or live", () => {
    const progress = { currentTime: 3500, seekableDuration: 3600 };
    expect(programmeStartTarget(progress, NOW, NOW - 20 * MINUTE)).toBe(2400);
    expect(programmeStartTarget(progress, NOW, NOW - 2 * HOUR)).toBe(0);
    expect(programmeStartTarget(progress, NOW, undefined)).toBe(3582);
    expect(programmeStartTarget(progress, NOW, NOW - 5000)).toBe(3582);
  });
});
