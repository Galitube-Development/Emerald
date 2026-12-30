// The web app's connection to the person's own server. It answers the same commands as the
// phone's Rust side (see api.ts), but every note is read from and written to the server; the
// notes and what is known about them only ever live in this tab's memory.
import { conflictName, conflictOriginal } from "../conflict.ts";
import { PRIVATE, type Fetch } from "./address.ts";

export interface Account {
  /** Signed in with the server's token or a device PIN, not as a guest. */
  owner: boolean;
  /** The guest's name. */
  name: string | null;
  kept: boolean;
  version: string;
  /** `""` is the server's main vault. */
  vaults: Array<{ name: string; notes: number }>;
}
export type Key = { token: string } | { code: string };

export class Problem extends Error {
  /** The HTTP status; 0 when the server couldn't be reached. */
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** One open vault. Commands keep the one they started with, also when another opens meanwhile. */
class Room {
  vault: string;
  label: string;
  /** The change token up to which this tab knows the vault, and how many of the changes since
   *  then it made itself. */
  token = "";
  own = 0;
  /** The version of each note the editor's text was made from. Only opening a note and saving
   *  it set this: any other reading would let the next save overwrite a newer version. */
  base = new Map<string, string>();
  /** The versions Compare is showing. */
  seen = new Map<string, string>();
  /** Notes that changed elsewhere while the editor still shows the older text: what is typed
   *  until it reloads belongs in this conflict copy. */
  copies = new Map<string, string>();
  /** Texts on their way to the server, in case the answer gets lost. */
  sent = new Map<string, string>();
  /** Read for the editor, which doesn't show it yet. */
  opening: { path: string; hash: string } | null = null;
  /** The note in the editor. */
  current: string | null = null;
  over = new AbortController();
  constructor(vault: string, label: string) {
    this.vault = vault;
    this.label = label;
  }
  /** Note names moved along with a rename. */
  moved(from: string, to: string) {
    const map = (p: string) => (p === from ? to : from.endsWith("/") && p.startsWith(from) ? to + p.slice(from.length) : p);
    for (const m of [this.base, this.seen, this.copies, this.sent]) {
      const all = [...m];
      m.clear();
      for (const [k, v] of all) m.set(map(k), v);
    }
    if (this.current !== null) this.current = map(this.current);
  }
}

type Args = Record<string, unknown>;
interface Options {
  fetch: Fetch;
  /** The person's date, `2026-12-02`; the server may be in another time zone. */
  today: () => string;
  /** The page is in the background and may be closed any moment. */
  hidden: () => boolean;
  wait: (ms: number) => Promise<void>;
}

const MAIN = "Main vault";
const sha256 = async (text: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))), (b) => b.toString(16).padStart(2, "0")).join("");

export class Remote {
  server = "";
  session = "";
  account: Account | null = null;
  private room: Room | null = null;
  private o: Options;
  private queue: Promise<unknown> = Promise.resolve();
  private listeners = new Map<string, Set<(payload: unknown) => void>>();
  /** Set while the session has ended and the person hasn't signed in again. */
  private out: { promise: Promise<void>; done: () => void } | null = null;
  private woken: () => void = () => undefined;

  constructor(o: Options) {
    this.o = o;
  }

  // ----------------------------------------------------------------- signing in

  async login(server: string, key: Key, stay: boolean, browser: string): Promise<Account> {
    const r = (await this.ask(server, "/web/login", { ...key, stay, browser }, {})) as Account & { session: string };
    await this.enter(server, r.session, r);
    return r;
  }
  /** Go on with a saved session. */
  async resume(server: string, session: string): Promise<Account> {
    const r = (await this.ask(server, "/web/vaults", {}, { session })) as Account;
    await this.enter(server, session, r);
    return r;
  }
  private async enter(server: string, session: string, account: Account) {
    const { room } = this;
    // Signing in again over unsaved text: it must go back to where it came from.
    if (room && (server !== this.server || !account.vaults.some((v) => v.name === room.vault))) {
      await this.ask(server, "/web/logout", {}, { session }).catch(() => undefined);
      throw new Problem(`This login doesn't open "${room.label}"`, 403);
    }
    this.server = server;
    this.session = session;
    this.account = account;
    this.out?.done();
    this.out = null;
  }
  /** `at`: a saved login that couldn't be resumed. */
  async logout(at: { server: string; session: string } = this) {
    const { server, session } = at;
    this.room?.over.abort();
    this.room = null;
    this.account = null;
    this.session = "";
    this.out?.done();
    this.out = null;
    if (session) await this.ask(server, "/web/logout", {}, { session, keepalive: true }).catch(() => undefined);
  }

  // ----------------------------------------------------------------- requests

