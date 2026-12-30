// The file tree: tap a note to open it, tap a folder to fold it. Long-press either for
// its menu; swipe a row to the left to move it to the Trash.
import { useMemo, useState } from "react";
import { conflictOriginal, isNote, leaf, stem, type FileInfo } from "../api";
import { useLongPress, useSwipeRow } from "../gestures";
import { Icon } from "../icons";
import { storage } from "../storage";
import { isWide } from "../wide";
import { useStore } from "../store";
import { ActionSheet, Sheet, useUI, type Action } from "../ui";

interface Node {
  name: string;
  path: string;
  dir: boolean;
  file?: FileInfo;
  children: Node[];
  /** Newest change inside, for sorting folders by date. */
  modified: number;
  created: number;
}

function build(files: FileInfo[], dirs: string[], sort: string): Node {
  const root: Node = { name: "", path: "", dir: true, children: [], modified: 0, created: 0 };
  const folder = (path: string): Node => {
    if (!path) return root;
    const parent = folder(path.slice(0, path.slice(0, -1).lastIndexOf("/") + 1));
    let n = parent.children.find((c) => c.dir && c.path === path);
    if (!n) {
      n = { name: path.slice(0, -1).split("/").pop()!, path, dir: true, children: [], modified: 0, created: 0 };
      parent.children.push(n);
    }
    return n;
  };
  for (const d of dirs) folder(d);
  for (const f of files) {
    const i = f.path.lastIndexOf("/");
    const parent = folder(f.path.slice(0, i + 1));
    parent.children.push({ name: f.path.slice(i + 1), path: f.path, dir: false, file: f, children: [], modified: f.modified, created: f.created });
  }
  const order = (n: Node) => {
    n.children.forEach(order);
    if (n.dir && n.children.length) {
      n.modified = Math.max(...n.children.map((c) => c.modified));
      n.created = Math.max(...n.children.map((c) => c.created));
    }
    n.children.sort((a, b) => {
      if (a.dir !== b.dir) return a.dir ? -1 : 1;
      if (sort === "modified") return b.modified - a.modified;
      if (sort === "created") return b.created - a.created;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
    });
  };
  order(root);
  return root;
}

export function FileTree() {
  const s = useStore();
  const key = `emerald.folded.${s.vault}`;
  const [folded, setFolded] = useState<Set<string>>(() => new Set(JSON.parse(storage.getItem(key) ?? "[]")));
  const [menu, setMenu] = useState<Node | null>(null);
  const [moving, setMoving] = useState<Node | null>(null);
  const tree = useMemo(() => build(s.tree.files, s.tree.dirs, s.settings.sort), [s.tree, s.settings.sort]);
  const toggle = (p: string) =>
    setFolded((f) => {
      const n = new Set(f);
      if (n.has(p)) n.delete(p);
      else n.add(p);
      storage.setItem(key, JSON.stringify([...n]));
      return n;
    });

  const rows: Array<{ node: Node; depth: number }> = [];
  const walk = (n: Node, depth: number) => {
    for (const c of n.children) {
      rows.push({ node: c, depth });
      if (c.dir && !folded.has(c.path)) walk(c, depth + 1);
    }
  };
  walk(tree, 0);

  const actions = (n: Node): Action[] =>
    n.dir
      ? [
          { icon: "plus", label: "New note here", run: () => s.newNote(n.path) },
          { icon: "folderPlus", label: "New folder here", run: () => s.newFolder(n.path) },
          { icon: "rename", label: "Rename", run: () => s.rename(n.path) },
          { icon: "move", label: "Move to folder", run: () => setMoving(n) },
          { icon: "trash", label: "Move to Trash", danger: true, run: () => s.remove(n.path) },
        ]
      : [
          ...(isNote(n.path) ? [{ icon: "note" as const, label: "Open", run: () => s.openNote(n.path) }] : []),
          { icon: "rename", label: "Rename", run: () => s.rename(n.path) },
          { icon: "move", label: "Move to folder", run: () => setMoving(n) },
          ...(isNote(n.path)
            ? [
                { icon: "duplicate" as const, label: "Duplicate", run: () => s.duplicate(n.path) },
                { icon: "link" as const, label: "Copy link", run: () => s.copyLink(n.path) },
              ]
            : []),
          { icon: "trash", label: "Move to Trash", danger: true, run: () => s.remove(n.path) },
        ];

  // On a computer, notes and folders are dragged to where they belong.
  const wide = isWide();
  const [over, setOver] = useState<string | null>(null);
  const drop = (folder: string) => ({
    onDragOver: (e: React.DragEvent) => {
      if (dragged === null) return;
      e.stopPropagation();
      // Not a folder into itself.
      if (dragged.endsWith("/") && folder.startsWith(dragged)) return setOver(null);
      e.preventDefault();
      setOver(folder);
    },
    onDragLeave: () => setOver((o) => (o === folder ? null : o)),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const p = dragged;
      dragged = null;
      setOver(null);
      if (p !== null && parentOf(p) !== folder) void s.move(p, folder);
    },
  });

  return (
    <div className={"tree" + (over === "" ? " drop" : "")} {...(wide ? drop("") : {})}>
      {rows.map(({ node, depth }) => (
        <Row
          key={node.path}
          node={node}
          depth={depth}
          open={!folded.has(node.path)}
          active={node.path === s.open}
          onTap={() => (node.dir ? toggle(node.path) : s.openNote(node.path))}
          onMenu={() => setMenu(node)}
          drag={wide ? { ...drop(node.dir ? node.path : parentOf(node.path)), draggable: true, onDragStart: () => (dragged = node.path), onDragEnd: () => ((dragged = null), setOver(null)) } : undefined}
          drop={node.dir && over === node.path}
        />
      ))}
      {menu && <ActionSheet title={menu.dir ? stem(menu.path).replace(/\/$/, "") : stem(menu.path)} actions={actions(menu)} onClose={() => setMenu(null)} />}
      {moving && <MovePicker path={moving.path} onClose={() => setMoving(null)} />}
    </div>
  );
}

