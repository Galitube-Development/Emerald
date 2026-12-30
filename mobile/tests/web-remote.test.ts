import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { conflictOriginal } from "../src/conflict.ts";
import { Problem, Remote } from "../src/web/remote.ts";

const hash = (t: string | undefined) => (t === undefined ? "" : createHash("sha256").update(t).digest("hex"));

/** A small stand-in for emerald-server with the same rules for saving and for changes. */
class Server {
  notes: Record<string, Record<string, string>> = { "": { "Plan.md": "one" }, Team: { "Plan.md": "team" } };
  vaults = ["", "Team"];
  session = "s1";
  n: Record<string, number> = { "": 5, Team: 9 };
  waiting: Array<() => void> = [];
  /** A new one each time the server starts. */
  epoch = "abcd";
  offline = false;
  /** Do it, but lose the answer. */
  loseAnswer = false;
  asked: Array<{ path: string; init: RequestInit; body: Record<string, string> }> = [];

  /** Another device saves a note. */
  other(vault: string, path: string, text: string | undefined) {
    if (text === undefined) delete this.notes[vault][path];
    else this.notes[vault][path] = text;
    this.bump(vault);
  }
  bump(vault: string) {
    this.n[vault]++;
    for (const w of this.waiting.splice(0)) w();
  }
  fetch = async (url: string, init: RequestInit): Promise<Response> => {
    if (this.offline) throw new TypeError("Failed to fetch");
    const u = new URL(url);
    const body = init.body ? JSON.parse(String(init.body)) : {};
    this.asked.push({ path: u.pathname, init, body });
    const json = (x: unknown) => new Response(JSON.stringify(x), { headers: { "content-type": "application/json" } });
    const text = (x: string, status = 200) => new Response(x, { status, headers: { "content-type": "text/plain; charset=utf-8" } });
    const account = { owner: true, name: null, kept: false, version: "2.6.0", vaults: this.vaults.map((name) => ({ name, notes: 1 })) };
    if (u.pathname === "/web/login") return body.token === "right" ? json({ ...account, session: this.session }) : text("That token isn't right", 403);
    const key = new Headers(init.headers).get("authorization");
    if (key !== `Bearer ${this.session}`) return text("You are signed out. Sign in again", 401);
    if (u.pathname.endsWith("/changes")) {
      const vault = u.pathname === "/changes" ? "" : decodeURIComponent(u.pathname.split("/")[2]);
      const now = () => `${this.epoch}-${this.n[vault]}`;
      while (now() === u.searchParams.get("after")) {
        await new Promise<void>((ok, no) => {
          this.waiting.push(ok);
          init.signal?.addEventListener("abort", () => no(new DOMException("Aborted", "AbortError")));
        });
        if (this.offline) throw new TypeError("Failed to fetch");
      }
      return text(now());
    }
    const command = u.pathname.replace("/web/", "");
    if (command === "vaults") return json(account);
    if (command === "logout") {
      this.session = "ended";
      return json(null);
    }
    const files = this.notes[body.vault];
    if (command === "read") return json({ text: files[body.path] ?? "", hash: hash(files[body.path]) });
    if (command === "tree") return json({ files: Object.keys(files).map((path) => ({ path })), dirs: [] });
    let answer: unknown = null;
    if (command === "write") {
      const there = files[body.path];
      if (there !== undefined && there !== body.text && hash(there) !== body.base) {
        const copy = body.path.replace(".md", `-conflict-${String(this.n[body.vault]).padStart(16, "0")}.md`);
        files[copy] = body.text;
        answer = { hash: hash(there), conflict: copy, stale: true };
      } else {
        files[body.path] = body.text;
        answer = { hash: hash(body.text), conflict: null, stale: false };
      }
    } else if (command === "rename") {
      files[body.to] = files[body.from];
      delete files[body.from];
    } else if (command === "conflict_resolve") {
      const o = conflictOriginal(body.path)!;
      if (hash(files[o]) !== body.base) return text("The note changed in the meantime. Compare the two versions again", 409);
      files[o] = body.text;
      delete files[body.path];
      answer = o;
    } else if (command === "daily") answer = `Daily/${body.date}.md`;
    else return text("This server doesn't know that command. Update emerald-server", 404);
    this.bump(body.vault);
    if (this.loseAnswer) throw new TypeError("Failed to fetch");
    return json(answer);
  };
}
type Synced = { vault: string; received: number; conflicts: number; receivedFiles: string[] };
const turn = () => new Promise((r) => setTimeout(r, 5));

