// The web app's desktop layout, arranged like the desktop app: notes, search and tags on the
// left, tabs and the open note in the middle, its links and outline on the right, and a bar
// at the bottom. The note itself is the same NoteView as on the phone (see App.tsx).
import { useEffect, useMemo, useState } from "react";
import { api, folderOf, leaf, type Backlink, type Heading } from "../api";
import { NotesActions, SearchScreen, useTags } from "../components/Browse";
import { FileTree } from "../components/FileTree";
import { Icon, type IconName } from "../icons";
import { liveText, useLive } from "../live";
import { render, toggleTask } from "../markdown";
import { useStore } from "../store";
import { ActionSheet, Empty, goBack, useUI } from "../ui";
import { useLeave } from "./ThisBrowser";

function Tool({ icon, label, on, run, disabled }: { icon: IconName; label: string; on?: boolean; run: () => void; disabled?: boolean }) {
  return (
    <button className={"icon-btn" + (on ? " on" : "")} onClick={run} title={label} aria-label={label.replace(/ \(.*/, "")} aria-pressed={on} disabled={disabled}>
      <Icon name={icon} size={20} />
    </button>
  );
}

// ------------------------------------------------------------------- left

type Mode = "files" | "search" | "tags";

export function Side() {
  const s = useStore();
  const [mode, setMode] = useState<Mode>(s.tab === "search" ? "search" : "files");
  // A tapped #tag or "Search notes" from anywhere shows the search here.
  useEffect(() => {
    if (s.tab === "search") setMode("search");
  }, [s.tab, s.query, s.searchFocus]);
  const show = (m: Mode) => {
    if (m === "search") return s.browse("search");
    s.setTab("notes");
    setMode(m);
  };
  if (!s.settings.side) return null;
  return (
    <aside className="desk-side">
      {mode === "files" && (
        <>
          <header className="desk-head">
            <button className="primary" onClick={() => s.newNote()} title="New note (Alt+N)">
              <Icon name="plus" size={18} /> New note
            </button>
            <span className="grow" />
            <NotesActions />
          </header>
          <div className="desk-scroll">
            <Conflicts />
            {s.tree.files.length || s.tree.dirs.length ? <FileTree /> : <p className="muted pad">No notes yet.</p>}
          </div>
        </>
      )}
      {mode === "search" && <SearchScreen />}
      {mode === "tags" && <Tags />}
      <nav className="desk-icons">
        <Tool icon="files" label="Notes" on={mode === "files"} run={() => show("files")} />
        <Tool icon="search" label="Search (Ctrl+Shift+F)" on={mode === "search"} run={() => show("search")} />
        <Tool icon="tag" label="Tags" on={mode === "tags"} run={() => show("tags")} />
        <span className="grow" />
        <Tool icon="today" label="Today's note" run={() => void s.daily()} />
        <Tool icon="graph" label="Graph (Ctrl+G)" run={() => s.setOverlay({ kind: "graph" })} />
        <Tool icon="trash" label="Trash" run={() => s.setOverlay({ kind: "trash" })} />
        <Tool icon="cmd" label="Commands (Ctrl+K)" run={() => s.setOverlay({ kind: "palette" })} />
      </nav>
    </aside>
  );
}

function Conflicts() {
  const s = useStore();
  if (!s.conflicts.length) return null;
  return (
    <button className="conflict-bar" onClick={() => s.setOverlay({ kind: "compare", copy: s.conflicts[0] })}>
      <Icon name="warn" size={18} />
      {s.conflicts.length} conflict{s.conflicts.length === 1 ? "" : "s"}: review
    </button>
  );
}

function Tags() {
  const s = useStore();
  const tags = useTags();
  return (
    <>
      <header className="desk-head">
        <h2>Tags</h2>
      </header>
      <div className="desk-scroll">
        {tags.map(([t, n]) => (
          <button key={t} className="desk-row" onClick={() => s.browse("search", t)}>
            <span className="name">{t}</span>
            <span className="muted small">{n}</span>
          </button>
        ))}
        {!tags.length && <p className="muted pad">No tags yet. Write #something in a note.</p>}
      </div>
    </>
  );
}

// ------------------------------------------------------------------- middle

export function Tabs() {
  const s = useStore();
  return (
    <div className="desk-tabs">
      <Tool icon="side" label={`${s.settings.side ? "Hide" : "Show"} the sidebar (Ctrl+\\)`} run={() => s.setSettings({ side: !s.settings.side })} />
      <div className="tab-strip" role="tablist">
        {s.tabs.map((p) => (
          <div key={p} className={"desk-tab" + (p === s.open ? " on" : "")} title={p.replace(/\.md$/, "")} onAuxClick={(e) => e.button === 1 && void s.closeTab(p)}>
            <button role="tab" aria-selected={p === s.open} className="name" onClick={() => p !== s.open && void s.openNote(p)}>
              {leaf(p)}
            </button>
            <button className="close" onClick={() => void s.closeTab(p)} aria-label={`Close ${leaf(p)}`} title={p === s.open ? "Close (Alt+W)" : "Close"}>
              <Icon name="close" size={14} />
            </button>
          </div>
        ))}
        <Tool icon="plus" label="New note (Alt+N)" run={() => void s.newNote()} />
      </div>
      <Tool icon="panel" label={`${s.settings.panel ? "Hide" : "Show"} links and outline (Ctrl+Shift+L)`} run={() => s.setSettings({ panel: !s.settings.panel })} />
    </div>
  );
}

/** What stands above the note: the way back, where it is, and how it is shown. */
export function Head({ children, onMore }: { children: React.ReactNode; onMore: () => void }) {
  const s = useStore();
  const { view } = s.settings;
  return (
    <header className="desk-title">
      <Tool icon="back" label="Back" run={s.back} disabled={!s.canBack} />
      <Tool icon="fwd" label="Forward" run={s.forward} disabled={!s.canForward} />
      {children}
      <Tool icon="beside" label="Preview beside the editor (Ctrl+E)" on={view === "beside"} run={() => s.setSettings({ view: view === "beside" ? "edit" : "beside" })} />
      <Tool icon="eye" label="Reading view (Ctrl+Shift+E)" on={view === "read"} run={() => s.setSettings({ view: view === "read" ? "edit" : "read" })} />
      <Tool icon="more" label="More" run={onMore} />
    </header>
  );
}

/** The rendered note, beside the editor or instead of it. */
export function Reading({ path }: { path: string }) {
  const s = useStore();
  const text = useLive();
  const html = useMemo(() => render(text), [text]);
  const click = (e: React.MouseEvent) => {
    const el = e.target as HTMLElement;
    const task = el.closest<HTMLElement>("input[data-task]");
    if (task) {
      // The text changes, and the new preview shows it.
      e.preventDefault();
      window.dispatchEvent(new CustomEvent("emerald:replace", { detail: toggleTask(liveText(), Number(task.dataset.task)) }));
      return;
    }
    const a = el.closest<HTMLElement>("a");
    if (a?.dataset.target) void s.openLink(path, a.dataset.target);
    else if (a?.dataset.tag) s.browse("search", a.dataset.tag);
    else if (a?.dataset.href) window.dispatchEvent(new CustomEvent("emerald:href", { detail: a.dataset.href }));
  };
  return (
    <div className={"desk-reading" + (s.settings.readable ? " readable" : "")} onClick={click}>
      <article className="preview" dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}

/** Shown while no note is open. */
export function Start() {
  const s = useStore();
  const recent = s.recent.filter((p) => s.notes.includes(p)).slice(0, 5);
  return (
    <main className="desk-start">
      <Empty icon="note" title="No note is open">
        <div className="row gap center">
          <button className="primary" onClick={() => s.newNote()}>
            New note
          </button>
          <button onClick={() => void s.daily()}>Today's note</button>
        </div>
        {recent.length > 0 && (
          <div className="desk-recent">
            <h4 className="muted">Opened lately</h4>
            {recent.map((p) => (
              <button key={p} className="desk-row" onClick={() => s.openNote(p)}>
                <Icon name="note" size={16} />
                <span className="name">{leaf(p)}</span>
                <span className="muted small">{folderOf(p).slice(0, -1)}</span>
              </button>
            ))}
          </div>
        )}
      </Empty>
    </main>
  );
}

// ------------------------------------------------------------------- right

export function Panel() {
  const s = useStore();
  if (!s.settings.panel || !s.open) return null;
  return <Links key={s.open} path={s.open} />;
}

function Links({ path }: { path: string }) {
  const s = useStore();
  const [tab, setTab] = useState<"links" | "outline">("links");
  const [back, setBack] = useState<Backlink[] | null>(null);
  const [outline, setOutline] = useState<Heading[] | null>(null);
  const meta = s.index.find((n) => n.path === path);
  const from = useMemo(
    () =>
      s.index
        .filter((n) => n.path !== path && n.links.includes(path))
        .map((n) => n.path)
        .join("\n"),
    [s.index, path],
  );
  // The sentences around the links; who links here is known from the list already.
  useEffect(() => {
    let old = false;
    if (!from) setBack([]);
    else
      api.backlinks(path).then(
        (b) => old || setBack(b),
        () => undefined,
      );
    return () => {
      old = true;
    };
  }, [path, from]);
  // `meta` is a new one after each save.
  useEffect(() => {
    // Not in the list: just renamed or removed.
    if (!meta) return;
    let old = false;
    api.outline(path).then(
      (h) => old || setOutline(h),
      () => undefined,
    );
    return () => {
      old = true;
    };
  }, [path, meta]);
  const to = meta?.links ?? [];
  return (
    <aside className="desk-panel">
      <header className="desk-head">
        <div className="segmented">
          <button className={tab === "links" ? "on" : ""} onClick={() => setTab("links")}>
            Links {(back?.length ?? 0) + to.length || ""}
          </button>
          <button className={tab === "outline" ? "on" : ""} onClick={() => setTab("outline")}>
            Outline
          </button>
        </div>
        <span className="grow" />
        <Tool icon="close" label="Hide links and outline (Ctrl+Shift+L)" run={() => s.setSettings({ panel: false })} />
      </header>
      <div className="desk-scroll">
        {tab === "links" && (
          <>
            <h4>Linked from ({back?.length ?? "…"})</h4>
            {back?.map((b) => (
              <button key={b.from} className="desk-link" onClick={() => s.openNote(b.from)}>
                <span>{leaf(b.from)}</span>
                {b.context && <span className="muted small">{b.context}</span>}
              </button>
            ))}
            {back?.length === 0 && <p className="muted small">No other note links here yet.</p>}
            <h4>Links to ({to.length})</h4>
            {to.map((l) => (
              <button key={l} className={"desk-link to" + (s.notes.includes(l) ? "" : " missing")} title={s.notes.includes(l) ? l : "Not written yet"} onClick={() => s.openNote(l)}>
                <span>{leaf(l)}</span>
              </button>
            ))}
            {to.length === 0 && <p className="muted small">Type [[ in the note to add a link.</p>}
          </>
        )}
        {tab === "outline" &&
          (outline?.length ? (
            outline.map((h) => (
              <button key={h.line} className="desk-link" style={{ paddingLeft: 8 + (h.level - 1) * 14 }} onClick={() => s.openNote(path, { line: h.line })}>
                <span>{h.text}</span>
              </button>
            ))
          ) : (
            <p className="muted small">No headings in this note.</p>
          ))}
      </div>
    </aside>
  );
}

// ------------------------------------------------------------------- bottom

export function Status() {
  const s = useStore();
  const leave = useLeave();
  const [vaults, setVaults] = useState(false);
  const { state, message } = s.sync;
  return (
    <footer className="desk-status">
      <Tool icon="settings" label="Settings" run={() => s.setOverlay({ kind: "settings" })} />
      <button className="desk-vault" onClick={() => setVaults(true)} title="Switch vault">
        {s.vault} <Icon name="chev" size={14} className="rot90" />
      </button>
      <span className="muted">
        {s.notes.length} note{s.notes.length === 1 ? "" : "s"}
      </span>
      <span className="grow" />
      {s.open && <Count />}
      <button className={"sync-status " + state} title={message || "Check for changes"} onClick={() => void s.syncNow()}>
        <span className="dot" />
        {state === "error" ? "Can't reach the server" : state === "syncing" ? "Checking…" : "Connected"}
      </button>
      <Tool icon="leave" label="Sign out" run={() => void leave(true)} />
      {vaults && (
        <ActionSheet title="Vaults" onClose={() => setVaults(false)} actions={s.view.vaults.map((v) => ({ icon: v.name === s.vault ? "check" : "vault", label: v.name, run: () => v.name !== s.vault && void s.switchVault(v.name) }))} />
      )}
    </footer>
  );
}

function Count() {
  const text = useLive();
  const words = useMemo(() => text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0, [text]);
  return (
    <span className="muted desk-count">
      {words} word{words === 1 ? "" : "s"} · {[...text].length} characters
    </span>
  );
}

// ------------------------------------------------------------------- keys

/** The desktop app's shortcuts. The browser keeps Ctrl+N and Ctrl+W for itself, so new note and
 *  close tab are on Alt. */
export function Keys() {
  const s = useStore();
  const ui = useUI();
  useEffect(() => {
    const view = (v: "beside" | "read") => s.setSettings({ view: s.settings.view === v ? "edit" : v });
    const act = (e: KeyboardEvent): (() => unknown) | null => {
      const key = e.key.toLowerCase();
      const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
      // AltGr writes characters on many keyboards; it arrives as Ctrl+Alt.
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        if (e.code === "KeyN") return () => s.newNote();
        if (e.code === "KeyW") return () => (s.open ? s.closeTab(s.open) : undefined);
        return null;
      }
      if (mod && e.shiftKey) {
        if (key === "f") return () => s.browse("search", "");
        if (key === "e") return () => view("read");
        if (key === "l") return () => s.setSettings({ panel: !s.settings.panel });
        return null;
      }
      if (!mod) return null;
      if (key === "p" || key === "k") return () => s.setOverlay({ kind: "palette" });
      if (key === "o") return () => s.browse("search", "");
      if (key === "e") return () => view("beside");
      if (key === "g") return () => s.setOverlay({ kind: "graph" });
      if (key === "s") return () => void s.flush.current().then((ok) => ok && s.open && ui.toast("Saved. Emerald also saves while you type."));
      if (e.code === "Backslash" || key === "\\") return () => s.setSettings({ side: !s.settings.side });
      return null;
    };
    const h = (e: KeyboardEvent) => {
      const over = document.querySelector(".scrim, .menu-scrim, .desk > .page, .palette, .graph");
      if (e.key === "Escape" && over && !e.defaultPrevented) {
        e.preventDefault();
        goBack();
        return;
      }
      const run = act(e);
      if (!run) return;
      e.preventDefault();
      // A question on screen wants its answer first.
      if (!document.querySelector(".scrim, .menu-scrim, .page.again")) run();
    };
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  });
  return null;
}
