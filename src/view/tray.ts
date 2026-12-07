/**
 * The tray: what runs behind the conversation, as cards joined to the top of
 * the composer. A subagent or a background command under way has a card of
 * its own; everything that finished is one card, which lists it when looked at
 * closer.
 *
 * Tern draws the tray (feature `tray`): the cards' widths and paging, the
 * selection and the keys, the bar of states under them, and on a phone a chip
 * in their place. The surface sends what the cards say and answers what the
 * user asks of one (`tray.*` actions on the tray's node). The node kinds and
 * role names are the protocol's, which calls them after omp; the words, the
 * order and the door each card opens are this surface's.
 */
import type { Node } from "@stencil-hq/tern";
import type { BackgroundTask, Conversation, Item } from "../model.js";
import { toolActivity } from "../model.js";
import { agentLive, agentsOf, agentTitle } from "./agents.js";
import { firstLine, h, plural, s, showPath, tokens, unmarked } from "./h.js";

/** A card's state, in the protocol's words. */
export type TrayStatus = "failed" | "queued" | "running" | "done" | "stopped";

/** One card of the tray. */
export interface TrayCard {
  /** What the tray's actions name the card by: `agent:<item id>`, `job:<task id>` or `done`. */
  ref: string;
  item: "agent" | "job" | "done";
  status: TrayStatus;
  name: string;
  /** The line under the name: what it is doing, or who finished. */
  doing: string;
  /** The model it runs on and how much it has read, for an agent. */
  model: string;
  stats: string;
  tools: number | undefined;
  /** When its clock started, and how long it ran once it stopped. */
  start: number;
  took: number | undefined;
  /** The agent the card stands for. */
  agent?: Item;
  task?: BackgroundTask;
  /** The finished agents the done card stands for, newest first. */
  entries?: Item[];
}

/** The state a finished agent ended in. */
export function endState(item: Item): "done" | "failed" | "stopped" {
  if (item.agentStatus === "failed") return "failed";
  return item.agentStatus === "aborted" || item.status === "cancelled" ? "stopped" : "done";
}

/** What an agent is doing now, in a line: its running call, else what Claude Code last said of it. */
function doing(item: Item): string {
  const steps = item.sub?.items ?? [];
  for (let index = steps.length - 1; index >= 0; index -= 1) {
    const step = steps[index]!;
    // The card's mark already says it runs: "Running" before what it runs would say it twice.
    if (step.kind === "tool" && (step.status === "running" || step.status === "pending")) return toolActivity(step).replace(/^Running\s+(?=\S)/, "");
    if (step.kind === "agent" && agentLive(step)) return `Waiting on ${agentTitle(step)}`;
  }
  return firstLine((item.activity || (item.agentStatus === "pending" ? "Queued" : "Working")).replace(/^Running\s+(?=\S)/, ""), 90);
}

/**
 * The cards, most pressing first: what runs (agents, then commands, each by
 * its start), then one card for everything that finished.
 */
