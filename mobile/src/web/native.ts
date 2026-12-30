// Takes the place of every @tauri-apps package in the web app (see vite.config.ts): commands
// go to the person's server, and what only a phone can do does nothing.
import { remote } from "./connection";

// @tauri-apps/api
export const invoke = (cmd: string, args?: Record<string, unknown>) => remote.invoke(cmd, args);
export const listen = async (name: string, cb: (e: { payload: unknown }) => void) => remote.on(name, (payload) => cb({ payload }));

// The clipboard and links
export const writeText = (text: string) => navigator.clipboard.writeText(text);
export const openUrl = async (url: string) => void window.open(url, "_blank", "noopener,noreferrer");

// Vibration
const nothing = async () => undefined;
export { nothing as impactFeedback, nothing as notificationFeedback, nothing as selectionFeedback };
