import { Schema, Struct } from "effect";
import {
  type RedactedUrl,
  SecretHeadersPatch,
  SourceConfigPatch,
  type SourceView,
} from "./secrets.ts";
import {
  ConvertDays,
  GoneDays,
  GuideFile,
  HttpUrl,
  type LogoFrom,
  Source,
  StartNumber,
} from "./source.ts";

/*
 * The source form every client shows (web and phone): what it holds as typed, how it checks
 * it, and what it sends. Words for its problems are in @slipstream/i18n (`sourceProblemTexts`).
 */

/** The kinds of source the form offers. */
export type SourceFormType = "M3u" | "HdHomeRun";

/** Where a playlist comes from: an address, or a file in the server's playlists folder. */
export type PlaylistFrom = "url" | "file";

/**
 * Where a guide comes from: an XMLTV address, a file in the server's guides folder, the
 * HDHomeRun itself, or (for a playlist) nowhere.
 */
export type GuideFrom = "device" | "url" | "file" | "none";

/** What a source does with channels its playlist adds: leave them to the admin, or add them. */
export type NewChannels = "leave" | "groups" | "all";

/** Days a channel may be missing before it is removed, unless another number is typed. */
export const DEFAULT_GONE_DAYS = 3;

/** After how many days recordings are converted unless the form says otherwise. */
const DEFAULT_CONVERT_DAYS = 3;

/** The refresh intervals the form offers, in minutes; 0 is never by itself. */
const REFRESH_MINUTES = [60, 180, 360, 720, 1440];

/** A source's refresh interval unless another is chosen: every 6 hours. */
const DEFAULT_REFRESH = 360;

/** What the source form holds, as typed. */
export interface SourceDraft {
  /** Absent where the form offers no choice: then a bare device address is an HDHomeRun. */
  readonly type?: SourceFormType;
  readonly name: string;
  /** The playlist's address, or the HDHomeRun's. */
  readonly playlist: string;
  /** Absent means an address. */
  readonly playlistFrom?: PlaylistFrom;
  /** A file's name in the server's playlists folder. */
  readonly playlistFile?: string;
  /** Minutes between reading the channels again; 0 is never by itself. */
  readonly refresh?: number;
  readonly guide: string;
  /** Read through `guideFromOf`: each kind of source has its own choices. */
  readonly guideFrom?: GuideFrom;
  /** A file's name in the server's guides folder. */
  readonly guideFile?: string;
  /** Minutes between reading the guide again; absent means with the channels. */
  readonly guideRefresh?: number;
  readonly limit: string;
  readonly kept: string;
  /** Absent means they are left to the admin. */
  readonly newChannels?: NewChannels;
  /** Remove channels the playlist no longer lists. Absent means they stay. */
  readonly removeGone?: boolean;
  /** After how many days, as typed. */
  readonly goneDays?: string;
  /** Convert older recordings to a smaller format. */
  readonly convert?: boolean;
  /** ...after this many days, as typed. */
  readonly convertDays?: string;
  /** Absent while nobody chose: on for an HDHomeRun, whose numbers are the broadcasters' own. */
  readonly useSourceNumbers?: boolean;
  /** The first number for its channels, when they don't keep the source's. */
  readonly startNumber?: string;
  /** Absent means the playlist's logo first. */
  readonly logoFrom?: LogoFrom;
}

/**
 * What an admin sends to create a source, secrets included (the Xtream password, credentials in
 * URLs, `secretHeaders`). Secrets are write-only: responses carry a `SourceView` instead.
 */
export const SourceInput = Source.mapFields(
  Struct.omit(["id", "health", "lastRefreshAt", "reviewedAt"]),
).annotate({ identifier: "SourceInput" });
export type SourceInput = typeof SourceInput.Type;

/**
 * A partial update; absent fields stay as they are. `config` may leave out the password and
 * URLs to keep the stored ones; `secretHeaders` sets (value) or removes (`null`) single headers.
 */
export const SourceUpdate = SourceInput.mapFields(Struct.map(Schema.optionalKey))
  .mapFields(
    Struct.assign({
      config: Schema.optionalKey(SourceConfigPatch),
      secretHeaders: Schema.optionalKey(SecretHeadersPatch),
      /** `null` goes back to numbering new channels from the playlist or the next free one. */
      startNumber: Schema.optionalKey(Schema.NullOr(StartNumber)),
      /** `null` keeps the channels its playlist no longer lists. */
      removeGoneDays: Schema.optionalKey(Schema.NullOr(GoneDays)),
      /** `null` leaves recordings as they are. */
      convertAfterDays: Schema.optionalKey(Schema.NullOr(ConvertDays)),
    }),
  )
  .annotate({ identifier: "SourceUpdate" });
