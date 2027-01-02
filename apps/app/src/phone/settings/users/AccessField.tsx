import {
  type AccessNames,
  accessNames,
  type AccessToken,
  addToken,
  freeTokens,
  type Channel,
  type Collection,
  removeToken,
  tokenKey,
  tokenName,
} from "@slipstream/domain";
import { m } from "@slipstream/i18n";
import * as Haptics from "expo-haptics";
import { Fragment, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useAccessSources } from "./access-sources.ts";
import { useTheme } from "../../../theme/theme.ts";
import { OptionRow } from "../../../ui/OptionRow.tsx";
import { Icon } from "../../../ui/Icon.tsx";
import { Sheet } from "../../../ui/Sheet.tsx";

/** A heading inside the Add sheet ("Sources", "Groups", "Collections", "Channels"). */
const SheetHeading = ({ title }: { readonly title: string }) => {
  const { colors, em, fonts } = useTheme();
  return (
    <Text
      accessibilityRole="header"
      style={{
        fontFamily: fonts.fUiSemiBold,
        fontSize: 0.85 * em,
        color: colors.fg3,
        paddingHorizontal: em,
        paddingTop: 0.6 * em,
      }}
    >
      {title}
    </Text>
  );
};

/**
 * "What they see" (SPEC §8.7) on a phone: sources, groups, channels and collections as tokens with
 * a remove button each, and Add, which opens a sheet listing what isn't there yet. With no tokens
 * it says "Everything". Under it, when the lineup has groups, the same for the groups left out.
 */
export const AccessField = ({
  tokens,
  onChange,
  channels,
  collections,
}: {
  readonly tokens: readonly AccessToken[];
  readonly onChange: (tokens: AccessToken[]) => void;
  readonly channels: readonly Channel[];
  readonly collections: readonly Collection[];
}) => {
  const sources = useAccessSources();
  const names = accessNames(channels, collections, sources);
  const free = freeTokens(tokens, channels, collections, sources.list);
  const except = tokens.filter((token) => token.kind === "except");
  const shared = {
    names,
    onAdd: (token: AccessToken) => onChange(addToken(tokens, token)),
    onRemove: (token: AccessToken) => onChange(removeToken(tokens, token)),
  };
  return (
    <>
      <TokenField
        {...shared}
        label={m.access_label()}
        addLabel={m.access_add_label()}
        empty={m.access_everything()}
        tokens={tokens.filter((token) => token.kind !== "except")}
        offers={[
          {
            title: m.stream_add_sources(),
            tokens: free.sources.map(({ id }) => ({ kind: "source", id })),
          },
          {
            title: m.guide_groups_list(),
            tokens: free.groups.map((id) => ({ kind: "group", id })),
          },
          {
            title: m.library_collections(),
            tokens: free.collections.map(({ id }) => ({ kind: "collection", id })),
          },
          {
            title: m.channels_heading(),
            tokens: free.channels.map(({ id }) => ({ kind: "channel", id })),
          },
        ]}
      />
      {free.groups.length + except.length === 0 ? null : (
        <TokenField
          {...shared}
          label={m.access_except_label()}
          addLabel={m.access_except_add_label()}
          tokens={except}
          offers={[
            {
              title: m.guide_groups_list(),
              tokens: free.groups.map((id) => ({ kind: "except", id })),
            },
          ]}
        />
      )}
    </>
  );
};

/** Tokens with a remove button each, and Add, which opens a sheet with what is offered. */
const TokenField = ({
  label,
  addLabel,
  empty,
  tokens,
  offers,
  names,
  onAdd,
  onRemove,
}: {
  readonly label: string;
  readonly addLabel: string;
  /** What no tokens mean. */
  readonly empty?: string;
  readonly tokens: readonly AccessToken[];
  readonly offers: readonly { readonly title: string; readonly tokens: readonly AccessToken[] }[];
  readonly names: AccessNames;
  readonly onAdd: (token: AccessToken) => void;
  readonly onRemove: (token: AccessToken) => void;
}) => {
  const { colors, em, fonts, radii } = useTheme();
  const [adding, setAdding] = useState(false);
  const shown = offers.filter((offer) => offer.tokens.length > 0);
  const add = (token: AccessToken) => {
    void Haptics.selectionAsync();
    onAdd(token);
    setAdding(false);
  };
  return (
    <View style={{ gap: 0.4 * em, paddingHorizontal: em, paddingVertical: 0.8 * em }}>
      <Text style={{ fontFamily: fonts.fUiSemiBold, fontSize: 0.98 * em, color: colors.fg }}>
        {label}
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 0.45 * em }}>
        {tokens.length === 0 && empty !== undefined ? (
          <Text
            style={{
              fontFamily: fonts.fUi,
              fontSize: 0.92 * em,
              color: colors.fg2,
              paddingVertical: 0.45 * em,
              paddingRight: 0.3 * em,
            }}
          >
            {empty}
          </Text>
        ) : null}
        {tokens.map((token) => {
          const name = tokenName(token, names);
          return (
            <View
              key={tokenKey(token)}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 0.2 * em,
                paddingLeft: 0.7 * em,
                paddingRight: 0.2 * em,
                height: 2.2 * em,
                borderRadius: radii.rS,
                backgroundColor: colors.raised,
              }}
            >
              <Text
                style={{ fontFamily: fonts.fUiSemiBold, fontSize: 0.88 * em, color: colors.fg }}
              >
                {name}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={m.access_remove({ name })}
                hitSlop={0.4 * em}
                onPress={() => onRemove(token)}
                style={({ pressed }) => ({
                  width: 1.7 * em,
                  height: 1.7 * em,
                  borderRadius: 0.85 * em,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: pressed ? colors.line : "transparent",
                })}
              >
                {/* The plus turned a quarter is the close cross. */}
                <View style={{ transform: [{ rotate: "45deg" }] }}>
                  <Icon name="plus" size={em} color={colors.fg2} />
                </View>
              </Pressable>
            </View>
          );
        })}
        {shown.length === 0 ? null : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={addLabel}
            onPress={() => setAdding(true)}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 0.3 * em,
              paddingHorizontal: 0.7 * em,
              height: 2.2 * em,
              borderRadius: radii.rS,
              borderWidth: 1,
              borderColor: colors.line,
              backgroundColor: pressed ? colors.raised : "transparent",
            })}
          >
            <Icon name="plus" size={em} color={colors.fg2} />
            <Text style={{ fontFamily: fonts.fUiSemiBold, fontSize: 0.88 * em, color: colors.fg2 }}>
              {m.field_value_more()}
            </Text>
          </Pressable>
        )}
      </View>
      {adding ? (
        <Sheet label={addLabel} onClose={() => setAdding(false)}>
          {shown.map((offer) => (
            <Fragment key={offer.title}>
              <SheetHeading title={offer.title} />
              {offer.tokens.map((token) => (
                <OptionRow
                  key={tokenKey(token)}
                  title={tokenName(token, names)}
                  onPress={() => add(token)}
                />
              ))}
            </Fragment>
          ))}
        </Sheet>
      ) : null}
    </View>
  );
};
