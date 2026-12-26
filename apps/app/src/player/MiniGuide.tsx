import { type ChannelId, dayKey, epochMs, type GuideEntry } from "@slipstream/domain";
import { m } from "@slipstream/i18n";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BackHandler,
  Pressable,
  StyleSheet,
  Text,
  TVFocusGuideView,
  useTVEventHandler,
  useWindowDimensions,
  View,
  type TVRemoteEvent,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useChannelFilter } from "../data/channel-filter.ts";
import { useToggleFavourite } from "../data/favourite.ts";
import { cellLabel } from "../data/guide-data.ts";
import { useApiQueries, useGuideData } from "../data/hooks.ts";
import { householdZone } from "../data/zone.ts";
import { PhoneGuideGrid, PhoneGuideSkeleton } from "../phone/guide/PhoneGuideGrid.tsx";
import { usePhoneGuide } from "../phone/guide/use-phone-guide.ts";
import { RecordSheet } from "../record/RecordSheet.tsx";
import { useTheme } from "../theme/theme.ts";
import { defaultGuideConfig, focusedCell, idleHold } from "../tv/guide/core/index.ts";
import { GuideGrid } from "../tv/guide/GuideGrid.tsx";
import { guideLayout } from "../tv/guide/layout.ts";
import {
  HELD_REPEAT_MS,
  readPress,
  type RemoteEventLike,
  remoteToAction,
} from "../tv/guide/remote.ts";
import { useCursor } from "../tv/guide/use-cursor.ts";
import { ChannelFilterBar } from "../ui/ChannelFilterBar.tsx";
import { Segmented } from "../ui/Segmented.tsx";
import { useNow } from "../ui/use-now.ts";
import { ChannelStrip } from "./ChannelStrip.tsx";
import { miniStep } from "./mini-step.ts";
import { channelPlayTarget, type PlayTarget } from "./playback.ts";
import { savePrefs, usePlayerPrefs } from "./player-prefs.ts";

/** Channels the TV's grid shows at once: with the switch and the ruler, the screen's lower half. */
const TV_ROWS = 4;
/** The phone's grid takes this much of the (sideways) screen; the picture stays above it. */
const PHONE_SHARE = 0.72;

/** What both grids do: watch a channel, or open a show's details. */
interface GridProps {
  readonly playing: ChannelId | undefined;
  readonly onChannel: (channelId: ChannelId) => void;
  readonly onProgramme: (programme: GuideEntry) => void;
}

/** A line where the grid would be: no guide data, or it did not load. */
const GridNote = ({ children }: { readonly children: string }) => {
  const { colors, em, fonts } = useTheme();
  return (
    <Text style={{ padding: 2 * em, fontFamily: fonts.fUi, fontSize: 1.1 * em, color: colors.fg2 }}>
      {children}
    </Text>
  );
};

/**
 * The TV guide's grid, a few rows of it, from now on. As in the guide it is one focusable view
 * and the cursor takes the arrows; left at now, or up at the first channel, hands the focus to
 * the switch (`onLeave`). OK watches the channel, or opens a later show; held, it always opens.
 */