export function trayCards(conv: Conversation): TrayCard[] {
  const agents = agentsOf(conv).map(entry => entry.item);
  const cards: TrayCard[] = [];
  for (const item of agents) {
    if (!agentLive(item)) continue;
    cards.push({
      ref: `agent:${item.id}`,
      item: "agent",
      status: item.agentStatus === "pending" ? "queued" : "running",
      name: agentTitle(item),
      doing: doing(item),
      model: item.model ?? "",
      stats: item.stats?.tokens ? `${tokens(item.stats.tokens)} tok` : "",
      tools: item.stats?.tools,
      start: item.startedAt ?? item.at,
      took: undefined,
      agent: item,
    });
  }
  cards.sort((a, b) => a.start - b.start);
  // A command a subagent is inside is that agent's work, said on its card: only what runs on its own is a card.
  const callIn = (where: Conversation | undefined, id: string | undefined): Item | undefined => (id ? where?.items.find(step => step.toolCallId === id) : undefined);
  const waitedFor = (step: Item | undefined): boolean => step?.status === "running" || step?.status === "pending";
  // So is a command the conversation itself is waiting on: it is the turn's work, in plain view, until it is
  // sent to the background.
  const inside = (task: BackgroundTask): boolean => waitedFor(callIn(conv, task.toolUseId)) || agents.some(item => agentLive(item) && callIn(item.sub, task.toolUseId));
  const tasks = [...conv.background.values()].filter(task => !inside(task)).sort((a, b) => a.startedAt - b.startedAt);
  for (const task of tasks) {
    // The command itself, when the call that started it is in the conversation; else the kind of work it is.
    const call = callIn(conv, task.toolUseId) ?? agents.map(item => callIn(item.sub, task.toolUseId)).find(Boolean);
    const command = String(call?.args?.command ?? "").trim();
    const kind = task.type === "local_bash" ? "Background command" : firstLine(task.type.replace(/^local_/, "").replace(/_/g, " "), 40);
    cards.push({ ref: `job:${task.id}`, item: "job", status: "running", name: firstLine(task.description, 60), doing: command ? firstLine(command, 140) : kind, model: "", stats: "", tools: undefined, start: task.startedAt, took: undefined, task });
  }
  // What a resumed session's agents did days ago is in the agents pane; the tray reports this sitting's work.
  const finished = agents.filter(item => !agentLive(item) && (item.endedAt ?? item.at) >= conv.since).sort((a, b) => (b.endedAt ?? b.at) - (a.endedAt ?? a.at));
  if (finished.length) {
    const names = finished.slice(0, 3).map(item => agentTitle(item));
    const failed = finished.filter(item => endState(item) === "failed").length;
    cards.push({
      ref: "done",
      item: "done",
      status: "done",
      // Finished, however it ended: the closer look says which ran to the end, failed or were stopped.
      name: `${finished.length} finished`,
      doing: `${failed ? `${failed} failed · ` : ""}${names.join(", ")}${finished.length > names.length ? `, +${finished.length - names.length}` : ""}`,
      model: "",
      stats: "",
      tools: undefined,
      start: 0,
      took: undefined,
      entries: finished,
    });
  }
  return cards;
}

/** Whether nothing in the tray is under way: Tern then keeps it to its dots until asked. */
export const trayQuiet = (cards: readonly TrayCard[]): boolean => !cards.some(card => card.status === "running" || card.status === "queued" || card.status === "failed");

const TONE: Record<TrayStatus, string> = { failed: "error", queued: "muted", running: "accent", done: "success", stopped: "muted" };
const GLYPH: Record<TrayStatus, string> = { failed: "▲", queued: "○", running: "●", done: "✓", stopped: "■" };

function dot(status: TrayStatus): Node {
  return h("text", { key: "dot", role: "omp.tray.dot", wrap: "none", spans: [s(GLYPH[status], TONE[status], status === "running" ? { fx: "pulse" } : {})] });
}

function clock(card: { start: number; took: number | undefined }, now: number): Node {
  const age = Math.max(0, Math.round(card.took ?? now - card.start));
  return h("elapsed", { key: "time", role: "omp.tray.time", age, format: "short", ...(card.took === undefined ? {} : { stopped: age }) });
}

/** What a card's menu offers beside opening it. */
function menu(card: TrayCard): { id: string; label: string; danger?: boolean }[] {
  if (card.status !== "running" && card.status !== "queued") return [];
  return [{ id: `tray.stop=${card.ref}`, label: card.item === "agent" ? "Stop" : "Cancel", danger: true }];
}

