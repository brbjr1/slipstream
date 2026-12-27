import { useRef, useState } from "react";
import { deletedWith, groupKeyOf, type ShowDeletion } from "@slipstream/domain";
import { m, pathLabels } from "@slipstream/i18n";
import { useDeleteRecordings } from "~/api/mutations.ts";
import { formatBytes } from "~/i18n/formats.ts";
import { Dialog } from "~/ui/dialog.tsx";
import { Icon } from "~/ui/icon.tsx";
import { DeleteIcon } from "~/ui/icons.ts";
import { Button } from "~/ui/primitives/button.tsx";
import { toast } from "~/ui/toast-manager.ts";
import type { Entry } from "./library.ts";

const labels = {
  watched: m.library_delete_show_watched,
  all: m.library_delete_show_all,
} as const satisfies Record<ShowDeletion, unknown>;

/**
 * "Delete…" for a show, a channel or a day: only the watched recordings or all of them, each with
 * how many, how much room and from how many shows. Nothing without a finished recording to
 * delete. `onEmptied` runs when all of it is gone; `quiet` is the small one beside a heading.
 */
export function DeleteShowButton({
  name,
  entries,
  onEmptied,
  quiet = false,
}: {
  name: string;
  entries: readonly Entry[];
  onEmptied?: () => void;
  quiet?: boolean;
}) {
  const remove = useDeleteRecordings();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement | null>(null);
  const choices = (["watched", "all"] as const).flatMap((what) => {
    const gone = deletedWith(entries, what);
    return gone.length === 0 ? [] : [{ what, gone }];
  });
  if (choices.length === 0) return null;
  const confirm = (gone: readonly Entry[]) => {
    // The heading this sits beside may go with its recordings: the promise still answers then.
    void remove
      .mutateAsync(gone.map((entry) => entry.id))
      .then(() => {
        toast({ title: m.library_deleted_count({ count: gone.length }) });
        if (gone.length === entries.length) onEmptied?.();
      })
      .catch(() => toast({ title: m.library_action_failed(), type: "error" }))
      .finally(() => setOpen(false));
  };
  return (
    <>
      <Button
        ref={button}
        {...(quiet ? ({ size: "sm", variant: "ghost" } as const) : {})}
        aria-label={quiet ? m.library_delete_from({ name }) : undefined}
        icon={<Icon icon={DeleteIcon} size={16} />}
        onClick={() => setOpen(true)}
      >
        {m.library_delete_ask()}
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        label={m.library_delete_show_title({ name })}
        showTitle
        size="sm"
        returnFocus={button}
        footer={
          <Button variant="ghost" onClick={() => setOpen(false)}>
            {m.action_cancel()}
          </Button>
        }
      >
        <div className="grid gap-3 p-5.5">
          <p className="text-[14px] text-fg-2">{m.library_delete_show_stays()}</p>
          {choices.map(({ what, gone }) => {
            const size = formatBytes(gone.reduce((sum, entry) => sum + entry.sizeBytes, 0));
            const text = labels[what]({ count: gone.length, size });
            const shows = new Set(gone.map((entry) => groupKeyOf(entry, pathLabels()))).size;
            return (
              <Button
                key={what}
                variant="danger"
                disabled={remove.isPending}
                icon={<Icon icon={DeleteIcon} size={16} />}
                onClick={() => confirm(gone)}
              >
                {shows > 1 ? m.library_delete_shows({ what: text, shows }) : text}
              </Button>
            );
          })}
        </div>
      </Dialog>
    </>
  );
}
