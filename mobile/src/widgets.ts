// The home screen widgets (android/Widgets.kt) as the interface sees them: what a tap on
// one asks for, and when their contents are out of date.

/** What a tap on a widget asks for; android/WidgetPlugin.kt hands it over once. */
export interface WidgetTap {
  action: "new" | "today" | "search" | "note";
  /** The vault a tapped note is in. The quick actions work in the open vault. */
  vault?: string | null;
  path?: string | null;
}

/** What to do about a tap: run it here, open its vault first, or say that the vault is no
 *  longer on this phone. Opening an unknown vault would create it anew, so that never runs. */
export function tapStep(tap: WidgetTap, open: string | null, vaults: string[]): "run" | "switch" | "gone" {
  if (!tap.vault || tap.vault === open) return "run";
  return vaults.includes(tap.vault) ? "switch" : "gone";
}

/** Runs `f` once after a burst of changes (`soon`), or right away (`now`). */
export function bundled(f: () => void, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const now = () => {
    clearTimeout(timer);
    timer = undefined;
    f();
  };
  return {
    now,
    soon: () => {
      clearTimeout(timer);
      timer = setTimeout(now, ms);
    },
  };
}
