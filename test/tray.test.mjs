import assert from "node:assert/strict";
import { test } from "node:test";
import { TextEditor } from "../dist/editor.js";
import { Conversation } from "../dist/model.js";
import { paneCss } from "../dist/theme.js";
import { dock } from "../dist/view/dock.js";
import { endState, tape, tray, trayAct, trayCards, trayQuiet } from "../dist/view/tray.js";

const all = (node, out = []) => (out.push(node), (node.children ?? []).forEach(child => child && all(child, out)), out);
const byRole = (root, role) => all(root).filter(node => node.props.role === role);
const textOf = node => all(node).map(entry => entry.props.text ?? (entry.props.spans ?? []).map(span => span.t).join("")).join(" ");

const tool = (id, name, args, extra = {}) => ({ id, kind: "tool", v: 1, at: 0, text: "", name, args, status: "done", toolCallId: id, ...extra });
const agent = (id, description, extra = {}) => ({ id, kind: "agent", v: 1, at: 1000, text: "", agentType: "general-purpose", args: { description, prompt: `Do: ${description}` }, agentStatus: "done", ...extra });
/** A conversation holding `items`, and a subagent's own conversation holding `steps`. */
const convOf = items => Object.assign(new Conversation(), { items });
const sub = steps => convOf(steps);
const rest = { peek: null, focus: 0, main: "idle", output: "", cwd: "/proj" };

test("what runs has a card each, most pressing first; everything that finished is one card", () => {
  const ticking = tool("c1", "Bash", { command: "for i in 1 2; do echo $i; done", description: "Print ticks" }, { status: "running", startedAt: 5000 });
  const conv = convOf([
    agent("a1", "count lines", { endedAt: 3000, model: "Haiku", stats: { tools: 1, tokens: 7000, took: 2000 }, output: "9 lines" }),
    agent("a2", "slow ticker", { agentStatus: "running", startedAt: 4000, model: "Haiku", stats: { tools: 1, tokens: 3800 }, sub: sub([ticking]) }),
    agent("a3", "queued one", { agentStatus: "pending", at: 6000 }),
    agent("a4", "broke", { agentStatus: "failed", endedAt: 9000, error: "no such file" }),
    agent("a5", "stopped one", { agentStatus: "aborted", endedAt: 8000 }),
  ]);
  // A command of the session's own, and the one the running subagent is inside.
  conv.background.set("j1", { id: "j1", type: "local_bash", description: "Watch the clock", startedAt: 4500 });
  conv.background.set("j2", { id: "j2", type: "local_bash", description: "Print ticks", startedAt: 5000, toolUseId: "c1" });
  // A command the conversation itself waits on is the turn's work; one it sent to the background is a card.
  conv.items.push(tool("m1", "Bash", { command: "sleep 30" }, { status: "running", startedAt: 5200 }), tool("m2", "Bash", { command: "sleep 60", run_in_background: true }, { status: "done", startedAt: 5300 }));
  conv.background.set("j3", { id: "j3", type: "local_bash", description: "Wait here", startedAt: 5200, toolUseId: "m1" });
  conv.background.set("j4", { id: "j4", type: "local_bash", description: "Wait behind", startedAt: 5300, toolUseId: "m2" });
  const cards = trayCards(conv);
  assert.deepEqual(cards.map(card => [card.ref, card.item, card.status, card.name]), [
    ["agent:a2", "agent", "running", "slow ticker"],
    ["agent:a3", "agent", "queued", "queued one"],
    ["job:j1", "job", "running", "Watch the clock"],
    ["job:j4", "job", "running", "Wait behind"],
    ["done", "done", "done", "3 finished"],
  ]);
  assert.equal(cards[3].doing, "sleep 60");
  assert.equal(cards[0].doing, "Print ticks");
  assert.equal(cards[0].stats, "3.8K tok");
  assert.equal(cards[1].doing, "Queued");
  // The finished, newest first, with what failed said up front.
  assert.equal(cards[4].doing, "1 failed · broke, stopped one, count lines");
  assert.deepEqual(cards[4].entries.map(entry => [entry.id, endState(entry)]), [["a4", "failed"], ["a5", "stopped"], ["a1", "done"]]);
  assert.equal(trayQuiet(cards), false);
});

test("agents that ended before this sitting are the session's history: the tray does not report them", () => {
  const conv = convOf([agent("a1", "last week's", { endedAt: 3000 }), agent("a2", "just now", { endedAt: 9000 }), agent("a3", "still at it", { agentStatus: "running", startedAt: 2000 })]);
  conv.since = 5000;
  const cards = trayCards(conv);
  assert.deepEqual(cards.map(card => [card.ref, card.name]), [["agent:a3", "still at it"], ["done", "1 finished"]]);
  conv.since = 10_000;
  assert.deepEqual(trayCards(conv).map(card => card.ref), ["agent:a3"]);
});

