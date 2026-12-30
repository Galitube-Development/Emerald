// The open note: top bar (back, title, more), then the live-preview editor and the notes
// it links to. Saves a second after typing stops.
import { useEffect, useRef, useState } from "react";
import { api, badName, errText, folderOf, leaf, WEB } from "../api";
import { useFling } from "../gestures";
import { Icon } from "../icons";
import { setLive } from "../live";
import { useStore } from "../store";
import { useDesk } from "../wide";
import { ActionSheet, Empty, useBack, useUI } from "../ui";
import { MovePicker } from "./FileTree";
import { Editor } from "./Editor";

export function NoteView() {
  const s = useStore();
  const ui = useUI();
  // What the editor opened with, and a number for each time it did; while typing, the newest
  // text lives in `latest`.
  const [shown, setShown] = useState<{ path: string; text: string; n: number } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // Goes up to try loading again.
  const [attempt, setAttempt] = useState(0);
  const [menu, setMenu] = useState(false);
  const [moving, setMoving] = useState(false);
  // The top app bar takes a tonal colour once the note scrolls under it (M3).
  const [scrolled, setScrolled] = useState(false);
  const dirty = useRef(false);
  const timer = useRef(0);
  const latest = useRef<{ path: string | null; text: () => string }>({ path: null, text: () => "" });

  const store = useRef(s);
  store.current = s;
  const opens = useRef(0);
  const reloaded = useRef(s.reload);
  // A failed save was already reported; trying again quietly.
  const told = useRef(false);

  const write = async (asked: boolean): Promise<boolean> => {
    await store.current.renaming.current;
    clearTimeout(timer.current);
    const { path } = latest.current;
    if (!dirty.current || !path) return true;
    const text = latest.current.text();
    dirty.current = false;
    try {
      await api.write(path, text);
      told.current = false;
      store.current.saved(path);
      return true;
    } catch (e) {
      dirty.current = true;
      if (asked || !told.current) ui.error(e);
      told.current = true;
      // In a browser the connection may be back in a moment.
      if (WEB) timer.current = window.setTimeout(() => void save(false), 5000);
      return false;
    }
  };
  // One at a time, and never while the note is being loaded again.
  const busy = useRef<Promise<unknown>>(Promise.resolve());
  const line = <T,>(job: () => Promise<T>): Promise<T> => {
    const p = busy.current.then(job);
    busy.current = p.catch(() => undefined);
    return p;
  };
  const save = (asked: boolean) => line(() => write(asked));
  s.flush.current = () => save(true);
  s.moved.current = (map) => {
    const { path } = latest.current;
    if (!path) return;
    latest.current = { ...latest.current, path: map(path) };
    setShown((x) => x && { ...x, path: map(x.path) });
  };
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      s.flush.current = async () => true;
      s.moved.current = () => undefined;
    },
    [],
  );

  // Load the note when it opens, or when sync changed it on disk.
  useEffect(() => {
    const path = s.open;
    if (!path) return;
    // Only renamed: the editor keeps its text, cursor and undo steps.
    if (latest.current.path === path && reloaded.current === s.reload) return;
    // The editor of the note before is gone. Going back to it loads it afresh.
    const before = latest.current;
    if (before.path !== path) {
      latest.current = { path: null, text: () => "" };
      if (dirty.current && before.path) line(() => api.write(before.path!, before.text())).catch(ui.error);
      dirty.current = false;
    }
    let gone = false;
    const load = async () => {
      for (;;) {
        if (gone) return;
        // Unsaved typing in a note that sync just replaced: keep it as a conflict copy so
        // neither version is lost.
        if (dirty.current && latest.current.path === path) {
          dirty.current = false;
          try {
            await api.keepCopy(path, latest.current.text());
          } catch (e) {
            dirty.current = true;
            throw e;
          }
          void store.current.refresh();
        }
        const text = await api.open(path);
        if (gone) return;
        // Typed on in the meantime: that belongs in the copy too.
        if (dirty.current && latest.current.path === path) continue;
        clearTimeout(timer.current);
        dirty.current = false;
        api.opened(path);
        latest.current = { path, text: () => text };
        setLive(latest.current.text, true);
        reloaded.current = s.reload;
        setShown({ path, text, n: ++opens.current });
        return;
      }
    };
    setProblem(null);
    void line(load).catch((e) => {
      if (gone) return;
      // The older version stays in the editor until the new one can be loaded.
      if (latest.current.path !== path) setProblem(errText(e));
      else if (WEB) timer.current = window.setTimeout(() => setAttempt((n) => n + 1), 5000);
      else ui.error(e);
    });
    return () => {
      gone = true;
    };
  }, [s.open, s.reload, attempt]);

  // Closing the tab too early would lose what was just typed.
  useEffect(() => {
    if (!WEB) return;
    const h = (e: BeforeUnloadEvent) => {
      if (!dirty.current) return;
      e.preventDefault();
      void save(false);
    };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, []);

  // Android's back button: back along the notes followed from here, then to the home screen.
  useBack(!!s.open && !s.overlay, () => (s.canBack ? s.back() : void s.closeNote()));

  // No state change while typing: the editor holds the text, so the note view doesn't
  // render again on every keystroke.
  const change = (n: number, t: () => string) => {
    // From an editor that a newer version just replaced.
    if (n !== opens.current) return;
    latest.current = { ...latest.current, text: t };
    setLive(t);
    dirty.current = true;
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void save(false), 1000);
  };

  const fling = useFling(s.canForward ? s.forward : undefined, s.canBack ? s.back : () => s.browse("notes"));
  const D = useDesk();
  if (!s.open || shown?.path !== s.open) {
    return (
      <main className="note">
        {!D && <TopBar title={null} onMore={() => undefined} />}
        {problem && (
          <Empty icon="warn" title="This note couldn't be opened">
            <p className="muted">{problem}</p>
            <button className="primary" onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </button>
          </Empty>
        )}
      </main>
    );
  }

  const path = s.open;
  const meta = s.index.find((n) => n.path === path);
  return (
    <main className={"note" + (scrolled ? " scrolled" : "") + (D ? ` view-${s.settings.view}` : "")}>
      {D ? (
        <D.Head onMore={() => setMenu(true)}>
          <Title path={path} />
        </D.Head>
      ) : (
        <TopBar title={path} onMore={() => setMenu(true)} />
      )}
      <div className={"note-scroll" + (s.settings.readable ? " readable" : "")} onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 4)} {...fling}>
        <Editor key={shown.n} path={path} text={shown.text} onChange={(t) => change(shown.n, t)} mono={s.settings.monoEditor} />
        {meta && meta.links.length > 0 && (
          <div className="link-chips">
            {meta.links.map((l) => (
              <button key={l} className={"chip" + (s.notes.includes(l) ? "" : " missing")} onClick={() => s.openNote(l)}>
                <Icon name="link" size={14} /> {leaf(l)}
              </button>
            ))}
          </div>
        )}
      </div>
      {D && s.settings.view !== "edit" && <D.Reading path={path} />}
      {menu && (
        <ActionSheet
          title={leaf(path)}
          onClose={() => setMenu(false)}
          actions={[
            { icon: "link", label: "Links, backlinks and outline", run: () => s.setOverlay({ kind: "links" }) },
            { icon: "copy", label: "Copy link to this note", run: () => s.copyLink(path) },
            { icon: "rename", label: "Rename", run: s.editTitle },
            { icon: "move", label: "Move to folder", run: () => setMoving(true) },
            { icon: "duplicate", label: "Duplicate", run: () => s.duplicate(path) },
            { icon: "graph", label: "Graph", run: () => s.setOverlay({ kind: "graph" }) },
            { icon: "trash", label: "Move to Trash", danger: true, run: () => s.remove(path) },
          ]}
        />
      )}
      {moving && <MovePicker path={path} onClose={() => setMoving(false)} />}
    </main>
  );
}

