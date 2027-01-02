import { Effect } from "effect";
import { EventBus } from "../events.ts";
import { Recorder } from "../recorder/engine.ts";

/**
 * Plans the recordings again after a committed change to rules or to what someone may see, and
 * tells the services that cache visibility or a plan (`HouseholdChanged`); a planning failure
 * must not fail the edit that caused it.
 */
export const makeReplan = Effect.gen(function* () {
  const recorder = yield* Recorder;
  const bus = yield* EventBus;
  return recorder.replan.pipe(
    Effect.catchCause((cause) => Effect.logError("Planning recordings failed", cause)),
    Effect.andThen(bus.publishHouseholdChanged),
  );
});
