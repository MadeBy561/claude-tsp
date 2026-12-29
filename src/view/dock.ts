/**
 * The dock: the working row and task HUD, queued messages, and the composer
 * with its context meter, chips and status facts.
 */
import { gauge, spark } from "./spark.js";
import type { TextEditor } from "../editor.js";
import type { Conversation, Image, Item } from "../model.js";
import { duration, firstLine, h, money, s, tokens, type ChangeEvent, type EditEvent, type Node, type SendEvent, type Span } from "./h.js";

/** The wire id of the composer's editor: the caret anchor of the completion popup. */
export const EDITOR_ID = "dock.editor.line.input";

export interface Attachment extends Image {
  name: string;
}

/** How a permission mode reads and is toned in the composer. */
export const MODES: Record<string, { label: string; tone: string; icon: string; hint: string }> = {
  default: { label: "Ask", tone: "muted", icon: "shield", hint: "Claude asks before it edits files or runs commands" },
  manual: { label: "Ask", tone: "muted", icon: "shield", hint: "Claude asks before it edits files or runs commands" },
  acceptEdits: { label: "Accept edits", tone: "accent", icon: "edit", hint: "File edits are applied without asking; commands still ask" },
  plan: { label: "Plan", tone: "info", icon: "plan", hint: "Claude explores and proposes a plan; nothing is changed until you approve it" },
  auto: { label: "Auto", tone: "success", icon: "sparkles", hint: "A classifier approves safe actions and asks about risky ones" },
  dontAsk: { label: "Don't ask", tone: "warning", icon: "shield", hint: "Anything not already allowed is denied without asking" },
  bypassPermissions: { label: "Bypass", tone: "error", icon: "warning", hint: "Every action runs without asking" },
};

export interface DockState {
  editor: TextEditor;
  attachments: Attachment[];
  /** Tern can open a picture in its annotator and hand back what was drawn on it. */
  annotate: boolean;
  /** The Vim mode label (`NORMAL`, `VISUAL`), or empty in insert mode or with Vim keys off. */
  vimMode: string;
  /** The selection to draw instead of the editor's own (Vim's Visual modes). */
  drawn: { anchor: number; cursor: number } | null;
  modelName: string;
  /** The model maker's logo, as an icon name. */
  modelIcon: string | undefined;
  effort: string;
  /** A newer claude-tsp on offer (its version), or empty. */
  update: string;
  /** A pane about a phone wide: the bar keeps what can be acted on and drops the figures. */
  narrow: boolean;
  /** Whether the model takes an effort level at all. */
  reasoning: boolean;
  /** A dialog owns the keyboard: the composer is not ready for a `send`. */
  blocked: boolean;
  /** Startup is not finished: Tern keeps what is typed until this clears. */
  starting: boolean;
  /** What the model is doing now, for the working row. */
  activity: string;
  /** Whether the task list is drawn above the composer. */
  showTasks: boolean;
  /** A draft set aside with Ctrl+S. */
  stashed: boolean;
  /** Tern draws the tray: what runs behind the conversation is its cards, not a pill and a chip. */
  tray: boolean;
  blob(image: { data?: string; mimeType?: string }): string | undefined;
}

export interface DockActions {
  submit(): void;
  interrupt(): void;
  pickModel(): void;
  cycleEffort(): void;
  showUpdate(): void;
  toggleAgents(): void;
  toggleUltracode(): void;
  cycleMode(): void;
  showContext(): void;
  showSession(): void;
  showUsage(): void;
  showBackground(): void;
  dequeue(): void;
  detach(index: number): void;
  /** Attachment INDEX came back from Tern's annotator, drawn on. */
  marked(index: number, picture: unknown): void;
  edit(event: EditEvent): void;
  undo(): void;
  send(event: SendEvent): void;
}

