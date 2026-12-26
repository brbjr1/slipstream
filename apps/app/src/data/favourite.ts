import type { Channel } from "@slipstream/domain";
import { m } from "@slipstream/i18n";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { queryKeys } from "../api/keys.ts";
import { apiActions } from "../api/queries.ts";
import { useSession } from "../session/session-context.ts";
import { useToast } from "../ui/toast.ts";

/** Stars a channel for this profile, or takes its star away, and says so. */
export const useToggleFavourite = () => {
  const { runAction } = useSession();
  const queryClient = useQueryClient();
  const toast = useToast();
  return useCallback(
    (channel: Pick<Channel, "id" | "name" | "favourite">) => {
      const favourite = !channel.favourite;
      runAction(apiActions.setFavourite(channel.id, favourite))
        .then(() => {
          toast({
            text: favourite
              ? m.guide_favourite_added({ channel: channel.name })
              : m.guide_favourite_removed({ channel: channel.name }),
          });
          return queryClient.invalidateQueries({ queryKey: queryKeys.channels });
        })
        .catch(() => toast({ text: m.guide_action_failed() }));
    },
    [runAction, queryClient, toast],
  );
};
