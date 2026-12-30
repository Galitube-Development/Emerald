// The way into the web app: the server's address, a check that an Emerald server answers
// there, then a device PIN or the server's token. The app itself starts after that. When the
// session ends later, the same page asks again on top of it, so nothing typed is lost.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { App } from "../App";
import { errText } from "../api";
import { Icon } from "../icons";
import { logo } from "../logo";
import { keep } from "../storage";
import { UIProvider, useUI } from "../ui";
import { desk } from "../wide";
import { address, find } from "./address";
import { browserName } from "./browser";
import * as Desk from "./Desk";
import { LEFT, remote, signOut } from "./connection";
import { Problem, type Key } from "./remote";
import "./web.css";

desk.parts = Desk;

const GUIDE = "https://github.com/Galitube-Developement/Emerald/blob/main/SERVER_SETUP.md";
const HTTPS_GUIDE = `${GUIDE}#3-connect-over-a-network`;

export function Gate() {
  return (
    <UIProvider>
      <Door />
    </UIProvider>
  );
}

type At = "checking" | "offline" | "login" | "pick" | "none" | "in" | "left";

function Door() {
  const ui = useUI();
  const [saved] = useState(() => keep!.login());
  const [at, setAt] = useState<At>(saved ? "checking" : "login");
  const [ended, setEnded] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const started = useRef(false);

  const open = async (vault: string) => {
    try {
      await remote.invoke("vault_open", { name: remote.label(vault) });
      setAt("in");
    } catch (e) {
      setProblem(errText(e));
      setAt("pick");
    }
  };
  /** Signed in: on to the vault used last, the only one, or the choice. */
  const enter = async (last: string | null) => {
    const vaults = remote.account!.vaults;
    const known = vaults.find((v) => v.name === last) ?? (vaults.length === 1 ? vaults[0] : undefined);
    if (known) await open(known.name);
    else setAt(vaults.length ? "pick" : "none");
  };
  const resume = async () => {
    if (!saved) return;
    setAt("checking");
    try {
      await remote.resume(saved.server, saved.session);
      await enter(saved.vault);
    } catch (e) {
      if (!(e instanceof Problem && e.status === 401)) return setAt("offline");
      keep!.forget();
      setProblem("Your saved login has ended. Sign in again");
      setAt("login");
    }
  };
  useEffect(() => {
    if (!started.current) void resume();
    started.current = true;
    const left = () => setAt("left");
    addEventListener(LEFT, left);
    const off = [
      () => removeEventListener(LEFT, left),
      remote.on("signed-out", () => {
        keep!.forget();
        setEnded(true);
      }),
      remote.on("vault", (v) => keep!.setVault(remote.session, v as string)),
    ];
    return () => off.forEach((f) => f());
  }, []);

  if (at === "left") return <div className="splash" />;
  if (at === "in")
    return (
      <>
        <App />
        {ended && (
          <div className="page again">
            <Welcome text="You're signed out. Sign in again to go on where you were; what you typed is still here.">
              <KeyForm server={remote.server} onDone={() => setEnded(false)} />
              <button
                className="ghost wide"
                onClick={() => void ui.confirm("Leave without signing in?", "What you typed since the last save would be lost.", "Leave", true).then((yes) => (yes ? signOut() : undefined))}
              >
                Leave without signing in
              </button>
            </Welcome>
          </div>
        )}
      </>
    );
  return (
    <Welcome text={at === "pick" ? "Which vault do you want to open?" : "Your notes in the browser, straight from your own server."}>
      {at === "checking" && <p className="muted center-text">Connecting to {host(saved!.server)}…</p>}
      {at === "offline" && (
        <>
          <p className="error-text">{host(saved!.server)} can't be reached right now.</p>
          <button className="primary wide" onClick={() => void resume()}>
            Try again
          </button>
          <button className="ghost wide" onClick={() => void signOut(saved!)}>
            Sign out
          </button>
        </>
      )}
      {at === "login" && <Login server={saved?.server ?? ""} note={problem} onDone={() => (setProblem(null), void enter(null))} />}
      {at === "pick" && (
        <>
          {problem && <p className="error-text">{problem}</p>}
          <div className="list">
            {remote.account!.vaults.map((v) => (
              <button key={v.name} className="vault-row" onClick={() => void open(v.name)}>
                <Icon name="vault" />
                <div>
                  <div>{remote.label(v.name)}</div>
                  <div className="muted small">
                    {v.notes} note{v.notes === 1 ? "" : "s"}
                  </div>
                </div>
                <Icon name="chev" size={16} />
              </button>
            ))}
          </div>
          <button className="ghost wide" onClick={() => void signOut()}>
            Sign out
          </button>
        </>
      )}
      {at === "none" && (
        <>
          <p className="muted">No vault is shared with you yet. Ask the person who runs the server.</p>
          <button className="primary wide" onClick={() => void signOut()}>
            Sign out
          </button>
        </>
      )}
    </Welcome>
  );
}

