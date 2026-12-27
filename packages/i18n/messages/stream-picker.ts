/**
 * Messages for the stream picker: choosing which streams of a big playlist become channels
 * (web dialog, setup step, phone page), and the source's "Add new streams automatically".
 * English is the source; German follows each key. A key that takes parameters needs a sample.
 */
import type { Formatters } from "../src/format.ts";
import { defineArea } from "./area.ts";

type F = Formatters;

/** The stream picker area of the catalogue. */
export const streamPicker = defineArea({
  en: {
    picker_title: "Choose channels",
    picker_subtitle: (p: { source: string; streams: number; groups: number }, f: F) =>
      `${p.source} · ${f.plural(p.streams, { one: "# stream", other: "# streams" })} in ${f.plural(p.groups, { one: "# group", other: "# groups" })}`,
    picker_search: (p: { count: number }, f: F) =>
      f.plural(p.count, { one: "Search # stream", other: "Search # streams" }),
    picker_show: "Show",
    picker_show_all: "All",
    picker_show_selected: "Selected",
    picker_select_all: "Select all",
    picker_select_none: "Select none",
    picker_selected_of: (p: { selected: number; total: number }, f: F) =>
      `${f.number(p.selected)} of ${f.number(p.total)} selected`,
    picker_join_existing: (p: { count: number }, f: F) =>
      f.plural(p.count, {
        one: "# joins an existing channel",
        other: "# join existing channels",
      }),
    picker_add: (p: { count: number }, f: F) =>
      f.plural(p.count, { one: "Add # channel", other: "Add # channels" }),
    picker_add_to_existing: "Add to existing channels",
    picker_group_guide: (p: { percent: number }) => `${p.percent}% with guide`,
    picker_group_joins: (p: { count: number }, f: F) =>
      f.plural(p.count, { one: "# joins existing", other: "# join existing" }),
    picker_group_picked: (p: { picked: number; total: number }, f: F) =>
      `${f.number(p.picked)} of ${f.number(p.total)}`,
    picker_group_none: "Without a group",
    picker_group_open: (p: { name: string }) => `Show the streams of ${p.name}`,
    picker_group_close: (p: { name: string }) => `Hide the streams of ${p.name}`,
    picker_joins: (p: { name: string }) => `Joins ${p.name}`,
    picker_no_guide: "No guide",
    picker_added: "Added",
    picker_none_match: "No stream matches",
    picker_none_selected: "Nothing selected yet",
    picker_done: (p: { created: number; joined: number }, f: F) =>
      p.joined === 0
        ? f.plural(p.created, { one: "# channel added", other: "# channels added" })
        : `${f.plural(p.created, { one: "# channel added", other: "# channels added" })}, ${f.plural(p.joined, { one: "# stream joined an existing channel", other: "# streams joined existing channels" })}`,
    picker_new_streams: (p: { count: number }, f: F) =>
      f.plural(p.count, { one: "# new stream", other: "# new streams" }),
    picker_setup_text:
      "Groups in your language are ticked. Copies in HD and SD become one channel. You can change this any time in Settings.",
    picker_quality_uhd: "UHD",
    picker_quality_fhd: "FHD",
    picker_quality_hd: "HD",
    picker_quality_sd: "SD",
    source_new: "New channels",
    source_new_leave: "Leave for me",
    source_new_groups: "Add in my groups",
    source_new_all: "Add all",
    source_new_leave_hint: "They wait under Needs review until you add them.",
    source_new_groups_hint: "New ones in groups you already use are added at the next refresh.",
    source_new_all_hint:
      "Every channel of this source is added, new ones at the next refresh. One you remove isn't added again.",
    source_convert: "Older recordings",
    source_convert_off: "Leave as they are",
    source_convert_on: "Make smaller",
    source_convert_off_hint: "Recordings stay exactly as they were broadcast.",
    source_convert_on_hint:
      "MPEG-2 recordings are converted to HEVC, about half the size, while nothing records. The original is replaced. Needs an NVIDIA graphics card in the server.",
    source_convert_days: "How many days after recording",
    source_gone: "Channels that disappear",
    source_gone_keep: "Keep",
    source_gone_remove: "Remove",
    source_gone_keep_hint: "They stay in the guide and are listed under Needs review.",
    source_gone_days: "After how many days",
    source_gone_remove_hint:
      "Recordings stay. A channel is kept while another source has it or something is scheduled to record on it. If most channels disappear at once, none are removed.",
    source_own_numbers_hint:
      "Its channels keep their own numbers, like 2.1. A number another channel has stays with that one.",
    source_part_channels: "Channels",
    source_part_options: "Options",
    source_from: "Playlist",
    source_from_address: "Address",
    source_from_file: "File",
    source_playlist_file: "Playlist file",
    source_files_empty: (p: { folder: string }) =>
      `No file there yet. Put one in the "${p.folder}" folder of the server's config folder.`,
    source_file_pick: "Choose a file",
    source_file_missing: "Choose a file.",
    source_refresh_every: "Refresh",
    source_refresh_minutes: (p: { count: number }, f: F) =>
      f.plural(p.count, { one: "Every minute", other: "Every # minutes" }),
    source_refresh_hours: (p: { count: number }, f: F) =>
      f.plural(p.count, { one: "Every hour", other: "Every # hours" }),
    source_refresh_daily: "Daily",
    source_refresh_never: "Never",
    source_refresh_rare_hint:
      "Some providers, like Pluto TV, give addresses that stop working after a day. Those need a shorter time.",
    source_guide_none: "None",
    source_guide_none_hint: "Its channels still show the guide of another source that lists them.",
    source_guide_empty_hint: "Leave empty to use the one the playlist names.",
    source_numbers: "Channel numbers",
    source_numbers_assign: "Assign new",
    source_numbers_own: "Use the source's",
    source_start_number: "Starting at",
    source_start_hint:
      "Leave empty to give each new channel the playlist's number or the next free one.",
    source_start_kept: "Numbers other channels have are skipped.",
    source_start_moves: (p: { count: number }, f: F) =>
      f.plural(p.count, {
        one: "Saving gives # channel a new number. Numbers other channels have are skipped.",
        other: "Saving gives # channels new numbers. Numbers other channels have are skipped.",
      }),
    source_number_invalid: "Enter a whole number from 1 to 99999.",
    source_logos: "Logos",
    source_logos_playlist: "Playlist first",
    source_logos_guide: "Guide first",
    source_logos_hint: "The other one fills in when a logo is missing.",
  },
  de: {
    picker_title: "Sender auswählen",
    picker_subtitle: (p, f) =>
      `${p.source} · ${f.plural(p.streams, { one: "# Stream", other: "# Streams" })} in ${f.plural(p.groups, { one: "# Gruppe", other: "# Gruppen" })}`,
    picker_search: (p, f) =>
      f.plural(p.count, { one: "# Stream durchsuchen", other: "# Streams durchsuchen" }),
    picker_show: "Zeigen",
    picker_show_all: "Alle",
    picker_show_selected: "Ausgewählt",
    picker_select_all: "Alle auswählen",
    picker_select_none: "Keine auswählen",
    picker_selected_of: (p, f) => `${f.number(p.selected)} von ${f.number(p.total)} ausgewählt`,
    picker_join_existing: (p, f) =>
      f.plural(p.count, {
        one: "# kommt zu einem vorhandenen Sender",
        other: "# kommen zu vorhandenen Sendern",
      }),
    picker_add: (p, f) =>
      f.plural(p.count, { one: "# Sender hinzufügen", other: "# Sender hinzufügen" }),
    picker_add_to_existing: "Zu vorhandenen Sendern hinzufügen",
    picker_group_guide: (p) => `${p.percent} % mit Programmdaten`,
    picker_group_joins: (p, f) => `${f.number(p.count)} zu vorhandenen`,
    picker_group_picked: (p, f) => `${f.number(p.picked)} von ${f.number(p.total)}`,
    picker_group_none: "Ohne Gruppe",
    picker_group_open: (p) => `Streams von ${p.name} zeigen`,
    picker_group_close: (p) => `Streams von ${p.name} ausblenden`,
    picker_joins: (p) => `Kommt zu ${p.name}`,
    picker_no_guide: "Keine Programmdaten",
    picker_added: "Hinzugefügt",
    picker_none_match: "Kein Stream passt",
    picker_none_selected: "Noch nichts ausgewählt",
    picker_done: (p, f) =>
      p.joined === 0
        ? f.plural(p.created, { one: "# Sender hinzugefügt", other: "# Sender hinzugefügt" })
        : `${f.plural(p.created, { one: "# Sender hinzugefügt", other: "# Sender hinzugefügt" })}, ${f.plural(p.joined, { one: "# Stream kam zu einem vorhandenen Sender", other: "# Streams kamen zu vorhandenen Sendern" })}`,
    picker_new_streams: (p, f) =>
      f.plural(p.count, { one: "# neuer Stream", other: "# neue Streams" }),
    picker_setup_text:
      "Gruppen in deiner Sprache sind ausgewählt. Kopien in HD und SD werden ein Sender. Das kannst du jederzeit in den Einstellungen ändern.",
    picker_quality_uhd: "UHD",
    picker_quality_fhd: "FHD",
    picker_quality_hd: "HD",
    picker_quality_sd: "SD",
    source_own_numbers_hint:
      "Ihre Sender behalten ihre eigenen Nummern, etwa 2.1. Eine Nummer, die ein anderer Sender hat, bleibt bei diesem.",
    source_new: "Neue Sender",
    source_new_leave: "Mir überlassen",
    source_new_groups: "In meinen Gruppen",
    source_new_all: "Alle hinzufügen",
    source_new_leave_hint: "Sie warten unter „Zu prüfen“, bis du sie hinzufügst.",
    source_new_groups_hint:
      "Neue in Gruppen, die du schon nutzt, kommen beim nächsten Aktualisieren dazu.",
    source_new_all_hint:
      "Jeder Sender dieser Quelle wird hinzugefügt, neue beim nächsten Aktualisieren. Einer, den du entfernst, kommt nicht wieder dazu.",
    source_convert: "Ältere Aufnahmen",
    source_convert_off: "So lassen",
    source_convert_on: "Verkleinern",
    source_convert_off_hint: "Aufnahmen bleiben genau so, wie sie gesendet wurden.",
    source_convert_on_hint:
      "MPEG-2-Aufnahmen werden in HEVC umgewandelt, etwa halb so groß, während nichts aufnimmt. Das Original wird ersetzt. Dafür braucht der Server eine NVIDIA-Grafikkarte.",
    source_convert_days: "Wie viele Tage nach der Aufnahme",
    source_gone: "Verschwundene Sender",
    source_gone_keep: "Behalten",
    source_gone_remove: "Entfernen",
    source_gone_keep_hint: "Sie bleiben im Programm und stehen unter „Zu prüfen“.",
    source_gone_days: "Nach wie vielen Tagen",
    source_gone_remove_hint:
      "Aufnahmen bleiben. Ein Sender bleibt, solange eine andere Quelle ihn hat oder dort eine Aufnahme geplant ist. Verschwinden die meisten auf einmal, wird keiner entfernt.",
    source_part_channels: "Sender",
    source_part_options: "Optionen",
    source_from: "Playlist",
    source_from_address: "Adresse",
    source_from_file: "Datei",
    source_playlist_file: "Playlist-Datei",
    source_files_empty: (p) =>
      `Dort liegt noch keine Datei. Lege eine in den Ordner „${p.folder}“ im Konfigurationsordner des Servers.`,
    source_file_pick: "Datei auswählen",
    source_file_missing: "Wähle eine Datei aus.",
    source_refresh_every: "Aktualisieren",
    source_refresh_minutes: (p, f) =>
      f.plural(p.count, { one: "Jede Minute", other: "Alle # Minuten" }),
    source_refresh_hours: (p, f) =>
      f.plural(p.count, { one: "Jede Stunde", other: "Alle # Stunden" }),
    source_refresh_daily: "Täglich",
    source_refresh_never: "Nie",
    source_refresh_rare_hint:
      "Manche Anbieter, etwa Pluto TV, geben Adressen aus, die nach einem Tag nicht mehr gehen. Die brauchen eine kürzere Zeit.",
    source_guide_none: "Keine",
    source_guide_none_hint:
      "Ihre Sender zeigen trotzdem das Programm einer anderen Quelle, die sie kennt.",
    source_guide_empty_hint: "Leer lassen, um die Adresse aus der Playlist zu nehmen.",
    source_numbers: "Sendernummern",
    source_numbers_assign: "Neu vergeben",
    source_numbers_own: "Von der Quelle",
    source_start_number: "Beginnend bei",
    source_start_hint:
      "Leer lassen, damit jeder neue Sender die Nummer der Playlist oder die nächste freie bekommt.",
    source_start_kept: "Nummern anderer Sender werden übersprungen.",
    source_start_moves: (p, f) =>
      f.plural(p.count, {
        one: "Beim Speichern bekommt # Sender eine neue Nummer. Nummern anderer Sender werden übersprungen.",
        other:
          "Beim Speichern bekommen # Sender neue Nummern. Nummern anderer Sender werden übersprungen.",
      }),
    source_number_invalid: "Gib eine ganze Zahl von 1 bis 99999 ein.",
    source_logos: "Logos",
    source_logos_playlist: "Playlist zuerst",
    source_logos_guide: "Programm zuerst",
    source_logos_hint: "Fehlt ein Logo, springt das andere ein.",
  },
  samples: {
    picker_subtitle: { source: "Sky Zuhause", streams: 4812, groups: 28 },
    picker_search: { count: 4812 },
    picker_selected_of: { selected: 1240, total: 4812 },
    picker_join_existing: { count: 54 },
    picker_add: { count: 1186 },
    picker_group_guide: { percent: 98 },
    picker_group_joins: { count: 36 },
    picker_group_picked: { picked: 40, total: 118 },
    picker_group_open: { name: "DE | Sport" },
    picker_group_close: { name: "DE | Sport" },
    picker_joins: { name: "Das Erste" },
    picker_done: { created: 1186, joined: 54 },
    picker_new_streams: { count: 3 },
    source_files_empty: { folder: "playlists" },
    source_refresh_minutes: { count: 45 },
    source_refresh_hours: { count: 6 },
    source_start_moves: { count: 40 },
  },
  sameInGerman: [
    "picker_quality_uhd",
    "picker_quality_fhd",
    "picker_quality_hd",
    "picker_quality_sd",
    "source_from",
    "source_logos",
  ],
});