function face(card: TrayCard, now: number): Node {
  const acts = menu(card);
  const props = { key: card.ref, role: "omp.tray.card", item: card.item, ref: card.ref, status: card.status, tone: TONE[card.status], aria: `${card.name}, ${card.status}${card.doing ? `, ${card.doing}` : ""}`, ...(acts.length ? { actions: { menu: acts } } : {}) };
  if (card.item === "done") {
    return h("col", props, [h("row", { key: "head", role: "omp.tray.head", gap: "xs", align: "center" }, [dot("done"), h("text", { key: "name", role: "omp.tray.name", text: card.name, wrap: "none", truncate: "end", grow: 1 })]), h("text", { key: "doing", role: "omp.tray.doing", wrap: "none", truncate: "end", text: card.doing })]);
  }
  return h("col", props, [
    h("row", { key: "head", role: "omp.tray.head", gap: "xs", align: "center" }, [
      dot(card.status),
      h("text", { key: "name", role: "omp.tray.name", text: card.name, wrap: "none", truncate: "end", grow: 1 }),
      clock(card, now),
      card.tools !== undefined ? h("row", { key: "tools", role: "omp.tray.tools", align: "center" }, [h("text", { key: "count", wrap: "none", spans: [s("/", "dim"), s(String(card.tools))] }), h("icon", { key: "icon", name: "gear", tone: "muted" })]) : null,
    ]),
    h("row", { key: "doing", role: "omp.tray.doing", gap: "sm", align: "center" }, [h("text", { key: "call", role: "omp.tray.call", text: card.doing, wrap: "none", truncate: "end", grow: 1, shrink: 1 })]),
    card.model || card.stats
      ? h("row", { key: "meta", role: "omp.tray.meta", gap: "sm", align: "center" }, [
          card.model ? h("text", { key: "model", role: "omp.tray.model", text: card.model, wrap: "none", truncate: "end", grow: 1, shrink: 1 }) : h("spacer", { key: "fill", grow: 1 }),
          card.stats ? h("text", { key: "stats", role: "omp.tray.stats", text: card.stats, wrap: "none" }) : null,
        ])
      : null,
  ]);
}

/** The lines of an agent's closer look: the calls it made last, the newest at the end. */
function lastCalls(item: Item, now: number, cwd: string): Node[] {
  const out: Node[] = [];
  const steps = (item.sub?.items ?? []).filter(step => step.kind === "tool" || step.kind === "agent").slice(-5);
  for (const step of steps) {
    const running = step.kind === "agent" ? agentLive(step) : step.status === "running" || step.status === "pending";
    const failed = step.isError === true || step.status === "error";
    const name = step.kind === "agent" ? "Agent" : String(step.name || "tool").replace(/^mcp__/, "").replace(/__/g, " · ");
    // A file is named from the project, as the transcript names it.
    const file = step.args?.file_path ?? step.args?.path;
    const text = step.kind === "agent" ? agentTitle(step) : firstLine(step.args?.description ?? step.args?.command ?? (typeof file === "string" && cwd ? showPath(file, cwd) : file) ?? step.args?.pattern ?? step.args?.query ?? step.args?.url ?? "", 110);
    out.push(
      h("row", { key: step.id, role: "omp.tray.ev", state: running ? "run" : failed ? "err" : "ok", gap: "xs", align: "center" }, [
        h("text", { key: "tool", role: "omp.tray.ev.tool", text: name, wrap: "none" }),
        h("text", { key: "text", role: "omp.tray.ev.text", text, wrap: "none", truncate: "end", grow: 1 }),
        running && step.startedAt && now - step.startedAt > 5000 ? h("elapsed", { key: "time", role: "omp.tray.time", age: Math.round(now - step.startedAt), format: "short" }) : null,
      ]),
    );
  }
  return out;
}

const peekButton = (key: string, text: string, act: string, more: Record<string, unknown> = {}): Node => h("button", { key, text, size: "sm", actions: { click: act }, ...more });