const host = (url: string) => url.replace(/^https:\/\//, "");

function Welcome({ text, children }: { text: string; children: ReactNode }) {
  return (
    <div className="welcome">
      <img src={logo} width={88} height={88} alt="" />
      <h1>Emerald</h1>
      <p className="muted">{text}</p>
      <div className="choices">{children}</div>
    </div>
  );
}

const Guide = ({ href, children }: { href: string; children: ReactNode }) => (
  <a href={href} target="_blank" rel="noopener noreferrer">
    {children}
  </a>
);

/** Step 1: the address. Nothing is sent before it is one that is encrypted. */
function Login({ server: known, note, onDone }: { server: string; note: string | null; onDone: () => void }) {
  const [typed, setTyped] = useState(host(known));
  const [server, setServer] = useState(known && note ? known : "");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ReactNode>(note);
  const check = async () => {
    const a = address(typed);
    if ("why" in a) {
      setProblem(
        a.why === "bad" ? (
          "That isn't a server address. It looks like notes.example.org"
        ) : a.why === "http" ? (
          <>
            This address isn't encrypted (http://). Emerald only connects over https://, so nobody can read along. <Guide href={HTTPS_GUIDE}>Set up HTTPS</Guide>
          </>
        ) : (
          <>
            That's an address in your home network. Browsers need an encrypted https:// address, which you get with Tailscale or a domain of your own. <Guide href={HTTPS_GUIDE}>How to set it up</Guide>
          </>
        ),
      );
      return;
    }
    setBusy(true);
    setProblem(null);
    const found = await find(a.url, (url, init) => fetch(url, init));
    setBusy(false);
    if (found === "emerald") return setServer(a.url);
    setProblem(
      found === "nothing" ? (
        "Nothing answers at that address. Check the address and that the server is running and has a valid certificate. If your browser asked whether this page may reach devices on your local network, allow it: a server at home or on Tailscale counts as one."
      ) : found === "newer" ? (
        "This server is newer than this page. Reload the page and try again."
      ) : (
        <>
          Something answers there, but it isn't an Emerald Server 2.6 or later. If it is an older one, <Guide href={`${GUIDE}#update-to-a-newer-version`}>update the server</Guide>.
        </>
      ),
    );
  };
  if (server)
    return (
      <>
        {problem && <p className="error-text">{problem}</p>}
        <KeyForm server={server} onDone={onDone} onChange={() => (setServer(""), setProblem(null))} />
      </>
    );
  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        void check();
      }}
    >
      <label>
        Server address
        <input value={typed} autoFocus placeholder="notes.example.org" inputMode="url" autoCapitalize="none" autoComplete="off" autoCorrect="off" spellCheck={false} onChange={(e) => setTyped(e.target.value)} />
      </label>
      {problem && <p className="error-text">{problem}</p>}
      <button className="primary wide" disabled={busy || !typed.trim()}>
        {busy ? "Looking for your server…" : "Continue"}
      </button>
      <p className="muted small center-text">
        Your notes load straight from your server and stay out of this browser's storage. <Guide href="https://getemerald.de">What is Emerald?</Guide>
      </p>
    </form>
  );
}

/** Step 2: a device PIN or the server's token. */
function KeyForm({ server, onDone, onChange }: { server: string; onDone: () => void; onChange?: () => void }) {
  const ui = useUI();
  const [mode, setMode] = useState<"code" | "token">("code");
  const [value, setValue] = useState("");
  const [stay, setStay] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const ask = async () => {
    if (stay) return setStay(false);
    const yes = await ui.ask({
      title: "Save your login in this browser?",
      message: "Emerald stores your server address, a login key and your display settings here, like a cookie. Your notes, token and PIN are never stored. Don't use this on shared computers.",
      confirm: "Allow",
      cancel: "Not now",
      noInput: true,
    });
    if (yes !== null) setStay(true);
  };
  const go = async () => {
    setBusy(true);
    setProblem(null);
    const key: Key = mode === "code" ? { code: value.trim() } : { token: value.trim() };
    try {
      await remote.login(server, key, stay, browserName(navigator.userAgent));
      setValue("");
      if (stay && !keep!.saveLogin({ server, session: remote.session, vault: null })) ui.toast("This browser doesn't let Emerald save your login");
      onDone();
    } catch (e) {
      setProblem(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const pick = (m: typeof mode) => {
    setMode(m);
    setValue("");
    setProblem(null);
  };
  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        void go();
      }}
    >
      <div className="found">
        <Icon name="check" size={18} />
        <span>{host(server)}</span>
        {onChange && (
          <button type="button" className="ghost small" onClick={onChange}>
            Change
          </button>
        )}
      </div>
      <div className="segmented wide">
        <button type="button" className={mode === "code" ? "on" : ""} onClick={() => pick("code")}>
          {mode === "code" && <Icon name="check" size={18} />}
          Device PIN
        </button>
        <button type="button" className={mode === "token" ? "on" : ""} onClick={() => pick("token")}>
          {mode === "token" && <Icon name="check" size={18} />}
          Token
        </button>
      </div>
      {/* Not a password field: the browser would offer to save it. */}
      <label key={mode}>
        {mode === "code" ? "Device PIN" : "Server token"}
        <input
          value={value}
          autoFocus
          className={mode === "token" ? "secret" : ""}
          placeholder={mode === "code" ? "K7QM-9XAT" : ""}
          autoCapitalize={mode === "code" ? "characters" : "none"}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          onChange={(e) => setValue(e.target.value)}
        />
        <span className="muted small">{mode === "code" ? "In Emerald on your computer or phone: Settings › Devices › Add another device. A PIN works once, for 10 minutes." : "The token from the server's settings."}</span>
      </label>
      <button type="button" className="toggle-row" role="switch" aria-checked={stay} onClick={() => void ask()}>
        <div>
          <div>Stay signed in on this device</div>
          <div className="muted small">Otherwise you sign in again after reloading or closing the page</div>
        </div>
        <span className={"switch" + (stay ? " on" : "")}>
          <span className="thumb">{stay && <Icon name="check" size={16} />}</span>
        </span>
      </button>
      {problem && <p className="error-text">{problem}</p>}
      <button className="primary wide" disabled={busy || !value.trim()}>
        {busy ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}