async function start(vault = "Main vault") {
  const server = new Server();
  const events: Array<[string, unknown]> = [];
  let go: () => void = () => undefined;
  const waits: number[] = [];
  const remote = new Remote({
    fetch: server.fetch,
    today: () => "2026-12-30",
    hidden: () => false,
    wait: (ms) => (waits.push(ms), new Promise((r) => (go = r))),
  });
  for (const e of ["synced", "sync-error", "signed-out", "vault"]) remote.on(e, (p) => events.push([e, p]));
  await remote.login("https://a.example", { token: "right" }, false, "Test");
  await remote.invoke("vault_open", { name: vault });
  events.length = 0;
  // What the editor does: read the note, then show it.
  const open = async (path: string) => {
    const text = await remote.invoke("note_open", { path });
    await remote.invoke("note_opened", { path });
    return text;
  };
  const synced = () => events.filter(([e]) => e === "synced").map(([, p]) => p as Synced);
  return { server, remote, open, events, synced, waits, go: () => go(), end: () => remote.logout() };
}
const run = (name: string, f: (x: Awaited<ReturnType<typeof start>>) => Promise<void>) =>
  test(name, async () => {
    const x = await start();
    try {
      await f(x);
    } finally {
      x.server.offline = false;
      await x.end();
    }
  });

run("saves follow each other and cause no conflict and no reload", async ({ server, remote, open, synced }) => {
  assert.equal(await open("Plan.md"), "one");
  await Promise.all(["two", "three", "four"].map((text) => remote.invoke("note_write", { path: "Plan.md", text })));
  await turn();
  assert.deepEqual(server.notes[""], { "Plan.md": "four" });
  assert.deepEqual(synced(), []);
});

run("only what another device changed is announced, and the open note only when it changed", async ({ server, remote, open, synced }) => {
  await open("Plan.md");
  server.other("", "New.md", "hi");
  await turn();
  assert.deepEqual(synced().map((s) => [s.vault, s.received, s.receivedFiles]), [["Main vault", 1, []]]);
  server.other("", "Plan.md", "theirs");
  await turn();
  assert.deepEqual(synced()[1].receivedFiles, ["Plan.md"]);
});

run("reading a note elsewhere doesn't let the next save overwrite a newer version", async ({ server, remote, open, synced }) => {
  await open("Plan.md");
  server.other("", "Plan.md", "theirs");
  assert.equal(await remote.invoke("note_read", { path: "Plan.md" }), "theirs");
  await remote.invoke("note_write", { path: "Plan.md", text: "mine" });
  assert.equal(server.notes[""]["Plan.md"], "theirs");
  const copy = Object.keys(server.notes[""]).find((p) => conflictOriginal(p) === "Plan.md")!;
  assert.equal(server.notes[""][copy], "mine");
  assert.equal(synced().some((s) => s.conflicts === 1 && s.receivedFiles[0] === "Plan.md"), true);
});

run("reading the new version for the editor changes nothing until the editor shows it", async ({ server, remote, open }) => {
  await open("Plan.md");
  server.other("", "Plan.md", "theirs");
  assert.equal(await remote.invoke("note_open", { path: "Plan.md" }), "theirs");
  await remote.invoke("note_write", { path: "Plan.md", text: "still from the old one" });
  assert.equal(server.notes[""]["Plan.md"], "theirs");
});

run("another note read for the editor doesn't count as shown", async ({ server, remote, open }) => {
  server.other("", "Ideas.md", "ideas");
  await open("Plan.md");
  server.other("", "Plan.md", "theirs");
  // Two quick taps: the first note never appears.
  await remote.invoke("note_open", { path: "Plan.md" });
  await remote.invoke("note_open", { path: "Ideas.md" });
  await remote.invoke("note_opened", { path: "Plan.md" });
  await remote.invoke("note_write", { path: "Ideas.md", text: "typed too early" });
  assert.equal(server.notes[""]["Ideas.md"], "ideas");
});

