import { useQuery } from "@tanstack/react-query";
import { type Channel, channelFilters, type GuideFilters, type Profile } from "@slipstream/domain";
import { channelFilterLabel, m } from "@slipstream/i18n";
import { useQueries } from "~/api/hooks.ts";
import { Chip, Segmented } from "~/ui/controls.tsx";
import { ListPanel, ListRow, SettingsSection } from "./parts.tsx";
import { useUpdateProfile } from "./queries.ts";
import { useAutosave } from "./use-autosave.ts";

/**
 * Settings › Your profile › Groups to show: which channel groups this profile's guides offer and
 * what "All" shows, on every device it uses. Nothing for a lineup without groups.
 */
export function GuideFiltersSection({ channels }: { channels: readonly Channel[] }) {
  const profile = useQuery(useQueries().myProfile()).data;
  return profile === undefined ? null : <Filters profile={profile} channels={channels} />;
}

function Filters({ profile, channels }: { profile: Profile; channels: readonly Channel[] }) {
  const save = useUpdateProfile();
  const draft = useAutosave<GuideFilters | null>(
    profile.guideFilters ?? null,
    (guideFilters, callbacks) =>
      save.mutate({ id: profile.id, update: { guideFilters } }, callbacks),
  );
  const groups = channelFilters(channels).flatMap((filter) =>
    filter.startsWith("group:") ? [{ filter, name: filter.slice("group:".length) }] : [],
  );
  if (groups.length === 0) return null;
  const value = draft.value ?? null;
  return (
    <SettingsSection title={m.guide_groups_title()}>
      <ListPanel>
        <ListRow
          stackOnPhone
          title={m.guide_groups_title()}
          sub={value === null ? undefined : m.guide_groups_note()}
          end={
            <Segmented
              label={m.guide_groups_title()}
              value={value === null ? "every" : "checked"}
              onChange={(next) => {
                if (next === "every") draft.change(null);
                else if (value === null) draft.change({ groups: [], all: "every" });
              }}
              segments={[
                { value: "every", label: m.guide_groups_every() },
                { value: "checked", label: m.guide_groups_checked() },
              ]}
            />
          }
        />
        {value === null ? null : (
          <>
            <ListRow
              stackOnPhone
              title={m.guide_all_title()}
              sub={m.guide_all_note()}
              end={
                <Segmented
                  label={m.guide_all_title()}
                  value={value.all}
                  onChange={(all) => draft.change({ ...value, all })}
                  segments={[
                    { value: "every", label: m.guide_all_every() },
                    { value: "groups", label: m.guide_all_checked() },
                  ]}
                />
              }
            />
            <div
              role="group"
              aria-label={m.guide_groups_list()}
              className="flex flex-wrap gap-2 px-4.5 py-3.5"
            >
              {groups.map(({ filter, name }) => (
                <Chip
                  key={name}
                  pressed={value.groups.includes(name)}
                  onPressedChange={(checked) =>
                    draft.change({
                      ...value,
                      groups: checked
                        ? [...value.groups, name]
                        : value.groups.filter((group) => group !== name),
                    })
                  }
                >
                  {channelFilterLabel(filter)}
                </Chip>
              ))}
            </div>
          </>
        )}
      </ListPanel>
    </SettingsSection>
  );
}