/** The closer look at one card: who it is, what it was asked, its last calls, or the finished agents. */
function peek(card: TrayCard, now: number, state: TrayState): Node {
  const under = card.status === "running" || card.status === "queued";
  const buttons: (Node | null)[] =
    card.item === "done"
      ? []
      : [peekButton("open", card.item === "agent" ? "Open" : "Output", `tray.open=${card.ref}`, { keys: ["enter"] }), under ? peekButton("stop", card.item === "agent" ? "Stop" : "Cancel", `tray.stop=${card.ref}`, { tone: "error" }) : null];
  buttons.push(peekButton("close", "", "tray.peek=", { icon: "x", aria: "Close", title: "Close" }));
  const meta = card.item === "agent" ? [card.agent?.agentType, card.model, card.tools === undefined ? "" : plural(card.tools, "tool"), card.stats].filter(Boolean).join(" · ") : "";
  let body: (Node | null)[];
  if (card.item === "agent" && card.agent) {
    const task = firstLine(card.agent.args?.prompt ?? card.agent.args?.description ?? "", 200);
    const lines = lastCalls(card.agent, now, state.cwd);
    body = [task ? h("text", { key: "task", role: "omp.tray.peek.task", text: task, wrap: "none", truncate: "end" }) : null, lines.length ? h("col", { key: "tail", role: "omp.tray.tail" }, lines) : null];
  } else if (card.item === "done") {
    const shown = (card.entries ?? []).slice(0, 8);
    const earlier = (card.entries?.length ?? 0) - shown.length;
    body = [
      h("col", { key: "done", role: "omp.tray.done" }, [
        ...shown.map(item => {
          const status = endState(item);
          const facts = [item.model, item.stats?.took != null ? `${Math.max(1, Math.round(item.stats.took / 1000))}s` : "", item.stats?.tools ? plural(item.stats.tools, "tool") : ""].filter(Boolean).join(" · ");
          const line = firstLine(unmarked(status === "failed" ? item.error || item.output || "" : (item.output ?? "").trim().split("\n").find(Boolean) || ""), 120);
          return h("row", { key: item.id, role: "omp.tray.done.item", ref: `agent:${item.id}`, status, gap: "xs", align: "center", aria: [agentTitle(item), status, facts].filter(Boolean).join(", "), actions: { click: `tray.open=agent:${item.id}` } }, [
            dot(status),
            h("text", { key: "name", role: "omp.tray.name", text: agentTitle(item), wrap: "none", truncate: "end", shrink: 1 }),
            facts ? h("text", { key: "meta", role: "omp.tray.meta", wrap: "none", spans: [s(facts, "dim")] }) : null,
            line ? h("text", { key: "line", role: "omp.tray.line", text: line, wrap: "none", truncate: "end", grow: 1, shrink: 1 }) : null,
          ]);
        }),
        earlier > 0 ? h("text", { key: "more", role: "omp.tray.done.more", text: `+${earlier} earlier`, wrap: "none" }) : null,
      ]),
    ];
  } else {
    // A command's closer look is what it printed last.
    const printed = state.output.replace(/\s+$/, "").split("\n").slice(-4).join("\n");
    body = [h("text", { key: "task", role: "omp.tray.peek.task", text: card.doing, wrap: "none", truncate: "end" }), printed ? h("text", { key: "out", role: "omp.tray.out", text: printed, wrap: "none" }) : null];
  }
  return h("col", { key: "peek", role: "omp.tray.peek", ref: card.ref }, [
    h("row", { key: "head", role: "omp.tray.peek.head", gap: "xs", align: "center" }, [
      dot(card.status),
      h("text", { key: "name", role: "omp.tray.name", text: card.name, wrap: "none", truncate: "end", shrink: 1 }),
      meta ? h("text", { key: "meta", role: "omp.tray.peek.meta", text: meta, wrap: "none", truncate: "end", grow: 1, shrink: 1 }) : h("spacer", { key: "fill", grow: 1 }),
      card.item === "done" ? null : clock(card, now),
      ...buttons,
    ]),
    ...body,
  ]);
}

/** What the tray needs beside the cards. */
export interface TrayState {
  /** The card looked at closer, by its ref. */
  peek: string | null;
  /** Bumped to bring the keyboard into the cards. */
  focus: number;
  /** What the main conversation does. */
  main: "working" | "waiting" | "idle";
  /** What the command looked at closer has printed, as far as it is known. */
  output: string;
  /** The project folder, so a call names its file from there. */
  cwd: string;
}

/** A `tray.*` action as Tern or a button of ours sends it: the name, and the card it is about. */
export function trayAct(act: string, value: unknown): { name: string; ref: string } | null {
  if (!/^(tray\.|fleet\.tape|agents\.open)/.test(act)) return null;
  // Tern sends the action and its value apart; a terminal that only passes the click on sends `act=value`.
  const cut = typeof value === "string" ? -1 : act.indexOf("=");
  return cut < 0 ? { name: act, ref: typeof value === "string" ? value : "" } : { name: act.slice(0, cut), ref: act.slice(cut + 1) };
}

/**
 * The tray's node: hidden while there is nothing to show. What the user asks of
 * a card comes back as `tray.*` actions, on this node or on a button inside it.
 */
