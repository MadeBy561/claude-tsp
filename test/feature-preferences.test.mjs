// `Preferences` (src/preferences.ts) keeps the surface's display choices in `display.json` in `stateDir()`.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Preferences } from "../dist/preferences.js";

const dir = mkdtempSync(join(tmpdir(), "ctsp-test-"));
process.env.CLAUDE_TSP_HOME = dir;
const display = join(dir, "display.json");

test.after(() => rmSync(dir, { recursive: true, force: true }));

const DEFAULTS = { statusLine: false, expandAll: false, hideThinking: false, showImages: true, showUsage: false, updateCheck: true, showCharts: true, compactTools: false, showTasks: true, clay: true, suggestions: true, autoCompact: true, autoRetry: true, steer: "next", traceCalls: false, vimKeys: false };
const OTHER = { statusLine: true, expandAll: true, hideThinking: true, showImages: false, showUsage: true, updateCheck: false, showCharts: false, compactTools: true, showTasks: false, clay: false, suggestions: false, autoCompact: false, autoRetry: false, steer: "later", traceCalls: true, vimKeys: true };

test("a new Preferences holds the defaults, whatever display.json says", () => {
  assert.deepEqual({ ...new Preferences() }, DEFAULTS);
  // Nothing is read until load() is asked for.
  writeFileSync(display, JSON.stringify(OTHER));
  assert.deepEqual({ ...new Preferences() }, DEFAULTS);
});

test("save then load on a second object brings back every field, from display.json in the state folder", () => {
  rmSync(display, { force: true });
  const saved = Object.assign(new Preferences(), OTHER);
  saved.save();
  assert.ok(existsSync(display), `preferences are written to ${display}`);
  const loaded = new Preferences();
  loaded.load();
  assert.deepEqual({ ...loaded }, OTHER);
});

test("a display.json that is missing or not JSON leaves the defaults", () => {
  rmSync(display, { force: true });
  const missing = new Preferences();
  missing.load();
  assert.deepEqual({ ...missing }, DEFAULTS);
  writeFileSync(display, "{ this is not json");
  const broken = new Preferences();
  broken.load();
  assert.deepEqual({ ...broken }, DEFAULTS);
});

test("a steer value the file should not hold loads as next, and one it should loads as itself", () => {
  writeFileSync(display, JSON.stringify({ steer: "sometimes" }));
  const wrong = new Preferences();
  wrong.load();
  assert.equal(wrong.steer, "next");
  writeFileSync(display, JSON.stringify({ steer: "now" }));
  const right = new Preferences();
  right.load();
  assert.equal(right.steer, "now");
  assert.equal(right.expandAll, false, "the other fields, absent here, are the defaults");
});
