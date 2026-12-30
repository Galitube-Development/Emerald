// The web app on a computer: with room for it, the notes, the open note and its links stand
// side by side like in the desktop app. A tablet with the Android app keeps the phone's layout.
import { useSyncExternalStore } from "react";
import { WEB } from "./api";

const room = WEB ? matchMedia("(min-width: 900px)") : null;
export const isWide = () => !!room?.matches;

/** The parts of the desktop layout. web/Gate.tsx puts them here, so that the Android app
 *  doesn't carry them. */
export const desk: { parts: typeof import("./web/Desk") | null } = { parts: null };

const mark = () => document.documentElement.classList.toggle("wide", isWide());
if (room) {
  mark();
  room.addEventListener("change", mark);
}
const subscribe = (changed: () => void) => {
  room?.addEventListener("change", changed);
  return () => room?.removeEventListener("change", changed);
};
/** The desktop layout's parts while there is room for it. */
export const useDesk = () => (useSyncExternalStore(subscribe, isWide) ? desk.parts : null);
