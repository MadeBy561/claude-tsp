// Three small functions that used to be methods: `kv` (src/view/overlays.ts), `chooseActions` (src/picker.ts)
// and `plainLabel` (src/view/h.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseActions } from "../dist/picker.js";
import { plainLabel } from "../dist/view/h.js";
import { kv } from "../dist/view/overlays.js";

test("kv makes a muted key and a mono value, as one span each", () => {
  const plain = spans => spans.map(span => ({ t: span.t, s: span.s }));
  const item = kv("Effort levels", "low · high");
  assert.deepEqual(plain(item.k), [{ t: "Effort levels", s: "muted" }]);
  assert.deepEqual(plain(item.v), [{ t: "low · high", s: "mono" }]);
  assert.deepEqual(plain(kv("", "").k), [{ t: "", s: "muted" }]);
});

test("chooseActions offers using the picked row with Enter and closing with Esc", () => {
  assert.deepEqual(chooseActions("Use model"), [
    { id: "use", label: "Use model", keys: ["enter"], primary: true },
    { id: "close", label: "Close", keys: ["esc"], end: true },
  ]);
  // The label is the only thing the caller chooses.
  assert.equal(chooseActions("Select")[0].label, "Select");
  assert.equal(chooseActions("Select")[0].id, "use");
});

test("plainLabel drops a leading heading marker and any emphasis marks", () => {
  assert.equal(plainLabel("## What changed"), "What changed");
  assert.equal(plainLabel("###### six"), "six");
  assert.equal(plainLabel("a *b* `c` _d_ __e__"), "a b c d e");
  // A heading marker that is not at the start, or is a seventh hash, stays.
  assert.equal(plainLabel("Title # 2"), "Title # 2");
  assert.equal(plainLabel("  # indented"), "  # indented");
  assert.equal(plainLabel("####### seven"), "####### seven");
  assert.equal(plainLabel(""), "");
});
