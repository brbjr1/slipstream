import type { LibraryGroup, ShelvedRecording } from "./library-groups.ts";
import { newestFirst } from "./library-groups.ts";

/*
 * How the library lines up, shared by web, phone and TV: what its headings are, and one Sort
 * button that turns the order round, remembered for each order on its own.
 */

/** What the headings are: shows and collections, days, or channels. */
export const libraryGroupings = ["title", "date", "channel"] as const;
export type LibraryGrouping = (typeof libraryGroupings)[number];

/** What puts the shows in order when grouped by title: their names or their latest recording. */
export const showOrders = ["name", "recorded"] as const;
export type ShowOrder = (typeof showOrders)[number];

const orders = ["name", "recorded", "date", "channel"] as const;
type LibraryOrder = (typeof orders)[number];

/** A viewer's choice on one device. */
export interface LibrarySort {
  readonly by: LibraryGrouping;
  readonly shows: ShowOrder;
  /** The orders turned round: Z to A, oldest first, highest channel first. */
  readonly flipped: readonly LibraryOrder[];
}

/** The order on screen. */
export const libraryOrder = ({ by, shows }: LibrarySort): LibraryOrder =>
  by === "title" ? shows : by;

/** Whether the order on screen is turned round. */
export const isFlipped = (sort: LibrarySort): boolean => sort.flipped.includes(libraryOrder(sort));

/** Turns the order on screen round; the others keep theirs. */
export const flipSort = (sort: LibrarySort): LibrarySort => {
  const order = libraryOrder(sort);
  return {
    ...sort,
    flipped: isFlipped(sort)
      ? sort.flipped.filter((each) => each !== order)
      : [...sort.flipped, order],
  };
};

/** What older versions stored, in today's words. */
const older: Readonly<Record<string, string>> = {
  collections: "title name",
  az: "title name",
  za: "title name name",
};

/** As it is stored: the grouping, the shows' order, then the orders turned round. */
export const writeLibrarySort = ({ by, shows, flipped }: LibrarySort): string =>
  [by, shows, ...flipped].join(" ");

/** Reads {@link writeLibrarySort}'s text; without one, by title with the latest recorded first. */
export const readLibrarySort = (text: string | null | undefined): LibrarySort => {
  const [by, shows, ...flipped] = (older[text ?? ""] ?? text ?? "").split(" ");
  return {
    by: libraryGroupings.find((each) => each === by) ?? "title",
    shows: showOrders.find((each) => each === shows) ?? "recorded",
    flipped: orders.filter((each) => flipped.includes(each)),
  };
};

/** The shows and collections in the order chosen for By title. */
export const orderedShows = <E extends ShelvedRecording>(
  groups: readonly LibraryGroup<E>[],
  sort: LibrarySort,
): readonly LibraryGroup<E>[] => {
  const ordered =
    sort.shows === "name"
      ? groups.toSorted((a, b) => a.name.localeCompare(b.name))
      : newestFirst(groups);
  return sort.flipped.includes(sort.shows) ? ordered.toReversed() : ordered;
};

/** Whether a show's own recordings go oldest first: only with the shows in recorded order. */
export const showsOldestFirst = ({ shows, flipped }: LibrarySort): boolean =>
  shows === "recorded" && flipped.includes("recorded");
