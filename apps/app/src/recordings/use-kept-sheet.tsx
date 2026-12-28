import type { KeptShowId } from "@slipstream/domain";
import { m } from "@slipstream/i18n";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { queryKeys } from "../api/keys.ts";
import { apiActions } from "../api/queries.ts";
import type { KeptItem } from "../data/home.ts";
import { useSession } from "../session/session-context.ts";
import { OptionRow } from "../ui/OptionRow.tsx";
import { Sheet, SheetTitle } from "../ui/Sheet.tsx";
import { useToast } from "../ui/toast.ts";

/** The sheet of a kept show's card on Home, held down: it can be removed. */
export const useKeptSheet = (items: readonly KeptItem[]) => {
  const { runAction } = useSession();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState<KeptShowId | undefined>(undefined);
  const opened = items.find((item) => item.show.id === open);
  const close = () => setOpen(undefined);
  const remove = (id: KeptShowId) => {
    close();
    runAction(apiActions.removeKept(id))
      .catch(() => toast({ text: m.guide_action_failed() }))
      .finally(() => void queryClient.invalidateQueries({ queryKey: queryKeys.kept }));
  };
  return {
    open: setOpen,
    sheet:
      opened === undefined ? null : (
        <Sheet label={opened.title} onClose={close}>
          <SheetTitle>{opened.title}</SheetTitle>
          <OptionRow
            icon="delete"
            title={m.settings_remove()}
            preferredFocus
            onPress={() => remove(opened.show.id)}
          />
        </Sheet>
      ),
  };
};