function TopBar({ title, onMore }: { title: string | null; onMore: () => void }) {
  const s = useStore();
  return (
    <header className="topbar">
      {/* Back along the notes followed from here, then to the home level. */}
      <button className="icon-btn" onClick={() => (s.canBack ? s.back() : void s.closeNote())} aria-label={s.canBack ? "Back" : "Close note"}>
        <Icon name="back" />
      </button>
      <div className="title-area">{title && <Title path={title} />}</div>
      {title && (
        <button className="icon-btn" onClick={onMore} aria-label="More">
          <Icon name="more" />
        </button>
      )}
      {s.sync.state === "error" && <span className="sync-dot error" title={s.sync.message} />}
    </header>
  );
}

/** The note's folder and name. Tap the name to rename the note. */
function Title({ path }: { path: string }) {
  const s = useStore();
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState(leaf(path));
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => setV(leaf(path)), [path]);
  // A new note (or Rename) asks for the title; it may ask before this title exists, so
  // the request waits in the store until here.
  useEffect(() => {
    if (!s.titlePending) return;
    s.takeTitle();
    setEditing(true);
  }, [s.titlePending, path]);
  useEffect(() => {
    if (editing) requestAnimationFrame(() => input.current?.select());
  }, [editing]);
  const committing = useRef(false);
  useEffect(() => {
    if (editing) committing.current = false;
  }, [editing]);
  const commit = async (next?: boolean) => {
    // Enter commits, then the field's blur would commit again.
    if (committing.current) return;
    committing.current = true;
    setEditing(false);
    // Enter moves on to the text, as in a new document.
    if (next) requestAnimationFrame(() => window.dispatchEvent(new CustomEvent("emerald:focus-editor", { detail: "end" })));
    const name = v.trim();
    if (!name || name === leaf(path) || badName(name) || name.includes("/")) return setV(leaf(path));
    if (!(await s.renameTo(path, `${folderOf(path)}${name}.md`))) setV(leaf(path));
  };
  const folder = folderOf(path);
  return (
    <div className="title">
      {folder && <div className="crumb">{folder.slice(0, -1).replace(/\//g, " › ")}</div>}
      {editing ? (
        <input
          ref={input}
          value={v}
          onChange={(e) => setV(e.target.value)}
          onBlur={() => void commit()}
          enterKeyHint="next"
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void commit(true);
            }
            if (e.key === "Escape") {
              setV(leaf(path));
              setEditing(false);
            }
          }}
        />
      ) : (
        <button className="name" onClick={() => setEditing(true)}>
          {leaf(path)}
        </button>
      )}
    </div>
  );
}