/** The live "working" indicator above the composer. */
function workingRow(conv: Conversation, state: DockState, on: DockActions, shared: boolean): Node {
  const retry = conv.retry;
  const label = retry
    ? `Retrying${retry.max ? ` (attempt ${retry.attempt}/${retry.max})` : ""} in ${duration(Math.max(0, retry.delayMs - (Date.now() - retry.at)))}`
    : conv.compacting
      ? "Compacting the conversation"
      : state.activity || "Working";
  return h("row", { key: "working", role: "omp.working", align: "center", gap: "sm", ...(retry ? { title: retry.error } : {}) }, [
    // What the spark does says what Claude does: a retry waits, Ultracode flares, a tool turns it, thought breathes.
    spark("spinner", retry ? "warn" : conv.ultracode ? "flare" : state.activity ? "work" : "think"),
    conv.runStartedAt ? h("elapsed", { key: "elapsed", age: Math.max(0, Date.now() - conv.runStartedAt), format: "short" }) : null,
    conv.runStartedAt ? h("text", { key: "sep", text: "·", role: "omp.working.sep" }) : null,
    h("shimmer", { key: "label", role: "omp.working.label", mode: "classic", palette: { low: "dim", mid: "muted", high: "accent" }, spans: [s(label, "muted")] }),
    // On a phone, where the row is shared with the task in hand, the count of thought gives its room to what Claude is doing.
    conv.thinkingTokens > 0 && !retry && !conv.compacting && !(state.narrow && shared) ? h("text", { key: "thinking", wrap: "none", spans: [s(`· ${tokens(conv.thinkingTokens)} tok`, "dim")] }) : null,
    h("row", { key: "fill", grow: 1 }),
    h("row", { key: "stop", role: "omp.working.stop", gap: "xs", align: "center", title: "Stop  esc", onClick: () => on.interrupt() }, [
      h("kbd", { key: "0", keys: ["escape"] }),
      h("text", { key: "1", text: "Stop" }),
    ]),
  ]);
}

function todoHud(conv: Conversation, state: DockState, busy: boolean): Node | null {
  const phases = conv.todos;
  if (!phases?.length || !state.showTasks) return null;
  const open = phases.some(phase => phase.items.some(item => item.status === "pending" || item.status === "active" || item.status === "blocked"));
  if (!open && !conv.busy) return null;
  return h("checklist", {
    key: "todo",
    role: "omp.hud.todo",
    mode: "hud",
    // Tern gives the task in hand half the working row: on a phone that left "T…" of what Claude is doing.
    ...(state.narrow && busy ? { max: { w: "15ch" } } : {}),
    phases: phases.map(phase => ({
      id: phase.id,
      title: phase.name,
      items: phase.items.map(item => ({ id: `${phase.id}.${item.id}`, text: item.text, status: item.status, ...(item.note ? { note: item.note } : {}) })),
    })),
  });
}

/** The work still running behind the conversation, as a pill that opens its list. */
function runningPill(conv: Conversation, on: DockActions): Node | null {
  // Subagents have a chip of their own in the composer (`agentsChip`): this pill is the rest.
  const agents: Item[] = [];
  const tasks = [...conv.background.values()];
  const count = agents.length + tasks.length;
  if (!count) return null;
  const started = Math.min(...agents.map(item => item.startedAt ?? item.at), ...tasks.map(task => task.startedAt));
  const only = count === 1 ? (agents[0] ? firstLine(agents[0].args?.description ?? agents[0].agentType ?? "subagent", 50) : firstLine(tasks[0]!.description, 50)) : `${count} running in the background`;
  return h("row", { key: "hud", role: "omp.hud", justify: "end" }, [
    h("row", { key: "jobs", role: "omp.hud.jobs", gap: "xs", align: "center", title: "Background work: click to list it", onClick: () => on.showBackground() }, [
      h("spinner", { key: "spin", style: "dots" }),
      h("text", { key: "glance", role: "omp.hud.glance", wrap: "none", truncate: "end", spans: [s(only, "muted")] }),
      h("text", { key: "sep", wrap: "none", spans: [s("·", "dim")] }),
      h("elapsed", { key: "age", age: Math.max(0, Date.now() - started), format: "short" }),
    ]),
  ]);
}

