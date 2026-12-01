// `Marketplace` (src/features/marketplace.ts): the plugins of the session, before any `claude plugin` answer.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Marketplace } from "../dist/features/marketplace.js";
import { parseArgs } from "../dist/args.js";
import { fakeHost } from "./fixtures/host.mjs";

// Every read of the plugins and marketplaces is a `claude plugin …` process: pointed at a path that does not exist,
// the surface never runs the real binary, and the lists it starts from are the session's own.
const root = mkdtempSync(join(tmpdir(), "ctsp-market-"));
const cwd = join(root, "project");
mkdirSync(cwd, { recursive: true });
process.env.CLAUDE_TSP_BIN = join(root, "no-claude-here");
after(() => {
  delete process.env.CLAUDE_TSP_BIN;
  rmSync(root, { recursive: true, force: true });
});

/** A plugin folder with a manifest, as `--plugin-dir` passes one. */
const pluginDir = (name, manifest) => {
  const dir = join(root, name);
  mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
  writeFileSync(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify(manifest));
  return dir;
};

test("with no plugin loaded the picker says there are none, and keeps its tabs and actions", () => {
  const host = fakeHost({ cwd, plugins: [] });
  new Marketplace(host).pick();
  const picker = host.picker;
  assert.equal(picker.options.props.title, "Plugins");
  assert.deepEqual(picker.items, []);
  assert.equal(picker.options.empty, "No plugins");
  assert.deepEqual(picker.options.tabs.map(tab => [tab.id, tab.label]), [["mine", "Yours"], ["market", "Marketplace"]]);
  assert.equal(picker.tab, "mine");
  assert.deepEqual(picker.options.actions.map(action => action.id), ["details", "install", "remove", "toggle", "source", "refresh", "close"]);
});

test("a plugin's row says where it came from: the session's list, a builtin, or a --plugin-dir manifest", () => {
  const host = fakeHost({ cwd, plugins: [{ name: "widget", version: "1.2.0", path: join(cwd, "plugins", "widget") }] });
  new Marketplace(host).pick();
  assert.deepEqual(host.picker.items.map(item => [item.id, item.label, item.detail, item.dot, item.group]), [
    ["s:widget", "widget", "1.2.0 · plugins/widget · loaded in this session", "success", "session"],
  ]);

  const builtin = fakeHost({ cwd, plugins: [{ name: "core", path: "builtin" }] });
  new Marketplace(builtin).pick();
  assert.deepEqual(builtin.picker.items.map(item => [item.id, item.detail]), [["s:core", "built in · loaded in this session"]]);

  // Before the first turn names the plugins, the ones given on the command line are read from their manifests.
  const dir = pluginDir("from-disk", { name: "from-disk", version: "0.3.1" });
  host.plugins.length = 0;
  host.launch = parseArgs(["--plugin-dir", dir]);
  new Marketplace(host).pick();
  assert.deepEqual(host.picker.items.map(item => [item.id, item.detail]), [["s:from-disk", `0.3.1 · ${dir} · loaded in this session`]]);

  // A folder with no manifest is left to Claude Code, so it adds no row.
  const plain = join(root, "no-manifest");
  mkdirSync(plain, { recursive: true });
  host.launch = parseArgs(["--plugin-dir", plain]);
  new Marketplace(host).pick();
  assert.deepEqual(host.picker.items, []);
});

test("install, uninstall and enable only act on plugins they know, and say why", () => {
  const host = fakeHost({ cwd, plugins: [{ name: "widget", version: "1.2.0" }] });
  new Marketplace(host).pick();
  const picker = host.picker;
  // None of these starts a `claude` process: each is refused before one is run.
  picker.options.act("install", "s:widget", picker);
  picker.options.act("remove", "s:widget", picker);
  picker.options.act("toggle", "s:widget", picker);
  assert.deepEqual(host.toasts.map(toast => [toast.text, toast.tone]), [
    ["Pick a plugin on the Marketplace tab to install", "warning"],
    ["Only installed plugins can be uninstalled", "warning"],
    ["A plugin given with --plugin-dir is on for the session; installed ones can be switched", "warning"],
  ]);
});
