/** A choice this browser made last under `key` (`storageKeys`), a per-device convenience. */
export const readKept = (key: string): string | undefined => {
  try {
    return localStorage.getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
};

/** Remembers a choice for the next visit. */
export const keep = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Without storage the page starts with its default.
  }
};
