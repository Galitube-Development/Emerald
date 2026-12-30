// Settings › This browser: what the web app has stored here, and the way out.
import { useStore } from "../store";
import { keep } from "../storage";
import { useUI } from "../ui";
import { remote, signOut } from "./connection";

/** Sign out, but not by accident and not with unsaved text. */
export function useLeave() {
  const s = useStore();
  const ui = useUI();
  return async (ask = false) => {
    if (ask && !(await ui.confirm("Sign out?", "Your notes stay on your server. Everything stored in this browser is removed.", "Sign out"))) return;
    if ((await s.flush.current()) || (await ui.confirm("Sign out anyway?", "What you typed last hasn't reached the server and would be lost.", "Sign out", true))) await signOut();
  };
}

export default function ThisBrowser() {
  const saved = keep!.login();
  const a = remote.account;
  const leave = useLeave();
  return (
    <div className="section">
      <h3>Signed in</h3>
      <p>
        {remote.server.replace(/^https:\/\//, "")}
        {a?.name ? ` as ${a.name}` : ""}
      </p>
      <h3>Stored in this browser</h3>
      {saved ? (
        <>
          <ul>
            <li>The server's address: {saved.server.replace(/^https:\/\//, "")}</li>
            <li>A login key, which ends after 30 days without use</li>
            <li>Which vault you opened last: {remote.label(saved.vault ?? "")}</li>
            <li>Your display settings, such as theme and text size</li>
          </ul>
          <p className="muted small">You agreed to this when you signed in. Signing out removes all of it.</p>
        </>
      ) : (
        <p>Nothing. When you reload or close this page, you sign in again.</p>
      )}
      <p className="muted small">Your notes, their names, the server's token and your PIN are never stored in the browser.</p>
      <button className="wide" onClick={() => void leave()}>
        Sign out
      </button>
    </div>
  );
}
