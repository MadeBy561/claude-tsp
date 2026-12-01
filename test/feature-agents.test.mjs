// `Agents` (src/features/agents.ts): the subagents picker, what runs in the background, and the pane.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Agents } from "../dist/features/agents.js";
import { paneLayout } from "../dist/view/agents.js";
import { fakeHost } from "./fixtures/host.mjs";

const agent = (conv, fields) => conv.add({ kind: "agent", agentType: "Explore", args: { description: "scan the code" }, ...fields }, "a");

test("with no subagent run and no agent type, the subagents picker is a toast", () => {
  const host = fakeHost({ agentTypes: [] });
  new Agents(host).pick();
  assert.deepEqual(host.toasts.map(toast => [toast.text, toast.tone]), [["No subagents", "warning"]]);
  assert.equal(host.picker, null);
});

test("the subagents picker lists this session's runs and the agent types Claude can start", () => {
  const host = fakeHost({ agentTypes: [{ name: "Explore", description: "Reads files, finds code", model: "haiku" }] });
  const run = agent(host.conv, { model: "haiku", agentStatus: "done", stats: { tools: 3, tokens: 1500 } });
  const agents = new Agents(host);
  agents.pick();
  const picker = host.picker;
  assert.equal(picker.options.props.title, "Subagents");
  assert.deepEqual(picker.items.map(item => item.id), [run.id, "type:Explore"]);
  assert.deepEqual(picker.items.map(item => item.detail), ["Explore · haiku", "Reads files, finds code"]);
  assert.deepEqual(picker.items.map(item => item.group), ["runs", "types"]);
  assert.deepEqual(picker.items[0].facts, { tools: "3", tok: "1.5K" });
  assert.equal(picker.items[0].dot, "success");
  assert.equal(picker.tab, "runs", "this session's runs are shown first when there are any");

  picker.options.choose("type:Explore", picker);
  assert.equal(host.picker, null);
  assert.equal(host.editor.text, "Use the Explore agent to ");

  agents.pick();
  host.picker.options.choose(run.id, host.picker);
  assert.equal(host.picker, null);
  assert.ok(agents.paneNode(paneLayout(175)), "choosing a run opens the pane on it");
});

test("the background count adds the tasks to the subagents still running", () => {
  const empty = fakeHost();
  assert.equal(new Agents(empty).backgroundCount(), 0);

  const host = fakeHost();
  host.conv.background.set("t1", { id: "t1", type: "local_bash", description: "npm test", startedAt: 0 });
  agent(host.conv, { agentStatus: "running", background: true, taskId: "x1" });
  agent(host.conv, { agentStatus: "done", background: true, taskId: "x2" });
  agent(host.conv, { agentStatus: "running", taskId: "x3" });
  assert.equal(new Agents(host).backgroundCount(), 2, "one task and one background subagent");
});

test("killing every background thing asks Claude Code to stop each task", async () => {
  const idle = fakeHost();
  await new Agents(idle).killAll();
  assert.deepEqual(idle.toasts.map(toast => [toast.text, toast.tone]), [["Nothing is running in the background", "info"]]);
  assert.deepEqual(idle.requests, []);

  const host = fakeHost();
  host.conv.background.set("t1", { id: "t1", type: "local_bash", description: "npm test", startedAt: 0 });
  agent(host.conv, { agentStatus: "running", taskId: "x1" });
  agent(host.conv, { agentStatus: "done", taskId: "x2" });
  await new Agents(host).killAll();
  assert.deepEqual(host.requests, [["stop_task", { task_id: "t1" }], ["stop_task", { task_id: "x1" }]]);
  assert.deepEqual(host.toasts.map(toast => toast.text), ["Stopped 2 tasks"]);
  assert.equal(host.drawn, 1);
});

test("the agents pane opens only after a subagent has run, and gives way to what is in the dock", () => {
  const empty = fakeHost();
  const idle = new Agents(empty);
  idle.togglePane();
  assert.deepEqual(empty.toasts.map(toast => [toast.text, toast.tone]), [["No subagent has run in this session yet", "info"]]);
  assert.equal(empty.drawn, 0);
  assert.equal(idle.paneNode(paneLayout(175)), null);

  const host = fakeHost({ approvals: [{}] });
  agent(host.conv, { agentStatus: "done" });
  const agents = new Agents(host);
  agents.togglePane();
  assert.deepEqual(host.toasts, []);
  assert.ok(agents.paneNode(paneLayout(175)));
  assert.equal(agents.paneNode(paneLayout(55)), null, "a drawer leaves the dock's approval the room");
  agents.togglePane();
  assert.equal(agents.paneNode(paneLayout(175)), null, "a second toggle hides the pane");

  const sheeted = fakeHost();
  agent(sheeted.conv, { agentStatus: "done" });
  const over = new Agents(sheeted);
  over.togglePane();
  sheeted.sheet = { id: "agent", head: "", size: "lg", body: () => [] };
  assert.equal(over.paneNode(paneLayout(175)), null, "the full view of one agent is the pane already");
});