run("typing on before the note reloads stays in one conflict copy", async ({ server, remote, open, synced }) => {
  await open("Plan.md");
  server.other("", "Plan.md", "theirs");
  await remote.invoke("note_write", { path: "Plan.md", text: "mine" });
  await remote.invoke("note_write", { path: "Plan.md", text: "mine, more" });
  await remote.invoke("note_keep", { path: "Plan.md", text: "mine, even more" });
  const copies = Object.entries(server.notes[""]).filter(([p]) => p !== "Plan.md");
  assert.deepEqual(copies.map(([, t]) => t), ["mine, even more"]);
  assert.equal(synced().filter((s) => s.conflicts).length, 1);
  // Also when the note gets a new name meanwhile.
  await remote.invoke("rename", { from: "Plan.md", to: "Idea.md" });
  await remote.invoke("note_write", { path: "Idea.md", text: "mine, and the last" });
  assert.deepEqual(Object.values(server.notes[""]).sort(), ["mine, and the last", "theirs"]);
  await remote.invoke("rename", { from: "Idea.md", to: "Plan.md" });
  // Reloaded: from here on the note itself is written again.
  assert.equal(await open("Plan.md"), "theirs");
  await remote.invoke("note_write", { path: "Plan.md", text: "theirs, then mine" });
  assert.equal(server.notes[""]["Plan.md"], "theirs, then mine");
});

run("a save whose answer got lost is not mistaken for another device", async ({ server, remote, open, synced }) => {
  await open("Plan.md");
  server.loseAnswer = true;
  await assert.rejects(remote.invoke("note_write", { path: "Plan.md", text: "two" }) as Promise<unknown>, (e: Problem) => e.status === 0);
  server.loseAnswer = false;
  await turn();
  assert.equal(synced().some((s) => s.receivedFiles.length > 0), false);
  await remote.invoke("note_write", { path: "Plan.md", text: "three" });
  assert.deepEqual(server.notes[""], { "Plan.md": "three" });
});

run("a renamed note keeps its version", async ({ server, remote, open, synced }) => {
  await open("Plan.md");
  await Promise.all([remote.invoke("rename", { from: "Plan.md", to: "Work/Plan.md" }), remote.invoke("note_write", { path: "Work/Plan.md", text: "two" })]);
  await turn();
  assert.deepEqual(server.notes[""], { "Work/Plan.md": "two" });
  await remote.invoke("rename", { from: "Work/", to: "Job/" }).catch(() => undefined);
  assert.deepEqual(synced(), []);
});

