import { createFileRoute } from "@tanstack/react-router";
import { libraryGroupings, readLibrarySort } from "@slipstream/domain";
import { LibraryPage } from "~/modules/library/library-page.tsx";
import { readKept } from "~/shell/kept-choice.ts";
import { compact, optionalEnum, optionalString } from "~/shell/search.ts";
import { storageKeys } from "~/storage-keys.ts";

const filters = ["all", "unwatched", "mine"] as const;

/**
 * Recordings › Library (SPEC §8.4). Search: `group`, `filter`, `q`; without the
 * first two, what this browser chose last.
 */
export const Route = createFileRoute("/_app/recordings/")({
  validateSearch: (search: Record<string, unknown>) =>
    compact({
      group: optionalEnum(search["group"], libraryGroupings),
      filter: optionalEnum(search["filter"], filters),
      q: optionalString(search["q"]),
    }),
  component: Page,
});

function Page() {
  const search = Route.useSearch();
  return (
    <LibraryPage
      view={search.group ?? readLibrarySort(readKept(storageKeys.libraryView)).by}
      filter={search.filter ?? optionalEnum(readKept(storageKeys.libraryFilter), filters) ?? "all"}
      query={search.q ?? ""}
    />
  );
}
