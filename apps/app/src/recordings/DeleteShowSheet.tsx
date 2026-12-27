import type { RecordingEntry } from "@slipstream/api";
import { deletedWith, groupKeyOf, type ShowDeletion } from "@slipstream/domain";
import { formatters, m, pathLabels } from "@slipstream/i18n";
import { useQueryClient } from "@tanstack/react-query";
import { Effect } from "effect";
import * as Haptics from "expo-haptics";
import { useState } from "react";
import { Text } from "react-native";
import { queryKeys } from "../api/keys.ts";
import { apiActions } from "../api/queries.ts";
import { useSession } from "../session/session-context.ts";
import { useTheme } from "../theme/theme.ts";
import { OptionRow } from "../ui/OptionRow.tsx";
import { Sheet, SheetTitle } from "../ui/Sheet.tsx";
import { useToast } from "../ui/toast.ts";

const labels = {
  watched: m.library_delete_show_watched,
  all: m.library_delete_show_all,
} as const satisfies Record<ShowDeletion, unknown>;

/**
 * Deletes the recordings of a show, a channel or a day: only the watched ones, or all of them,
 * each with how many, how much room and from how many shows. Cancel has the remote first.
 * `onEmptied` runs when nothing of it is left, so its page can go back.
 */
export const DeleteShowSheet = ({
  name,
  entries,
  onClose,
  onEmptied,
}: {
  readonly name: string;
  readonly entries: readonly RecordingEntry[];
  readonly onClose: () => void;
  readonly onEmptied?: () => void;
}) => {
  const { colors, em, fonts } = useTheme();
  const queryClient = useQueryClient();
  const { runAction } = useSession();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const remove = (gone: readonly RecordingEntry[]) => {
    if (busy) return;
    setBusy(true);
    runAction(
      Effect.forEach(gone, (entry) => apiActions.deleteRecording(entry.id), {
        concurrency: 4,
        discard: true,
      }),
    )
      .then(() => {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        toast({ text: m.library_deleted_count({ count: gone.length }) });
        onClose();
        if (gone.length === entries.length) onEmptied?.();
      })
      .catch(() => {
        toast({ text: m.library_action_failed() });
        onClose();
      })
      // Also after a failure: some of them may be gone.
      .finally(() => {
        void queryClient.invalidateQueries({ queryKey: queryKeys.recordingsAll });
        void queryClient.invalidateQueries({ queryKey: queryKeys.continueWatching });
      });
  };
  return (
    <Sheet label={m.library_delete_show_title({ name })} onClose={onClose}>
      <SheetTitle>{m.library_delete_show_title({ name })}</SheetTitle>
      <Text style={{ fontFamily: fonts.fUi, fontSize: em, color: colors.fg2 }}>
        {m.library_delete_show_stays()}
      </Text>
      {(["watched", "all"] as const).map((what) => {
        const gone = deletedWith(entries, what);
        if (gone.length === 0) return null;
        const size = formatters().size(gone.reduce((sum, entry) => sum + entry.sizeBytes, 0));
        const text = labels[what]({ count: gone.length, size });
        const shows = new Set(gone.map((entry) => groupKeyOf(entry, pathLabels()))).size;
        return (
          <OptionRow
            key={what}
            icon="delete"
            title={shows > 1 ? m.library_delete_shows({ what: text, shows }) : text}
            onPress={() => remove(gone)}
          />
        );
      })}
      <OptionRow title={m.action_cancel()} preferredFocus onPress={onClose} />
    </Sheet>
  );
};
