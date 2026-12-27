/**
 * Tries a matcher's regexes on the guide before they are accepted. `regexHazard` refuses the
 * shapes that never end; a pattern can still be slow enough on thousands of titles to hold up the
 * server, and only running it tells. It is refused here, when it is previewed or saved, so a
 * stored one runs without a limit and a rule never silently stops matching.
 */
import { createContext, Script } from "node:vm";
import { Effect } from "effect";
import type { InputProblem } from "@slipstream/api";
import {
  compileRegex,
  type Matcher,
  normaliseText,
  regexSubjectMaxLength,
} from "@slipstream/domain";
import type { Database } from "../db/client.ts";
import { programmes } from "../db/schema.ts";

/** What all patterns of one matcher may take together; ordinary ones need a few milliseconds. */
const LIMIT_MILLIS = 250;

const script = new Script("for (const text of texts) regex.exec(text);");

/** Whether the patterns get through all texts in time; one that doesn't is stopped, mid-text. */
export const runInTime = (
  patterns: ReadonlyArray<RegExp>,
  texts: ReadonlyArray<string>,
): boolean => {
  const until = performance.now() + LIMIT_MILLIS;
  return patterns.every((regex) => {
    const left = Math.floor(until - performance.now());
    if (left < 1) return false;
    try {
      script.runInContext(createContext({ regex, texts }), { timeout: left });
      return true;
    } catch {
      return false;
    }
  });
};

/** The problem to report when the matcher's regexes are too slow for the guide as it is now. */
export const slowTitleProblems = (db: Database, matcher: Matcher) =>
  Effect.gen(function* () {
    const patterns = matcher.title.flatMap((condition) => {
      if (condition._tag !== "Regex") return [];
      const regex = compileRegex(condition.pattern, condition.caseSensitive ?? false);
      return regex === undefined ? [] : [regex];
    });
    if (patterns.length === 0) return [];
    const rows = yield* db
      .select({ title: programmes.title, subtitle: programmes.subtitle })
      .from(programmes)
      .pipe(Effect.orDie);
    const texts = rows
      .flatMap(({ title, subtitle }) => (subtitle === null ? [title] : [title, subtitle]))
      .map((text) => normaliseText(text).slice(0, regexSubjectMaxLength));
    return runInTime(patterns, texts)
      ? []
      : [{ path: "matcher.title", code: "unsafeRegex" } satisfies InputProblem];
  });
