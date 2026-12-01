// `Rewind` (src/features/rewind.ts): the user messages a conversation can go back to, and the page over them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Rewind } from "../dist/features/rewind.js";
import { fakeHost } from "./fixtures/host.mjs";

/** A conversation as the model makes it: two prompts, a slash command, a local echo still unconfirmed. */
const spoken = () => {
  const host = fakeHost({ focus: "dock" });
  host.conv.onMessage({ type: "user", uuid: "u1", parent_tool_use_id: null, message: { content: "first question" } });
  host.conv.onMessage({ type: "assistant", uuid: "a1", parent_tool_use_id: null, message: { id: "m1", model: "claude-opus-5-5", content: [{ type: "text", text: "an answer" }] } });
  // The turn ends, as a `result` record ends it.
  host.conv.onMessage({ type: "result", subtype: "success" });
  host.conv.onMessage({ type: "user", uuid: "u2", parent_tool_use_id: null, message: { content: "<command-name>/model</command-name>\n<command-args>opus</command-args>" } });
  host.conv.onMessage({ type: "user", uuid: "u3", parent_tool_use_id: null, message: { content: "second question" } });
  host.conv.addUser("still being sent", [], "u4");
  return host;
};

test("an empty conversation has no message to go back to", () => {
  const rewind = new Rewind(fakeHost());
  assert.deepEqual(rewind.points(), []);
});

test("the points are the confirmed user messages that were not slash commands", () => {
  const rewind = new Rewind(spoken());
  assert.deepEqual(rewind.points().map(item => [item.uuid, item.text]), [["u1", "first question"], ["u3", "second question"]]);
});

test("opening with nothing to rewind to, or while Claude works, says why and opens nothing", async () => {
  const empty = fakeHost();
  const rewind = new Rewind(empty);
  await rewind.open();
  assert.equal(rewind.state, null);
  assert.deepEqual(empty.toasts, [{ text: "Nothing to rewind to yet", tone: "warning", action: undefined }]);

  const busyHost = spoken();
  busyHost.conv.busy = true;
  const busy = new Rewind(busyHost);
  await busy.open();
  assert.equal(busy.state, null);
  assert.deepEqual(busyHost.toasts.map(toast => [toast.text, toast.tone]), [["Stop Claude before rewinding", "warning"]]);
});

test("opening chooses the message asked for, or the last one, and clears the completion", async () => {
  const host = spoken();
  host.completion = { kind: "command", from: 0, items: [], selected: 0 };
  const rewind = new Rewind(host);
  await rewind.open();
  assert.equal(host.completion, null);
  assert.deepEqual(rewind.state.entries.map(item => item.uuid), ["u1", "u3"]);
  assert.deepEqual([rewind.state.at, rewind.state.mode], [1, "both"]);
  assert.equal(rewind.page, null, "no page is opened without a real Tern session");

  // Asked for by message: that one is chosen. One not among the points falls back to the last.
  await rewind.open(host.conv.items.find(item => item.kind === "user"));
  assert.equal(rewind.state.at, 0);
  await rewind.open(host.conv.items.find(item => item.kind === "assistant"));
  assert.equal(rewind.state.at, 1);
});

test("the arrows move along the points and stop at the ends, tab cycles the mode, escape closes", async () => {
  const host = spoken();
  const rewind = new Rewind(host);
  await rewind.open();
  const { state } = rewind;
  assert.equal(host.drawn, 1, "opening draws once");
  rewind.key(state, { name: "up" });
  assert.equal(state.at, 0);
  rewind.key(state, { name: "up" });
  assert.equal(state.at, 0, "the first message is as far back as it goes");
  rewind.key(state, { name: "down" });
  assert.equal(state.at, 1);
  rewind.key(state, { name: "down" });
  assert.equal(state.at, 1);
  rewind.key(state, { name: "home" });
  assert.equal(state.at, 0);
  rewind.key(state, { name: "end" });
  assert.equal(state.at, 1);
  assert.equal(host.drawn, 7, "each of the six moves draws once");

  const modes = [];
  for (let step = 0; step < 3; step += 1) {
    rewind.key(state, { name: "tab" });
    modes.push(state.mode);
  }
  assert.deepEqual(modes, ["conversation", "files", "both"]);

  rewind.key(state, { name: "escape" });
  assert.equal(rewind.state, null);
  assert.equal(host.focus, undefined, "the focus is told again on the surface that stays");
  assert.equal(host.drawn, 8, "the three tabs draw nothing, the close draws once");
  assert.equal(rewind.page, null);
});
