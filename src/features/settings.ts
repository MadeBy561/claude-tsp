/**
 * The settings screen (`/settings`): its rows, what changing one does, and its keys.
 */
import type { Key } from "@stencil-hq/tern";
import { configDir } from "../paths.js";
import { PROFILE } from "../profile.js";
import { CLAUDE_CHOICES, CLAUDE_SETTINGS, getKey, getNested, setKey, setNested, settingsPath } from "../settingsfile.js";
import { MODES } from "../view/dock.js";
import { firstLine, type Node } from "../view/h.js";
import { prefsNode, type PrefsRow } from "../view/overlays.js";
import { EFFORT_DETAIL } from "./dials.js";
import type { Host } from "./host.js";

/** The settings screen while it is open: its page, the focused row, and a menu if one is open. */
export interface Prefs {
  page: string;
  focus: string | null;
  /** The row whose menu is open, and the option under the cursor. */
  editing?: { row: string; option: string } | null;
}

/** What this needs of the app. */
type Needs = Pick<Host, "conv" | "launch" | "cwd" | "outputStyle" | "outputStyles" | "statusLineCommand" | "statusLineAt" | "fold" | "foldRev" | "thinkingOff" | "vim" | "completion" | "applyStyles" | "respawn" | "modelInfo" | "modelName" | "levels" | "runStatusLine" | "schedule" | "toast" | "prefs" | "dials" | "config" | "update">;

export class Settings {
  readonly #app: Needs;
  screen: Prefs | null = null;

  constructor(app: Needs) {
    this.#app = app;
  }

