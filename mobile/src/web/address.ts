// The server address on the sign-in page: what was typed, and whether an Emerald server
// answers there. Nothing is ever sent unencrypted.

/** `http`: not encrypted. `home`: an address in the home network, which has no certificate. */
export type Address = { url: string } | { why: "bad" | "http" | "home" };

/** Addresses that only exist in a home network or on this computer. */
function atHome(host: string): boolean {
  if (host.startsWith("[")) return /^\[(::1|f[cd]|fe[89ab])/i.test(host);
  const ip = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  if (ip) {
    const [a, b] = [Number(ip[1]), Number(ip[2])];
    return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b < 32) || (a === 169 && b === 254);
  }
  return !host.includes(".") || /\.(local|localhost|lan|home|internal|box|home\.arpa)$/.test(host);
}

export function address(typed: string): Address {
  const s = typed.trim();
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(s)?.[1].toLowerCase();
  if (!s || /\s/.test(s) || (scheme && scheme !== "https" && scheme !== "http")) return { why: "bad" };
  let u: URL;
  try {
    u = new URL(scheme ? s : "https://" + s);
  } catch {
    return { why: "bad" };
  }
  // An address with a password in it would show it on the page.
  if (!u.hostname || u.username || u.password) return { why: "bad" };
  if (scheme !== "https" && atHome(u.hostname)) return { why: "home" };
  if (scheme === "http") return { why: "http" };
  return { url: u.origin + u.pathname.replace(/\/+$/, "") };
}

/** For every request: no cookies, nothing in the browser's cache, no other server. */
export const PRIVATE = { credentials: "omit", cache: "no-store", redirect: "error", referrerPolicy: "no-referrer" } as const;

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** `other`: something answers that isn't an Emerald server, or one that is too old. `newer`: a
 *  server this page doesn't understand any more. `nothing`: no answer, or no valid certificate. */
export type Found = "emerald" | "newer" | "other" | "nothing";

export async function find(url: string, fetch: Fetch): Promise<Found> {
  try {
    const r = await fetch(`${url}/web`, { ...PRIVATE, signal: AbortSignal.timeout(15_000) });
    const hello = await r.json();
    if (hello?.app === "emerald-server") return hello.web === 1 ? "emerald" : "newer";
    return "other";
  } catch {
    // Not reachable, or it answered something this page may not read. Asked like this, the
    // browser only tells whether anything answered, and insists on following redirects.
    try {
      await fetch(`${url}/health`, { ...PRIVATE, mode: "no-cors", redirect: "follow", signal: AbortSignal.timeout(15_000) });
      return "other";
    } catch {
      return "nothing";
    }
  }
}
