import { useEffect, useRef, useState } from "react";
import { api, leaf, openedFile, PLAY, WEB, widgetTap, type AppView, type OpenedFile } from "./api";
import { Compare } from "./components/Compare";
import { FileView } from "./components/FileView";
import { BrowsePage, HomeLevel, useEdgeSwipe } from "./components/Browse";
import { Graph } from "./components/Graph";
import { LinksSheet, Peek } from "./components/LinksSheet";
import { NoteView } from "./components/NoteView";
import { Palette } from "./components/Palette";
import { Settings } from "./components/Settings";
import { Trash } from "./components/Trash";
import { Welcome } from "./components/Welcome";
import { StoreProvider, useStore, type Theme } from "./store";
import { storage } from "./storage";
import { applyTheme, type Seed } from "./theme";
import { UIProvider, useUI } from "./ui";
import { useDesk } from "./wide";
import { tapStep, type WidgetTap } from "./widgets";

export function App() {
  return (
    <UIProvider>
      <Boot />
    </UIProvider>
  );
}

/** The saved theme, for the screens shown before a vault is open. */
function bootTheme() {
  try {
    const st = JSON.parse(storage.getItem("emerald.settings") ?? "{}");
    const light = st.theme === "light" || ((st.theme ?? "system") === "system" && matchMedia("(prefers-color-scheme: light)").matches);
    applyTheme(st.accent ?? "emerald", !light);
  } catch {
    applyTheme("emerald", true);
  }
}
bootTheme();

function Boot() {
  const file = useOpenedFile();
  return (
    <>
      <Vaults />
      {file.current && <FileView key={file.current.uri + file.n} file={file.current} onClose={file.close} />}
    </>
  );
}

/** A Markdown file another app handed over: asked for at start, and each time Emerald comes
 *  back to the front (Android delivers a new one to the running app). */
function useOpenedFile() {
  const ui = useUI();
  const [current, setCurrent] = useState<OpenedFile | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    const ask = () =>
      openedFile()
        .then((f) => {
          if (f) {
            setCurrent(f);
            setN((x) => x + 1);
          }
        })
        .catch((e) => ui.error(e));
    void ask();
    const back = () => document.visibilityState === "visible" && void ask();
    document.addEventListener("visibilitychange", back);
    // A tap on a home screen widget wants what it asked for in front; the file saves itself.
    const close = () => setCurrent(null);
    window.addEventListener("emerald:close-file", close);
    return () => {
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("emerald:close-file", close);
    };
  }, []);
  return { current, n, close: () => setCurrent(null) };
}

function Vaults() {
  const [view, setView] = useState<AppView | null>(null);
  const load = async () => {
    await api.vaultRestore().catch(() => null);
    setView(await api.appState());
  };
  useEffect(() => void load(), []);
  if (!view) return <div className="splash" />;
  if (!view.current) return <Welcome onDone={load} hasVaults={view.vaults.length > 0} />;
  return (
    <StoreProvider key={view.current} view={view}>
      <Shell onVaultsChanged={load} />
    </StoreProvider>
  );
}

function useTheme(theme: Theme, accent: Seed, textSize: number) {
  useEffect(() => {
    const q = matchMedia("(prefers-color-scheme: light)");
    const apply = () => applyTheme(accent, !(theme === "light" || (theme === "system" && q.matches)));
    apply();
    q.addEventListener("change", apply);
    return () => q.removeEventListener("change", apply);
  }, [theme, accent]);
  useEffect(() => {
    document.documentElement.style.setProperty("--text-size", `${textSize}px`);
  }, [textSize]);
}

/** Once a day, look for a newer release and offer it in a snackbar. */
function useUpdateNotice() {
  const s = useStore();
  const ui = useUI();
  useEffect(() => {
    // Google Play updates its own version, and the web app is always the newest.
    if (PLAY || WEB) return;
    const KEY = "emerald.updateChecked";
    // Not on the first day: someone who just installed doesn't need an update notice.
    const first = Number(storage.getItem("emerald.firstRun") ?? 0) || (storage.setItem("emerald.firstRun", String(Date.now())), Date.now());
    if (Date.now() - first < 86_400_000) return;
    if (Date.now() - Number(storage.getItem(KEY) ?? 0) < 86_400_000) return;
    const t = setTimeout(() => {
      api
        .updateCheck()
        .then((u) => {
          storage.setItem(KEY, String(Date.now()));
          if (u && !u.older) ui.toast(`Emerald ${u.version} is available`, { label: "View", run: () => s.setOverlay({ kind: "settings", section: "updates" }) });
        })
        .catch(() => undefined);
    }, 5_000);
    return () => clearTimeout(t);
  }, []);
}

