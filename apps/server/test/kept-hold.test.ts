/** The channel of a kept show keeps running until the show has ended, whoever watches. */
import { assert, describe, it } from "@effect/vitest";
import { MINUTE } from "@slipstream/domain";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { holdUntilEnded } from "../src/kept/service.ts";
import { RecorderFailed } from "../src/recorder/engine.ts";

/** A recorder that notes what it is asked, whose stream can be taken. */
const fakeRecorder = () => {
  const state = { held: false, taken: false, acquired: 0, refused: 0, touched: 0 };
  return {
    state,
    /** A recording takes the stream. */
    take: () => Object.assign(state, { held: false, taken: true }),
    recorder: {
      acquireLive: () =>
        Effect.suspend(() => {
          if (state.taken) {
            state.refused += 1;
            return Effect.fail(new RecorderFailed({ reason: "sourceLimit" }));
          }
          state.held = true;
          state.acquired += 1;
          return Effect.void;
        }),
      touchLive: () =>
        Effect.sync(() => {
          state.touched += 1;
          return state.held;
        }),
      releaseLive: () => Effect.sync(() => void (state.held = false)),
    },
  };
};

const show = { id: "k1", channelId: "c1", toMs: 60 * MINUTE };

describe("holdUntilEnded", () => {
  it.effect("holds the channel until the show has ended, touching it before it goes idle", () =>
    Effect.gen(function* () {
      const { state, recorder } = fakeRecorder();
      const fiber = yield* Effect.forkChild(
        holdUntilEnded(recorder, Effect.succeed(true), Effect.succeed(true), show),
      );
      yield* TestClock.adjust(59 * MINUTE);
      assert.isTrue(state.held);
      assert.strictEqual(state.acquired, 1);
      // At least once in every idle minute.
      assert.isAtLeast(state.touched, 2 * 59);
      yield* TestClock.adjust(MINUTE);
      yield* Fiber.join(fiber);
      assert.isFalse(state.held);
    }),
  );

  it.effect("tries again every 30 seconds after a recording took the stream", () =>
    Effect.gen(function* () {
      const { state, recorder, take } = fakeRecorder();
      yield* Effect.forkChild(
        holdUntilEnded(recorder, Effect.succeed(true), Effect.succeed(true), show),
      );
      yield* TestClock.adjust(MINUTE);
      take();
      yield* TestClock.adjust(10 * MINUTE);
      assert.isFalse(state.held);
      assert.isAtLeast(state.refused, 18);
      assert.isAtMost(state.refused, 21);
      state.taken = false;
      yield* TestClock.adjust(MINUTE);
      assert.isTrue(state.held);
    }),
  );

  it.effect("gives way while its viewer has no stream left for it, and comes back", () =>
    Effect.gen(function* () {
      const { state, recorder } = fakeRecorder();
      let allowed = true;
      yield* Effect.forkChild(
        holdUntilEnded(
          recorder,
          Effect.succeed(true),
          Effect.sync(() => allowed),
          show,
        ),
      );
      yield* TestClock.adjust(MINUTE);
      assert.isTrue(state.held);
      allowed = false;
      yield* TestClock.adjust(MINUTE);
      assert.isFalse(state.held);
      allowed = true;
      yield* TestClock.adjust(MINUTE);
      assert.isTrue(state.held);
    }),
  );

  it.effect("lets go once the show is no longer kept, or when it is interrupted", () =>
    Effect.gen(function* () {
      const gone = fakeRecorder();
      let kept = true;
      yield* Effect.forkChild(
        holdUntilEnded(
          gone.recorder,
          Effect.sync(() => kept),
          Effect.succeed(true),
          show,
        ),
      );
      yield* TestClock.adjust(MINUTE);
      kept = false;
      yield* TestClock.adjust(MINUTE);
      assert.isFalse(gone.state.held);

      const ended = fakeRecorder();
      const fiber = yield* Effect.forkChild(
        holdUntilEnded(ended.recorder, Effect.succeed(true), Effect.succeed(true), show),
      );
      yield* TestClock.adjust(MINUTE);
      assert.isTrue(ended.state.held);
      yield* Fiber.interrupt(fiber);
      assert.isFalse(ended.state.held);
    }),
  );
});
