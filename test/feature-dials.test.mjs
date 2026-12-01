// `Dials` (src/features/dials.ts): the model's effort, its thinking, and what Claude may do without asking.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Dials } from "../dist/features/dials.js";
import { fakeHost } from "./fixtures/host.mjs";

const LEVELS = ["low", "medium", "high"];
const base = (over = {}) => {
  let refreshed = 0;
  // As App.refreshSettings does, the conversation's effort is what Claude Code says was applied.
  const readBack = host => {
    refreshed += 1;
    const applied = host.requests.filter(([subtype]) => subtype === "apply_flag_settings").at(-1);
    if (applied && applied[1].settings.effortLevel) host.conv.effort = applied[1].settings.effortLevel;
  };
  const host = fakeHost({ levels: () => LEVELS, modelName: () => "Fable 5.2", local: () => false, refreshSettings: async () => readBack(host), submitted: [], submit: async text => void host.submitted.push(text), ...over });
  return { host, dials: new Dials(host), refreshed: () => refreshed };
};

test("thinking is switched on or off through Claude Code, and the host learns which", async () => {
  const { host, dials } = base();
  await dials.setThinking(false);
  await dials.setThinking(true);
  assert.deepEqual(host.requests, [
    ["set_max_thinking_tokens", { max_thinking_tokens: 0 }],
    ["set_max_thinking_tokens", { max_thinking_tokens: null }],
  ]);
  assert.equal(host.thinkingOff, false);
  assert.deepEqual(host.toasts.map(toast => [toast.text, toast.tone]), [["Thinking off", "info"], ["Thinking on", "info"]]);

  const failing = base({ replies: { set_max_thinking_tokens: new Error("no such request\nsecond line") } });
  await failing.dials.setThinking(false);
  assert.deepEqual(failing.host.toasts.map(toast => [toast.text, toast.tone]), [["no such request", "error"]]);
});

test("cycling effort steps to the next level, asks for it with ultracode as it is, and says which", async () => {
  const { host, dials, refreshed } = base();
  host.conv.effort = "";
  await dials.cycleEffort();
  assert.deepEqual(host.requests, [["apply_flag_settings", { settings: { effortLevel: "low" } }]]);
  assert.equal(host.conv.effort, "low");
  assert.deepEqual(host.toasts.map(toast => toast.text), ["Effort: low"]);
  // At the last level it starts again, and an ultracode session keeps ultracode.
  host.conv.effort = "high";
  host.conv.ultracode = true;
  await dials.cycleEffort();
  assert.deepEqual(host.requests.at(-1), ["apply_flag_settings", { settings: { effortLevel: "low", ultracode: true } }]);
  assert.equal(host.toasts.at(-1).text, "Effort: low · ultracode stays on");
  assert.equal(refreshed(), 2, "the settings were read back both times");
  // A model with one level has nothing to cycle.
  const single = base({ levels: () => ["high"] });
  await single.dials.cycleEffort();
  assert.deepEqual(single.host.requests, []);
  assert.deepEqual(single.host.toasts.map(toast => [toast.text, toast.tone]), [["Fable 5.2 has no effort levels", "warning"]]);
});

test("a permission mode is set through Claude Code and named as its label, and bypass needs the launch flag", async () => {
  const { host, dials } = base({ replies: { set_permission_mode: { mode: "plan" } } });
  assert.equal(await dials.setMode("plan"), true);
  assert.deepEqual(host.requests, [["set_permission_mode", { mode: "plan" }]]);
  assert.equal(host.conv.permissionMode, "plan");
  assert.deepEqual(host.toasts.map(toast => [toast.text, toast.tone]), [["Plan mode", "info"]]);

  // Claude Code refusing a mode quietly is a false, not an error.
  const refused = base({ replies: { set_permission_mode: { mode: "default" } } });
  assert.equal(await refused.dials.setMode("acceptEdits"), false);
  assert.deepEqual(refused.host.toasts, []);
  assert.equal(refused.host.conv.permissionMode, "default");

  const quiet = base();
  assert.equal(await quiet.dials.setMode("bypassPermissions"), false);
  assert.deepEqual(quiet.host.requests, []);
  assert.deepEqual(quiet.host.toasts.map(toast => [toast.text, toast.tone]), [["Start with --allow-dangerously-skip-permissions to be able to bypass permissions", "warning"]]);
});

test("a mode named on the command line finds its alias, and an unknown word is refused by name", async () => {
  const { host, dials } = base({ replies: { set_permission_mode: { mode: "acceptEdits" } } });
  await dials.setModeArg("Edits");
  assert.deepEqual(host.requests, [["set_permission_mode", { mode: "acceptEdits" }]]);
  assert.equal(host.conv.permissionMode, "acceptEdits");
  await dials.setModeArg("not-a-mode");
  assert.deepEqual(host.requests.length, 1);
  assert.deepEqual(host.toasts.at(-1), { text: 'Unknown mode "not-a-mode". Try ask, edits, plan or auto', tone: "warning", action: undefined });
});

test("plan mode toggles, and a plan with text sends it after switching", async () => {
  const { host, dials } = base({ replies: { set_permission_mode: { mode: "plan" } } });
  await dials.plan("look at the cache");
  assert.deepEqual(host.requests, [["set_permission_mode", { mode: "plan" }]]);
  assert.deepEqual(host.submitted, ["look at the cache"]);
  // Already planning: the same command leaves plan mode.
  host.replies.set_permission_mode = { mode: "default" };
  await dials.plan("");
  assert.deepEqual(host.requests.at(-1), ["set_permission_mode", { mode: "default" }]);
  assert.equal(host.conv.permissionMode, "default");
  assert.deepEqual(host.toasts.map(toast => toast.text), ["Plan mode", "Ask mode"]);
});
