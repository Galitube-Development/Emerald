import assert from "node:assert/strict";
import test from "node:test";
import { address, find } from "../src/web/address.ts";
import { Keep } from "../src/web/keep.ts";

class Disk {
  map = new Map<string, string>();
  getItem = (k: string) => this.map.get(k) ?? null;
  setItem = (k: string, v: string) => void this.map.set(k, v);
  removeItem = (k: string) => void this.map.delete(k);
}

test("a typed address becomes https; anything unencrypted is refused", () => {
  const url = (s: string) => {
    const a = address(s);
    return "url" in a ? a.url : a.why;
  };
  assert.equal(url(" notes.example.org "), "https://notes.example.org");
  assert.equal(url("https://Notes.Example.org/"), "https://notes.example.org");
  assert.equal(url("https://example.org:8443/emerald/"), "https://example.org:8443/emerald");
  assert.equal(url("pc.tail1234.ts.net"), "https://pc.tail1234.ts.net");
  assert.equal(url("https://example.org/?a=1#x"), "https://example.org");
  // A certificate for a home address is rare but possible, so typing https:// tries it.
  assert.equal(url("https://192.168.1.20:7878"), "https://192.168.1.20:7878");
  assert.equal(url("http://notes.example.org"), "http");
  assert.equal(url("HTTP://notes.example.org"), "http");
  for (const home of ["192.168.1.20:7878", "http://192.168.1.20:7878", "10.0.0.5", "172.20.1.1", "localhost:7878", "nas.local", "fritz.box", "127.0.0.1", "[::1]:7878", "[fe80::1]", "nas"]) assert.equal(url(home), "home", home);
  for (const bad of ["", "   ", "https://", "ftp://example.org", "https://me:secret@example.org", "a b", "javascript:alert(1)"]) assert.equal(url(bad), "bad", bad);
});

test("looking for a server tells an Emerald server, something else and nothing apart", async () => {
  const asked: Array<[string, RequestInit]> = [];
  const web = (answers: Record<string, () => Response>) => async (url: string, init: RequestInit) => {
    asked.push([url, init]);
    const a = answers[new URL(url).pathname];
    if (!a) throw new TypeError("Failed to fetch");
    return a();
  };
  const json = (x: unknown) => () => new Response(JSON.stringify(x), { headers: { "content-type": "application/json" } });
  assert.equal(await find("https://a.example", web({ "/web": json({ app: "emerald-server", web: 1 }) })), "emerald");
  assert.equal(await find("https://a.example", web({ "/web": json({ app: "other" }), "/health": () => new Response("ok") })), "other");
  assert.equal(await find("https://a.example", web({ "/web": () => new Response("<html>", { status: 404 }), "/health": () => new Response("") })), "other");
  // An older server answers without letting the page read it: only that something is there.
  assert.equal(await find("https://a.example", web({ "/health": () => new Response(null) })), "other");
  assert.equal(await find("https://a.example", web({})), "nothing");
  assert.equal(await find("https://a.example", web({ "/web": json({ app: "emerald-server", web: 2 }) })), "newer");
  for (const [, init] of asked) {
    assert.equal(init.credentials, "omit");
    assert.equal(init.cache, "no-store");
    assert.equal(init.referrerPolicy, "no-referrer");
    // Browsers refuse a "no-cors" request that doesn't follow redirects.
    assert.equal(init.redirect, init.mode === "no-cors" ? "follow" : "error");
  }
});

test("nothing reaches the disk before the person agreed", () => {
  const disk = new Disk();
  const keep = new Keep(() => disk);
  keep.setItem("emerald.settings", '{"theme":"dark"}');
  keep.setItem("emerald.recent.Notes", '["Secret.md"]');
  assert.equal(disk.map.size, 0);
  // The tab itself remembers.
  assert.equal(keep.getItem("emerald.settings"), '{"theme":"dark"}');
  assert.equal(keep.getItem("emerald.recent.Notes"), '["Secret.md"]');
});

test("after agreeing, only the sign-in and the look are stored, and signing out removes both", () => {
  const disk = new Disk();
  const keep = new Keep(() => disk);
  keep.setItem("emerald.settings", '{"theme":"dark"}');
  keep.setItem("emerald.recent.Notes", '["Secret.md"]');
  keep.saveLogin({ server: "https://a.example", session: "k1", vault: null });
  keep.setItem("emerald.recent.Notes", '["Secret.md","Other.md"]');
  keep.setItem("emerald.folded.Notes", '["Private/"]');
  keep.setItem("emerald.settings", '{"theme":"light"}');
  keep.setVault("k1", "Team");
  assert.deepEqual([...disk.map.keys()].sort(), ["emerald.login", "emerald.settings"]);
  assert.equal(disk.getItem("emerald.settings"), '{"theme":"light"}');
  assert.deepEqual(new Keep(() => disk).login(), { server: "https://a.example", session: "k1", vault: "Team" });
  // Another tab, signed in elsewhere without saving, leaves this login alone.
  new Keep(() => disk).setVault("k2", "Other");
  assert.equal(keep.login()?.vault, "Team");
  keep.forget();
  assert.equal(disk.map.size, 0);
  keep.setItem("emerald.settings", "{}");
  assert.equal(disk.map.size, 0);
});

test("a damaged entry or a browser that blocks storage only means signing in again", () => {
  const disk = new Disk();
  for (const x of ["", "{", "null", '{"server":1}', '{"server":"http://a.example","session":"k"}']) {
    disk.setItem("emerald.login", x);
    assert.equal(new Keep(() => disk).login(), null, x);
  }
  const blocked = new Keep(() => {
    throw new Error("The operation is insecure.");
  });
  blocked.setItem("emerald.settings", "{}");
  assert.equal(blocked.getItem("emerald.settings"), "{}");
  assert.equal(blocked.login(), null);
  assert.equal(blocked.saveLogin({ server: "https://a.example", session: "k", vault: null }), false);
  blocked.forget();
});