/**
 * The session's subagents as a chip that opens their pane, where Tern draws no
 * tray. It counts what is working, as the working row does: at rest it is only
 * the door to the ones that ran, with no figure to read as work.
 */
function agentsChip(conv: Conversation, on: DockActions): Node | null {
  const agents = conv.items.filter(item => item.kind === "agent");
  if (!agents.length) return null;
  const running = agents.filter(item => item.agentStatus === "running" || item.agentStatus === "pending").length;
  const ran = `${agents.length} subagent${agents.length === 1 ? "" : "s"} in this session`;
  return h("row", { key: "agents", role: "claude.composer.agents", ...(running ? { tone: "info" } : {}), gap: "xs", align: "center", title: `${running ? `${running} working, ` : ""}${ran}\nAlt+A shows them beside the conversation`, aria: running ? `${running} working, ${ran}` : ran, onClick: () => on.toggleAgents() }, [
    running ? spark("spin", "think", "Subagents are working") : h("icon", { key: "icon", name: "agents" }),
    h("text", { key: "label", wrap: "none", spans: [running ? s(`${running} working`, "info") : s("Agents", "muted")] }),
  ]);
}

function queueRows(conv: Conversation, on: DockActions): Node | null {
  const total = conv.queue.length;
  if (!total) return null;
  return h(
    "col",
    { key: "queue", role: "omp.queue", gap: "xs" },
    conv.queue.map((entry, index) =>
      h("row", { key: `q${index}`, role: "omp.queue.item", align: "center", gap: "sm", title: entry.priority === "later" ? "Sent after this turn" : entry.priority === "now" ? "Interrupts the turn" : "Taken at the next step" }, [
        h("icon", { key: "icon", name: entry.priority === "later" ? "clock" : "corner-down-right" }),
        h("text", { key: "text", wrap: "none", truncate: "end", grow: 1, text: (entry.text || `${entry.images.length} image${entry.images.length === 1 ? "" : "s"}`).replace(/\t/g, " ").replace(/\s*\r?\n\s*/g, " ↵ ") }),
        index === 0 && total > 1 ? h("badge", { key: "count", role: "omp.queue.count", text: `${total} queued`, title: `${total} messages queued` }) : null,
        h("row", { key: "edit", role: "omp.queue.edit", gap: "xs", align: "center", title: "Edit  Alt+↑", onClick: () => on.dequeue() }, [
          h("kbd", { key: "0", keys: ["alt", "up"] }),
          h("text", { key: "1", text: "Edit" }),
        ]),
      ]),
    ),
  );
}

function contextMeter(conv: Conversation, on: DockActions): Node | null {
  const window = conv.contextWindow;
  if (!window) return null;
  const used = Math.max(0, conv.contextTokens);
  const value = Math.min(1, used / window);
  const percent = Math.round(value * 100);
  return h("meter", {
    key: "context",
    role: "omp.composer.context",
    style: "bar",
    thresholds: { warn: 0.7, bad: 0.9 },
    total: tokens(window),
    title: [`Context ${percent}% used`, `${tokens(used)} of ${tokens(window)} tokens`].join("\n"),
    value,
    label: `${percent}%`,
    onClick: () => on.showContext(),
  });
}

function chips(state: DockState, on: DockActions): Node {
  const nodes = state.attachments.map((attachment, index) => {
    const blob = state.blob(attachment);
    return h("row", { key: `a${index}`, role: "omp.composer.chip", gap: "xs", align: "center", title: `Remove ${attachment.name}`, onClick: () => on.detach(index) }, [
      blob ? h("image", { key: "thumb", blob, alt: attachment.name, max: { h: "2lines", w: "8ch" }, ...(state.annotate ? { title: `Draw on ${attachment.name}`, actions: { click: "annotate" }, onChange: (event: ChangeEvent) => on.marked(index, event.value) } : {}) }) : h("icon", { key: "thumb", name: "image" }),
      h("text", { key: "name", wrap: "none", truncate: "middle", spans: [s(attachment.name, "muted")] }),
      h("icon", { key: "x", name: "x" }),
    ]);
  });
  return h("row", { key: "chips", gap: "sm", wrap: true, role: "omp.composer.chips", ...(nodes.length ? {} : { hidden: true }) }, nodes);
}

