import { storageKeys } from "~/storage-keys.ts";

/** The channel filter this browser used last, a per-device convenience. */
export const readChannelFilter = (): string | undefined => {
  try {
    return localStorage.getItem(storageKeys.channelFilter) ?? undefined;
  } catch {
    return undefined;
  }
};

/** Remembers the channel filter for the next visit. */
export const storeChannelFilter = (filter: string): void => {
  try {
    localStorage.setItem(storageKeys.channelFilter, filter);
  } catch {
    // Without storage the guide starts with every channel.
  }
};
