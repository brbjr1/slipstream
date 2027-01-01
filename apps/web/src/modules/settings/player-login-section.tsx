import { PlayerLogin } from "@slipstream/api";
import type { Profile } from "@slipstream/domain";
import { m } from "@slipstream/i18n";
import { useQuery } from "@tanstack/react-query";
import { Schema } from "effect";
import { useState } from "react";
import { problemOf } from "~/api/errors.ts";
import { useQueries } from "~/api/hooks.ts";
import { copyText } from "~/ui/clipboard.ts";
import { Field } from "~/ui/controls.tsx";
import { Button } from "~/ui/primitives/button.tsx";
import { Input } from "~/ui/primitives/input.tsx";
import { Switch } from "~/ui/primitives/switch.tsx";
import { toast } from "~/ui/toast-manager.ts";
import { useRemovePlayerLogin, useSetPlayerLogin } from "./queries.ts";

/** 64 characters that need no escaping in an address. */
const passwordCharacters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

const suggested = (name: string): PlayerLogin => {
  const username = name
    .normalize("NFKD")
    .toLowerCase()
    .replaceAll(/[^a-z0-9_-]/gu, "")
    .slice(0, 64);
  return {
    username: username === "" ? "tv" : username,
    password: [...crypto.getRandomValues(new Uint8Array(20))]
      .map((byte) => passwordCharacters[byte % 64])
      .join(""),
  };
};

const validUsername = Schema.is(PlayerLogin.fields.username);
const validPassword = Schema.is(PlayerLogin.fields.password);

/** A link to paste into a player, with its copy button. */
function LinkField({ id, label, value }: { id: string; label: string; value: string }) {
  return (
    <Field label={label} htmlFor={id}>
      <div className="flex items-center gap-2">
        <Input id={id} value={value} readOnly onFocus={(event) => event.target.select()} />
        <Button
          className="shrink-0"
          variant="secondary"
          aria-label={m.player_copy_named({ name: label })}
          onClick={() =>
            void copyText(value).then((copied) =>
              toast({ title: copied ? m.player_copied() : m.invite_copy_failed() }),
            )
          }
        >
          {m.player_copy()}
        </Button>
      </div>
    </Field>
  );
}

/**
 * The login other players (TiviMate, VLC) watch this profile's live TV with, and the links that
 * carry it (admins). It saves by itself, not with the profile form around it.
 */
export function PlayerLoginSection({ profile }: { profile: Profile }) {
  const stored = useQuery(useQueries().playerLogin(profile.id));
  const save = useSetPlayerLogin();
  const remove = useRemovePlayerLogin();
  const [draft, setDraft] = useState<PlayerLogin>();
  /** The login just turned off: on again brings it back, so a slip doesn't cut players off. */
  const [removed, setRemoved] = useState<PlayerLogin>();
  const [errors, setErrors] = useState<{ username?: string; password?: string; form?: string }>({});
  const login = stored.data ?? undefined;
  const shown = draft ?? login;
  const busy = save.isPending || remove.isPending;
  const changed =
    draft !== undefined &&
    (draft.username !== login?.username || draft.password !== login.password);

  const submit = (next: PlayerLogin) => {
    if (busy) return;
    setDraft(next);
    const wrong = {
      ...(validUsername(next.username) ? {} : { username: m.player_username_invalid() }),
      ...(validPassword(next.password) ? {} : { password: m.player_password_invalid() }),
    };
    setErrors(wrong);
    if (Object.keys(wrong).length > 0) return;
    save.mutate(
      { id: profile.id, login: next },
      {
        onSuccess: () => setDraft(undefined),
        onError: (error) =>
          setErrors(
            problemOf(error)._tag === "Conflict"
              ? { username: m.users_conflict_username_taken() }
              : { form: m.state_not_saved() },
          ),
      },
    );
  };

  const turnOff = () => {
    setDraft(undefined);
    setErrors({});
    if (login === undefined) return;
    setRemoved(login);
    remove.mutate(profile.id, { onError: () => setErrors({ form: m.state_not_saved() }) });
  };

  const input = (name: "username" | "password", value: PlayerLogin) => (
    <Input
      id={`player-${name}`}
      value={value[name]}
      autoComplete="off"
      autoCapitalize="none"
      spellCheck={false}
      aria-invalid={errors[name] === undefined ? undefined : true}
      onChange={(event) => setDraft({ ...value, [name]: event.target.value })}
      onKeyDown={(event) => {
        if (event.key !== "Enter") return;
        // Enter would save the profile's form.
        event.preventDefault();
        if (changed) submit(value);
      }}
    />
  );

  const query = login === undefined ? "" : `username=${login.username}&password=${login.password}`;
  return (
    <div className="grid gap-3">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-[14.5px] font-semibold" id="player-switch-label">
            {m.player_switch()}
          </div>
          <div className="text-[12.5px] text-fg-3">{m.player_switch_hint()}</div>
        </div>
        <Switch
          checked={shown !== undefined}
          disabled={stored.data === undefined || busy}
          aria-labelledby="player-switch-label"
          onCheckedChange={(on) =>
            on ? submit(removed ?? suggested(profile.displayName)) : turnOff()
          }
        />
      </div>
      {shown === undefined ? null : (
        <>
          <Field
            label={m.signin_username()}
            htmlFor="player-username"
            {...(errors.username === undefined ? {} : { error: errors.username })}
          >
            {input("username", shown)}
          </Field>
          <Field
            label={m.signin_password()}
            htmlFor="player-password"
            {...(errors.password === undefined ? {} : { error: errors.password })}
          >
            {input("password", shown)}
          </Field>
        </>
      )}
      {changed ? (
        <div className="flex items-center gap-3">
          <Button size="sm" variant="secondary" busy={busy} onClick={() => submit(draft)}>
            {m.player_save()}
          </Button>
          {login === undefined ? null : (
            <span className="text-[12.5px] text-fg-3">{m.player_changed_hint()}</span>
          )}
        </div>
      ) : null}
      {login === undefined ? null : (
        <>
          <LinkField
            id="player-playlist"
            label={m.player_playlist()}
            value={`${location.origin}/get.php?${query}&type=m3u_plus`}
          />
          <LinkField
            id="player-guide"
            label={m.player_guide()}
            value={`${location.origin}/xmltv.php?${query}`}
          />
          <div className="text-[12.5px] text-fg-3">{m.player_links_hint()}</div>
        </>
      )}
      {errors.form === undefined ? null : (
        <p className="field-error" role="alert">
          {errors.form}
        </p>
      )}
    </div>
  );
}
