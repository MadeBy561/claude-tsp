/**
 * The dials: which model answers, how hard it thinks, and what it may do without asking.
 * `/model`, `/effort` and its dialog, Ultracode, the permission mode, extended thinking.
 */
import { randomUUID } from "node:crypto";
import type { Key } from "@stencil-hq/tern";
import { configDir } from "../paths.js";
import { chooseActions } from "../picker.js";
import { setKey, settingsPath } from "../settingsfile.js";
import { MODES } from "../view/dock.js";
import { firstLine, h, s, type Node } from "../view/h.js";
import { effortDialog, kv, type PickerItem } from "../view/overlays.js";
import type { Host, ModelInfo } from "./host.js";

/** Each level in Claude Code's own words (its /effort dialog). */
const EFFORT_SAYS: Record<string, string> = {
  low: "Quick, straightforward implementation with minimal overhead",
  medium: "Balanced approach with standard implementation and testing",
  high: "Comprehensive implementation with extensive testing and documentation",
  xhigh: "Deeper reasoning than high, just below maximum (on supported models)",
  max: "Maximum capability with deepest reasoning. This session only",
};

/** A local model's levels: what its server does with each. */
const EFFORT_LOCAL: Record<string, string> = {
  low: "Little reasoning before it answers: the fastest",
  medium: "Some reasoning before it answers",
  high: "Thorough reasoning before it answers",
  max: "All the reasoning the model will do: the slowest",
};

const EFFORT_MAX_WARNING = "May use excessive tokens resulting in long response times or overthinking. Use sparingly for the hardest tasks.";

/** Each level in a few words, for a picker row or a settings menu. */
export const EFFORT_DETAIL: Record<string, string> = {
  low: "Fast, for simple edits",
  medium: "Balanced",
  high: "Thorough",
  xhigh: "Very thorough, slower",
  max: "The deepest reasoning, slowest; this session only",
};

/** The modes Shift+Tab steps through, as Claude Code does. */
const MODE_CYCLE = ["default", "acceptEdits", "plan", "auto"];

/** What this needs of the app. */
type Needs = Pick<Host, "conv" | "session" | "cc" | "launch" | "cwd" | "models" | "modelValue" | "remote" | "thinkingOff" | "picker" | "refreshSettings" | "modelInfo" | "modelName" | "modelIcon" | "local" | "levels" | "refreshContext" | "schedule" | "toast" | "copy" | "submit" | "openPicker">;

export class Dials {
  readonly #app: Needs;
  /** The effort dialog: the level under its thumb and ultracode as chosen there, applied only when confirmed. */
  effortUi: { levels: string[]; at: number; ultracode: boolean } | null = null;

  constructor(app: Needs) {
    this.#app = app;
  }

  /** Alt+T, as in Claude Code: extended thinking on or off for the session. */
  async setThinking(on: boolean): Promise<void> {
    try {
      await this.#app.cc.request("set_max_thinking_tokens", { max_thinking_tokens: on ? null : 0 });
      this.#app.thinkingOff = !on;
      this.#app.toast(on ? "Thinking on" : "Thinking off");
    } catch (error) {
      this.#app.toast(firstLine((error as Error).message, 160), "error");
    }
  }

