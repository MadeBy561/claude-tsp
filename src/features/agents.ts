/**
 * Subagents and other work in the background: the pane beside the conversation, an agent's own
 * conversation in full, and the lists of agents, background tasks and workflows.
 */
import { existsSync } from "node:fs";
import type { Item } from "../model.js";
import { sidechainFile } from "../paths.js";
import { storedReasoning, withReasoning } from "../pi.js";
import { readEntries } from "../sessions.js";
import { agentsOf, agentsPane, agentTitle, type PaneLayout } from "../view/agents.js";
import { duration, firstLine, h, s, tokens, type Node } from "../view/h.js";
import type { PickerItem } from "../view/overlays.js";
import { TranscriptView } from "../view/transcript.js";
import { tape, tray, trayCards } from "../view/tray.js";
import type { Host } from "./host.js";

/** What this needs of the app. */
type Needs = Pick<Host, "conv" | "editor" | "cc" | "cwd" | "agentTypes" | "picker" | "approvals" | "questions" | "field" | "sheet" | "schedule" | "viewCtx" | "toast" | "copy" | "stopTask" | "openPicker">;

export class Agents {
  readonly #app: Needs;
  /** The agents pane beside the conversation: which agent it shows, and whether it follows the newest one running. */
  #pane: { focus: string | null } | null = null;
  #paneView: { id: string; view: TranscriptView } | null = null;
  /** The tray: the card looked at closer, and the count that brings the keyboard into the cards. */
  #trayPeek: string | null = null;
  #trayFocus = 0;
  #tape = false;
  /** What the command looked at closer has printed, read again while the look stays open. */
  #trayOutput: { ref: string; text: string; timer: ReturnType<typeof setInterval> | null } | null = null;

  constructor(app: Needs) {
    this.#app = app;
  }

