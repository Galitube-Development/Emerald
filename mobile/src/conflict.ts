// Conflict copies: the second version of a note that changed on two devices.

/** `Notes/Idea-conflict-0123456789abcdef.md` -> `Notes/Idea.md`. */
export function conflictOriginal(p: string): string | null {
  const m = /^(.*)-conflict-[0-9a-f]{16}(\.[^./]+)$/i.exec(p);
  return m ? m[1] + m[2] : null;
}
/** A new name for a second version of `path`. */
export function conflictName(path: string): string {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
  return path.replace(/\.md$/, `-conflict-${id}.md`);
}
