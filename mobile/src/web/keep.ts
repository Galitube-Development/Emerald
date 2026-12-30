// What the web app may leave in the browser. Until the person agrees to save their login,
// nothing at all: everything lives in this tab's memory. After that, exactly two entries: the
// login (server address, session key, vault) and the display settings. Never the server's
// token, a PIN, or anything about the notes, not even their names.

export interface Login {
  server: string;
  session: string;
  vault: string | null;
}
type Disk = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const LOGIN = "emerald.login";
const SETTINGS = "emerald.settings";

export class Keep {
  private memory = new Map<string, string>();
  private open: () => Disk;
  /** `open` returns the browser's storage; it may throw where the browser blocks it. */
  constructor(open: () => Disk) {
    this.open = open;
  }
  private disk<T>(use: (d: Disk) => T, otherwise: T): T {
    try {
      return use(this.open());
    } catch {
      return otherwise;
    }
  }

  getItem(key: string): string | null {
    return this.memory.get(key) ?? (key === SETTINGS ? this.disk((d) => d.getItem(key), null) : null);
  }
  setItem(key: string, value: string) {
    this.memory.set(key, value);
    // A saved login is the agreement. It is looked up each time: another tab may have signed out.
    if (key === SETTINGS) this.disk((d) => d.getItem(LOGIN) !== null && d.setItem(key, value), false);
  }
  removeItem(key: string) {
    this.memory.delete(key);
    if (key === SETTINGS) this.disk((d) => d.removeItem(key), undefined);
  }

  login(): Login | null {
    try {
      const l = JSON.parse(this.disk((d) => d.getItem(LOGIN), null) ?? "null");
      if (typeof l?.server !== "string" || typeof l.session !== "string" || !l.server.startsWith("https://")) return null;
      return { server: l.server, session: l.session, vault: typeof l.vault === "string" ? l.vault : null };
    } catch {
      return null;
    }
  }
  /** Only after the person agreed. False if the browser didn't let it. */
  saveLogin(l: Login): boolean {
    return this.disk((d) => {
      d.setItem(LOGIN, JSON.stringify(l));
      const settings = this.memory.get(SETTINGS);
      if (settings !== undefined) d.setItem(SETTINGS, settings);
      return true;
    }, false);
  }
  /** Remember the vault last used, if this session is the saved one. */
  setVault(session: string, vault: string) {
    const l = this.login();
    if (l?.session === session) this.saveLogin({ ...l, vault });
  }
  /** Remove everything from the browser. */
  forget() {
    this.disk((d) => {
      d.removeItem(LOGIN);
      d.removeItem(SETTINGS);
    }, undefined);
  }
}