  private async ask(server: string, path: string, body: unknown, o: { session?: string; ms?: number; keepalive?: boolean; signal?: AbortSignal }): Promise<unknown> {
    const headers: Record<string, string> = {};
    if (o.session) headers.authorization = `Bearer ${o.session}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const signals = [AbortSignal.timeout(o.ms ?? 30_000)];
    if (o.signal) signals.push(o.signal);
    let r: Response;
    let text: string;
    try {
      r = await this.o.fetch(server + path, {
        ...PRIVATE,
        method: body === undefined ? "GET" : "POST",
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        keepalive: o.keepalive,
        signal: AbortSignal.any(signals),
      });
      text = await r.text();
    } catch {
      throw new Problem("Your server can't be reached", 0);
    }
    if (r.status === 401 && o.session) {
      this.ended(o.session);
      throw new Problem("You are signed out. Sign in again", 401);
    }
    const kind = r.headers.get("content-type") ?? "";
    // A proxy in front of the server answers with a whole page.
    if (!r.ok) throw new Problem(kind.startsWith("text/plain") && text && text.length < 500 ? text : `The server answered with an error (${r.status})`, r.status);
    if (!kind.startsWith("application/json")) return text;
    return JSON.parse(text);
  }
  private ended(session: string) {
    // A late answer to the session before this one says nothing about it.
    if (session !== this.session || this.out || !this.account) return;
    let done = () => undefined as void;
    const promise = new Promise<void>((r) => (done = r));
    this.out = { promise, done };
    this.emit("signed-out", null);
  }
  private command(room: Room, name: string, args: Args = {}): Promise<unknown> {
    // The browser finishes a small request even when the tab closes.
    const keepalive = name === "write" && this.o.hidden() && String(args.text).length < 15_000;
    return this.ask(this.server, `/web/${name}`, { vault: room.vault, ...args }, { session: this.session, keepalive });
  }
  private async changes(room: Room, after: string, ms: number): Promise<string> {
    const scope = room.vault ? `/vaults/${encodeURIComponent(room.vault)}` : "";
    return String(await this.ask(this.server, `${scope}/changes?after=${encodeURIComponent(after)}`, undefined, { session: this.session, ms, signal: room.over.signal }));
  }
  /** One after the other: saves, renames and checks must not overtake each other. */
  private line<T>(job: () => Promise<T>): Promise<T> {
    const p = this.queue.then(job);
    this.queue = p.catch(() => undefined);
    return p;
  }

  // ----------------------------------------------------------------- events

  on(name: string, cb: (payload: unknown) => void): () => void {
    const all = this.listeners.get(name) ?? new Set();
    this.listeners.set(name, all.add(cb));
    return () => void all.delete(cb);
  }
  private emit(name: string, payload: unknown) {
    for (const cb of [...(this.listeners.get(name) ?? [])]) cb(payload);
  }
  private synced(room: Room, r: { received?: number; conflicts?: number; receivedFiles?: string[] }) {
    if (this.room === room) this.emit("synced", { ...this.result(room), ...r });
  }
  private result(room: Room) {
    return { vault: room.label, message: "Up to date", sent: 0, received: 0, conflicts: 0, receivedFiles: [] as string[], skipped: [] as string[] };
  }

  // ----------------------------------------------------------------- commands

  /** The name shown for a vault; the main vault has none on the server. */
  label(vault: string): string {
    if (vault) return vault;
    return this.account?.vaults.some((v) => v.name === MAIN) ? `${MAIN} (server)` : MAIN;
  }

  async invoke(cmd: string, args: Args = {}): Promise<unknown> {
    const a = args as Record<string, string>;
    switch (cmd) {
      case "app_state":
        return {
          vaults: (this.account?.vaults ?? []).map((v) => ({ name: this.label(v.name), notes: v.notes, server: this.server, serverVault: v.name || null })),
          current: this.room?.label ?? null,
          version: this.account?.version ?? "",
          channel: "Stable",
        };
      case "vault_restore":
        return this.room?.label ?? null;
      case "vault_open": {
        const v = this.account?.vaults.find((v) => this.label(v.name) === a.name);
        if (!v) throw new Problem(`"${a.name}" isn't on this server any more`, 404);
        return this.enterVault(v.name);
      }
      case "opened_file":
      case "widget_tap":
      case "widget_refresh":
      case "update_check":
        return null;
    }
    const room = this.room;
    if (!room) throw new Problem("No vault is open", 0);
    const change = (name: string, args: Args = {}) =>
      this.line(async () => {
        const r = await this.command(room, name, args);
        room.own++;
        return r;
      });
    switch (cmd) {
      case "tree":
      case "index":
      case "trash_list":
        return this.command(room, cmd);
      case "backlinks":
      case "outline":
      case "meta":
        return this.command(room, cmd, { path: a.path });
      case "resolve":
        return this.command(room, cmd, { from: a.from, target: a.target });
      case "search":
        return this.command(room, cmd, { query: a.query });
      case "note_exists":
        return this.command(room, "exists", { path: a.path });
      case "note_read": {
        const r = await this.read(room, a.path);
        room.seen.set(a.path, r.hash);
        return r.text;
      }
      case "note_open":
        return this.line(async () => {
          const r = await this.read(room, a.path);
          room.opening = { path: a.path, hash: r.hash };
          return r.text;
        });
      // Without waiting for anything: nothing may be saved between the editor showing the new
      // version and this.
      case "note_opened": {
        const o = room.opening;
        if (o?.path !== a.path) return null;
        room.base.set(o.path, o.hash);
        room.copies.delete(o.path);
        room.sent.delete(o.path);
        room.current = o.path;
        return null;
      }
      case "note_write":
        return this.line(() => this.write(room, a.path, a.text));
      case "note_keep":
        return this.line(() => {
          const copy = room.copies.get(a.path) ?? conflictName(a.path);
          room.copies.set(a.path, copy);
          return this.write(room, a.path, a.text);
        });
      case "note_create":
        return change("create", { folder: a.folder });
      case "folder_create":
        return change("create_folder", { path: a.path });
      case "rename":
        return this.line(async () => {
          await this.command(room, "rename", { from: a.from, to: a.to });
          room.own++;
          room.moved(a.from, a.to);
        });
      case "duplicate":
      case "trash":
        return change(cmd, { path: a.path });
      case "trash_restore":
      case "trash_delete":
        return change(cmd, { file: a.file });
      case "trash_empty":
        return change(cmd);
      case "daily":
        return change(cmd, { date: this.o.today() });
      case "conflict_resolve":
        return change(cmd, { path: a.copy, text: a.text, base: room.seen.get(conflictOriginal(a.copy) ?? "") ?? "" });
      case "sync_info":
        return { server: this.server, serverVault: room.vault || null };
      case "sync_now":
        await this.line(async () => this.check(room, await this.changes(room, "", 30_000)));
        return this.result(room);
    }
    throw new Problem("This isn't available in the browser", 0);
  }
  private read(room: Room, path: string) {
    return this.command(room, "read", { path }) as Promise<{ text: string; hash: string }>;
  }
  private async write(room: Room, path: string, text: string): Promise<void> {
    const to = room.copies.get(path) ?? path;
    room.sent.set(to, text);
    const r = (await this.command(room, "write", { path: to, text, base: room.base.get(to) ?? "" })) as { hash: string; conflict: string | null; stale: boolean };
    room.sent.delete(to);
    room.own++;
    if (!r.stale) {
      room.base.set(to, r.hash);
      return;
    }
    // Another device was faster. The server kept its version and put this text next to it.
    if (r.conflict) {
      room.copies.set(path, r.conflict);
      room.base.set(r.conflict, await sha256(text));
    }
    this.synced(room, { received: 1, conflicts: r.conflict ? 1 : 0, receivedFiles: [path] });
  }

  // ----------------------------------------------------------------- changes from other devices

  private async enterVault(vault: string) {
    const room = new Room(vault, this.label(vault));
    // Asked before the files are read, so nothing that changes in between is missed.
    room.token = await this.changes(room, "", 30_000);
    this.room?.over.abort();
    this.room = room;
    this.emit("vault", vault);
    void this.watch(room);
  }
  /** Try again now instead of after the pause: the browser is back online. */
  wake() {
    this.woken();
  }
  private async watch(room: Room) {
    let fails = 0;
    while (this.room === room) {
      try {
        const token = await this.changes(room, room.token, 40_000);
        if (token !== room.token) await this.line(() => this.check(room, token));
        if (fails > 1) this.synced(room, {});
        fails = 0;
      } catch (e) {
        if (this.room !== room) return;
        if (this.out) {
          await this.out.promise;
          continue;
        }
        fails++;
        // Once is nothing: a computer that wakes up lost its connections.
        if (fails === 2) this.emit("sync-error", e instanceof Error ? e.message : String(e));
        await Promise.race([this.o.wait(Math.min(30_000, 500 * 2 ** fails)), new Promise<void>((r) => (this.woken = r))]);
      }
    }
  }
  /** The vault is at `token` now. Tell the interface, unless the changes were made here. */
  private async check(room: Room, token: string) {
    const at = (t: string) => {
      const i = t.lastIndexOf("-");
      return { start: t.slice(0, i), n: Number(t.slice(i + 1)) };
    };
    const [was, is] = [at(room.token), at(token)];
    if (token === room.token) return;
    const steps = is.n - was.n;
    if (was.start === is.start && steps >= 0 && steps <= room.own) {
      room.own -= steps;
      room.token = token;
      return;
    }
    const receivedFiles: string[] = [];
    const path = room.current;
    if (path !== null && room.base.has(path) && !room.copies.has(path)) {
      const r = await this.read(room, path);
      if (r.hash !== room.base.get(path)) {
        // The answer to saving this very text got lost on the way.
        if (room.sent.get(path) === r.text) room.base.set(path, r.hash);
        else receivedFiles.push(path);
      }
    }
    room.own = 0;
    room.token = token;
    this.synced(room, { received: 1, receivedFiles });
  }
}