/** `5h 42%`: how much of a usage window is spent. */
function windowLabel(name: string): string {
  return ({ five_hour: "5h", seven_day: "7d", seven_day_opus: "7d opus", seven_day_sonnet: "7d sonnet", seven_day_overage_included: "7d+" } as Record<string, string>)[name] ?? name.replace(/_/g, " ");
}

/** The facts between the model chip and the send key: session, goal, plan limits, plugin statuses. */
function extras(conv: Conversation, state: DockState, on: DockActions): Node {
  // Tern draws the pane's folder and branch in this strip itself; these are the facts only Claude knows.
  const segs: Node[] = [];
  if (conv.sessionName) {
    segs.push(h("seg", { key: "session", role: "omp.status.session", side: "left", priority: 3, icon: "session", title: "Session details", spans: [s(firstLine(conv.sessionName, 40), "muted")], onClick: () => on.showSession() }));
  }
  if (conv.goal) segs.push(h("seg", { key: "goal", role: "claude.status.goal", side: "left", priority: 4, icon: "goal", tone: "accent", title: `Goal: ${conv.goal}`, spans: [s("goal", "accent")] }));
  if (state.stashed) segs.push(h("seg", { key: "stash", role: "claude.status.stash", side: "left", priority: 2, icon: "stash", title: "A draft is set aside: Ctrl+S brings it back", spans: [s("stashed", "muted")] }));
  if (state.update) segs.push(h("seg", { key: "update", role: "claude.status.update", side: "right", priority: 6, icon: "download", tone: "accent", title: `claude-tsp ${state.update} is out: click to see what is new and update`, spans: [s(`update ${state.update}`, "accent")], onClick: () => on.showUpdate() }));
  for (const name of ["five_hour", "seven_day"]) {
    const window = conv.rateWindows.get(name);
    if (!window) continue;
    const percent = Math.round(window.utilization * 100);
    const tone = percent >= 90 ? "error" : percent >= 70 ? "warning" : "muted";
    const resets = window.resetsAt ? `resets ${new Date(window.resetsAt * 1000).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}` : "";
    segs.push(h("seg", { key: `rate-${name}`, role: "claude.status.rate", side: "right", priority: name === "five_hour" ? 5 : 4, title: [`${windowLabel(name)} usage window: ${percent}% used`, resets].filter(Boolean).join("\n"), spans: [s(`${windowLabel(name)} ${percent}%`, tone)], onClick: () => on.showUsage() }));
  }
  for (const [key, text] of conv.statuses) {
    // On a phone's bar there is room for a few letters of a status line at best: it is left out rather than cut to "cach…".
    if (!text || state.narrow) continue;
    // The user's own status line outranks a plugin's status text when space runs out.
    const own = key === "status line";
    segs.push(h("seg", { key: `x-${key.replace(/[^\w-]/g, "_")}`, role: own ? "claude.status.line" : "claude.status.plugin", side: "right", priority: own ? 8 : 2, title: own ? "Claude Code's status line" : key, spans: [s(firstLine(text, own ? 90 : 60), "muted")] }));
  }
  return h("status", { key: "extras", role: "omp.composer.extras", transparent: true, grow: 1 }, segs);
}

