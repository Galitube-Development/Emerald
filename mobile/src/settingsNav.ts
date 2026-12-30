// The Settings pages and the groups they are listed under, like the desktop's Settings window.
export type Section = "sync" | "devices" | "vaults" | "updates" | "appearance" | "editor" | "gestures" | "browser" | "about";

export const GROUPS: ReadonlyArray<readonly [string, readonly Section[]]> = [
  ["Sync", ["sync", "devices"]],
  ["General", ["vaults", "updates"]],
  ["Preferences", ["appearance", "editor", "gestures"]],
  ["Web app", ["browser"]],
  ["About", ["about"]],
];

export const LABELS: Record<Section, string> = {
  sync: "Sync",
  devices: "Devices",
  vaults: "Vaults",
  updates: "Updates",
  appearance: "Appearance",
  editor: "Editor",
  gestures: "Gestures",
  browser: "This browser",
  about: "About",
};

const IN_BROWSER: readonly Section[] = ["vaults", "appearance", "editor", "browser", "about"];

/** The groups to list. Google Play delivers the Play version's updates, so it has no Updates page.
 *  The web app has no phone and nothing to sync; it lists what it keeps in the browser instead. */
export function groups(play: boolean, web = false): Array<[string, Section[]]> {
  const shown = (id: Section) => (web ? IN_BROWSER.includes(id) : id !== "browser" && !(play && id === "updates"));
  return GROUPS.map(([name, ids]): [string, Section[]] => [name, ids.filter(shown)]).filter(([, ids]) => ids.length > 0);
}
