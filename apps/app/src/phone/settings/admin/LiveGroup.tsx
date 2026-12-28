import {
  keepBufferChoicesWith,
  keepPausedChoicesWith,
  keepRunningChoicesWith,
  keepRunningFromValue,
  type LiveKeep,
} from "@slipstream/domain";
import { keepBufferLabel, keepPausedLabel, keepRunningLabel, m } from "@slipstream/i18n";
import { useState } from "react";
import { useTheme } from "../../../theme/theme.ts";
import { Icon } from "../../../ui/Icon.tsx";
import { PickerSheet } from "../../../ui/PickerSheet.tsx";
import { Group, Row } from "./parts.tsx";

/** The chevron that says a row opens its choices. */
const Chevron = () => {
  const { colors, em } = useTheme();
  return <Icon name="fwd" size={0.9 * em} color={colors.fg3} />;
};

/**
 * Live TV in Settings › Recording on a phone: how long a channel keeps running after its last
 * viewer left, how long its rewind buffer stays once it stopped, and whether a paused show is
 * kept, each picked in a sheet.
 */
export const LiveGroup = ({
  value,
  onChange,
}: {
  readonly value: LiveKeep;
  readonly onChange: (next: LiveKeep) => void;
}) => {
  const [picking, setPicking] = useState<"running" | "buffer" | "paused" | undefined>(undefined);
  const running = keepRunningLabel(value.keepRunning);
  const buffer = keepBufferLabel(value.keepBufferMinutes);
  const pausedDays = value.keepPausedDays ?? 0;
  const paused = keepPausedLabel(pausedDays);
  // A value saved outside the offered steps still shows as itself.
  const runningChoices = keepRunningChoicesWith(value.keepRunning);
  const bufferChoices = keepBufferChoicesWith(value.keepBufferMinutes);
  return (
    <>
      <Group title={m.rec_live_title()} footer={`${m.rec_live_note()} ${m.rec_keep_paused_note()}`}>
        <Row
          key="running"
          title={m.rec_keep_running()}
          sub={running}
          label={`${m.rec_keep_running()}, ${running}`}
          end={<Chevron />}
          onPress={() => setPicking("running")}
        />
        <Row
          key="buffer"
          title={m.rec_keep_buffer()}
          sub={buffer}
          label={`${m.rec_keep_buffer()}, ${buffer}`}
          end={<Chevron />}
          onPress={() => setPicking("buffer")}
        />
        <Row
          key="paused"
          title={m.rec_keep_paused()}
          sub={paused}
          label={`${m.rec_keep_paused()}, ${paused}`}
          end={<Chevron />}
          onPress={() => setPicking("paused")}
        />
      </Group>
      {picking === "running" ? (
        <PickerSheet
          title={m.rec_keep_running()}
          choices={runningChoices.map((keep) => ({
            value: String(keep),
            label: keepRunningLabel(keep),
          }))}
          selected={String(value.keepRunning)}
          onPick={(next) => onChange({ ...value, keepRunning: keepRunningFromValue(next) })}
          onClose={() => setPicking(undefined)}
        />
      ) : null}
      {picking === "buffer" ? (
        <PickerSheet
          title={m.rec_keep_buffer()}
          choices={bufferChoices.map((minutes) => ({
            value: String(minutes),
            label: keepBufferLabel(minutes),
          }))}
          selected={String(value.keepBufferMinutes)}
          onPick={(next) => onChange({ ...value, keepBufferMinutes: Number(next) })}
          onClose={() => setPicking(undefined)}
        />
      ) : null}
      {picking === "paused" ? (
        <PickerSheet
          title={m.rec_keep_paused()}
          choices={keepPausedChoicesWith(pausedDays).map((days) => ({
            value: String(days),
            label: keepPausedLabel(days),
          }))}
          selected={String(pausedDays)}
          onPick={(next) => onChange({ ...value, keepPausedDays: Number(next) })}
          onClose={() => setPicking(undefined)}
        />
      ) : null}
    </>
  );
};
