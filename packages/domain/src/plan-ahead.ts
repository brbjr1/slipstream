import { Schema } from "effect";

/**
 * How many days ahead series recordings are scheduled (Settings › Recording). An episode further
 * out is scheduled once its day comes within this; the guide may end sooner.
 */
export const PlanAheadDays = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 30 }),
).annotate({ identifier: "PlanAheadDays" });
export type PlanAheadDays = typeof PlanAheadDays.Type;

/** What a server ships with: a week of guide plus a margin. */
export const defaultPlanAheadDays: PlanAheadDays = 8;

const choices: readonly PlanAheadDays[] = [3, 5, 8, 10, 14, 21];

/** The choices the settings offer: a value saved outside the steps shows in its place. */
export const planAheadChoicesWith = (saved: PlanAheadDays): readonly PlanAheadDays[] =>
  choices.includes(saved) ? choices : [...choices, saved].toSorted((a, b) => a - b);