/** Style runs over the draft: the shell sigil hidden behind its chip, a command name, pasted-text chips. */
function decorations(editor: TextEditor): { from: number; to: number; s: string }[] {
  const out: { from: number; to: number; s: string }[] = [];
  if (editor.text.startsWith("!")) out.push({ from: 0, to: editor.text.startsWith("!!") ? 2 : 1, s: "hide" });
  else if (editor.text.startsWith("/")) {
    const end = editor.text.search(/\s/);
    out.push({ from: 0, to: end < 0 ? editor.text.length : end, s: "accent" });
  }
  for (const paste of editor.pastes) {
    let from = editor.text.indexOf(paste.token);
    while (from >= 0) {
      out.push({ from, to: from + paste.token.length, s: "mark" });
      from = editor.text.indexOf(paste.token, from + paste.token.length);
    }
  }
  return out.sort((a, b) => a.from - b.from);
}

function placeholder(conv: Conversation, narrow: boolean): string | Span[] {
  // A phone has no Alt+Enter, and no room for a hint that wraps onto a second line.
  if (conv.busy) return narrow ? "Message Claude while it works" : "Message Claude while it works, or queue a follow-up with Alt+Enter";
  if (conv.suggestion) return [s(conv.suggestion, "dim"), s("   Tab", "dim mono")];
  if (conv.permissionMode === "plan") return "Describe what to plan";
  if (conv.sessionName) return [s(`“${firstLine(conv.sessionName, 60)}”`, "em")];
  return "How can I help you today?";
}

function composer(conv: Conversation, state: DockState, on: DockActions): Node {
  const editor = state.editor;
  const decor = decorations(editor);
  const shell = editor.text.startsWith("!");
  const usage = conv.cost > 0 ? money(conv.cost) : "";
  const privately = editor.text.startsWith("!!");
  const mode = MODES[conv.permissionMode] ?? MODES.default!;
  return h("col", { key: "editor", role: shell ? "omp.editor.bash" : "omp.editor", ...(conv.busy ? { tone: "pending" } : {}) }, [
    contextMeter(conv, on),
    chips(state, on),
    h("row", { key: "line", role: "omp.composer.line", align: "start", gap: "sm" }, [
      shell
        ? h("row", { key: "mode", role: "omp.composer.mode", gap: "xs", align: "center", title: privately ? "Runs in your shell · not sent to Claude" : "Runs in your shell" }, [
            h("text", { key: "0", spans: [s("bash", "bashMode")] }),
            privately ? h("icon", { key: "1", name: "eye-off", title: "Not sent to Claude" }) : null,
          ])
        : null,
      h("editor", {
        key: "input",
        text: editor.text,
        cursor: state.drawn?.cursor ?? editor.cursor,
        ...(state.drawn ? { anchor: state.drawn.anchor } : editor.anchor !== null ? { anchor: editor.anchor } : {}),
        ...(decor.length ? { decor } : {}),
        ...(shell ? { lang: "bash" } : {}),
        ...(state.vimMode ? { mode: state.vimMode } : {}),
        sendable: !state.blocked && !state.starting,
        ...(state.starting ? { typeahead: true } : {}),
        placeholder: placeholder(conv, state.narrow),
        maxLines: 18,
        aria: "Message Claude",
        onEdit: (event: EditEvent) => on.edit(event),
        onUndo: () => on.undo(),
        onSend: (event: SendEvent) => on.send(event),
      }),
    ]),
    h("row", { key: "bar", role: "omp.composer.bar", gap: "sm", align: "center" }, [
      h("row", { key: "model", role: "omp.composer.model", gap: "xs", align: "center", title: "Switch model  Alt+P", onClick: () => on.pickModel() }, [
        // Another maker's model shows its mark. Claude's own needs none: the effort gauge beside it is Claude's spark.
        state.modelIcon && !(state.reasoning && state.modelIcon === "provider:anthropic") ? h("icon", { key: "logo", name: state.modelIcon, role: "claude.composer.model.logo" }) : null,
        state.reasoning
          ? h("row", { key: "effort", role: "omp.composer.model.effort", align: "center", title: state.effort === "off" ? "Thinking is off  Alt+T" : `Effort: ${state.effort || "default"}  Alt+E`, onClick: () => on.cycleEffort() }, [gauge("gauge", state.effort || "auto")])
          : null,
        h("text", { key: "name", wrap: "none", spans: [s(state.modelName || "no model", "statusLineModel")] }),
        // On a phone the chip's room goes to the model's name: the pill says it opens without its chevron.
        state.narrow ? null : h("icon", { key: "chev", name: "chev" }),
      ]),
      // Claude's own chips share a group under a role Tern fades out when the pane loses focus and the
      // composer folds to its caption: on their own they would stay lit on top of that caption.
      h("row", { key: "chips", role: "omp.composer.effort", gap: "sm", align: "center" }, [
        conv.ultracode
          ? h("row", { key: "ultra", role: "claude.composer.ultracode", tone: "accent", gap: "xs", align: "center", title: "Ultracode is on: a workflow for every task\nClick to turn it off", onClick: () => on.toggleUltracode() }, [
              h("icon", { key: "icon", name: "sparkles", tone: "accent" }),
              h("text", { key: "label", wrap: "none", spans: [s("Ultracode", "accent")] }),
            ])
          : null,
        h("row", { key: "perm", role: "claude.composer.mode", tone: mode.tone, gap: "xs", align: "center", title: `${mode.hint}\nShift+Tab changes the mode`, onClick: () => on.cycleMode() }, [
          h("icon", { key: "icon", name: mode.icon, tone: mode.tone }),
          h("text", { key: "label", wrap: "none", spans: [s(mode.label, mode.tone)] }),
        ]),
        state.tray ? null : agentsChip(conv, on),
      ]),
      conv.busy && conv.tokPerSec > 0 && !state.narrow ? h("rate", { key: "rate", role: "omp.composer.rate", value: conv.tokPerSec, unit: "tok/s", title: "Generation rate" }) : null,
      extras(conv, state, on),
      h("text", { key: "usage", role: "omp.composer.usage", wrap: "none", text: usage, ...(usage ? { title: "Session cost" } : {}), onClick: () => on.showSession() }),
      conv.busy && editor.empty
        ? h("text", { key: "stop", role: "omp.composer.stop", text: "Stop", tone: "error", title: "Stop  esc", onClick: () => on.interrupt() })
        : h("kbd", { key: "send", role: "omp.composer.send", keys: ["enter"], ...(editor.empty ? {} : { tone: "accent" }), title: conv.busy ? "Send now  ⏎" : "Send  ⏎", onClick: () => on.submit() }),
    ]),
    // Light pooled under the composer, and the line that gathers along its edge while Claude works (the stylesheet moves both).
    h("text", { key: "glow", role: "claude.composer.glow", text: "\u200b" }),
    conv.busy ? h("text", { key: "beam", role: "claude.composer.beam", text: "\u200b" }) : null,
  ]);
}

