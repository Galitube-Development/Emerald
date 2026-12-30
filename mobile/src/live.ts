// The open note's text while it is typed, for what shows it besides the editor: the preview
// and the word count. Reading a long note on every keystroke is slow, so it is read after a
// short pause, and only while something shows it.
import { useSyncExternalStore } from "react";

let text: () => string = () => "";
let shown = "";
let timer = 0;
const listeners = new Set<() => void>();
const read = () => {
  clearTimeout(timer);
  timer = 0;
  shown = text();
  for (const l of listeners) l();
};

/** `now`: another note or version, not just typing. */
export function setLive(t: () => string, now = false) {
  text = t;
  if (listeners.size === 0) return;
  if (now) read();
  else if (!timer) timer = window.setTimeout(read, 150);
}
export const liveText = () => text();
const subscribe = (l: () => void) => {
  if (listeners.size === 0) shown = text();
  listeners.add(l);
  return () => {
    listeners.delete(l);
    if (listeners.size === 0) clearTimeout(timer), (timer = 0);
  };
};
export const useLive = () => useSyncExternalStore(subscribe, () => shown);
