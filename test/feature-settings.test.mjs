// `Settings` (src/features/settings.ts): the `/settings` screen, its rows, and the keys that move in it.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Settings } from "../dist/features/settings.js";
import { fakeHost } from "./fixtures/host.mjs";

const dir = mkdtempSync(join(tmpdir(), "ctsp-test-"));
const config = join(dir, "claude");
process.env.CLAUDE_TSP_HOME = dir;
process.env.CLAUDE_CONFIG_DIR = config;

test.after(() => {
  delete process.env.CLAUDE_TSP_HOME;
  delete process.env.CLAUDE_CONFIG_DIR;
  rmSync(dir, { recursive: true, force: true });
});

const base = (over = {}) => {
  const host = fakeHost({
    levels: () => ["low", "medium", "high"],
    modelInfo: () => ({ value: "opus", displayName: "Opus 5.5", description: "", supportsAutoMode: true }),
    modelName: () => "Opus 5.5",
    outputStyles: ["default", "concise"],
    outputStyle: "default",
    statusLineCommand: "",
    thinkingOff: false,
    vim: { reset() {} },
    ...over,
  });
  const settings = new Settings(host);
  return { host, settings };
};

test("opening the screen starts on the session page with no row focused, and closes the completion", () => {
  const { host, settings } = base();
  host.completion = { kind: "command", from: 0, items: [], selected: 0 };
  settings.open();
  assert.deepEqual(settings.screen, { page: "session", focus: null });
  assert.equal(host.completion, null);
});

test("down and up move the focus along the page's rows and stop at its ends", () => {
  const { host, settings } = base();
  settings.open();
  settings.key({ name: "down" });
  assert.equal(settings.screen.focus, "model");
  settings.key({ name: "down" });
  assert.equal(settings.screen.focus, "effort");
  settings.key({ name: "down" });
  assert.equal(settings.screen.focus, "thinking");
  settings.key({ name: "up" });
  assert.equal(settings.screen.focus, "effort");
  // Up at the first row stays there.
  settings.screen.focus = "model";
  settings.key({ name: "up" });
  assert.equal(settings.screen.focus, "model");
  // With nothing focused, either arrow lands on the first row.
  settings.screen.focus = null;
  settings.key({ name: "up" });
  assert.equal(settings.screen.focus, "model");
  settings.screen.focus = null;
  settings.key({ name: "down" });
  assert.equal(settings.screen.focus, "model");
  assert.equal(host.toasts.length, 0);
});

test("tab turns to the display page and back, leaving no row focused", () => {
  const { settings } = base();
  settings.open();
  settings.key({ name: "down" });
  settings.key({ name: "tab", shift: false });
  assert.deepEqual(settings.screen, { page: "display", focus: null, editing: null });
  // On that page the rows are the display ones: statusLine is absent here, so clay is first.
  settings.key({ name: "down" });
  assert.equal(settings.screen.focus, "clay");
  settings.key({ name: "tab", shift: true });
  assert.deepEqual(settings.screen, { page: "session", focus: null, editing: null });
});

test("escape closes the whole screen", () => {
  const { host, settings } = base();
  settings.open();
  settings.key({ name: "down" });
  settings.key({ name: "escape" });
  assert.equal(settings.screen, null);
  assert.equal(host.drawn, 0, "closing asks for no redraw of its own");
});

test("left and right step a row's choice, and the preference is saved to display.json", () => {
  const { host, settings } = base();
  settings.open();
  settings.screen.focus = "steering-mode";
  settings.key({ name: "right" });
  assert.equal(host.prefs.steer, "later");
  settings.key({ name: "right" });
  assert.equal(host.prefs.steer, "now");
  // Past the last option it wraps round.
  settings.key({ name: "right" });
  assert.equal(host.prefs.steer, "next");
  settings.key({ name: "left" });
  assert.equal(host.prefs.steer, "now");
  assert.equal(host.drawn, 4, "each change asks for one redraw");
  // `change` ends by saving: the choice is in the state folder's display.json.
  assert.equal(JSON.parse(readFileSync(join(dir, "display.json"), "utf8")).steer, "now");
});