test("a tray with nothing under way is quiet, and one with no cards is hidden", () => {
  const done = convOf([agent("a1", "count lines", { endedAt: 3000 })]);
  const quiet = tray(trayCards(done), rest, 10_000);
  assert.equal(quiet.props.role, "omp.tray");
  assert.equal(quiet.props.quiet, true);
  assert.equal(quiet.props.hidden, undefined);
  assert.equal(byRole(quiet, "omp.tray.card").length, 1);
  const empty = tray(trayCards(new Conversation()), rest, 10_000);
  assert.equal(empty.props.hidden, true);
  assert.equal(empty.children.length, 0);
  const busy = convOf([agent("a2", "slow ticker", { agentStatus: "running", startedAt: 4000 })]);
  assert.equal(tray(trayCards(busy), { ...rest, main: "working" }, 10_000).props.quiet, undefined);
});

test("a card says who it is, what it does, on what model, and offers to stop while it runs", () => {
  const conv = convOf([agent("a2", "slow ticker", { agentStatus: "running", startedAt: 4000, model: "Haiku", stats: { tools: 2, tokens: 3800 }, activity: "Thinking it over" })]);
  const node = tray(trayCards(conv), { ...rest, main: "working" }, 10_000);
  const card = byRole(node, "omp.tray.card")[0];
  assert.equal(card.props.ref, "agent:a2");
  assert.equal(card.props.item, "agent");
  assert.equal(card.props.status, "running");
  assert.deepEqual(card.props.actions.menu, [{ id: "tray.stop=agent:a2", label: "Stop", danger: true }]);
  assert.equal(byRole(card, "omp.tray.name")[0].props.text, "slow ticker");
  assert.equal(byRole(card, "omp.tray.time")[0].props.age, 6000);
  assert.equal(byRole(card, "omp.tray.call")[0].props.text, "Thinking it over");
  assert.equal(byRole(card, "omp.tray.model")[0].props.text, "Haiku");
  assert.match(textOf(byRole(card, "omp.tray.tools")[0]), /2/);
});

test("the closer look shows an agent's task and last calls, a command's output, and the finished by name", () => {
  const steps = [tool("c0", "Read", { file_path: "/proj/a.ts" }, { startedAt: 4100, durationMs: 50 }), tool("c1", "Bash", { command: "sleep 9", description: "Wait" }, { status: "running", startedAt: 4200 })];
  const conv = convOf([agent("a1", "count lines", { endedAt: 3000, output: "9 lines\nmore", model: "Haiku", stats: { tools: 1, took: 4200 } }), agent("a2", "slow ticker", { agentStatus: "running", startedAt: 4000, sub: sub(steps) })]);
  conv.background.set("j1", { id: "j1", type: "local_bash", description: "Watch the clock", startedAt: 4500 });
  const cards = trayCards(conv);

  const agentLook = byRole(tray(cards, { ...rest, peek: "agent:a2" }, 12_000), "omp.tray.peek")[0];
  assert.equal(agentLook.props.ref, "agent:a2");
  assert.equal(byRole(agentLook, "omp.tray.peek.task")[0].props.text, "Do: slow ticker");
  assert.deepEqual(byRole(agentLook, "omp.tray.ev").map(row => [row.props.state, byRole(row, "omp.tray.ev.tool")[0].props.text]), [["ok", "Read"], ["run", "Bash"]]);
  // A file is named from the project.
  assert.equal(byRole(agentLook, "omp.tray.ev.text")[0].props.text, "a.ts");
  assert.deepEqual(all(agentLook).filter(node => node.kind === "button").map(node => node.props.actions.click), ["tray.open=agent:a2", "tray.stop=agent:a2", "tray.peek="]);

  const jobLook = byRole(tray(cards, { ...rest, peek: "job:j1", output: "one\ntwo\nthree\nfour\nfive\n" }, 12_000), "omp.tray.peek")[0];
  assert.equal(byRole(jobLook, "omp.tray.out")[0].props.text, "two\nthree\nfour\nfive");

  const doneLook = byRole(tray(cards, { ...rest, peek: "done" }, 12_000), "omp.tray.peek")[0];
  const rows = byRole(doneLook, "omp.tray.done.item");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].props.actions.click, "tray.open=agent:a1");
  assert.match(textOf(rows[0]), /count lines.*Haiku · 4s · 1 tool.*9 lines/);
  // A look at a card that is gone is not drawn.
  assert.equal(byRole(tray(cards, { ...rest, peek: "agent:gone" }, 12_000), "omp.tray.peek").length, 0);
});

test("an action names its card whether Tern sends the value apart or in one word", () => {
  assert.deepEqual(trayAct("tray.open", "agent:a2"), { name: "tray.open", ref: "agent:a2" });
  assert.deepEqual(trayAct("tray.stop=job:j1", undefined), { name: "tray.stop", ref: "job:j1" });
  assert.deepEqual(trayAct("tray.peek", ""), { name: "tray.peek", ref: "" });
  assert.deepEqual(trayAct("fleet.tape", "on"), { name: "fleet.tape", ref: "on" });
  assert.deepEqual(trayAct("agents.open", undefined), { name: "agents.open", ref: "" });
  assert.equal(trayAct("click", undefined), null);
  assert.equal(trayAct("copy-answer", "x"), null);
});