const TvMiniGrid = ({
  playing,
  onChannel,
  onProgramme,
  active,
  takeFocus,
  onEnter,
  onLeave,
}: GridProps & {
  /** The grid has the remote: focus is on it and no sheet is open. */
  readonly active: boolean;
  readonly takeFocus: boolean;
  readonly onEnter: () => void;
  readonly onLeave: () => void;
}) => {
  const { em } = useTheme();
  const { width } = useWindowDimensions();
  const now = useNow(30_000);
  const [focusDay, setFocusDay] = useState<string | undefined>(undefined);
  const data = useGuideData(now, focusDay);
  const toggleFavourite = useToggleFavourite();
  const { guide, info } = data;
  const [layout, config] = useMemo(
    () => [
      guideLayout(width, 0, em, defaultGuideConfig.visibleSpan, 0),
      { ...defaultGuideConfig, visibleRows: TV_ROWS, pageRows: TV_ROWS },
    ],
    [width, em],
  );
  const [cursor, setCursor] = useCursor(guide, config, now, playing, data.filter);
  // The latest cursor for the remote: a held arrow moves on between renders.
  const latest = useRef(cursor);
  useEffect(() => {
    latest.current = cursor;
  }, [cursor]);

  const hold = useRef(idleHold);
  const repeating = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const stopRepeating = useCallback(() => {
    if (repeating.current !== undefined) clearInterval(repeating.current);
    repeating.current = undefined;
  }, []);
  useEffect(() => {
    if (!active) stopRepeating();
  }, [active, stopRepeating]);
  useEffect(() => stopRepeating, [stopRepeating]);

  const onRemote = useCallback(
    (event: TVRemoteEvent) => {
      const press = readPress(event);
      if (press?.phase === "up") stopRepeating();
      if (!active) return;
      const move = (input: RemoteEventLike) => {
        const at = Date.now();
        const result = remoteToAction(hold.current, input, at);
        hold.current = result.hold;
        if (result.action === undefined || latest.current === undefined) return;
        const next = miniStep(guide, config, latest.current, result.action, at);
        if (next === undefined) {
          stopRepeating();
          onLeave();
          return;
        }
        latest.current = next;
        setCursor(next);
      };
      if (press?.held === true && press.phase === "down") {
        stopRepeating();
        const again = { eventType: press.key, eventKeyAction: 0 };
        repeating.current = setInterval(() => move(again), HELD_REPEAT_MS);
      }
      move(event);
    },
    [active, guide, config, setCursor, stopRepeating, onLeave],
  );
  useTVEventHandler(onRemote);

  // The day the cursor moved to, so its neighbours load (as in the guide).
  const anchorDay = cursor === undefined ? undefined : dayKey(cursor.anchor, householdZone());
  if (anchorDay !== undefined && anchorDay !== focusDay) setFocusDay(anchorDay);

  const height = layout.rulerHeight + TV_ROWS * layout.rowHeight;
  const focused = cursor === undefined ? undefined : focusedCell(guide, cursor);
  if (cursor === undefined || focused === undefined) {
    return (
      <View style={{ height }}>
        {data.loading ? null : (
          <GridNote>{data.error === null ? m.guide_empty() : m.guide_error_title()}</GridNote>
        )}
      </View>
    );
  }
  const { programme } = focused;
  const channelId = guide.channels[cursor.row]?.id as ChannelId;
  return (
    <TVFocusGuideView
      autoFocus
      trapFocusUp
      trapFocusDown
      trapFocusLeft
      trapFocusRight
      style={{ height }}
    >
      <Pressable
        onFocus={onEnter}
        hasTVPreferredFocus={takeFocus}
        onPress={() => {
          if (programme !== undefined && programme.start > now) onProgramme(programme.source);
          else onChannel(channelId);
        }}
        onLongPress={() => {
          const channel = data.channels.find((candidate) => candidate.id === channelId);
          if (programme !== undefined) onProgramme(programme.source);
          else if (channel !== undefined) toggleFavourite(channel);
        }}
        accessibilityLabel={[
          info.get(channelId)?.name,
          programme === undefined ? m.guide_no_info() : cellLabel(programme),
        ]
          .filter((part) => part !== undefined)
          .join(", ")}
        // Dimmed while the switch has the focus: amber is for one place at a time.
        style={[StyleSheet.absoluteFill, { opacity: active ? 1 : 0.5 }]}
      >
        <GuideGrid
          guide={guide}
          info={info}
          config={config}
          cursor={cursor}
          layout={layout}
          now={now}
          pending={data.pending}
        />
      </Pressable>
    </TVFocusGuideView>
  );
};

/**
 * The phone guide's grid in the lower part of the player, opening on the channel playing: a drag
 * looks around. A tap on a channel or on what airs there now watches it; on another show it
 * opens the details.
 */
const PhoneMiniGrid = ({ playing, onChannel, onProgramme }: GridProps) => {
  const now = useNow(30_000);
  const [shownDay, setShownDay] = useState<string | undefined>(undefined);
  const guide = usePhoneGuide(now, shownDay);
  const toggleFavourite = useToggleFavourite();
  if (guide.error !== null) return <GridNote>{m.guide_error_title()}</GridNote>;
  if (guide.loading) return <PhoneGuideSkeleton />;
  if (guide.channels.length === 0) return <GridNote>{m.guide_empty()}</GridNote>;
  return (
    <PhoneGuideGrid
      // Another group opens at its own first row.
      key={guide.filter}
      channels={guide.channels}
      rows={guide.rows}
      marks={guide.marks}
      window={guide.window}
      days={guide.days}
      pending={guide.pending}
      now={now}
      startRow={Math.max(
        0,
        guide.channels.findIndex((channel) => channel.id === playing),
      )}
      onVisibleDay={(day) => setShownDay(day.key)}
      onOpen={(programme, channel) => {
        const at = Date.now();
        if (epochMs(programme.start) <= at && epochMs(programme.end) > at) onChannel(channel.id);
        else onProgramme(programme);
      }}
      onTouch={() => undefined}
      onChannel={(channel) => onChannel(channel.id)}
      onHoldChannel={toggleFavourite}
    />
  );
};

