import assert from "node:assert/strict";
import { test } from "node:test";
import { bundled, tapStep } from "../src/widgets.ts";

test("a quick action runs in the vault that is open", () => {
  assert.equal(tapStep({ action: "new" }, "Notes", ["Notes", "Work"]), "run");
  assert.equal(tapStep({ action: "search", vault: null }, "Notes", ["Notes"]), "run");
});

test("a note of the open vault opens right away", () => {
  assert.equal(tapStep({ action: "note", vault: "Notes", path: "Idea.md" }, "Notes", ["Notes"]), "run");
});

test("a note of another vault switches first", () => {
  assert.equal(tapStep({ action: "note", vault: "Work", path: "Plan.md" }, "Notes", ["Notes", "Work"]), "switch");
});

test("a vault that was removed is never opened, which would make it anew", () => {
  assert.equal(tapStep({ action: "note", vault: "Old", path: "Plan.md" }, "Notes", ["Notes", "Work"]), "gone");
});

test("many changes in a row refresh the widgets once", async () => {
  let n = 0;
  const b = bundled(() => void n++, 20);
  b.soon();
  b.soon();
  b.soon();
  assert.equal(n, 0);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(n, 1);
});

test("going to the background refreshes at once, and not again later", async () => {
  let n = 0;
  const b = bundled(() => void n++, 20);
  b.soon();
  b.now();
  assert.equal(n, 1);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(n, 1);
});