  async cycleEffort(): Promise<void> {
    const levels = this.#app.levels();
    if (levels.length < 2) {
      this.#app.toast(`${this.#app.modelName()} has no effort levels`, "warning");
      return;
    }
    const at = levels.indexOf(this.#app.conv.effort);
    await this.setEffort(levels[(at + 1) % levels.length]!);
  }

  async setEffort(args: string): Promise<void> {
    const level = args.trim().toLowerCase();
    if (!level) return this.#pickEffort();
    const ultra = /^ultracode(?:\s+(on|off))?$/.exec(level);
    if (ultra) return this.setUltracode(ultra[1] ? ultra[1] === "on" : !this.#app.conv.ultracode);
    const levels = this.#app.levels();
    // `auto`: the level is left to the model, as Claude Code's own /effort has it.
    const auto = (level === "auto" || level === "unset") && levels.length > 1 && !this.#app.local();
    if (!auto && !levels.includes(level)) {
      this.#app.toast(levels.length ? `Unknown level "${level}". Available: ${[...levels, ...(this.#app.local() ? [] : ["auto"]), ...(this.#app.conv.ultracodeAvailable ? ["ultracode on|off"] : [])].join(", ")}` : `${this.#app.modelName()} has no effort levels`, "warning");
      return;
    }
    if (this.#app.local()) {
      // The plugin's own command sets it; its store is read back once the command has run.
      const command = this.#app.remote.find(entry => entry.name === "deepseek-effort") ?? this.#app.remote.find(entry => entry.name === "glm-effort");
      if (!command || this.#app.conv.busy) {
        this.#app.toast(command ? "Wait for Claude to finish first" : "The claude-pi plugin is not loaded", "warning");
        return;
      }
      const uuid = randomUUID();
      // The plugin answers with the level it set, which the toast below says.
      this.#app.conv.silence(uuid, /^(?:pi-harness: )?(?:deepseek|glm) effort: /);
      this.#app.cc.user(`/${command.name} ${level}`, { uuid });
      this.#app.conv.effort = level;
      this.#app.toast(`Effort: ${level}`);
      return;
    }
    try {
      // A level sent alone turns ultracode off in Claude Code: sent with it, ultracode stays as it was.
      const ultra = this.#app.conv.ultracode;
      await this.#app.cc.request("apply_flag_settings", { settings: { effortLevel: auto ? null : level, ...(ultra ? { ultracode: true } : {}) } });
      await this.#app.refreshSettings();
      if (!auto) this.#app.conv.effort ||= level;
      this.#app.toast(`Effort: ${auto ? `auto (${this.#app.conv.effort || "the model's default"})` : this.#app.conv.effort}${this.#app.conv.ultracode ? " · ultracode stays on" : ""}`);
    } catch (error) {
      this.#app.toast(firstLine((error as Error).message, 160), "error");
    }
  }

  /** Ultracode on or off: Claude Code's own switch, for this session. */
  async setUltracode(on: boolean): Promise<void> {
    if (!this.#app.conv.ultracodeAvailable) {
      this.#app.toast(`${this.#app.modelName()} does not take ultracode`, "warning");
      return;
    }
    try {
      await this.#app.cc.request("apply_flag_settings", { settings: { ultracode: on } });
      await this.#app.refreshSettings();
      this.#app.toast(this.#app.conv.ultracode ? `Ultracode on for this session: a workflow for every task. Effort stays ${this.#app.conv.effort || "as it is"}` : `Ultracode off. Effort stays ${this.#app.conv.effort || "as it is"}`);
    } catch (error) {
      this.#app.toast(firstLine((error as Error).message, 160), "error");
    }
  }

  async cycleModel(): Promise<void> {
    const models = this.#app.models.filter(model => model.value !== "default");
    if (models.length < 2) {
      this.#app.toast("Only one model is available", "warning");
      return;
    }
    const at = models.findIndex(model => model.value === this.#app.modelValue);
    await this.#setModel(models[(at + 1) % models.length]!);
  }

  async #setModel(model: ModelInfo): Promise<void> {
    try {
      const result = await this.#app.cc.request("set_model", { model: model.value });
      if (result?.model) this.#app.conv.model = String(result.model);
      this.#app.modelValue = model.value;
      await this.#app.refreshSettings(model.value);
      void this.#app.refreshContext(true);
      this.#app.toast(`Model: ${this.#app.modelName(model)}`);
    } catch (error) {
      this.#app.toast(`Could not switch model: ${firstLine((error as Error).message, 160)}`, "error");
    }
  }

  /** Sets the permission mode; false when Claude Code refused it (said so unless `quiet`). */
  async setMode(mode: string, quiet = false): Promise<boolean> {
    if (mode === "bypassPermissions" && !this.#app.launch.allowBypass) {
      this.#app.toast("Start with --allow-dangerously-skip-permissions to be able to bypass permissions", "warning");
      return false;
    }
    try {
      const result = await this.#app.cc.request("set_permission_mode", { mode });
      this.#app.conv.permissionMode = String(result?.mode ?? mode);
      this.#app.conv.touch();
      if (this.#app.conv.permissionMode !== mode && mode !== "default") return false;
      this.#app.toast(`${MODES[this.#app.conv.permissionMode]?.label ?? this.#app.conv.permissionMode} mode`);
      return true;
    } catch (error) {
      if (!quiet) this.#app.toast(firstLine((error as Error).message, 160), "error");
      return false;
    }
  }

  async cycleMode(): Promise<void> {
    const auto = this.#app.modelInfo()?.supportsAutoMode === true;
    const cycle = [...MODE_CYCLE.filter(mode => mode !== "auto" || auto), ...(this.#app.launch.allowBypass ? ["bypassPermissions"] : [])];
    const at = cycle.indexOf(this.#app.conv.permissionMode === "manual" ? "default" : this.#app.conv.permissionMode);
    // A mode Claude Code refuses here (auto without the entitlement) is stepped over.
    for (let step = 1; step <= cycle.length; step += 1) {
      const mode = cycle[(at + step) % cycle.length]!;
      if (await this.setMode(mode, step < cycle.length)) return;
    }
  }

  setModeArg(args: string): void | Promise<void> {
    const want = args.trim().toLowerCase().replace(/[\s_-]+/g, "");
    if (!want) return this.pickMode();
    const alias: Record<string, string> = { ask: "default", default: "default", manual: "default", normal: "default", edits: "acceptEdits", acceptedits: "acceptEdits", accept: "acceptEdits", plan: "plan", auto: "auto", bypass: "bypassPermissions", bypasspermissions: "bypassPermissions", yolo: "bypassPermissions", dontask: "dontAsk" };
    const mode = alias[want];
    if (!mode) {
      this.#app.toast(`Unknown mode "${args.trim()}". Try ask, edits, plan or auto`, "warning");
      return;
    }
    return void this.setMode(mode);
  }

  /** `/plan`: plan mode on (or off when it is on); with text, on and sent. */
  async plan(args: string): Promise<void> {
    if (!args && this.#app.conv.permissionMode === "plan") return void (await this.setMode("default"));
    if (this.#app.conv.permissionMode !== "plan") await this.setMode("plan");
    if (args) await this.#app.submit(args);
  }

  pickModel(query = ""): void {
    if (!this.#app.models.length) {
      this.#app.toast("Claude Code listed no models", "warning");
      return;
    }
    // `/model sonnet` switches at once when it names one.
    const direct = query.trim() ? this.#app.models.find(model => model.value === query.trim() || model.displayName.toLowerCase() === query.trim().toLowerCase()) : undefined;
    if (direct) return void this.#setModel(direct);
    const byId = new Map(this.#app.models.map(model => [model.value, model]));
    const current = this.#app.modelValue;
    const items: PickerItem[] = this.#app.models.map(model => ({
      id: model.value,
      label: model.value === "default" ? "Default" : this.#app.modelName(model),
      detail: model.value === "default" ? `${this.#app.modelName(model)} · recommended` : firstLine(model.description.replace(/^[^·]*·\s*/, ""), 90),
      mark: { text: this.#app.modelName(model), seed: this.#app.modelIcon(model), icon: this.#app.modelIcon(model) },
      search: `${model.value} ${model.displayName} ${model.description} ${model.resolvedModel ?? ""}`,
      facts: { id: /^claude-/.test(model.value) ? model.value : (model.resolvedModel ?? model.value) },
      badges: [...(model.supportsEffort ? [{ text: "effort" }] : []), ...(model.supportsFastMode ? [{ text: "fast" }] : []), ...(model.supportsAutoMode ? [{ text: "auto mode" }] : [])],
    }));
    const picker = this.#app.openPicker({
      props: { title: "Models", icon: "cpu", noun: "models", size: "lg", layout: "rows", preview: "side", placeholder: "Search models…", columns: [{ id: "id", head: "Id", format: "dim", priority: 1 }] },
      items,
      selected: current || null,
      current: current ? [current] : [],
      searchable: true,
      actions: chooseActions("Use model"),
      empty: "No models match",
      preview: id => {
        const model = id ? byId.get(id) : undefined;
        if (!model) return [];
        return [
          h("text", { key: "title", role: "omp.picker.title", text: this.#app.modelName(model) }),
          h("text", { key: "id", truncate: "middle", title: "Copy model id", spans: [s(model.resolvedModel ?? model.value, "mono")], onClick: () => this.#app.copy(model.resolvedModel ?? model.value, "Model id") }),
          h("text", { key: "about", wrap: "word", spans: [s(model.description, "muted")] }),
          h("row", { key: "badges", gap: "xs", wrap: true }, [
            model.value === current ? h("badge", { key: "current", text: "current", tone: "success" }) : null,
            model.supportsEffort ? h("badge", { key: "effort", text: "effort" }) : null,
            model.supportsAdaptiveThinking ? h("badge", { key: "adaptive", text: "adaptive thinking" }) : null,
            model.supportsFastMode ? h("badge", { key: "fast", text: "fast mode" }) : null,
            model.supportsAutoMode ? h("badge", { key: "auto", text: "auto mode" }) : null,
          ]),
          model.supportedEffortLevels?.length ? h("kv", { key: "facts", items: [kv("Effort levels", model.supportedEffortLevels.join(" · "))] }) : null,
        ].filter((node): node is Node => node !== null);
      },
      choose: async id => {
        const model = byId.get(id);
        this.#app.picker = null;
        if (model) await this.#setModel(model);
      },
    });
    if (query) {
      picker.query.set(query);
      picker.refilter(true);
    }
  }

  #pickEffort(): void {
    const levels = this.#app.levels();
    const ultra = this.#app.conv.ultracodeAvailable;
    if (levels.length < 2 && !ultra) {
      this.#app.toast(`${this.#app.modelName()} has no effort levels`, "warning");
      return;
    }
    // The dialog Claude Code draws for /effort. A local model's levels are the plugin's: the same track, fewer stops.
    if (levels.length > 1) {
      const now = levels.indexOf(this.#app.conv.effort || "medium");
      this.effortUi = { levels, at: now >= 0 ? now : levels.length - 1, ultracode: this.#app.conv.ultracode };
      this.#app.schedule();
      return;
    }
    this.#app.openPicker({
      props: { title: "Effort", icon: "gauge", noun: "levels", size: "md", layout: "rows", preview: "none" },
      items: [
        ...(levels.length > 1 ? levels : []).map(level => ({ id: level, label: level, detail: EFFORT_DETAIL[level] ?? "" })),
        ...(levels.length > 1 && !this.#app.local() ? [{ id: "auto", label: "auto", detail: "Leave the level to the model" }] : []),
        ...(ultra ? [{ id: "ultracode", label: this.#app.conv.ultracode ? "ultracode: on" : "ultracode: off", detail: this.#app.conv.ultracode ? "Turn off: back to ordinary turns. The effort level stays" : "Turn on: a workflow for every task, with any effort level, this session" }] : []),
      ],
      selected: this.#app.conv.effort || null,
      current: [...(this.#app.conv.effort ? [this.#app.conv.effort] : []), ...(this.#app.conv.ultracode ? ["ultracode"] : [])],
      searchable: false,
      actions: chooseActions("Select"),
      choose: async id => {
        this.#app.picker = null;
        await this.setEffort(id);
      },
    });
  }

  effortNode(): Node | null {
    const ui = this.effortUi;
    if (!ui) return null;
    const level = ui.levels[ui.at] ?? "";
    const local = this.#app.local();
    return effortDialog(
      {
        levels: ui.levels,
        at: ui.at,
        current: [this.#app.conv.effort, this.#app.conv.ultracode ? "ultracode" : ""].filter(Boolean).join(" · "),
        ultracode: this.#app.conv.ultracodeAvailable ? ui.ultracode : null,
        detail: local ? `${EFFORT_LOCAL[level] ?? ""}  ·  ${this.#app.modelName()}, kept for the local model` : (EFFORT_SAYS[level] ?? ""),
        ...(level === "max" && !local ? { warning: EFFORT_MAX_WARNING } : {}),
        // A local model's level is the plugin's own setting: there is one way to set it.
        saves: !local && level !== "max",
        keys: this.#app.session.caps.cols >= 100,
      },
      {
        level: index => {
          ui.at = Math.max(0, Math.min(ui.levels.length - 1, index));
          this.#app.schedule();
        },
        ultracode: on => {
          ui.ultracode = on;
          this.#app.schedule();
        },
        confirm: () => void this.#confirmEffort(true),
        session: () => void this.#confirmEffort(false),
        close: () => {
          this.effortUi = null;
          this.#app.schedule();
        },
      },
    );
  }

  /** The effort dialog's keys, as Claude Code's: the arrows move, Tab flips ultracode, Enter confirms, S keeps it to this session. */
  effortKey(key: Key): void {
    const ui = this.effortUi;
    if (!ui) return;
    const move = (to: number): void => void (ui.at = Math.max(0, Math.min(ui.levels.length - 1, to)));
    if (key.name === "escape" || key.name === "q") this.effortUi = null;
    else if (key.name === "left" || key.name === "h") move(ui.at - 1);
    else if (key.name === "right" || key.name === "l") move(ui.at + 1);
    else if (key.name === "home") move(0);
    else if (key.name === "end") move(ui.levels.length - 1);
    else if (key.name === "tab" && this.#app.conv.ultracodeAvailable) ui.ultracode = !ui.ultracode;
    else if (key.name === "enter") void this.#confirmEffort(true);
    else if (key.name === "s" && !this.#app.local()) void this.#confirmEffort(false);
    this.#app.schedule();
  }

  /** Applies what the effort dialog shows. `save`: the level also becomes the default for new sessions, as Enter does in Claude Code. */
  async #confirmEffort(save: boolean): Promise<void> {
    const ui = this.effortUi;
    if (!ui) return;
    this.effortUi = null;
    const level = ui.levels[ui.at]!;
    // The plugin sets a local model's level and keeps it.
    if (this.#app.local()) {
      if (level !== this.#app.conv.effort) await this.setEffort(level);
      this.#app.schedule();
      return;
    }
    const was = this.#app.conv.ultracode;
    const ultra = this.#app.conv.ultracodeAvailable && ui.ultracode;
    // `max` is never a default: Claude Code keeps it to the session it was chosen in.
    const saved = save && level !== "max";
    try {
      // Sent together: a level on its own turns ultracode off.
      await this.#app.cc.request("apply_flag_settings", { settings: { effortLevel: level, ...(this.#app.conv.ultracodeAvailable ? { ultracode: ultra } : {}) } });
      if (saved) setKey(settingsPath("userSettings", configDir(), this.#app.cwd), "effortLevel", level);
      await this.#app.refreshSettings();
      this.#app.toast(`Effort: ${this.#app.conv.effort || level}${saved ? " (saved as your default for new sessions)" : " for this session"}${ultra ? " · Ultracode on" : was ? " · Ultracode off" : ""}`);
    } catch (error) {
      this.#app.toast(firstLine((error as Error).message, 160), "error");
    }
    this.#app.schedule();
  }

  pickMode(): void {
    const auto = this.#app.modelInfo()?.supportsAutoMode === true;
    const modes = ["default", "acceptEdits", "plan", ...(auto ? ["auto"] : []), "dontAsk", ...(this.#app.launch.allowBypass ? ["bypassPermissions"] : [])];
    const current = this.#app.conv.permissionMode === "manual" ? "default" : this.#app.conv.permissionMode;
    this.#app.openPicker({
      props: { title: "Permission mode", icon: "shield", noun: "modes", size: "md", layout: "rows", preview: "none" },
      items: modes.map(mode => ({ id: mode, label: MODES[mode]!.label, detail: MODES[mode]!.hint, icon: MODES[mode]!.icon })),
      selected: current,
      current: [current],
      searchable: false,
      actions: chooseActions("Select"),
      choose: async id => {
        this.#app.picker = null;
        await this.setMode(id);
      },
    });
  }
}
