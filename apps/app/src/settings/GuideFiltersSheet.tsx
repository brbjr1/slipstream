import { channelFilters, type GuideFilters, type Profile } from "@slipstream/domain";
import { channelFilterLabel, m } from "@slipstream/i18n";
import { useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { useState } from "react";
import { Text, View } from "react-native";
import { useApiQueries } from "../data/hooks.ts";
import { usersActions, useRefreshHousehold } from "../phone/settings/users/api.ts";
import { useSession } from "../session/session-context.ts";
import { useTheme } from "../theme/theme.ts";
import { OptionRow } from "../ui/OptionRow.tsx";
import { Sheet, SheetTitle } from "../ui/Sheet.tsx";
import { useToast } from "../ui/toast.ts";

const Heading = ({ children }: { readonly children: string }) => {
  const { colors, em, fonts } = useTheme();
  return (
    <Text
      accessibilityRole="header"
      style={{
        fontFamily: fonts.fUiSemiBold,
        fontSize: 0.9 * em,
        color: colors.fg3,
        marginTop: 0.8 * em,
        paddingHorizontal: em,
      }}
    >
      {children}
    </Text>
  );
};

/**
 * Which channel groups this profile's guides offer and what "All" shows, on every device it uses.
 * Rows tick at once; closing the sheet saves them.
 */
export const GuideFiltersSheet = ({
  profile,
  onClose,
}: {
  readonly profile: Profile;
  readonly onClose: () => void;
}) => {
  const { em } = useTheme();
  const { runAction } = useSession();
  const refresh = useRefreshHousehold();
  const toast = useToast();
  const channels = useQuery(useApiQueries().channels());
  const [draft, setDraft] = useState<GuideFilters | undefined>(profile.guideFilters);
  const groups = channelFilters(channels.data ?? []).flatMap((filter) =>
    filter.startsWith("group:") ? [{ filter, name: filter.slice("group:".length) }] : [],
  );
  const change = (next: GuideFilters | undefined) => {
    void Haptics.selectionAsync();
    setDraft(next);
  };
  const close = () => {
    onClose();
    if (draft === profile.guideFilters) return;
    runAction(usersActions.updateProfile(profile.id, { guideFilters: draft ?? null }))
      .then(refresh)
      .catch(() => toast({ text: m.state_not_saved() }));
  };
  return (
    <Sheet label={m.guide_groups_title()} onClose={close}>
      <SheetTitle>{m.guide_groups_title()}</SheetTitle>
      <View style={{ gap: 0.2 * em }}>
        <OptionRow
          title={m.guide_groups_every()}
          selected={draft === undefined}
          preferredFocus={profile.guideFilters === undefined}
          onPress={() => change(undefined)}
        />
        <OptionRow
          title={m.guide_groups_checked()}
          hint={m.guide_groups_note()}
          selected={draft !== undefined}
          preferredFocus={profile.guideFilters !== undefined}
          onPress={() => {
            if (draft === undefined) change({ groups: [], all: "every" });
          }}
        />
        {draft === undefined ? null : (
          <>
            <Heading>{m.guide_all_title()}</Heading>
            <OptionRow
              title={m.guide_all_every()}
              selected={draft.all === "every"}
              onPress={() => change({ ...draft, all: "every" })}
            />
            <OptionRow
              title={m.guide_all_checked()}
              hint={m.guide_all_note()}
              selected={draft.all === "groups"}
              onPress={() => change({ ...draft, all: "groups" })}
            />
            <Heading>{m.guide_groups_list()}</Heading>
            {groups.map(({ filter, name }) => {
              const checked = draft.groups.includes(name);
              return (
                <OptionRow
                  key={name}
                  title={channelFilterLabel(filter)}
                  selected={checked}
                  onPress={() =>
                    change({
                      ...draft,
                      groups: checked
                        ? draft.groups.filter((group) => group !== name)
                        : [...draft.groups, name],
                    })
                  }
                />
              );
            })}
          </>
        )}
      </View>
    </Sheet>
  );
};