export function tray(cards: readonly TrayCard[], state: TrayState, now = Date.now()): Node {
  const looked = state.peek ? cards.find(card => card.ref === state.peek) : undefined;
  return h(
    "col",
    {
      key: "tray",
      role: "omp.tray",
      hub: true,
      ...(cards.length ? { main: state.main, ...(trayQuiet(cards) ? { quiet: true } : {}) } : { hidden: true }),
      ...(state.focus > 0 ? { focus: state.focus } : {}),
      ...(looked ? { peek: looked.ref } : {}),
    },
    [...cards.map(card => face(card, now)), looked ? peek(looked, now, state) : null],
  );
}

/** The most lanes the Tape draws: what runs, then the newest that finished. */
const TAPE_LANES = 16;

/** What a call acted on, as the door the Tape's inspector offers: a file to open. */
function door(step: Item): { kind: "file"; value: string } | undefined {
  const path = step.args?.file_path ?? step.args?.path ?? step.args?.notebook_path;
  return typeof path === "string" && path ? { kind: "file", value: path } : undefined;
}

/** One lane's spans: each call an agent made, or its whole run when its conversation is not at hand. */
function spans(item: Item, now: number): Node[] {
  const out: Node[] = [];
  for (const step of item.sub?.items ?? []) {
    if (step.kind !== "tool" && step.kind !== "agent") continue;
    const t0 = step.startedAt ?? step.at;
    const running = step.kind === "agent" ? agentLive(step) : step.status === "running" || step.status === "pending";
    const t1 = running ? undefined : (step.endedAt ?? (step.durationMs != null ? t0 + step.durationMs : t0 + 1));
    const target = step.kind === "tool" ? door(step) : undefined;
    out.push(h("row", { key: step.id, role: "omp.tape.span", t0, ...(t1 === undefined ? {} : { t1: Math.max(t1, t0 + 1) }), state: running ? "run" : step.isError === true || step.status === "error" ? "err" : "ok", label: firstLine(step.kind === "agent" ? `Agent ${agentTitle(step)}` : toolActivity(step), 90), ...(target ? { target } : {}) }));
  }
  if (!out.length) {
    const t0 = item.startedAt ?? item.at;
    const ended = agentLive(item) ? undefined : (item.endedAt ?? (item.stats?.took != null ? t0 + item.stats.took : Math.min(now, t0 + 1000)));
    out.push(h("row", { key: "run", role: "omp.tape.span", t0, ...(ended === undefined ? {} : { t1: Math.max(ended, t0 + 1) }), state: agentLive(item) ? "run" : endState(item) === "failed" ? "err" : "ok", label: agentTitle(item) }));
  }
  return out;
}

/**
 * The Tape: the tray's work over time, a lane for each agent and command with
 * what it did and when. Tern draws the axis, the cursor and the inspector from
 * this; nothing here is laid out by the surface.
 */
export function tape(conv: Conversation, now = Date.now()): Node {
  const cards = trayCards(conv);
  const lanes: Node[] = [];
  let start = now;
  const lane = (ref: string, name: string, kind: "agent" | "job", status: TrayStatus, meta: string, rows: Node[], began: number): void => {
    if (lanes.length >= TAPE_LANES) return;
    start = Math.min(start, began);
    lanes.push(h("col", { key: ref, role: "omp.tape.lane", ref, name, kind, status, ...(meta ? { meta } : {}) }, rows));
  };
  const facts = (item: Item): string => [item.model, item.stats?.tools ? plural(item.stats.tools, "tool") : ""].filter(Boolean).join(" · ");
  for (const card of cards) {
    if (card.item === "agent" && card.agent) lane(card.ref, card.name, "agent", card.status, facts(card.agent), spans(card.agent, now), card.start);
    else if (card.item === "job" && card.task) lane(card.ref, card.name, "job", card.status, "", [h("row", { key: "run", role: "omp.tape.span", t0: card.start, state: "run", label: card.doing })], card.start);
    else for (const item of card.entries ?? []) lane(`agent:${item.id}`, agentTitle(item), "agent", endState(item), facts(item), spans(item, now), item.startedAt ?? item.at);
  }
  return h("col", { key: "tape", role: "omp.tape", start, now, follow: true }, lanes);
}
