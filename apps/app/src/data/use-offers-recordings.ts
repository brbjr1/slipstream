import { offersRecordings } from "@slipstream/domain";
import { useQuery } from "@tanstack/react-query";
import { useApiQueries } from "./hooks.ts";

/** Whether the menu offers Recordings to this profile; yes until it is known. */
export const useOffersRecordings = (): boolean => {
  const access = useQuery(useApiQueries().myProfile()).data?.access;
  return access === undefined || offersRecordings(access);
};
