import {
  type Guide,
  type GuideAction,
  type GuideConfig,
  type GuideCursor,
  step,
} from "../tv/guide/core/index.ts";

/**
 * One move in the mini guide's grid. It has now and later, never the past: a move that would end
 * before now lands on now. Undefined when there is nowhere to go left (at now) or up (the first
 * channel): the Tiles and Grid switch sits there and takes the focus.
 */
export const miniStep = (
  guide: Guide,
  config: GuideConfig,
  cursor: GuideCursor,
  action: GuideAction,
  now: number,
): GuideCursor | undefined => {
  if (action._tag === "Left" && cursor.anchor <= now) return undefined;
  const next = step(guide, config, cursor, action);
  if (next === cursor) return action._tag === "Up" ? undefined : cursor;
  return next.anchor > now ? next : step(guide, config, next, { _tag: "Now", now });
};
