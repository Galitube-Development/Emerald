// What the interface remembers between starts: the phone's own storage. In the browser nothing
// is kept unless the person agreed to it (web/keep.ts).
import { WEB } from "./api";
import { Keep } from "./web/keep";

export const keep = WEB ? new Keep(() => localStorage) : null;
export const storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> = keep ?? localStorage;
