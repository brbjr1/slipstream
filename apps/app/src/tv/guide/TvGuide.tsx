import { formatters, m } from "@slipstream/i18n";
import {
  defaultGuideConfig,
  digitDeadline,
  expireDigits,
  focusedCell,
  idleHold,
  isAtNow,
  step,
  typeDigit,
  type DigitEntry,
} from "./core/index.ts";
import {
  ChannelId,
  type ChoiceOption,
  type ProgrammeId,
  type RecordingChoice,
  visibleChannels,
} from "@slipstream/domain";
import { useQuery } from "@tanstack/react-query";
import { useFocusEffect, useIsFocused, useRouter } from "expo-router";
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
import { showEveryChannel } from "../../data/channel-filter.ts";
import { useToggleFavourite } from "../../data/favourite.ts";
import { type AppProgramme, cellLabel, focusAt, openingFocus } from "../../data/guide-data.ts";
import { useApiQueries, useGuideData } from "../../data/hooks.ts";
import { householdZone } from "../../data/zone.ts";
import { channelPlayTarget, playerParams } from "../../player/playback.ts";
import { choiceTarget, pickProgramme } from "../../player/watch-choice.ts";
import { useTheme } from "../../theme/theme.ts";
import { ChannelFilterBar } from "../../ui/ChannelFilterBar.tsx";
import { Chip } from "../../ui/Chip.tsx";
import { useNow } from "../../ui/use-now.ts";
import { useDigitKeys } from "../digit-keys.ts";
import { Rail } from "../Rail.tsx";
import { RecordSheet } from "../../record/RecordSheet.tsx";
import { TvNoGuide } from "../TvNoGuide.tsx";
import { TvSkeleton, TvStatus } from "../TvStatus.tsx";
import { WatchChoiceSheet } from "../../player/WatchChoiceSheet.tsx";
import { GuideBones, GuideGrid } from "./GuideGrid.tsx";
import { guideLayout } from "./layout.ts";
import { HELD_REPEAT_MS, readPress, type RemoteEventLike, remoteToAction } from "./remote.ts";
import { useCursor } from "./use-cursor.ts";

/**
 * The remote shortcuts shown top right, the ones nothing else reveals.
 * Paging, days and digits work as on every TV guide and need no legend.
 */
const KEYS: readonly (readonly [string, () => string, () => string])[] = [
  ["back", () => m.guide_key_back(), () => m.guide_hint_filter()],
  ["hold-ok", () => m.guide_key_hold_ok(), () => m.guide_hint_record()],
];

/** How long the cursor rests on a programme before its description is asked for, ms. */
const DETAILS_AFTER_MS = 150;

/**
 * TV guide (design doc "TV · Guide"). The grid is one focusable view: native focus stays on it
 * while the guide core's cursor handles every key. OK plays the focused programme, holding
 * OK opens the record options, CH +/- page, rewind and fast-forward change the day, digits jump
 * to a channel, Back returns to now, then goes to the channel filter and then leaves.
 */
