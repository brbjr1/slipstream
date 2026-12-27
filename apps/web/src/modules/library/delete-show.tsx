import { useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { deletedWith, type ShowDeletion } from "@slipstream/domain";
import { m } from "@slipstream/i18n";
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
 * "Delete…" on a group page: only the watched recordings or all of them, each with how many and
 * how much room. Nothing without a finished recording to delete.
 */
export function DeleteShowButton({ name, entries }: { name: string; entries: readonly Entry[] }) {
  const navigate = useNavigate();
  const remove = useDeleteRecordings();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement | null>(null);
  const choices = (["watched", "all"] as const).flatMap((what) => {
    const gone = deletedWith(entries, what);
    return gone.length === 0 ? [] : [{ what, gone }];
  });
  if (choices.length === 0) return null;
  const confirm = (gone: readonly Entry[]) =>
    remove.mutate(
      gone.map((entry) => entry.id),
      {
        onSuccess: () => {
          toast({ title: m.library_deleted_count({ count: gone.length }) });
          setOpen(false);
          if (gone.length === entries.length) void navigate({ to: "/recordings", replace: true });
        },
        onError: () => {
          toast({ title: m.library_action_failed(), type: "error" });
          setOpen(false);
        },
      },
    );
  return (
    <>
      <Button
        ref={button}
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
          {choices.map(({ what, gone }) => (
            <Button
              key={what}
              variant="danger"
              disabled={remove.isPending}
              icon={<Icon icon={DeleteIcon} size={16} />}
              onClick={() => confirm(gone)}
            >
              {labels[what]({
                count: gone.length,
                size: formatBytes(gone.reduce((sum, entry) => sum + entry.sizeBytes, 0)),
              })}
            </Button>
          ))}
        </div>
      </Dialog>
    </>
  );
}
