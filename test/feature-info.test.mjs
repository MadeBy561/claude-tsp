// `Info` (src/features/info.ts): the skills picker, the pages on claude.ai, the keys and commands sheet.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Info } from "../dist/features/info.js";
import { Keymap } from "../dist/keymap.js";
import { fakeHost } from "./fixtures/host.mjs";

const command = (name, extra = {}) => ({ name, description: `${name} does something`, icon: "sparkles", ...extra });
const infoHost = over => fakeHost({ remote: [], commands: () => [], accountLine: () => "", ...over });

test("with no skill or command from Claude Code, /skills says so", () => {
  const host = infoHost({});
  new Info(host).skills();
  assert.deepEqual(host.toasts.map(toast => [toast.text, toast.tone]), [["No skills or commands are available", "warning"]]);
  assert.equal(host.picker, null);
});

test("the skills picker leaves out the ones the surface runs and the internal ones, and fills the composer", () => {
  const host = infoHost({
    remote: [command("commit"), command("review", { icon: "terminal", description: "Review a pull request", hint: "needs gh" }), command("mine"), command("__internal")],
    commands: () => [{ name: "mine", description: "a local command", icon: "sparkles", run: () => undefined }],
  });
  new Info(host).skills();
  const picker = host.picker;
  assert.equal(picker.options.props.title, "Skills and commands");
  assert.deepEqual(picker.items.map(item => [item.id, item.label, item.group]), [
    ["commit", "/commit", "skills"],
    ["review", "/review", "builtin"],
  ]);
  assert.equal(picker.items[1].detail, "Review a pull request");
  assert.deepEqual(picker.items[1].badges, [{ text: "needs gh" }]);
  assert.deepEqual(picker.options.tabs.map(tab => [tab.id, tab.label]), [["all", "All"], ["skills", "Skills and plugins"], ["builtin", "Built in"]]);
  assert.equal(picker.tab, "all");

  picker.options.choose("review", picker);
  assert.equal(host.picker, null);
  assert.equal(host.editor.text, "/review ");
});

test("upgrade, privacy, the mobile app and stickers each open their own page, upgrade naming the plan", () => {
  const host = infoHost({ accountLine: () => "Claude Max" });
  const info = new Info(host);
  info.upgrade();
  info.privacy();
  info.mobileApp();
  info.stickers();
  assert.deepEqual(host.links.map(link => [link.id, link.url]), [
    ["upgrade", "https://claude.ai/upgrade/max?utm_source=claude_code&utm_medium=cli&utm_campaign=claude_tsp"],
    ["privacy", "https://claude.ai/settings/data-privacy-controls"],
    ["mobile", "https://claude.ai/mobile?entrypoint=claude_code_cli"],
    ["stickers", "https://www.stickermule.com/claudecode"],
  ]);
  assert.match(host.links[0].text, /^You are on Claude Max\. Plans are changed on claude\.ai/);

  // Signed out: the plan is left out of the sentence rather than left blank.
  const anonymous = infoHost({});
  new Info(anonymous).upgrade();
  assert.match(anonymous.links[0].text, /^Plans are changed on claude\.ai/);
});

test("the hotkeys sheet lists the bound keys, the local commands and how many more Claude Code has", () => {
  const host = infoHost({
    keymap: new Keymap(),
    remote: [command("a"), command("b"), command("c")],
    commands: () => [
      { name: "new", description: "a new session", icon: "plus", run: () => undefined },
      { name: "quit", description: "quit", icon: "x", run: () => undefined },
      { name: "hotkeys", description: "this sheet", icon: "keyboard", run: () => undefined },
      { name: "btw", description: "ask on the side", icon: "message", run: () => undefined },
      { name: "resume", description: "resume elsewhere", icon: "history" },
    ],
  });
  new Info(host).hotkeys();
  const sheet = host.sheet;
  assert.deepEqual([sheet.id, sheet.head, sheet.size], ["hotkeys", "Keys and commands", "md"]);
  const [keys, head, commands] = sheet.body();
  assert.deepEqual([keys.kind, keys.props.key], ["kv", "keys"]);
  const keys_ = keys.props.items.map(item => [item.k[0].t, item.v[0].t]);
  assert.ok(keys_.some(([key, what]) => key === "Esc" && what === "Stop Claude, or a running !command"), "the interrupt key is bound by default");
  assert.ok(keys_.some(([key]) => key === "Alt+A"), "so is the agents pane");
  assert.deepEqual(head.props.spans.map(span => span.t), ["Commands", "  3 more from Claude Code, skills and plugins: /skills"]);
  assert.deepEqual(commands.props.items.map(item => [item.k[0].t, item.v[0].t]), [["/btw", "ask on the side"]], "new, quit and hotkeys are left out, and so is one the surface does not run");
});
