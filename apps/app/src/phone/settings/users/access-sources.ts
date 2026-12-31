import { m } from "@slipstream/i18n";
import { useQuery } from "@tanstack/react-query";
import { useApiQueries } from "../../../data/hooks.ts";

/** The sources an admin limits people to, with what to call one that is gone. */
export const useAccessSources = () => {
  const sources = useQuery(useApiQueries().sources());
  return {
    list: sources.data ?? [],
    unknown: sources.data === undefined ? m.access_sources_chosen() : m.access_source_removed(),
  };
};