/**
 * What runs behind the conversation, as Tern reads it: a pane whose dock lists a job is not put to sleep while it
 * sits idle (sleep stops the program, and its commands with it). The list is not drawn: the tray's cards, or the
 * pill where there is no tray, are how this surface shows the same work.
 */
function jobsNote(conv: Conversation): Node | null {
  const tasks = [...conv.background.values()];
  if (!tasks.length) return null;
  return h(
    "col",
    { key: "jobs-note", role: "omp.hud.jobs", hidden: true },
    tasks.slice(0, 2).map(task => h("row", { key: `j${task.id}`, role: "omp.hud.job", status: "running" }, [h("text", { key: "name", role: "omp.hud.job.name", wrap: "none", truncate: "end", text: firstLine(task.description, 80) })])),
  );
}

/**
 * The whole dock. `above` sits over the composer (the approval panel);
 * `instead` takes the composer's place (a question, a text field).
 */
export function dock(conv: Conversation, state: DockState, on: DockActions, above: Node | null | (Node | null)[] = null, instead: Node | null = null, tray: { node: Node; cards: number } | null = null): Node {
  const busy = conv.busy || conv.compacting || Boolean(conv.retry);
  const hud = todoHud(conv, state, busy);
  return h("col", { key: "dock" }, [
    // First, so the tray still follows the status row directly.
    jobsNote(conv),
    tray ? null : runningPill(conv, on),
    // The status row stands whenever the tray has cards, empty if need be: a folded tray's dots live in it.
    busy || hud || tray?.cards
      ? h("row", { key: "activity", role: "omp.hud.activity", align: "center", gap: "sm" }, [
          busy ? h("col", { key: "status", role: "omp.hud.status" }, [workingRow(conv, state, on, hud !== null)]) : h("row", { key: "status", grow: 1 }),
          hud,
        ])
      : null,
    tray?.node ?? null,
    queueRows(conv, on),
    ...(Array.isArray(above) ? above : [above]),
    instead ?? composer(conv, state, on),
  ]);
}