test("the Tape has a lane for each agent and command, with its calls as spans", () => {
  const steps = [tool("c0", "Read", { file_path: "/proj/a.ts" }, { startedAt: 4100, durationMs: 50 }), tool("c1", "Bash", { command: "sleep 9", description: "Wait" }, { status: "running", startedAt: 4200 }), tool("c2", "Grep", { pattern: "x" }, { startedAt: 4150, durationMs: 20, isError: true })];
  const conv = convOf([agent("a1", "count lines", { startedAt: 1000, endedAt: 3000 }), agent("a2", "slow ticker", { agentStatus: "running", startedAt: 4000, sub: sub(steps) })]);
  conv.background.set("j1", { id: "j1", type: "local_bash", description: "Watch the clock", startedAt: 4500 });
  const node = tape(conv, 12_000);
  assert.equal(node.props.role, "omp.tape");
  assert.equal(node.props.start, 1000);
  assert.equal(node.props.now, 12_000);
  const lanes = byRole(node, "omp.tape.lane");
  assert.deepEqual(lanes.map(lane => [lane.props.ref, lane.props.kind, lane.props.status, lane.props.name]), [["agent:a2", "agent", "running", "slow ticker"], ["job:j1", "job", "running", "Watch the clock"], ["agent:a1", "agent", "done", "count lines"]]);
  const spans = byRole(lanes[0], "omp.tape.span").map(span => span.props);
  assert.deepEqual(spans.map(span => [span.state, span.t0, span.t1]), [["ok", 4100, 4150], ["run", 4200, undefined], ["err", 4150, 4170]]);
  assert.deepEqual(spans[0].target, { kind: "file", value: "/proj/a.ts" });
  // An agent whose conversation is not at hand is one span, its whole run.
  assert.deepEqual(byRole(lanes[2], "omp.tape.span").map(span => [span.props.t0, span.props.t1, span.props.state]), [[1000, 3000, "ok"]]);
});

test("the dock carries the tray over the composer; without one, a chip counts only what works", () => {
  const state = { editor: new TextEditor(), attachments: [], vimMode: "", drawn: null, modelName: "Opus 5.5", modelIcon: "provider:anthropic", effort: "high", reasoning: true, blocked: false, starting: false, activity: "", showTasks: true, stashed: false, tray: false, blob: () => undefined };
  const actions = new Proxy({}, { get: () => () => undefined });
  const conv = convOf([agent("a1", "count lines", { endedAt: 3000 }), agent("a2", "slow ticker", { agentStatus: "running", startedAt: 4000 })]);
  conv.background.set("j1", { id: "j1", type: "local_bash", description: "Watch the clock", startedAt: 4500 });

  // No tray: the pill for the command, and the chip saying how many agents work.
  const plain = dock(conv, state, actions);
  assert.equal(byRole(plain, "omp.hud.glance").length, 1);
  assert.equal(byRole(plain, "omp.tray").length, 0);
  assert.match(textOf(byRole(plain, "claude.composer.agents")[0]), /1 working/);
  // At rest the chip is the door to the agents that ran, with no count to read as work.
  const resting = dock(convOf([agent("a1", "count lines", { endedAt: 3000 }), agent("a3", "list files", { endedAt: 3500 })]), state, actions);
  assert.match(textOf(byRole(resting, "claude.composer.agents")[0]), /Agents/);
  assert.doesNotMatch(textOf(byRole(resting, "claude.composer.agents")[0]), /\d/);
  assert.match(byRole(resting, "claude.composer.agents")[0].props.title, /2 subagents in this session/);

  // With the tray: its cards say it all, right after the status row, which stands for a folded tray's dots.
  const cards = trayCards(conv);
  const withTray = dock(conv, { ...state, tray: true }, actions, null, null, { node: tray(cards, rest, 10_000), cards: cards.length });
  assert.equal(byRole(withTray, "omp.hud.glance").length, 0);
  assert.equal(byRole(withTray, "claude.composer.agents").length, 0);
  const order = withTray.children.filter(child => child && !child.props.hidden).map(child => child.props.role);
  assert.deepEqual(order.slice(0, 2), ["omp.hud.activity", "omp.tray"]);
  assert.equal(order.at(-1), "omp.editor");
});

test("beside the agents pane the tray stays over the composer", () => {
  const css = paneCss({ beside: 576, measure: 736, touch: false });
  assert.match(css, /\[data-role="omp\.tray"\]:not\(\[data-role\] \[data-role\]\)[^{]*\{ margin-left: 0 !important; align-self: center !important; \}/);
  assert.match(css, /\[data-role="omp\.tray"\]:not\(\[data-role\] \[data-role\]\) \{ max-width: 720px !important; \}/);
});
