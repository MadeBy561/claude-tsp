// `Handoff` (src/features/handoff.ts): remote control and a subtask on a fork of the session.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Handoff } from "../dist/features/handoff.js";
import { projectDir, sessionFile } from "../dist/paths.js";
import { fakeHost } from "./fixtures/host.mjs";

// Nothing of the user's own config is read or written: the config folder is a temp one, as is the project.
const root = mkdtempSync(join(tmpdir(), "ctsp-handoff-"));
process.env.CLAUDE_CONFIG_DIR = join(root, "config");
const cwd = join(root, "project");
mkdirSync(cwd, { recursive: true });
after(() => rmSync(root, { recursive: true, force: true }));

/** A project with one stored session, so the commands that need a transcript get past their check. */
const stored = id => {
  mkdirSync(projectDir(cwd), { recursive: true });
  writeFileSync(sessionFile(cwd, id), "");
};
/** The fake host's `linkSheet` records the page; this one also keeps the sheet open, as the app's does. */
const sheetHost = over => {
  const host = fakeHost({
    cwd,
    linkSheet(id, head, text, url, more = () => []) {
      host.links.push({ id, head, text, url });
      host.sheet = { id, head, size: "md", body: () => [], extra: more };
    },
    ...over,
  });
  return host;
};

test("a new handoff has nothing at work and no remote link", () => {
  const host = fakeHost({ cwd });
  const handoff = new Handoff(host);
  assert.equal(handoff.subtasks, 0);
  assert.equal(handoff.remoteLink, null);
});

test("remote control that is off is only said to be off; one that is on is disconnected", async () => {
  const host = fakeHost({ cwd });
  const handoff = new Handoff(host);
  await handoff.remoteControl("off");
  assert.deepEqual(host.toasts.map(toast => [toast.text, toast.tone]), [["Remote control is not on", "info"]]);
  assert.deepEqual(host.requests, []);
  assert.equal(host.drawn, 0);

  handoff.remoteLink = { url: "https://claude.ai/code/session/abc" };
  await handoff.remoteControl("stop");
  assert.equal(handoff.remoteLink, null);
  assert.deepEqual(host.requests, [["remote_control", { enabled: false }]]);
  assert.deepEqual(host.toasts.map(toast => toast.text), ["Remote control is not on", "Remote control disconnected"]);
  assert.equal(host.drawn, 1);
});

test("turning remote control on asks Claude Code for a link and shows it with a way to disconnect", async () => {
  const host = sheetHost({
    replies: { remote_control: { session_url: "https://claude.ai/code/session/xyz" } },
  });
  host.conv.sessionName = "Login fix";
  const handoff = new Handoff(host);
  await handoff.remoteControl("");
  assert.deepEqual(host.requests, [["remote_control", { enabled: true, name: "Login fix" }]]);
  assert.deepEqual(handoff.remoteLink, { url: "https://claude.ai/code/session/xyz" });
  assert.deepEqual(host.links.map(link => [link.id, link.head, link.url]), [["remote", "Remote control is on", "https://claude.ai/code/session/xyz"]]);
  assert.equal(host.sheet.id, "remote");
  const buttons = host.sheet.extra().filter(Boolean);
  assert.deepEqual(buttons.map(button => [button.props.key, button.props.text]), [["off", "Disconnect"]]);

  // The sheet's button runs the same disconnect.
  buttons[0].handlers.onClick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(handoff.remoteLink, null);
  assert.deepEqual(host.requests.at(-1), ["remote_control", { enabled: false }]);
  assert.deepEqual(host.toasts.at(-1).text, "Remote control disconnected");
});

test("a subtask with no task text asks for one, and a closed dialog starts nothing", async () => {
  const id = "11111111-2222-3333-4444-555555555555";
  stored(id);
  const asked = [];
  const runs = [];
  const host = fakeHost({
    cwd,
    askText: async options => (asked.push(options), null),
    claudeCli: async args => (runs.push(args), { ok: true, stdout: "{}", stderr: "" }),
  });
  host.conv.sessionId = id;
  const handoff = new Handoff(host);
  await handoff.subtask("");
  assert.equal(asked.length, 1);
  assert.deepEqual([asked[0].title, asked[0].placeholder, asked[0].multiline], ["Send a subagent off with your full context", "What should it do?", true]);
  assert.deepEqual(runs, [], "no claude process is started");
  assert.equal(handoff.subtasks, 0);
  assert.deepEqual(host.conv.items, [], "nothing is written to the conversation");
  assert.deepEqual(host.toasts, []);
});

test("a subtask with a task forks the session, and its report comes back as the next message", async () => {
  const id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  stored(id);
  const runs = [];
  const sent = [];
  const host = fakeHost({
    cwd,
    claudeCli: async (args, timeout) => (runs.push({ args, timeout }), { ok: true, stdout: `noise\n${JSON.stringify({ result: "The tests pass." })}`, stderr: "" }),
    submit: async (text, priority) => (sent.push({ text, priority }), undefined),
  });
  host.conv.sessionId = id;
  const handoff = new Handoff(host);
  await handoff.subtask("run the tests");
  assert.equal(runs.length, 1);
  assert.deepEqual(runs[0].args, ["--permission-mode", "default", "--resume", id, "--fork-session", "-p", "--output-format", "json", "run the tests"]);
  assert.equal(runs[0].timeout, 30 * 60_000);
  assert.deepEqual(host.toasts.map(toast => [toast.text, toast.tone]), [["Subtask started", "info"], ["The subtask finished", "success"]]);
  assert.deepEqual(sent, [{ text: 'Result of the subtask "run the tests":\n\nThe tests pass.', priority: "later" }]);
  assert.equal(handoff.subtasks, 0);
});