export type SourceUpdate = typeof SourceUpdate.Type;

/** What is wrong with one field of the form. */
export type SourceProblem = "nameMissing" | "urlInvalid" | "fileInvalid" | "numberInvalid";

/** The form's problems, per field. */
export interface SourceProblems {
  readonly name?: SourceProblem;
  readonly playlist?: SourceProblem;
  readonly playlistFile?: SourceProblem;
  readonly guide?: SourceProblem;
  readonly guideFile?: SourceProblem;
  readonly startNumber?: SourceProblem;
}

/** The parts the form is split into. */
export type SourceFormPart = "channels" | "guide" | "options";

/** The first part with a problem, to show it when saving fails. */
export const partWithProblem = (problems: SourceProblems): SourceFormPart | undefined => {
  if (problems.name ?? problems.playlist ?? problems.playlistFile) return "channels";
  if (problems.guide ?? problems.guideFile) return "guide";
  return problems.startNumber === undefined ? undefined : "options";
};

const httpUrl = Schema.is(HttpUrl);
const fileName = Schema.is(GuideFile);
const startNumber = Schema.is(StartNumber);

/** True for an absolute http(s) address once trimmed: what the contract's `HttpUrl` accepts. */
export const isHttpUrl = (value: string): boolean => httpUrl(value.trim());

/** A whole number from a form field, at least `min`, or nothing when the field is empty. */
export const draftCount = (value: string, min: number): number | undefined => {
  if (value.trim() === "") return undefined;
  const parsed = Math.round(Number(value));
  return Number.isFinite(parsed) ? Math.max(min, parsed) : undefined;
};

/**
 * How an address field starts: an address without credentials is shown as it is and can be
 * edited in place; one with credentials is write-only, so the field starts empty, says the
 * address is stored (masked), and keeps it unless something new is typed.
 */
export const addressField = (
  stored: RedactedUrl | undefined,
): { readonly initial: string; readonly writeOnly: boolean } =>
  stored === undefined || !stored.hasCredentials
    ? { initial: stored?.url ?? "", writeOnly: false }
    : { initial: "", writeOnly: true };

/**
 * True when the playlist field holds an HDHomeRun's address instead: just the device, or its own
 * lineup, and no guide address, since its guide comes with it.
 */