/** A failed turn's error, pinned above the composer until dismissed or the next turn. */
export function errorBanner(message: string, expanded: boolean, on: { details(): void; dismiss(): void }): Node {
  const clean = message.trim();
  const headline = clean.split("\n").find(line => line.trim())?.trim() || "Error";
  const long = clean !== headline || headline.length > 80;
  return h("row", { key: "error-banner", role: "omp.errorBanner", tone: "error", gap: "sm", align: expanded ? "start" : "center" }, [
    expanded
      ? h("text", { key: "text", wrap: "word", grow: 1, spans: [s(clean, "error")] })
      : h("text", { key: "text", truncate: "end", lines: 1, grow: 1, title: clean, spans: [s(headline, "error")] }),
    long ? h("button", { key: "details", role: "omp.btn", text: expanded ? "Less" : "Details", size: "sm", title: expanded ? "Less" : "Details", onClick: on.details }) : null,
    h("button", { key: "dismiss", role: "omp.btn", text: "Dismiss", size: "sm", title: "Dismiss", onClick: on.dismiss }),
  ]);
}

/** The panel shown in the composer's place while a rewind point is being chosen. */
export function rewindPanel(view: { text: string; dropped: number; index: number; total: number; files: string; mode: string }, on: { confirm(): void; cancel(): void; mode(): void }): Node {
  // The approval panel's frame: Tern draws it as a card in the composer's column.
  const what: Record<string, string> = { both: "Conversation and files", conversation: "Conversation only", files: "Files only" };
  return h("col", { key: "rewind", role: "omp.editor.ask.approval", gap: "md" }, [
    h("text", { key: "title", role: "omp.approval.title", tone: "accent", text: `Rewind to message ${view.index} of ${view.total}` }),
    h("text", { key: "text", lines: 2, truncate: "end", spans: [s(view.text, "muted")] }),
    h("text", {
      key: "note",
      wrap: "word",
      spans: [
        s(view.mode === "files" ? "The conversation stays as it is. " : view.dropped ? `${view.dropped} later ${view.dropped === 1 ? "block is" : "blocks are"} left behind in the old session; the message returns to the composer. ` : "The message returns to the composer to edit and send. ", "dim"),
        s(view.mode === "conversation" ? "Files are left as they are." : view.files, "dim"),
      ],
    }),
    h("row", { key: "actions", role: "omp.actions", gap: "sm", align: "center" }, [
      h("kbd", { key: "keys", keys: ["up"] }),
      h("kbd", { key: "keys2", keys: ["down"] }),
      h("text", { key: "hint", spans: [s("choose a message", "dim")] }),
      h("spacer", { key: "fill", grow: 1 }),
      h("button", { key: "mode", role: "omp.btn", text: what[view.mode] ?? view.mode, keys: ["tab"], size: "md", title: "What to restore  tab", onClick: on.mode }),
      h("button", { key: "cancel", role: "omp.btn", text: "Cancel", keys: ["escape"], size: "md", onClick: on.cancel }),
      h("button", { key: "confirm", role: "omp.btn", text: "Rewind here", keys: ["enter"], size: "md", variant: "primary", tone: "accent", onClick: on.confirm }),
    ]),
  ]);
}
