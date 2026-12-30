// This tab's connection to the person's server.
import { keep } from "../storage";
import { Remote } from "./remote";

const two = (n: number) => String(n).padStart(2, "0");

export const remote = new Remote({
  fetch: (url, init) => fetch(url, init),
  today: () => {
    const d = new Date();
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  },
  hidden: () => document.visibilityState === "hidden",
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
});
addEventListener("online", () => remote.wake());
document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && remote.wake());

/** The app is being left: it disappears, and with it the question about unsaved text. */
export const LEFT = "emerald:left";

/** End the session here and on the server, and remove everything from the browser. */
export async function signOut(saved?: { server: string; session: string }) {
  keep!.forget();
  dispatchEvent(new Event(LEFT));
  // The request goes out even if the page is gone before the answer comes.
  await Promise.race([remote.logout(saved), new Promise((r) => setTimeout(r, 3000))]);
  // A new page keeps nothing of the old one in memory.
  location.reload();
}