/** What is being dragged. */
let dragged: string | null = null;
const parentOf = (p: string) => p.replace(/\/$/, "").replace(/[^/]*$/, "");

function Row({ node, depth, open, active, onTap, onMenu, drag, drop }: { node: Node; depth: number; open: boolean; active: boolean; onTap: () => void; onMenu: () => void; drag?: React.HTMLAttributes<HTMLElement>; drop: boolean }) {
  const s = useStore();
  const ui = useUI();
  const swipe = useSwipeRow(() => s.remove(node.path));
  const press = useLongPress(
    () => {
      // The menu is open: the same finger sliding left must not trash the note as well.
      swipe.onPointerCancel();
      onMenu();
    },
    () => {
      if (!node.dir && !isNote(node.path)) ui.toast("Attachments open on a computer for now");
      else onTap();
    },
  );
  const conflict = conflictOriginal(node.path) !== null;
  // The two handler sets share pointer events; run both.
  const handlers = {
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      press.onPointerDown(e);
      swipe.onPointerDown(e);
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
      press.onPointerMove(e);
      swipe.onPointerMove(e);
    },
    onPointerUp: () => {
      press.onPointerUp();
      swipe.onPointerUp();
    },
    onPointerCancel: () => {
      press.onPointerCancel();
      swipe.onPointerCancel();
    },
    onContextMenu: press.onContextMenu,
  };
  return (
    <div className="row-wrap">
      <div className="row-behind">
        <Icon name="trash" />
      </div>
      <div className={"tree-row" + (active ? " active" : "") + (node.dir ? " dir" : "") + (!node.dir && !isNote(node.path) ? " attachment" : "") + (conflict ? " conflict" : "") + (drop ? " drop" : "")} style={{ paddingLeft: 12 + depth * 16 }} {...handlers} {...drag} {...(drag ? { tabIndex: 0, role: "button", onKeyDown: (e) => e.key === "Enter" && onTap() } : {})}>
        {node.dir ? <Icon name="chev" size={14} className={"fold" + (open ? " open" : "")} /> : <span className="fold-space" />}
        <Icon name={node.dir ? "folder" : conflict ? "warn" : "note"} size={18} />
        <span className="name">{node.dir ? node.name : isNote(node.path) ? leaf(node.path) : node.name}</span>
      </div>
    </div>
  );
}

/** Pick the folder to move a note or folder into. */
export function MovePicker({ path, onClose }: { path: string; onClose: () => void }) {
  const s = useStore();
  const here = path.endsWith("/") ? path.slice(0, path.slice(0, -1).lastIndexOf("/") + 1) : path.slice(0, path.lastIndexOf("/") + 1);
  const targets = ["", ...s.tree.dirs].filter((d) => d !== here && !(path.endsWith("/") && d.startsWith(path)));
  return (
    <Sheet title={`Move ${path.endsWith("/") ? leaf(path.slice(0, -1)) : leaf(path)} to`} onClose={onClose}>
      <div className="list">
        {targets.map((d) => (
          <button
            key={d}
            className="folder-row"
            onClick={() => {
              onClose();
              void s.move(path, d);
            }}
          >
            <Icon name="folder" size={18} />
            <span style={{ paddingLeft: (d.split("/").length - 2) * 14 }}>{d ? d.slice(0, -1) : "Top level"}</span>
          </button>
        ))}
      </div>
    </Sheet>
  );
}
