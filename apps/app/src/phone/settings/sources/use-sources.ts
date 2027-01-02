import { useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "../../../api/keys.ts";

/**
 * Refreshes what a source or channel change touches: the sources, every channel list, the
 * guide and the recordings.
 */
export const useRefreshAfterChange = () => {
  const client = useQueryClient();
  return (what: "sources" | "channels") =>
    Promise.all([
      what === "sources"
        ? client.invalidateQueries({ queryKey: queryKeys.sources })
        : Promise.resolve(),
      // What was scheduled on a deleted source's channels is cancelled.
      what === "sources"
        ? client.invalidateQueries({ queryKey: queryKeys.recordingsAll })
        : Promise.resolve(),
      client.invalidateQueries({ queryKey: queryKeys.channels }),
      client.invalidateQueries({ queryKey: queryKeys.guideAll }),
    ]);
};
