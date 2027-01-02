import {
  type AccessNames,
  accessNames,
  type AccessToken,
  addToken,
  type Channel,
  type Collection,
  freeTokens,
  removeToken,
  tokenKey,
  tokenName,
} from "@slipstream/domain";
import { useId } from "react";
import { m } from "@slipstream/i18n";
import { useAccessSources } from "./queries.ts";
import { Icon } from "~/ui/icon.tsx";
import { CloseIcon } from "~/ui/icons.ts";
import { Select } from "~/ui/primitives/select.tsx";

/**
 * "What they see" (SPEC §8.7): sources, groups, channels and collections as tokens with a remove
 * button each, and an "Add…" picker that lists what isn't there yet. Under it, when the lineup has
 * groups, the same for the groups left out.
 */
export function AccessField({
  label,
  tokens,
  onChange,
  channels,
  collections,
}: {
  label: string;
  tokens: readonly AccessToken[];
  onChange: (tokens: AccessToken[]) => void;
  channels: readonly Channel[];
  collections: readonly Collection[];
}) {
  const sources = useAccessSources();
  const names = accessNames(channels, collections, sources);
  const free = freeTokens(tokens, channels, collections, sources.list);
  const picked = tokens.filter((token) => token.kind !== "except");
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
        label={label}
        addLabel={m.access_add_label()}
        hint={picked.length === 0 ? m.access_everything() : undefined}
        tokens={picked}
        offers={[
          {
            label: m.stream_add_sources(),
            tokens: free.sources.map(({ id }) => ({ kind: "source", id })),
          },
          {
            label: m.guide_groups_list(),
            tokens: free.groups.map((id) => ({ kind: "group", id })),
          },
          {
            label: m.library_collections(),
            tokens: free.collections.map(({ id }) => ({ kind: "collection", id })),
          },
          {
            label: m.channels_heading(),
            tokens: free.channels.map(({ id }) => ({ kind: "channel", id })),
          },
        ]}
      />
      {free.groups.length + except.length === 0 ? null : (
        <TokenField
          {...shared}
          label={m.access_except_label()}
          addLabel={m.access_except_add_label()}
          hint={m.access_except_hint()}
          tokens={except}
          offers={[
            {
              label: m.guide_groups_list(),
              tokens: free.groups.map((id) => ({ kind: "except", id })),
            },
          ]}
        />
      )}
    </>
  );
}

/** A row of tokens with a native-style picker for more, usable on phones and with a keyboard. */
function TokenField({
  label,
  addLabel,
  hint,
  tokens,
  offers,
  names,
  onAdd,
  onRemove,
}: {
  label: string;
  addLabel: string;
  hint: string | undefined;
  tokens: readonly AccessToken[];
  offers: readonly { readonly label: string; readonly tokens: readonly AccessToken[] }[];
  names: AccessNames;
  onAdd: (token: AccessToken) => void;
  onRemove: (token: AccessToken) => void;
}) {
  const id = useId();
  return (
    <div className="field">
      <span className="field-label" id={`${id}-label`}>
        {label}
      </span>
      <div
        className="flex min-h-ctl-md flex-wrap items-center gap-1.5 rounded-md bg-bg-2 py-1 pr-1.5 pl-2 shadow-[inset_0_0_0_1px_var(--line-2)] focus-within:shadow-[inset_0_0_0_2px_var(--brand)] coarse:min-h-tap"
        role="group"
        aria-labelledby={`${id}-label`}
      >
        {tokens.map((token) => {
          const name = tokenName(token, names);
          return (
            <span
              key={tokenKey(token)}
              className="inline-flex h-7.5 max-w-full min-w-0 items-center gap-1 rounded-sm bg-hover pr-1 pl-2.5 text-[13.5px] font-[550] shadow-[inset_0_0_0_1px_var(--line-2)]"
            >
              {/* A long channel name is cut, never wider than the field; the full name is the title. */}
              <span className="min-w-0 truncate" title={name}>
                {name}
              </span>
              <button
                type="button"
                className="hit relative grid size-5.5 flex-none place-items-center rounded-[6px] text-fg-3 fine:hover:bg-press fine:hover:text-fg"
                aria-label={m.access_remove({ name })}
                onClick={() => onRemove(token)}
              >
                <Icon icon={CloseIcon} size={14} />
              </button>
            </span>
          );
        })}
        <Select
          quiet
          className="min-w-[96px] flex-1"
          aria-label={addLabel}
          placeholder={m.field_value_more()}
          value={null}
          onChange={(key) => {
            const token = offers
              .flatMap((offer) => offer.tokens)
              .find((offered) => tokenKey(offered) === key);
            if (token) onAdd(token);
          }}
          groups={offers
            .filter((offer) => offer.tokens.length > 0)
            .map((offer) => ({
              label: offer.label,
              options: offer.tokens.map((token) => ({
                value: tokenKey(token),
                label: tokenName(token, names),
              })),
            }))}
        />
      </div>
      {hint === undefined ? null : <span className="field-hint">{hint}</span>}
    </div>
  );
}