/**
 * The mini guide over whatever plays: the channels as tiles or as the guide's grid, with a switch and
 * a channel filter this device remembers, while the picture plays on above. Picking a channel plays it (`onPick`;
 * nothing for the one already playing), picking a later show opens its details, and Back (or a
 * tap on the picture) closes. It only reads the guide, so looking around takes no stream.
 */
export const MiniGuide = ({
  playing,
  live,
  onPick,
  onClose,
}: {
  readonly playing: ChannelId | undefined;
  /** `playing` is on live, not in a finished recording: picking it changes nothing. */
  readonly live: boolean;
  readonly onPick: (target: PlayTarget | undefined) => void;
  readonly onClose: () => void;
}) => {
  const { colors, em, isTV } = useTheme();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const queries = useApiQueries();
  const channels = useQuery(queries.channels());
  const recordings = useQuery(queries.recordings());
  const { miniGuide } = usePlayerPrefs();
  const { filters, filter } = useChannelFilter(channels.data);
  const [details, setDetails] = useState<GuideEntry | undefined>(undefined);
  const closeDetails = useCallback(() => setDetails(undefined), []);
  // TV: whether the grid or the switch above it has the focus.
  const [onSwitch, setOnSwitch] = useState(false);
  const enterGrid = useCallback(() => setOnSwitch(false), []);
  const leaveGrid = useCallback(() => setOnSwitch(true), []);

  const detailsOpen = details !== undefined;
  useEffect(() => {
    // An open sheet has Back for itself.
    if (detailsOpen) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      onClose();
      return true;
    });
    return () => subscription.remove();
  }, [detailsOpen, onClose]);

  const watch = (channelId: ChannelId) =>
    onPick(
      live && channelId === playing
        ? undefined
        : // Live, or the recording running on the channel from its live edge.
          channelPlayTarget(channelId, recordings.data ?? [], Date.now()),
    );
  const grid = { playing, onChannel: watch, onProgramme: setDetails };

  return (
    <>
      {isTV ? null : (
        <Pressable
          accessibilityLabel={m.action_close()}
          onPress={onClose}
          style={StyleSheet.absoluteFill}
        />
      )}
      <View
        accessibilityLabel={m.player_mini_guide()}
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 0,
          paddingTop: (isTV ? 0.8 : 0.4) * em,
          // The phone's grid scrolls on under the gesture bar.
          paddingBottom: isTV ? 1.6 * em : miniGuide === "grid" ? 0 : insets.bottom,
          paddingLeft: isTV ? 0 : insets.left,
          paddingRight: isTV ? 0 : insets.right,
          gap: 0.5 * em,
          backgroundColor: colors.scrim,
          ...(!isTV && miniGuide === "grid" ? { height: PHONE_SHARE * height } : {}),
        }}
      >
        {/* As wide as the screen, so Up from any tile finds it. */}
        <TVFocusGuideView
          autoFocus
          trapFocusUp
          trapFocusLeft
          trapFocusRight
          // Upright, a phone has no room for both in one row.
          style={{
            paddingLeft: isTV ? 3 * em : 0,
            gap: 0.5 * em,
            ...(width > height ? { flexDirection: "row", alignItems: "center" } : {}),
          }}
        >
          <View style={{ width: 17 * em }}>
            <Segmented
              label={m.player_mini_guide()}
              segments={[
                { value: "tiles", label: m.player_mini_guide_tiles() },
                { value: "grid", label: m.player_mini_guide_grid() },
              ]}
              selected={miniGuide}
              preferredFocus={onSwitch}
              onPick={(view) => {
                setOnSwitch(false);
                savePrefs({ miniGuide: view });
              }}
            />
          </View>
          <ChannelFilterBar
            filters={filters}
            filter={filter}
            inset={em}
            onPick={() => setOnSwitch(false)}
          />
        </TVFocusGuideView>
        {miniGuide === "tiles" ? (
          <ChannelStrip
            key={filter}
            playing={playing}
            covered={detailsOpen}
            onPick={watch}
            onProgramme={setDetails}
          />
        ) : isTV ? (
          <TvMiniGrid
            {...grid}
            active={!onSwitch && !detailsOpen}
            takeFocus={!onSwitch && !detailsOpen}
            onEnter={enterGrid}
            onLeave={leaveGrid}
          />
        ) : (
          <PhoneMiniGrid {...grid} />
        )}
      </View>
      {details === undefined ? null : (
        <RecordSheet
          programme={details}
          channelName={
            channels.data?.find((channel) => channel.id === details.channelId)?.name ?? ""
          }
          recordings={recordings.data ?? []}
          conflicts={[]}
          onClose={closeDetails}
          onPlay={onPick}
        />
      )}
    </>
  );
};