export const TvGuide = () => {
  const { colors, em, fonts } = useTheme();
  const router = useRouter();
  const { width, height } = useWindowDimensions();
  const now = useNow(30_000);
  const screenFocused = useIsFocused();
  // The cursor's household day and rows: the guide loads what is around them.
  const [focus, setFocus] = useState(openingFocus);
  const data = useGuideData(now, focus);
  const queries = useApiQueries();
  const toggleFavourite = useToggleFavourite();
  const { guide, info } = data;
  const layout = useMemo(
    () => guideLayout(width, height, em, defaultGuideConfig.visibleSpan),
    [width, height, em],
  );
  const config = useMemo(
    () => ({ ...defaultGuideConfig, visibleRows: layout.visibleRows }),
    [layout.visibleRows],
  );
  const [cursor, setCursor] = useCursor(guide, config, now, undefined, data.filter);
  const [sheetFor, setSheetFor] = useState<AppProgramme | undefined>(undefined);
  const [digits, setDigits] = useState<DigitEntry | undefined>(undefined);
  const digitsRef = useRef<DigitEntry | undefined>(undefined);
  const hold = useRef(idleHold);
  const closeSheet = useCallback(() => setSheetFor(undefined), []);
  const [choice, setChoice] = useState<
    { readonly title: string; readonly choice: RecordingChoice } | undefined
  >(undefined);
  const closeChoice = useCallback(() => setChoice(undefined), []);
  // The rail shows over the grid only after Back at now (design doc "TV · Guide"); Right or
  // the guide's own item in it goes back to the grid.
  const [railOpen, setRailOpen] = useState(false);
  const closeRail = useCallback(() => setRailOpen(false), []);
  // The channel filter above the grid has the remote: Back at now or Up at the first row.
  const [onFilter, setOnFilter] = useState(false);
  const leaveFilter = useCallback(() => setOnFilter(false), []);
  const hasFilter = data.filters.length > 1;
  const free = screenFocused && sheetFor === undefined && choice === undefined && !railOpen;
  const active = free && !onFilter;

  // A held arrow: Android sends it going down once past its long press, so the guide repeats it
  // until it comes up, through the same acceleration as a remote's own repeats.
  const repeating = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const stopRepeating = useCallback(() => {
    if (repeating.current !== undefined) clearInterval(repeating.current);
    repeating.current = undefined;
  }, []);
  useEffect(() => {
    if (!active) stopRepeating();
  }, [active, stopRepeating]);
  useEffect(() => stopRepeating, [stopRepeating]);

  // Whether the cursor is on the first row, for the remote between renders.
  const atTop = useRef(false);
  useEffect(() => {
    atTop.current = cursor?.row === 0;
  }, [cursor]);

  const onRemote = useCallback(
    (event: TVRemoteEvent) => {
      const press = readPress(event);
      if (press?.phase === "up") stopRepeating();
      if (railOpen) {
        if (press?.key === "right" && press.phase === "down") setRailOpen(false);
        return;
      }
      if (free && onFilter) {
        if (press?.key === "down" && press.phase === "down") setOnFilter(false);
        return;
      }
      if (!active) return;
      if (press?.key === "up" && press.phase === "down" && hasFilter && atTop.current) {
        setOnFilter(true);
        return;
      }
      const move = (input: RemoteEventLike) => {
        const result = remoteToAction(hold.current, input, Date.now());
        hold.current = result.hold;
        const action = result.action;
        if (action !== undefined) {
          setCursor((current) =>
            current === undefined ? current : step(guide, config, current, action),
          );
        }
      };
      move(event);
      if (press?.held === true && press.phase === "down") {
        stopRepeating();
        const again = { eventType: press.key, eventKeyAction: 0 };
        repeating.current = setInterval(() => move(again), HELD_REPEAT_MS);
      }
    },
    [railOpen, free, onFilter, hasFilter, active, guide, config, setCursor, stopRepeating],
  );
  useTVEventHandler(onRemote);

  // Digit keys (forwarded by the with-digit-keys plugin) collect into a channel number.
  // Every channel's, whatever the filter shows.
  const { allChannels } = data;
  const numbers = useMemo(
    () =>
      visibleChannels(allChannels).flatMap((channel) =>
        channel.number === undefined ? [] : [channel.number],
      ),
    [allChannels],
  );
  const [jumpAfter, setJumpAfter] = useState<number | undefined>(undefined);
  const jumpTo = useCallback(
    (number: number) => {
      // A channel the filter leaves out: every channel shows again, then the cursor goes there.
      if (numbers.includes(number) && !guide.channels.some((row) => row.number === number)) {
        showEveryChannel();
        setJumpAfter(number);
        return;
      }
      setCursor((current) =>
        current === undefined ? current : step(guide, config, current, { _tag: "Channel", number }),
      );
    },
    [guide, config, numbers, setCursor],
  );
  if (jumpAfter !== undefined && guide.channels.some((row) => row.number === jumpAfter)) {
    setJumpAfter(undefined);
    setCursor((current) =>
      current === undefined
        ? current
        : step(guide, config, current, { _tag: "Channel", number: jumpAfter }),
    );
  }
  const onDigit = useCallback(
    (digit: number) => {
      const at = Date.now();
      const result = typeDigit(digitsRef.current, digit, at, undefined, numbers);
      digitsRef.current = result.entry;
      // A number that is complete stays on screen for a moment, its last digit included.
      const { commit } = result;
      setDigits(commit === undefined ? result.entry : { digits: String(commit), lastAt: at });
      if (commit !== undefined) jumpTo(commit);
    },
    [numbers, jumpTo],
  );
  useDigitKeys(onDigit, active);
  useEffect(() => {
    if (digits === undefined) return;
    const timer = setTimeout(
      () => {
        // Nothing open: the number was complete and has jumped already.
        const result = expireDigits(digitsRef.current, Date.now());
        digitsRef.current = result.entry;
        setDigits(result.entry);
        if (result.commit !== undefined) jumpTo(result.commit);
      },
      Math.max(0, digitDeadline(digits) - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [digits, jumpTo]);

  // The Back handler reads the latest cursor without re-subscribing on every move.
  const latest = useRef(cursor);
  useEffect(() => {
    latest.current = cursor;
  }, [cursor]);
  const filterRef = useRef({ has: hasFilter, on: onFilter });
  useEffect(() => {
    filterRef.current = { has: hasFilter, on: onFilter };
  }, [hasFilter, onFilter]);
  // Back returns to now, then goes to the channel filter, then opens the rail; Back from the
  // rail leaves for Home.
  const railOpenRef = useRef(railOpen);
  useEffect(() => {
    railOpenRef.current = railOpen;
  }, [railOpen]);
  useFocusEffect(
    useCallback(() => {
      const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
        if (railOpenRef.current) return false;
        const at = Date.now();
        const current = latest.current;
        if (
          !filterRef.current.on &&
          current !== undefined &&
          !isAtNow(guide, config, current, at)
        ) {
          setCursor((value) =>
            value === undefined ? value : step(guide, config, value, { _tag: "Now", now: at }),
          );
          return true;
        }
        if (filterRef.current.has && !filterRef.current.on) {
          setOnFilter(true);
          return true;
        }
        setOnFilter(false);
        setRailOpen(true);
        return true;
      });
      return () => {
        subscription.remove();
        // Back here later: the grid has focus, not the rail.
        setRailOpen(false);
        setOnFilter(false);
      };
    }, [guide, config, setCursor]),
  );

  // Before any early return: the hooks below run on every render.
  const programmeId =
    cursor === undefined ? undefined : focusedCell(guide, cursor)?.programme?.programmeId;
  // Where the cursor moved to, for the next render's loading (React's "adjust state while
  // rendering": no effect, so the neighbours are asked for in the same pass).
  const moved = focusAt(focus, cursor, householdZone());
  if (moved !== focus) setFocus(moved);
  // The focused programme's description, asked once the cursor rests on it: a held arrow passes
  // cells by without a request for each. Shown only for the programme it belongs to.
  const [resting, setResting] = useState<ProgrammeId | undefined>(undefined);
  useEffect(() => {
    const timer = setTimeout(() => setResting(programmeId), DETAILS_AFTER_MS);
    return () => clearTimeout(timer);
  }, [programmeId]);
  const details = useQuery(queries.programme(resting));
  const description =
    details.data !== undefined && details.data.id === programmeId
      ? details.data.description
      : undefined;

  if (data.loading) {
    return (
      <TvSkeleton current="guide" fullScreen>
        <GuideBones layout={layout} />
      </TvSkeleton>
    );
  }
  if (data.failed) {
    return <TvStatus current="guide" title={m.guide_error_title()} onRetry={data.retry} />;
  }
  if (cursor === undefined) return <TvNoGuide />;

  const focused = focusedCell(guide, cursor);
  const programme = focused?.programme;
  const channel = focused === undefined ? undefined : info.get(focused.channel.id);
  // The row's programmes are still on their way: not the same as having none.
  const waiting =
    focused !== undefined &&
    data
      .pendingOn(focused.channel.id)
      .some((day) => day.start <= cursor.anchor && day.end > cursor.anchor);
  const airing = programme !== undefined && programme.start <= now && programme.end > now;
  const f = formatters();

  // The domain's pick (playTargetFor) over all of this profile's recordings; an ended
  // programme without one plays its captured range. A started recording asks Resume or From
  // start first, as on the web. Before it starts, OK opens the record options.
  const watch = () => {
    if (focused === undefined) return;
    if (programme === undefined) {
      // The row's empty space: the channel live, as OK on an airing programme plays it.
      const live = channelPlayTarget(ChannelId.make(focused.channel.id), data.recordings, now);
      if (live !== undefined) router.push({ pathname: "/player", params: playerParams(live) });
      return;
    }
    const pick = pickProgramme(programme, data.recordings, now);
    if (pick._tag === "Sheet") setSheetFor(programme);
    else if (pick._tag === "Choose") setChoice({ title: programme.title, choice: pick.choice });
    else router.push({ pathname: "/player", params: playerParams(pick.target) });
  };
  const pick = (picked: RecordingChoice, option: ChoiceOption) => {
    setChoice(undefined);
    router.push({
      pathname: "/player",
      params: playerParams(choiceTarget(picked.recordingId, option)),
    });
  };

  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.bg }]}>
      <View
        style={{
          position: "absolute",
          top: 2.7 * em,
          left: 4 * em,
          right: 4 * em,
          height: layout.headerHeight - 2.7 * em,
          flexDirection: "row",
          gap: 3 * em,
        }}
      >
        <View style={{ flex: 1 }}>
          <View style={[styles.row, { gap: 0.7 * em }]}>
            {airing ? <Chip label={m.status_live()} tone="live" size={0.92} /> : null}
            {programme?.mark === "recording" ? (
              <Chip label={m.status_recording()} tone="rec" size={0.92} />
            ) : null}
            {programme?.mark === "scheduled" ? (
              <Chip label={m.status_scheduled()} tone="outline" size={0.92} />
            ) : null}
            {programme?.mark === "conflict" ? (
              <Chip label={m.status_conflict()} tone="warn" size={0.92} />
            ) : null}
            {programme?.isNew === true ? (
              <Chip label={m.guide_badge_new()} tone="outline" size={0.92} />
            ) : null}
            <Text
              numberOfLines={1}
              style={{
                flexShrink: 1,
                fontFamily: fonts.fUi,
                fontSize: 1.15 * em,
                color: colors.fg2,
              }}
            >
              {[
                channel?.name,
                programme === undefined
                  ? waiting
                    ? undefined
                    : m.guide_no_info()
                  : f.timeRange(new Date(programme.start), new Date(programme.end)),
              ]
                .filter((part) => part !== undefined)
                .join(" · ")}
            </Text>
          </View>
          <Text
            numberOfLines={1}
            style={{
              fontFamily: fonts.fDisplay,
              fontSize: 3.4 * em,
              lineHeight: 3.4 * em,
              marginTop: 0.5 * em,
              color: colors.fg,
            }}
          >
            {(programme?.title ?? channel?.name ?? m.guide_no_info()).toUpperCase()}
          </Text>
          {description === undefined ? null : (
            <Text
              numberOfLines={2}
              style={{
                fontFamily: fonts.fUi,
                fontSize: 1.1 * em,
                color: colors.fg2,
                marginTop: 0.7 * em,
              }}
            >
              {description}
            </Text>
          )}
        </View>
        <View style={{ width: 26 * em, alignItems: "flex-end", gap: 0.3 * em }}>
          <Text
            style={{
              fontFamily: fonts.fDisplayBold,
              fontSize: 2.6 * em,
              lineHeight: 2.6 * em,
              color: colors.fg,
            }}
          >
            {f.day(new Date(cursor.anchor)).toUpperCase()}
          </Text>
          <Text style={{ fontFamily: fonts.fUi, fontSize: em, color: colors.fg3 }}>
            {m.guide_now({ now: new Date(now) })}
          </Text>
          <View
            style={[
              styles.row,
              { flexWrap: "wrap", justifyContent: "flex-end", gap: 1.1 * em, marginTop: em },
            ]}
          >
            {KEYS.filter(([id]) => hasFilter || id !== "back").map(([id, cap, label]) => (
              <View key={id} style={[styles.row, { gap: 0.35 * em }]}>
                <View
                  style={{
                    borderWidth: 1,
                    borderColor: colors.borderStrong,
                    borderRadius: 0.35 * em,
                    paddingHorizontal: 0.45 * em,
                  }}
                >
                  <Text style={{ fontFamily: fonts.fMono, fontSize: 0.92 * em, color: colors.fg }}>
                    {cap()}
                  </Text>
                </View>
                <Text style={{ fontFamily: fonts.fUi, fontSize: em, color: colors.fg2 }}>
                  {label()}
                </Text>
              </View>
            ))}
          </View>
        </View>
      </View>
      <TVFocusGuideView
        autoFocus
        trapFocusUp
        trapFocusDown
        trapFocusLeft
        trapFocusRight
        style={StyleSheet.absoluteFill}
      >
        <Pressable
          onPress={watch}
          onLongPress={() => {
            const held = data.channels.find((candidate) => candidate.id === focused?.channel.id);
            if (programme !== undefined) setSheetFor(programme);
            else if (held !== undefined) toggleFavourite(held);
          }}
          hasTVPreferredFocus={!railOpen && !onFilter}
          accessibilityRole="button"
          accessibilityLabel={
            programme === undefined
              ? [channel?.name, m.guide_no_info()].filter((part) => part !== undefined).join(", ")
              : cellLabel(programme)
          }
          // Dimmed while the filter has the focus: amber is for one place at a time.
          style={[StyleSheet.absoluteFill, { opacity: onFilter ? 0.5 : 1 }]}
        >
          <GuideGrid
            guide={guide}
            info={info}
            config={config}
            cursor={cursor}
            layout={layout}
            now={now}
            pendingOn={data.pendingOn}
          />
        </Pressable>
      </TVFocusGuideView>
      <TVFocusGuideView
        trapFocusUp
        trapFocusDown
        trapFocusLeft
        trapFocusRight
        style={{
          position: "absolute",
          top: layout.headerHeight - 3 * em,
          left: 0,
          right: 0,
          opacity: onFilter ? 1 : 0.75,
        }}
      >
        <ChannelFilterBar
          filters={data.filters}
          filter={data.filter}
          inset={4 * em}
          preferredFocus={onFilter}
          onPick={leaveFilter}
        />
      </TVFocusGuideView>
      {railOpen ? (
        <Rail
          current="guide"
          takeFocus
          onCurrent={closeRail}
          // Whatever takes focus out of it closes it, so the remote is never left with neither.
          onOpen={(open) => {
            if (!open) closeRail();
          }}
        />
      ) : null}
      {digits === undefined ? null : (
        <View
          style={{
            position: "absolute",
            top: layout.headerHeight,
            right: 4 * em,
            paddingHorizontal: 1.2 * em,
            paddingVertical: 0.6 * em,
            borderRadius: 0.6 * em,
            backgroundColor: colors.raised,
            zIndex: 6,
          }}
        >
          <Text style={{ fontFamily: fonts.fMonoSemiBold, fontSize: 2 * em, color: colors.fg }}>
            {m.guide_channel_entry({ digits: digits.digits })}
          </Text>
        </View>
      )}
      {sheetFor === undefined ? null : (
        <RecordSheet
          programme={sheetFor.source}
          channelName={info.get(sheetFor.channelId)?.name ?? ""}
          recordings={data.recordings}
          conflicts={data.conflicts}
          onClose={closeSheet}
        />
      )}
      {choice === undefined ? null : (
        <WatchChoiceSheet
          title={choice.title}
          choice={choice.choice}
          onPick={(option) => pick(choice.choice, option)}
          onClose={closeChoice}
        />
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center" },
});