/** A tap waiting for its vault to open: switching vaults mounts a new Shell, which runs it. */
let waitingTap: { tap: WidgetTap; since: number } | null = null;

/** Do what was tapped on a home screen widget: asked for once the vault is open, and each time
 *  Emerald comes back to the front (Android delivers a tap to the running app). */
function useWidgetTaps() {
  const s = useStore();
  const ui = useUI();
  const latest = useRef(s);
  latest.current = s;
  useEffect(() => {
    const run = async (tap: WidgetTap) => {
      const s = latest.current;
      const step = tapStep(
        tap,
        s.vault,
        s.view.vaults.map((v) => v.name),
      );
      if (step === "gone") return ui.toast(`The vault "${tap.vault}" is no longer on this phone`);
      if (step === "switch") {
        waitingTap = { tap, since: Date.now() };
        return s.switchVault(tap.vault!);
      }
      window.dispatchEvent(new Event("emerald:close-file"));
      if (tap.action === "new") return s.newNote();
      if (tap.action === "today") return s.daily();
      if (tap.action === "search") return s.browse("search", "");
      if (!tap.path) return;
      // Opening a missing note would create it again.
      if (await api.exists(tap.path)) return s.openNote(tap.path);
      ui.toast(`"${leaf(tap.path)}" is no longer in this vault`);
      await s.refresh();
    };
    const ask = async () => {
      const waiting = waitingTap;
      waitingTap = null;
      // An old one belongs to a vault that couldn't be opened; it must not run much later.
      const tap = (await widgetTap()) ?? (waiting && Date.now() - waiting.since < 10_000 ? waiting.tap : null);
      if (tap) await run(tap);
    };
    const go = () => void ask().catch((e) => ui.error(e));
    const back = () => document.visibilityState === "visible" && go();
    go();
    document.addEventListener("visibilitychange", back);
    // Home and straight back on a tap: Android may not have hidden the page in between.
    window.addEventListener("focus", go);
    return () => {
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", go);
    };
  }, []);
}

function Shell({ onVaultsChanged }: { onVaultsChanged: () => void }) {
  const s = useStore();
  useTheme(s.settings.theme, s.settings.accent, s.settings.textSize);
  useUpdateNotice();
  useWidgetTaps();
  useEdgeSwipe();
  // Tapping a #tag in a note (and the old search event) opens Search.
  useEffect(() => {
    const h = (e: Event) => s.browse("search", (e as CustomEvent<string>).detail ?? "");
    window.addEventListener("emerald:search", h);
    return () => window.removeEventListener("emerald:search", h);
  });
  // Switching or removing a vault re-runs the boot step so the whole state starts fresh.
  useEffect(() => {
    if (s.view.current !== s.vault || s.view.vaults.length === 0) onVaultsChanged();
  }, [s.view]);
  const o = s.overlay;
  const D = useDesk();
  // The note stays the same one, in the same place, when the window gets wider or narrower:
  // its text and cursor must not go.
  return (
    <div className={"shell" + (D ? " desk" : "")}>
      {D && <D.Side />}
      {D && <D.Tabs />}
      {s.open ? <NoteView /> : D ? <D.Start /> : <HomeLevel />}
      {D && <D.Panel />}
      {D && <D.Status />}
      {D && <D.Keys />}
      {D && o && (o.kind === "settings" || o.kind === "palette") && <div className="shade" onClick={() => s.setOverlay(null)} />}
      {o?.kind === "browse" && <BrowsePage tab={o.tab} />}
      {o?.kind === "palette" && <Palette />}
      {o?.kind === "graph" && <Graph />}
      {o?.kind === "settings" && <Settings section={o.section} />}
      {o?.kind === "trash" && <Trash />}
      {o?.kind === "compare" && <Compare copy={o.copy} />}
      {o?.kind === "links" && <LinksSheet />}
      {o?.kind === "peek" && <Peek path={o.path} />}
    </div>
  );
}