run("an ended session asks to sign in once, keeps the text and goes on afterwards", async ({ server, remote, open, events, synced }) => {
  await open("Plan.md");
  server.session = "s2";
  for (let i = 0; i < 2; i++) await assert.rejects(remote.invoke("note_write", { path: "Plan.md", text: "two" }) as Promise<unknown>, (e: Problem) => e.status === 401);
  await turn();
  assert.equal(events.filter(([e]) => e === "signed-out").length, 1);
  assert.equal(server.notes[""]["Plan.md"], "one");
  // A login that doesn't open this vault can't take over.
  server.vaults = ["Team"];
  await assert.rejects(remote.login("https://a.example", { token: "right" }, false, "Test"), /doesn't open "Main vault"/);
  server.vaults = ["", "Team"];
  // Nor one to another server, though a vault there has the same name.
  await assert.rejects(remote.login("https://b.example", { token: "right" }, false, "Test"), /doesn't open "Main vault"/);
  server.session = "s3";
  await remote.login("https://a.example", { token: "right" }, false, "Test");
  await remote.invoke("note_write", { path: "Plan.md", text: "two" });
  assert.equal(server.notes[""]["Plan.md"], "two");
  // Waiting for changes goes on too.
  server.other("", "Plan.md", "theirs");
  await turn();
  assert.deepEqual(synced().at(-1)?.receivedFiles, ["Plan.md"]);
});

run("without a connection it says so once, tries again and catches up", async ({ server, remote, open, events, waits, go, synced }) => {
  await open("Plan.md");
  server.offline = true;
  server.other("", "Plan.md", "theirs");
  await turn();
  assert.equal(events.length, 0);
  go();
  await turn();
  go();
  await turn();
  assert.deepEqual(events, [["sync-error", "Your server can't be reached"]]);
  assert.deepEqual(waits, [1000, 2000, 4000]);
  server.offline = false;
  remote.wake();
  await turn();
  assert.deepEqual(synced()[0].receivedFiles, ["Plan.md"]);
});

run("a server that started again is looked at afresh, whatever it counts", async ({ server, remote, open, synced, go }) => {
  await open("Plan.md");
  // The connection for news breaks, a save still gets through, and the server restarts.
  server.offline = true;
  for (const w of server.waiting.splice(0)) w();
  await turn();
  server.offline = false;
  await remote.invoke("note_write", { path: "Plan.md", text: "two" });
  server.epoch = "ffff";
  server.n[""] = 5;
  server.other("", "Plan.md", "theirs");
  // One change since then, as many as were made here; but it isn't the same one.
  go();
  await turn();
  assert.deepEqual(synced().at(-1)?.receivedFiles, ["Plan.md"]);
});

run("commands stay with the vault they were given for", async ({ server, remote, open }) => {
  await open("Plan.md");
  const save = remote.invoke("note_write", { path: "Plan.md", text: "two" });
  const next = remote.invoke("vault_open", { name: "Team" });
  await Promise.all([save, next]);
  assert.equal(server.notes[""]["Plan.md"], "two");
  assert.equal(server.notes.Team["Plan.md"], "team");
  assert.equal(((await remote.invoke("app_state")) as { current: string }).current, "Team");
  assert.deepEqual(await remote.invoke("sync_info"), { server: "https://a.example", serverVault: "Team" });
});

run("merging a conflict uses the versions Compare showed", async ({ server, remote, open }) => {
  const copy = "Plan-conflict-0123456789abcdef.md";
  server.other("", copy, "mine");
  await remote.invoke("note_read", { path: "Plan.md" });
  server.other("", "Plan.md", "newer");
  await assert.rejects(remote.invoke("conflict_resolve", { copy, text: "both" }) as Promise<unknown>, /changed in the meantime/);
  await remote.invoke("note_read", { path: "Plan.md" });
  assert.equal(await remote.invoke("conflict_resolve", { copy, text: "both" }), "Plan.md");
  assert.deepEqual(server.notes[""], { "Plan.md": "both" });
});

run("every request goes out without cookies, cache, redirects or referrer, and the token only once", async ({ server, remote, open }) => {
  await open("Plan.md");
  assert.equal(await remote.invoke("daily"), "Daily/2026-12-30.md");
  for (const { init } of server.asked) assert.deepEqual([init.credentials, init.cache, init.redirect, init.referrerPolicy], ["omit", "no-store", "error", "no-referrer"]);
  assert.deepEqual(server.asked.filter((a) => JSON.stringify([a.init.headers, a.body, a.path]).includes("right")).map((a) => a.path), ["/web/login"]);
  await assert.rejects(remote.invoke("sync_connect") as Promise<unknown>, /isn't available in the browser/);
});

test("a wrong token says so and doesn't look like an ended session", async () => {
  const server = new Server();
  const remote = new Remote({ fetch: server.fetch, today: () => "", hidden: () => false, wait: () => new Promise(() => undefined) });
  let out = 0;
  remote.on("signed-out", () => out++);
  await assert.rejects(remote.login("https://a.example", { token: "wrong" }, false, "Test"), (e: Problem) => e.status === 403 && e.message === "That token isn't right");
  await assert.rejects(remote.resume("https://a.example", "old"), (e: Problem) => e.status === 401);
  assert.equal(out, 0);
  assert.equal(remote.account, null);
});

test("two vaults never show the same name", async () => {
  const server = new Server();
  server.vaults = ["", "Main vault"];
  server.notes["Main vault"] = {};
  server.n["Main vault"] = 1;
  const remote = new Remote({ fetch: server.fetch, today: () => "", hidden: () => false, wait: () => new Promise(() => undefined) });
  await remote.login("https://a.example", { token: "right" }, false, "Test");
  const v = (await remote.invoke("app_state")) as { vaults: Array<{ name: string; serverVault: string | null }> };
  assert.deepEqual(v.vaults.map((x) => [x.name, x.serverVault]), [["Main vault (server)", null], ["Main vault", "Main vault"]]);
  await remote.logout();
});