const isDeviceAddress = (form: Pick<SourceDraft, "playlist" | "guide">): boolean =>
  form.guide.trim() === "" &&
  /^https?:\/\/[^/?#\s]+(?:\/(?:lineup\.(?:m3u|json|xml))?)?$/iu.test(form.playlist.trim());

/** The kind of source the form stands for: the one chosen, else read off the address. */
const typeOf = (form: Pick<SourceDraft, "type" | "playlist" | "guide">): SourceFormType =>
  form.type ?? (isDeviceAddress(form) ? "HdHomeRun" : "M3u");

/** Whether the source's own channel numbers are to be used, as the form's switch shows it. */
export const usesSourceNumbers = (
  form: Pick<SourceDraft, "type" | "playlist" | "guide" | "useSourceNumbers">,
): boolean => form.useSourceNumbers ?? typeOf(form) === "HdHomeRun";

/** Where the form's guide comes from: only what its kind of source offers. */
export const guideFromOf = (
  form: Pick<SourceDraft, "type" | "playlist" | "guide" | "guideFrom">,
): GuideFrom => {
  const device = typeOf(form) === "HdHomeRun";
  const from = form.guideFrom ?? (device ? "device" : "url");
  if (device) return from === "none" ? "device" : from;
  return from === "device" ? "url" : from;
};

/** Whether the form's playlist is a file; an HDHomeRun always has an address. */
export const usesPlaylistFile = (
  form: Pick<SourceDraft, "type" | "playlist" | "guide" | "playlistFrom">,
): boolean => form.playlistFrom === "file" && typeOf(form) === "M3u";

/** The intervals to offer in ascending order, `current` among them when it is another one. */
export const refreshChoices = (current: number): ReadonlyArray<number> =>
  [...new Set([...REFRESH_MINUTES, ...(current > 0 ? [current] : [])])].toSorted((a, b) => a - b);

/** The form's intervals: the guide's follows the channels' until it is chosen. */
export const refreshOf = (
  form: Pick<SourceDraft, "refresh" | "guideRefresh">,
): { readonly channels: number; readonly guide: number } => {
  const channels = form.refresh ?? DEFAULT_REFRESH;
  return { channels, guide: form.guideRefresh ?? (channels === 0 ? DEFAULT_REFRESH : channels) };
};

/**
 * How many of the source's channels get another number when the form is saved: `added` when it
 * is numbered from another start than before (lower ones numbered by hand may stay), else 0.
 */
export const channelsToRenumber = (
  source: SourceView | undefined,
  form: SourceDraft,
  added: number,
): number => {
  const typed = form.startNumber?.trim() ?? "";
  if (source === undefined || typed === "" || usesSourceNumbers(form)) return 0;
  const same = source.startNumber === Number(typed) && source.useSourceNumbers !== true;
  return same || !startNumber(Number(typed)) ? 0 : added;
};

/** A device's address without its lineup's path. */
const deviceUrlOf = (address: string): string =>
  address.trim().replace(/\/(?:lineup\.\w+)?$/iu, "");

/** The config the form's addresses stand for. */
const configOf = (form: SourceDraft) => {
  const playlist = form.playlist.trim();
  const guide = form.guide.trim();
  const from = guideFromOf(form);
  const guideFile = from === "file" ? { guideFile: form.guideFile?.trim() ?? "" } : {};
  return typeOf(form) === "HdHomeRun"
    ? ({
        _tag: "HdHomeRun",
        deviceUrl: deviceUrlOf(playlist),
        ...(from === "url" ? { guideUrl: guide } : {}),
        ...guideFile,
      } as const)
    : ({
        _tag: "M3u",
        ...(usesPlaylistFile(form)
          ? { playlistFile: form.playlistFile?.trim() ?? "" }
          : { playlistUrl: playlist }),
        ...(from === "url" && guide !== "" ? { guideUrl: guide } : {}),
        ...guideFile,
        ...(from === "none" ? { noGuide: true } : {}),
      } as const);
};

/** The addresses a source is stored with, as the form shows them. */
const storedAddresses = (
  source: SourceView | undefined,
): { readonly address?: RedactedUrl | undefined; readonly guide?: RedactedUrl | undefined } => {
  const config = source?.config;
  if (config?._tag === "M3u") return { address: config.playlistUrl, guide: config.guideUrl };
  if (config?._tag === "HdHomeRun") return { address: config.deviceUrl, guide: config.guideUrl };
  return {};
};

/** Write-only addresses that stay stored while their field is empty, masked, for its hint. */
export interface KeptAddresses {
  readonly playlist?: string;
  readonly guide?: string;
}

/** What `sourceEdit` leaves to the server: the main address only while the kind stays the same. */
export const keptAddresses = (source: SourceView | undefined, form: SourceDraft): KeptAddresses => {
  const { address, guide } = storedAddresses(source);
  return {
    ...(address?.hasCredentials === true && source?.config._tag === typeOf(form)
      ? { playlist: address.url }
      : {}),
    ...(guide?.hasCredentials === true ? { guide: guide.url } : {}),
  };
};

const newChannelsOf = (source: SourceView | undefined): NewChannels =>
  source?.autoAddNew === true ? (source.autoAddAll === true ? "all" : "groups") : "leave";

/** The days the form asks for; nothing when channels stay. An empty field means the default. */
const goneDaysOf = (form: SourceDraft): number | undefined =>
  form.removeGone === true
    ? Math.min(draftCount(form.goneDays ?? "", 1) ?? DEFAULT_GONE_DAYS, 365)
    : undefined;

/** After how many days the form converts; nothing when it does not. Empty means the default. */
const convertDaysOf = (form: SourceDraft): number | undefined =>
  form.convert === true
    ? Math.min(draftCount(form.convertDays ?? "", 1) ?? DEFAULT_CONVERT_DAYS, 365)
    : undefined;

/** The form as it opens: empty for a new source, else the source as stored. */
export const sourceDraftOf = (source: SourceView | undefined): SourceDraft => {
  const { address, guide } = storedAddresses(source);
  const config = source?.config;
  const playlistFile = config?._tag === "M3u" ? (config.playlistFile ?? "") : "";
  const guideFile =
    config?._tag === "HdHomeRun" || config?._tag === "M3u" ? (config.guideFile ?? "") : "";
  const noGuide = config?._tag === "M3u" && config.noGuide === true;
  const form = { playlist: addressField(address).initial, guide: addressField(guide).initial };
  const device =
    config?._tag === "HdHomeRun" ||
    (guide === undefined && guideFile === "" && !noGuide && isDeviceAddress(form));
  return {
    type: device ? "HdHomeRun" : "M3u",
    name: source?.name ?? "",
    ...form,
    playlistFrom: playlistFile === "" ? "url" : "file",
    playlistFile,
    refresh: source?.refreshIntervalMinutes ?? DEFAULT_REFRESH,
    guideFrom: noGuide
      ? "none"
      : guideFile !== ""
        ? "file"
        : device && guide === undefined
          ? "device"
          : "url",
    guideFile,
    ...(source?.guideRefreshMinutes === undefined
      ? {}
      : { guideRefresh: source.guideRefreshMinutes }),
    limit: source?.maxStreams === undefined ? "" : String(source.maxStreams),
    kept: source?.keptForRecordings === undefined ? "" : String(source.keptForRecordings),
    newChannels: newChannelsOf(source),
    removeGone: source?.removeGoneDays !== undefined,
    goneDays: String(source?.removeGoneDays ?? DEFAULT_GONE_DAYS),
    convert: source?.convertAfterDays !== undefined,
    convertDays: String(source?.convertAfterDays ?? DEFAULT_CONVERT_DAYS),
    ...(source === undefined ? {} : { useSourceNumbers: source.useSourceNumbers ?? false }),
    startNumber: source?.startNumber === undefined ? "" : String(source.startNumber),
    logoFrom: source?.logoFrom ?? "playlist",
  };
};

/** A new source from the form: M3U + XMLTV, or an HDHomeRun by its address (duplicates removed). */
export const sourceInput = (draft: SourceDraft): SourceInput => {
  const maxStreams = draftCount(draft.limit, 1);
  const kept = draftCount(draft.kept, 0);
  const start = draft.startNumber?.trim() ?? "";
  const goneDays = goneDaysOf(draft);
  const convertDays = convertDaysOf(draft);
  return {
    name: draft.name.trim(),
    config: configOf(draft),
    refreshIntervalMinutes: refreshOf(draft).channels,
    ...(draft.guideRefresh === undefined ? {} : { guideRefreshMinutes: draft.guideRefresh }),
    ...(maxStreams === undefined ? {} : { maxStreams }),
    ...(kept === undefined || kept === 0 ? {} : { keptForRecordings: kept }),
    headers: {},
    guideCleanup: { removeDuplicates: true, rewrites: [] },
    enabled: true,
    ...(draft.newChannels === undefined || draft.newChannels === "leave"
      ? {}
      : { autoAddNew: true, ...(draft.newChannels === "all" ? { autoAddAll: true } : {}) }),
    ...(goneDays === undefined ? {} : { removeGoneDays: goneDays }),
    ...(convertDays === undefined ? {} : { convertAfterDays: convertDays }),
    ...(usesSourceNumbers(draft)
      ? { useSourceNumbers: true }
      : start === ""
        ? {}
        : { startNumber: Number(start) }),
    ...(draft.logoFrom === "guide" ? { logoFrom: draft.logoFrom } : {}),
  };
};

/** Problems with the form, per field; addresses that stay stored need no new value. */
export const sourceDraftProblems = (
  draft: SourceDraft,
  kept: KeptAddresses = {},
): SourceProblems => {
  const device = typeOf(draft) === "HdHomeRun";
  const guideFrom = guideFromOf(draft);
  const byFile = usesPlaylistFile(draft);
  const start = draft.startNumber?.trim() ?? "";
  // A playlist may name its guide itself; an HDHomeRun's is only asked for when it was chosen.
  const guideMayBeEmpty = !device || kept.guide !== undefined;
  return {
    ...(draft.name.trim() === "" ? { name: "nameMissing" } : {}),
    ...(byFile && !fileName(draft.playlistFile?.trim()) ? { playlistFile: "fileInvalid" } : {}),
    ...(byFile ||
    (kept.playlist !== undefined && draft.playlist.trim() === "") ||
    isHttpUrl(draft.playlist)
      ? {}
      : { playlist: "urlInvalid" }),
    ...(guideFrom !== "url" ||
    (guideMayBeEmpty && draft.guide.trim() === "") ||
    isHttpUrl(draft.guide)
      ? {}
      : { guide: "urlInvalid" }),
    ...(guideFrom === "file" && !fileName(draft.guideFile?.trim())
      ? { guideFile: "fileInvalid" }
      : {}),
    ...(start === "" || usesSourceNumbers(draft) || startNumber(Number(start))
      ? {}
      : { startNumber: "numberInvalid" }),
  };
};

/**
 * What an edit sends. Untouched write-only addresses are left out so the server keeps them;
 * an emptied guide address that was not write-only removes the guide. The streams kept for
 * recordings are sent when one is typed.
 */
export const sourceEdit = (source: SourceView, form: SourceDraft): SourceUpdate => {
  const maxStreams = draftCount(form.limit, 1);
  const kept = draftCount(form.kept, 0);
  const refresh = form.refresh ?? source.refreshIntervalMinutes;
  const start = form.startNumber?.trim() ?? "";
  const goneDays = goneDaysOf(form);
  const convertDays = convertDaysOf(form);
  const base: SourceUpdate = {
    name: form.name.trim(),
    ...(maxStreams === undefined ? {} : { maxStreams }),
    ...(kept === undefined ? {} : { keptForRecordings: kept }),
    ...(form.newChannels === undefined || form.newChannels === newChannelsOf(source)
      ? {}
      : { autoAddNew: form.newChannels !== "leave", autoAddAll: form.newChannels === "all" }),
    ...(form.removeGone === undefined || goneDays === source.removeGoneDays
      ? {}
      : { removeGoneDays: goneDays ?? null }),
    ...(form.convert === undefined || convertDays === source.convertAfterDays
      ? {}
      : { convertAfterDays: convertDays ?? null }),
    ...(form.useSourceNumbers === undefined ||
    form.useSourceNumbers === (source.useSourceNumbers ?? false)
      ? {}
      : { useSourceNumbers: form.useSourceNumbers }),
    ...(refresh === source.refreshIntervalMinutes ? {} : { refreshIntervalMinutes: refresh }),
    ...(form.guideRefresh === undefined || form.guideRefresh === source.guideRefreshMinutes
      ? {}
      : { guideRefreshMinutes: form.guideRefresh }),
    ...(usesSourceNumbers(form) || start === String(source.startNumber ?? "")
      ? {}
      : { startNumber: start === "" ? null : Number(start) }),
    ...(form.logoFrom === undefined || form.logoFrom === (source.logoFrom ?? "playlist")
      ? {}
      : { logoFrom: form.logoFrom }),
  };
  if (source.config._tag !== "M3u" && source.config._tag !== "HdHomeRun") return base;
  const guideStored = addressField(source.config.guideUrl);
  const playlist = form.playlist.trim();
  const guide = form.guide.trim();
  const from = guideFromOf(form);
  if (typeOf(form) === "HdHomeRun") {
    return {
      ...base,
      config: {
        _tag: "HdHomeRun",
        ...(playlist === "" ? {} : { deviceUrl: deviceUrlOf(playlist) }),
        // An empty address field means a write-only one that stays as stored.
        ...(from === "url" ? (guide === "" ? {} : { guideUrl: guide }) : { guideUrl: null }),
        guideFile: from === "file" ? (form.guideFile?.trim() ?? "") : null,
      },
    };
  }
  const stored = source.config._tag === "M3u" ? source.config : undefined;
  const byFile = usesPlaylistFile(form);
  let guideUrl: string | null | undefined;
  if (from !== "url") guideUrl = source.config.guideUrl === undefined ? undefined : null;
  else if (guide !== "") guideUrl = guide;
  else if (!guideStored.writeOnly && source.config.guideUrl !== undefined) guideUrl = null;
  return {
    ...base,
    config: {
      _tag: "M3u",
      ...(byFile || playlist === "" ? {} : { playlistUrl: playlist }),
      ...(byFile
        ? { playlistFile: form.playlistFile?.trim() ?? "" }
        : stored?.playlistFile === undefined
          ? {}
          : { playlistFile: null }),
      ...(guideUrl === undefined ? {} : { guideUrl }),
      ...(from === "file"
        ? { guideFile: form.guideFile?.trim() ?? "" }
        : source.config.guideFile === undefined
          ? {}
          : { guideFile: null }),
      ...((from === "none") === (stored?.noGuide ?? false) ? {} : { noGuide: from === "none" }),
    },
  };
};
