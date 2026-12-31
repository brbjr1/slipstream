import { offersRecordings, seesOnlyOldRecordings } from "@slipstream/domain";
import { useQuery } from "@tanstack/react-query";
import { useApiQueries } from "./hooks.ts";

/** Whether the menu offers Recordings to this profile; yes until it is known. */
export const useOffersRecordings = (): boolean => {
  const queries = useApiQueries();
  const access = useQuery(queries.myProfile()).data?.access;
  const recordings = useQuery({
    ...queries.recordings(),
    enabled: access !== undefined && seesOnlyOldRecordings(access),
  });
  return access === undefined || offersRecordings(access, (recordings.data?.length ?? 0) > 0);
};
