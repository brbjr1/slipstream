import { createFileRoute } from "@tanstack/react-router";
import { LibraryPage } from "~/modules/library/library-page.tsx";
import { readKept } from "~/shell/kept-choice.ts";
import { compact, optionalEnum, optionalString } from "~/shell/search.ts";
import { storageKeys } from "~/storage-keys.ts";

const views = ["newest", "collections", "channel", "date"] as const;
const filters = ["all", "unwatched", "mine"] as const;

/**
 * Recordings › Library (SPEC §8.4). Search: `group`, `filter`, `q`; without the
 * first two, what this browser chose last.
 */
export const Route = createFileRoute("/_app/recordings/")({
  validateSearch: (search: Record<string, unknown>) =>
    compact({
      group: optionalEnum(search["group"], views),
      filter: optionalEnum(search["filter"], filters),
      q: optionalString(search["q"]),
    }),
  component: Page,
});

function Page() {
  const search = Route.useSearch();
  return (
    <LibraryPage
      view={search.group ?? optionalEnum(readKept(storageKeys.libraryView), views) ?? "newest"}
      filter={search.filter ?? optionalEnum(readKept(storageKeys.libraryFilter), filters) ?? "all"}
      query={search.q ?? ""}
    />
  );
}