  /** Stops every subagent and background task at once, as Claude Code's kill-agents key does. */
  async killAll(): Promise<void> {
    const ids = new Set<string>([...this.#app.conv.background.keys()]);
    for (const item of this.#app.conv.items) if (item.kind === "agent" && item.taskId && (item.agentStatus === "running" || item.agentStatus === "pending")) ids.add(item.taskId);
    if (!ids.size) {
      this.#app.toast("Nothing is running in the background");
      return;
    }
    await Promise.all([...ids].map(id => this.#app.cc.request("stop_task", { task_id: id }, 20_000).catch(() => null)));
    this.#app.toast(`Stopped ${ids.size} ${ids.size === 1 ? "task" : "tasks"}`);
    this.#app.schedule();
  }

  /** This session's subagent runs, and the agent types Claude can start. */
  pick(): void {
    const runs = this.#app.conv.agents();
    const types = this.#app.agentTypes;
    if (!runs.length && !types.length) {
      this.#app.toast("No subagents", "warning");
      return;
    }
    const items: PickerItem[] = [
      ...runs.map(item => ({
        id: item.id,
        label: firstLine(item.args?.description ?? item.agentType ?? "agent", 100),
        detail: [item.agentType, item.model, item.background ? "background" : ""].filter(Boolean).join(" · "),
        dot: item.agentStatus === "done" ? "success" : item.agentStatus === "failed" ? "error" : item.agentStatus === "aborted" ? "muted" : "pending",
        facts: { tools: item.stats?.tools ? String(item.stats.tools) : "", tok: item.stats?.tokens ? tokens(item.stats.tokens) : "" },
        group: "runs",
      })),
      ...types.map(type => ({ id: `type:${type.name}`, label: type.name, detail: firstLine(type.description, 120), icon: "users", group: "types", ...(type.model ? { badges: [{ text: type.model }] } : {}) })),
    ];
    this.#app.openPicker({
      props: { title: "Subagents", icon: "users", noun: "subagents", size: "lg", layout: "rows", preview: "side", columns: [{ id: "tools", head: "Tools", format: "num" }, { id: "tok", head: "Tokens", format: "num" }] },
      items,
      tabs: [
        { id: "runs", label: "This session", test: item => item.group === "runs" },
        { id: "types", label: "Agent types", test: item => item.group === "types" },
      ],
      tab: runs.length ? "runs" : "types",
      actions: [
        { id: "open", label: "Open", keys: ["enter"], primary: true },
        { id: "stop", label: "Stop", keys: ["ctrl", "x"], danger: true },
        { id: "close", label: "Close", keys: ["esc"], end: true },
      ],
      empty: "No subagents in this session yet",
      preview: id => {
        const type = id?.startsWith("type:") ? types.find(entry => `type:${entry.name}` === id) : undefined;
        if (type) return [h("text", { key: "title", role: "omp.picker.title", text: type.name }), h("md", { key: "about", text: type.description })];
        const item = runs.find(agent => agent.id === id);
        return item?.output ? [h("md", { key: "output", text: item.output.slice(0, 8000) })] : [h("text", { key: "none", spans: [s(item ? "No report yet" : "", "muted")] })];
      },
      choose: id => {
        const item = runs.find(agent => agent.id === id);
        if (item) {
          this.#app.picker = null;
          this.togglePane(item);
        } else if (id.startsWith("type:")) {
          this.#app.picker = null;
          this.#app.editor.set(`Use the ${id.slice(5)} agent to `);
        }
      },
      act: async (act, id) => {
        const item = runs.find(agent => agent.id === id);
        if (act === "stop" && item?.taskId && (item.agentStatus === "running" || item.agentStatus === "pending")) await this.#app.stopTask(item.taskId, firstLine(item.args?.description ?? "subagent", 60));
      },
    });
  }

  backgroundCount(): number {
    return this.#app.conv.background.size + this.#app.conv.items.filter(item => item.kind === "agent" && item.background && (item.agentStatus === "running" || item.agentStatus === "pending")).length;
  }

  /** What runs behind the conversation: background commands, monitors and subagents. */
  pickBackground(): void {
    const agents = this.#app.conv.items.filter(item => item.kind === "agent" && item.taskId && (item.agentStatus === "running" || item.agentStatus === "pending"));
    const tasks = [...this.#app.conv.background.values()];
    if (!agents.length && !tasks.length) {
      this.#app.toast("Nothing is running in the background", "warning");
      return;
    }
    const outputs = new Map<string, string>();
    const items = (): PickerItem[] => [
      ...tasks.map(task => ({ id: task.id, label: firstLine(task.description, 100), detail: task.type.replace(/^local_/, "").replace(/_/g, " "), dot: "pending", facts: { age: duration(Date.now() - task.startedAt) } })),
      ...agents.map(item => ({ id: item.taskId!, label: firstLine(item.args?.description ?? item.agentType ?? "agent", 100), detail: ["subagent", item.agentType, item.background ? "background" : ""].filter(Boolean).join(" · "), dot: "pending", facts: { age: duration(Date.now() - (item.startedAt ?? item.at)) } })),
    ];
    this.#app.openPicker({
      props: { title: "Running", icon: "list", noun: "tasks", size: "lg", layout: "rows", preview: "side", columns: [{ id: "age", head: "Running", format: "dim" }] },
      items: items(),
      searchable: false,
      actions: [
        { id: "open", label: "Show output", keys: ["enter"], primary: true },
        { id: "stop", label: "Stop", keys: ["ctrl", "x"], danger: true },
        { id: "close", label: "Close", keys: ["esc"], end: true },
      ],
      preview: id => {
        const text = id ? outputs.get(id) : undefined;
        return [text ? h("ansi", { key: "output", text: text.slice(-20_000) }) : h("text", { key: "none", spans: [s("Enter shows what it has printed so far", "muted")] })];
      },
      choose: async id => {
        const agent = agents.find(item => item.taskId === id);
        if (agent) {
          this.#app.picker = null;
          return this.togglePane(agent);
        }
        try {
          const result = await this.#app.cc.request("get_task_output", { task_id: id }, 10_000);
          outputs.set(id, String(result?.output ?? result?.text ?? JSON.stringify(result, null, 2)));
        } catch (error) {
          outputs.set(id, firstLine((error as Error).message, 200));
        }
      },
      act: async (act, id, picker) => {
        if (act !== "stop" || !id) return;
        await this.#app.stopTask(id, "the task");
        this.#app.conv.background.delete(id);
        picker.setItems(items().filter(item => item.id !== id));
        if (!picker.items.length) this.#app.picker = null;
      },
    });
  }

  /** Whether the agents pane is open. */
  get paneOpen(): boolean {
    return this.#pane !== null;
  }

  /** The tray's cards as they stand, and its node for the dock. */
  tray(): { node: Node; cards: number } {
    const cards = trayCards(this.#app.conv);
    if (this.#trayPeek && !cards.some(card => card.ref === this.#trayPeek)) this.#trayPeek = null;
    const conv = this.#app.conv;
    const main = this.#app.approvals.length || this.#app.questions.length ? "waiting" : conv.busy ? "working" : "idle";
    this.#watchOutput(cards.find(card => card.ref === this.#trayPeek)?.task?.id ?? null);
    return { node: tray(cards, { peek: this.#trayPeek, focus: this.#trayFocus, main, output: this.#trayOutput?.text ?? "", cwd: this.#app.cwd }), cards: cards.length };
  }

  /** Reads what the command `id` has printed, now and every two seconds, for as long as its closer look is open. */
  #watchOutput(id: string | null): void {
    const ref = id ? `job:${id}` : "";
    if ((this.#trayOutput?.ref ?? "") === ref) return;
    if (this.#trayOutput?.timer) clearInterval(this.#trayOutput.timer);
    this.#trayOutput = null;
    if (!id) return;
    const watch = { ref, text: "", timer: null as ReturnType<typeof setInterval> | null };
    const read = (): void => {
      void this.#app.cc
        .request("get_task_output", { task_id: id }, 10_000)
        .then(result => {
          const text = String(result?.output ?? result?.text ?? "");
          if (this.#trayOutput !== watch || text === watch.text) return;
          watch.text = text;
          this.#app.schedule();
        })
        .catch(() => undefined);
    };
    watch.timer = setInterval(read, 2000);
    watch.timer.unref?.();
    this.#trayOutput = watch;
    read();
  }

  /** The Tape, while it is open: the tray's work over time, in an overlay of its own. */
  tapeNode(): Node | null {
    if (!this.#tape) return null;
    return h("overlay", { key: "tape", role: "omp.overlay.tape", size: "full", modal: true }, [tape(this.#app.conv)]);
  }

  /** Whether the Tape is open: its live edge moves with the clock, so it is drawn again each second. */
  get tapeOpen(): boolean {
    return this.#tape;
  }

  /** Closes the Tape; false when it was not open. */
  closeTape(): boolean {
    if (!this.#tape) return false;
    this.#tape = false;
    this.#app.schedule();
    return true;
  }

  /** Brings the keyboard into the tray's cards; false when there are none. */
  focusTray(): boolean {
    if (!trayCards(this.#app.conv).length) return false;
    this.#trayFocus += 1;
    this.#app.schedule();
    return true;
  }

  /** What the user asked of a card: look closer, open it, stop it. */
  trayAction(name: string, ref: string): void {
    const cards = trayCards(this.#app.conv);
    const card = cards.find(entry => entry.ref === ref);
    // A row of the done card names a finished agent that has no card of its own.
    const agent = card?.agent ?? (ref.startsWith("agent:") ? agentsOf(this.#app.conv).find(entry => entry.item.id === ref.slice(6))?.item : undefined);
    switch (name) {
      case "tray.peek":
        this.#trayPeek = card ? card.ref : null;
        break;
      case "fleet.tape":
        this.#tape = ref === "on";
        break;
      case "tray.open":
      case "tray.thread":
        this.#tape = false;
        if (agent) {
          this.#trayPeek = null;
          this.#pane = { focus: agent.id };
        } else if (card?.item === "job") {
          this.#trayPeek = null;
          this.pickBackground();
        } else if (card?.item === "done") this.#trayPeek = card.ref;
        break;
      case "tray.stop":
      case "tray.kill":
        if (agent?.taskId && (agent.agentStatus === "running" || agent.agentStatus === "pending")) void this.#app.stopTask(agent.taskId, agentTitle(agent));
        else if (card?.task) void this.#app.stopTask(card.task.id, firstLine(card.task.description, 60)).then(() => this.#app.conv.background.delete(card.task!.id));
        break;
      case "agents.open":
        // The phone's chip: the pane with every agent of the session.
        if (agentsOf(this.#app.conv).length) this.#pane = { focus: null };
        break;
      default:
        break;
    }
    this.#app.schedule();
  }

  /** Opens the agents pane (on one agent, when given), or hides it. */
  togglePane(item?: Item): void {
    if (item) this.#pane = { focus: item.id };
    else if (this.#pane) this.#pane = null;
    else {
      const agents = agentsOf(this.#app.conv);
      if (!agents.length) {
        this.#app.toast("No subagent has run in this session yet");
        return;
      }
      // One agent: its conversation at once; several: the overview.
      this.#pane = { focus: agents.length === 1 ? agents[0]!.item.id : null };
    }
    this.#app.schedule();
  }

  /** The agents pane, or nothing while it is hidden or a narrow pane needs the dock for a question. */
  paneNode(layout: PaneLayout): Node | null {
    const pane = this.#pane;
    if (!pane) return null;
    // A drawer lies over the dock: an approval, a question or a form there comes first.
    if (!layout.beside && (this.#app.approvals.length || this.#app.questions.length || this.#app.field)) return null;
    // Full view shows the same conversation over the whole pane: beside it the pane would say it twice.
    if (this.#app.sheet?.id === "agent") return null;
    const agents = agentsOf(this.#app.conv);
    const focus = pane.focus ? (agents.find(entry => entry.item.id === pane.focus)?.item ?? null) : null;
    let transcript: Node[] = [];
    if (focus) {
      const sub = focus.sub;
      // A stored run keeps its messages in a file of its own beside the session.
      if (sub && !sub.items.length && focus.taskId && this.#app.conv.sessionId) {
        const path = sidechainFile(this.#app.cwd, this.#app.conv.sessionId, focus.taskId);
        try {
          if (existsSync(path)) this.#app.conv.loadSidechain(focus, withReasoning(readEntries(path), storedReasoning(this.#app.conv.sessionId, focus.taskId)));
        } catch {
          /* its report still shows */
        }
      }
      if (this.#paneView?.id !== focus.id) this.#paneView = { id: focus.id, view: new TranscriptView() };
      transcript = sub ? this.#paneView.view.build(sub, { ...this.#app.viewCtx(), sub: true }) : [];
    } else this.#paneView = null;
    return agentsPane(
      { agents, focus, transcript, layout, cwd: this.#app.cwd },
      {
        focus: id => {
          this.#pane = { focus: id };
          this.#app.schedule();
        },
        hide: () => this.togglePane(),
        stop: item => void this.#app.stopTask(item.taskId ?? "", agentTitle(item)),
        stopAll: () => void this.killAll(),
        copy: item => this.#app.copy(item.output ?? "", "Report"),
        full: item => this.#open(item),
      },
    );
  }

  /** A subagent's own conversation, drawn live as the transcript is. */
  #open(item: Item): void {
    const sub = item.sub;
    // A stored run keeps its messages in a file of its own beside the session.
    if (sub && !sub.items.length && item.taskId && this.#app.conv.sessionId) {
      const path = sidechainFile(this.#app.cwd, this.#app.conv.sessionId, item.taskId);
      try {
        if (existsSync(path)) this.#app.conv.loadSidechain(item, withReasoning(readEntries(path), storedReasoning(this.#app.conv.sessionId, item.taskId)));
      } catch {
        /* the report below still shows */
      }
    }
    const view = new TranscriptView();
    const title = firstLine(item.args?.description ?? item.agentType ?? "Subagent", 80);
    this.#app.sheet = {
      id: "agent",
      head: title,
      size: "lg",
      body: () => {
        const nodes = sub ? view.build(sub, { ...this.#app.viewCtx(), sub: true }) : [];
        const running = item.agentStatus === "running" || item.agentStatus === "pending";
        return [
          h("text", { key: "meta", spans: [s([item.agentType, item.model, item.agentStatus, item.stats?.tools ? `${item.stats.tools} tools` : "", item.stats?.tokens ? `${tokens(item.stats.tokens)} tok` : "", item.stats?.took != null ? duration(item.stats.took) : ""].filter(Boolean).join(" · "), "muted")] }),
          item.args?.prompt && !nodes.length ? h("card", { key: "prompt", role: "omp.user", tone: "user" }, [h("md", { key: "text", text: String(item.args.prompt).slice(0, 20_000) })]) : null,
          h("col", { key: "transcript", gap: "sm" }, nodes),
          !nodes.length && !running && item.output ? h("md", { key: "report", text: item.output.slice(0, 40_000) }) : null,
          !nodes.length && !item.output ? h("text", { key: "note", spans: [s(running ? "This subagent has not written anything yet." : "No transcript was kept for this run.", "muted")] }) : null,
        ];
      },
      extra: () => [
        (item.agentStatus === "running" || item.agentStatus === "pending") && item.taskId ? h("button", { key: "stop", text: "Stop", size: "md", variant: "danger", onClick: () => void this.#app.stopTask(item.taskId!, title) }) : null,
        h("button", { key: "copy", text: "Copy report", size: "md", onClick: () => this.#app.copy(item.output ?? "", "Report") }),
      ],
    };
    this.#app.schedule();
  }

  /** `/workflows`: the workflows of this session, running and finished. */
  pickWorkflows(): void {
    const running = [...this.#app.conv.background.values()].filter(task => /workflow/i.test(task.type));
    const finished = this.#app.conv.items.filter(item => item.kind === "tool" && /^workflow$/i.test(String(item.name ?? "")));
    if (!running.length && !finished.length) {
      this.#app.toast("No workflows have run in this session");
      return;
    }
    const items: PickerItem[] = [
      ...running.map(task => ({ id: `r:${task.id}`, label: firstLine(task.description, 100), detail: "running", dot: "pending", group: "Running" })),
      ...finished.map(item => ({ id: `f:${item.id}`, label: firstLine(String(item.args?.description ?? item.args?.name ?? item.args?.script ?? "workflow"), 100), detail: String(item.status ?? "done"), dot: item.status === "error" ? "error" : "success", group: "Finished" })),
    ];
    this.#app.openPicker({
      props: { title: "Workflows", subtitle: `${running.length} running · ${finished.length} finished`, icon: "list", noun: "workflows", size: "lg", layout: "rows", preview: "side" },
      items,
      grouped: true,
      searchable: true,
      actions: [
        { id: "open", label: "Details", keys: ["enter"], primary: true },
        { id: "stop", label: "Stop", keys: ["ctrl", "x"] },
        { id: "close", label: "Close", keys: ["esc"], end: true },
      ],
      preview: id => {
        const item = id?.startsWith("f:") ? finished.find(entry => entry.id === id.slice(2)) : undefined;
        const text = item ? JSON.stringify({ input: item.args, result: item.output ?? item.details }, null, 2).slice(0, 8000) : "";
        return text ? [h("code", { key: "json", lang: "json", wrap: true, text })] : [h("text", { key: "hint", spans: [s("Ctrl+X stops a running workflow; /tasks shows its output", "muted")] })];
      },
      choose: () => undefined,
      act: (act, id) => {
        if (act !== "stop" || !id?.startsWith("r:")) return;
        const task = running.find(entry => `r:${entry.id}` === id);
        this.#app.picker = null;
        void this.#app.stopTask(id.slice(2), firstLine(task?.description ?? "workflow", 60));
      },
    });
  }
}