  #rows(): { id: string; title: string; page: string; rows: PrefsRow[] }[] {
    const conv = this.#app.conv;
    const levels = this.#app.levels();
    const auto = this.#app.modelInfo()?.supportsAutoMode === true;
    const modes = ["default", "acceptEdits", "plan", ...(auto ? ["auto"] : []), "dontAsk", ...(this.#app.launch.allowBypass ? ["bypassPermissions"] : [])];
    return [
      {
        id: "model",
        title: "Model",
        page: "session",
        rows: [
          { id: "model", label: "Model", hint: "The model answering this session", control: { k: "action", label: this.#app.modelName() || "Choose…", act: "pick-model" } },
          ...(levels.length > 1 ? [{ id: "effort", label: "Effort", hint: "How hard the model thinks before it answers", control: { k: "choice", value: conv.effort, options: levels.map(level => ({ value: level, label: level, detail: EFFORT_DETAIL[level] })), style: "menu" } }] : []),
          { id: "thinking", label: "Extended thinking", hint: "Let the model reason before it answers; some models always think  Alt+T", changed: this.#app.thinkingOff, defaultLabel: "on", control: { k: "switch", on: !this.#app.thinkingOff } },
          ...(this.#app.outputStyles.length ? [{ id: "output-style", label: "Output style", hint: "How Claude writes its replies; saved for this project", control: { k: "choice", value: this.#app.outputStyle, options: this.#app.outputStyles.map(style => ({ value: style, label: style })), style: "menu" } }] : []),
        ],
      },
      {
        id: "permissions",
        title: "Permissions",
        page: "session",
        rows: [
          { id: "mode", label: "Mode", hint: "What Claude may do without asking  Shift+Tab", control: { k: "choice", value: conv.permissionMode === "manual" ? "default" : conv.permissionMode, options: modes.map(mode => ({ value: mode, label: MODES[mode]!.label, detail: MODES[mode]!.hint })), style: "menu" } },
          { id: "rules", label: "Rules", hint: "The allow, ask and deny rules in force", control: { k: "action", label: "Show…", act: "pick-permissions" } },
        ],
      },
      {
        id: "turns",
        title: "Turns",
        page: "session",
        rows: [
          { id: "auto-compaction", label: "Auto-compact", hint: "Summarize the conversation when the context window fills. Changing it starts Claude Code again on this session", changed: !this.#app.prefs.autoCompact, defaultLabel: "on", control: { k: "switch", on: this.#app.prefs.autoCompact } },
          { id: "auto-retry", label: "Auto-retry", hint: "Retry a failed request after a short wait. Changing it starts Claude Code again on this session", changed: !this.#app.prefs.autoRetry, defaultLabel: "on", control: { k: "switch", on: this.#app.prefs.autoRetry } },
          {
            id: "steering-mode",
            label: "Messages while Claude works",
            hint: "What Enter does during a turn. Alt+Enter always queues for after the turn",
            changed: this.#app.prefs.steer !== "next",
            defaultLabel: "next step",
            control: { k: "choice", value: this.#app.prefs.steer, options: [{ value: "next", label: "At the next step" }, { value: "later", label: "After the turn" }, { value: "now", label: "Stop and send" }], style: "segmented" },
          },
        ],
      },
      {
        id: "claude-code",
        title: "Claude Code",
        page: "session",
        rows: (() => {
          // Claude Code's own /config settings, read from and written to the user's settings file.
          const path = settingsPath("userSettings", configDir(), this.#app.cwd);
          const choices = CLAUDE_CHOICES.map(choice => {
            const stored = getNested(path, choice.path);
            const value = typeof stored === "string" ? stored : choice.default;
            return { id: `ccc:${choice.id}`, label: choice.label, hint: `${choice.hint}. Saved in Claude Code's settings`, changed: value !== choice.default, defaultLabel: choice.options.find(option => option.value === choice.default)?.label ?? choice.default, control: { k: "choice", value, options: choice.options, style: "menu" } } as PrefsRow;
          });
          return [...choices, ...CLAUDE_SETTINGS.map(setting => {
            const stored = getKey(path, setting.key);
            const on = typeof stored === "boolean" ? stored : setting.default;
            return { id: `cc:${setting.key}`, label: setting.label, hint: `${setting.hint}. Saved in Claude Code's settings`, changed: on !== setting.default, defaultLabel: setting.default ? "on" : "off", control: { k: "switch", on } } as PrefsRow;
          })];
        })(),
      },
      {
        id: "composer",
        title: "Composer",
        page: "session",
        rows: [
          { id: "suggestions", label: "Prompt suggestions", hint: "Offer a next prompt after each turn; Tab takes it. Applies from the next session", changed: !this.#app.prefs.suggestions, defaultLabel: "on", control: { k: "switch", on: this.#app.prefs.suggestions } },
          { id: "vim-keys", label: "Vim keys", hint: "Normal, Insert and Visual modes in the composer; Esc leaves Insert mode", changed: this.#app.prefs.vimKeys, defaultLabel: "off", control: { k: "switch", on: this.#app.prefs.vimKeys } },
        ],
      },
      {
        id: "look",
        title: "Look",
        page: "display",
        rows: [
          ...(this.#app.statusLineCommand ? [{ id: "status-line", label: "Claude Code status line", hint: "Run the status line command from Claude Code's settings and draw its line among the composer's facts", changed: this.#app.prefs.statusLine, defaultLabel: "off", control: { k: "switch", on: this.#app.prefs.statusLine } }] : []),
          { id: "clay", label: "Claude accent", hint: "Claude's clay as the accent color; off uses the Tern theme's own accent. Everything else always follows the theme", changed: !this.#app.prefs.clay, defaultLabel: "on", control: { k: "switch", on: this.#app.prefs.clay } },
        ],
      },
      {
        id: "updates",
        title: "Updates",
        page: "display",
        rows: [{ id: "update-check", label: "Check for updates", hint: "Ask GitHub once a day whether a newer claude-tsp is out. Nothing is installed until you say so  /update", changed: !this.#app.prefs.updateCheck, defaultLabel: "on", control: { k: "switch", on: this.#app.prefs.updateCheck } }],
      },
      {
        id: "transcript",
        title: "Transcript",
        page: "display",
        rows: [
          { id: "trace-calls", label: "Trace Bash calls", hint: "Record which lines of Claude's commands run, for step-by-step replay. A traced command starts with a tracing line, so rules that allow commands by their text no longer match and Claude Code asks more often", changed: this.#app.prefs.traceCalls, defaultLabel: "off", control: { k: "switch", on: this.#app.prefs.traceCalls } },
          { id: "expand-all", label: "Expand every block", hint: "Open tool cards and thinking by default  Ctrl+O", changed: this.#app.prefs.expandAll, defaultLabel: "off", control: { k: "switch", on: this.#app.prefs.expandAll } },
          { id: "hide-thinking", label: "Hide thinking", hint: "Leave the model's reasoning out of the transcript", changed: this.#app.prefs.hideThinking, defaultLabel: "off", control: { k: "switch", on: this.#app.prefs.hideThinking } },
          { id: "show-tasks", label: "Task list", hint: "Draw the task list above the composer while there is open work  Ctrl+T", changed: !this.#app.prefs.showTasks, defaultLabel: "on", control: { k: "switch", on: this.#app.prefs.showTasks } },
          { id: "show-usage", label: "Token usage per message", hint: "A line under each reply with its tokens, time to first token and speed", changed: this.#app.prefs.showUsage, defaultLabel: "off", control: { k: "switch", on: this.#app.prefs.showUsage } },
          { id: "compact-tools", label: "Compact tool calls", hint: "Draw each tool call as one line, and close runs of them up", changed: this.#app.prefs.compactTools, defaultLabel: "off", control: { k: "switch", on: this.#app.prefs.compactTools } },
          { id: "show-charts", label: "Chart tables of numbers", hint: "Follow a table of numbers in a reply with a bar chart of it", changed: !this.#app.prefs.showCharts, defaultLabel: "on", control: { k: "switch", on: this.#app.prefs.showCharts } },
          { id: "show-images", label: "Show images", hint: "Draw attached and tool-result images inline", changed: !this.#app.prefs.showImages, defaultLabel: "on", control: { k: "switch", on: this.#app.prefs.showImages } },
        ],
      },
    ];
  }

  open(): void {
    this.#app.completion = null;
    // No row is focused until a key moves to one: Tern scrolls a focused row to the top of the page, under its sticky header.
    this.screen = { page: "session", focus: null };
  }

  view(): Node {
    const prefs = this.screen!;
    const sections = this.#rows().filter(section => section.page === prefs.page);
    return prefsNode(
      {
        title: `${PROFILE.name} settings`,
        pages: [
          { id: "session", label: "Session", icon: "model" },
          { id: "display", label: "Display", icon: "appearance" },
        ],
        page: prefs.page,
        lead: prefs.page === "session" ? "The model, permissions, turns, Claude Code's own switches, and the composer." : "How the transcript is drawn in this pane. Colors follow Tern's theme, light or dark.",
        sections: sections.map(({ id, title, rows }) => ({ id, title, rows })),
        focus: prefs.focus,
        ...(prefs.editing ? { editing: prefs.editing } : {}),
      },
      {
        change: (row, value) => {
          prefs.editing = null;
          void this.change(row, value);
        },
        // A click on a row focuses it; in an open menu it arrives as `row=option` and moves the cursor there.
        select: item => {
          const at = item.indexOf("=");
          if (prefs.editing && at > 0 && item.slice(0, at) === prefs.editing.row) prefs.editing = { row: prefs.editing.row, option: item.slice(at + 1) };
          else {
            prefs.focus = item;
            if (prefs.editing && prefs.editing.row !== item) prefs.editing = null;
          }
          this.#app.schedule();
        },
        // A click on a dropdown asks for its menu: Tern draws it while `editing` names the row.
        activate: item => {
          const row = this.#rows().flatMap(section => section.rows).find(entry => entry.id === item);
          const control = row?.control as { k: string; value?: string; options?: { value: string }[]; act?: string; on?: boolean } | undefined;
          if (!row || !control) return;
          prefs.focus = item;
          if (control.k === "choice" && control.options?.length) prefs.editing = prefs.editing?.row === item ? null : { row: item, option: control.value ?? control.options[0]!.value };
          else if (control.k === "action" && control.act) this.action(control.act, undefined);
          this.#app.schedule();
        },
      },
    );
  }

  action(act: string, value: string | undefined): void {
    const prefs = this.screen;
    if (!prefs) return;
    // With a dropdown open, a click elsewhere or Esc closes the dropdown first, not the whole window.
    if ((act === "close" || act === "cancel") && prefs.editing) prefs.editing = null;
    else if (act === "close" || act === "cancel") this.screen = null;
    else if (act === "page" && value) {
      prefs.page = value;
      prefs.focus = null;
      prefs.editing = null;
    } else if (act === "pick-model") {
      this.screen = null;
      this.#app.dials.pickModel();
    } else if (act === "pick-permissions") {
      this.screen = null;
      void this.#app.config.permissions();
    }
  }

  async change(row: string, value: unknown): Promise<void> {
    try {
      if (row.startsWith("ccc:")) {
        const choice = CLAUDE_CHOICES.find(entry => `ccc:${entry.id}` === row);
        if (!choice) return;
        const picked = typeof value === "string" && choice.options.some(option => option.value === value) ? value : choice.default;
        setNested(settingsPath("userSettings", configDir(), this.#app.cwd), choice.path, picked);
        this.#app.toast(`${choice.label}: ${choice.options.find(option => option.value === picked)?.label ?? picked}`);
        this.#app.schedule();
        return;
      }
      if (row.startsWith("cc:")) {
        const setting = CLAUDE_SETTINGS.find(entry => `cc:${entry.key}` === row);
        if (!setting) return;
        // Reset writes the default out rather than removing the key: Claude Code's own screen does the same.
        const on = value === null ? setting.default : Boolean(value);
        setKey(settingsPath("userSettings", configDir(), this.#app.cwd), setting.key, on);
        this.#app.toast(`${setting.label} ${on ? "on" : "off"}`);
        this.#app.schedule();
        return;
      }
      switch (row) {
        case "effort":
          if (typeof value === "string") await this.#app.dials.setEffort(value);
          break;
        case "mode":
          if (typeof value === "string") await this.#app.dials.setMode(value);
          break;
        case "thinking":
          await this.#app.dials.setThinking(value === null ? true : Boolean(value));
          break;
        case "output-style":
          if (typeof value === "string") this.#app.config.outputStyle(value);
          break;
        case "suggestions":
          this.#app.prefs.suggestions = value === null ? true : Boolean(value);
          break;
        case "status-line":
          this.#app.prefs.statusLine = Boolean(value);
          if (this.#app.prefs.statusLine && !this.#app.statusLineCommand) this.#app.toast("Claude Code has no statusLine command in its settings", "warning");
          this.#app.statusLineAt = 0;
          this.#app.runStatusLine();
          break;
        case "auto-compaction":
          this.#app.prefs.autoCompact = value === null ? true : Boolean(value);
          this.#app.prefs.save();
          await this.#app.respawn();
          this.#app.toast(`Auto-compact ${this.#app.prefs.autoCompact ? "on" : "off"}`);
          break;
        case "auto-retry":
          this.#app.prefs.autoRetry = value === null ? true : Boolean(value);
          this.#app.prefs.save();
          await this.#app.respawn();
          this.#app.toast(`Auto-retry ${this.#app.prefs.autoRetry ? "on" : "off"}`);
          break;
        case "steering-mode":
          this.#app.prefs.steer = value === "later" || value === "now" ? value : "next";
          break;
        case "trace-calls":
          this.#app.prefs.traceCalls = Boolean(value);
          this.#app.toast(this.#app.prefs.traceCalls ? "Tracing Claude's Bash calls: Claude Code may ask about commands it used to allow" : "Tracing off");
          break;
        case "clay":
          this.#app.prefs.clay = value === null ? true : Boolean(value);
          this.#app.applyStyles();
          break;
        case "expand-all":
          this.#app.prefs.expandAll = Boolean(value);
          this.#app.fold.clear();
          this.#app.foldRev += 1;
          break;
        case "hide-thinking":
          this.#app.prefs.hideThinking = Boolean(value);
          this.#app.foldRev += 1;
          break;
        case "show-tasks":
          this.#app.prefs.showTasks = value === null ? true : Boolean(value);
          break;
        case "show-images":
          this.#app.prefs.showImages = value === null ? true : Boolean(value);
          this.#app.foldRev += 1;
          break;
        case "vim-keys":
          this.#app.prefs.vimKeys = Boolean(value);
          this.#app.vim.reset();
          break;
        case "compact-tools":
          this.#app.prefs.compactTools = Boolean(value);
          this.#app.fold.clear();
          this.#app.foldRev += 1;
          break;
        case "show-charts":
          this.#app.prefs.showCharts = value === null ? true : Boolean(value);
          this.#app.foldRev += 1;
          break;
        case "update-check":
          this.#app.prefs.updateCheck = value === null ? true : Boolean(value);
          if (!this.#app.prefs.updateCheck) this.#app.update.newer = [];
          else void this.#app.update.atStartup();
          break;
        case "show-usage":
          this.#app.prefs.showUsage = Boolean(value);
          this.#app.foldRev += 1;
          break;
        default:
          break;
      }
    } catch (error) {
      this.#app.toast(firstLine((error as Error).message, 160), "error");
    }
    this.#app.prefs.save();
    this.#app.schedule();
  }

  key(key: Key): void {
    const prefs = this.screen!;
    const pages = ["session", "display"];
    const rows = this.#rows()
      .filter(section => section.page === prefs.page)
      .flatMap(section => section.rows);
    const at = rows.findIndex(row => row.id === prefs.focus);
    const row = rows[at];
    const step = (delta: number): void => {
      if (!row) return;
      const control = row.control as { k: string; on?: boolean; value?: string; options?: { value: string }[]; act?: string };
      if (control.k === "switch") void this.change(row.id, !control.on);
      else if (control.k === "choice" && control.options?.length) {
        const index = control.options.findIndex(option => option.value === control.value);
        const next = control.options[(index + delta + control.options.length) % control.options.length];
        if (next) void this.change(row.id, next.value);
      } else if (control.k === "action" && control.act) this.action(control.act, undefined);
    };
    // An open menu owns the keys: arrows move in it, Enter picks, Esc closes it.
    if (prefs.editing) {
      const editing = prefs.editing;
      const options = ((rows.find(entry => entry.id === editing.row)?.control as { options?: { value: string }[] } | undefined)?.options ?? []).map(option => option.value);
      const index = options.indexOf(editing.option);
      if (key.name === "escape") prefs.editing = null;
      else if (key.name === "up") prefs.editing = { row: editing.row, option: options[Math.max(0, index - 1)] ?? editing.option };
      else if (key.name === "down") prefs.editing = { row: editing.row, option: options[Math.min(options.length - 1, index + 1)] ?? editing.option };
      else if (key.name === "enter" || key.name === "space") {
        prefs.editing = null;
        void this.change(editing.row, editing.option);
      }
      return;
    }
    const menu = (): boolean => {
      const control = row?.control as { k: string; value?: string; options?: { value: string }[]; style?: string } | undefined;
      if (!row || control?.k !== "choice" || control.style === "segmented" || !control.options?.length) return false;
      prefs.editing = { row: row.id, option: control.value ?? control.options[0]!.value };
      return true;
    };
    switch (key.name) {
      case "escape":
        this.screen = null;
        return;
      case "up":
        prefs.focus = rows[Math.max(0, at - 1)]?.id ?? prefs.focus;
        return;
      case "down":
        prefs.focus = rows[Math.min(rows.length - 1, at + 1)]?.id ?? prefs.focus;
        return;
      case "tab": {
        const next = pages[(pages.indexOf(prefs.page) + (key.shift ? -1 : 1) + pages.length) % pages.length]!;
        this.action("page", next);
        return;
      }
      case "left":
        step(-1);
        return;
      case "right":
        step(1);
        return;
      case "enter":
      case "space":
        if (!menu()) step(1);
        return;
      default:
        return;
    }
  }
}
