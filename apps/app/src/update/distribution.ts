import Constants from "expo-constants";

/**
 * How this build was installed, from app.json's `extra.distribution`: `sideload` (an APK from
 * the releases, which updates itself to its server's release) or `store` (a store updates it;
 * the app only says when the server needs a newer one). Anything else counts as sideload.
 */
export type Distribution = "sideload" | "store";

/** This build's distribution. */
export const distribution: Distribution =
  Constants.expoConfig?.extra?.["distribution"] === "store" ? "store" : "sideload";

const updateUrl: unknown = Constants.expoConfig?.extra?.["updateUrl"];

/**
 * The server asked for updates, from app.json's `extra.updateUrl`; undefined asks the one in use.
 * A build for one household names its public address, reached from anywhere.
 */
export const updateServer: string | undefined =
  typeof updateUrl === "string" && updateUrl !== "" ? updateUrl : undefined;
