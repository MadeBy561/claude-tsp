/**
 * Sheets that tell: the session's status, usage, the context window, statistics, the keys, the skills,
 * `/doctor`, Claude Code's release notes, the pages on claude.ai, and what to do at a usage limit.
 */
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkBinary, formatReport, supported } from "../compat.js";
import { DEFAULT_KEYS, Keymap, type Action } from "../keymap.js";
import { modelLabel } from "../model.js";
import { releaseNotes } from "../notes.js";
import { configDir, sessionFile, stateDir, stockPath } from "../paths.js";
import { realWindow } from "../pi.js";
import { chooseActions } from "../picker.js";
import { PROFILE } from "../profile.js";
import { collectStats, emptyStats, type Stats } from "../stats.js";
import { VERSION } from "../version.js";
import { MODES } from "../view/dock.js";
import { duration, firstLine, h, money, s, showPath, tokens, type Node } from "../view/h.js";
import { kv } from "../view/overlays.js";
import type { Host } from "./host.js";

/** What this needs of the app. */
type Needs = Pick<Host, "conv" | "editor" | "cc" | "cwd" | "remote" | "account" | "outputStyle" | "mcp" | "claudeVersion" | "picker" | "sheet" | "keymap" | "modelName" | "schedule" | "accountLine" | "toast" | "copy" | "commands" | "sendCommand" | "external" | "tui" | "openPicker" | "load" | "closeSheet" | "pickOne" | "askText" | "linkSheet" | "dials">;

export class Info {
  readonly #app: Needs;

  constructor(app: Needs) {
    this.#app = app;
  }

  /** The skills and commands Claude Code runs itself; choosing one puts it in the composer. */
  skills(): void {
    const local = new Set(this.#app.commands().filter(command => command.run).map(command => command.name));
    const remote = this.#app.remote.filter(command => !local.has(command.name) && !command.name.startsWith("__"));
    if (!remote.length) {
      this.#app.toast("No skills or commands are available", "warning");
      return;
    }
    this.#app.openPicker({
      props: { title: "Skills and commands", icon: "sparkles", noun: "commands", size: "lg", layout: "rows", preview: "below", placeholder: "Search skills…" },
      items: remote.map(command => ({ id: command.name, label: `/${command.name}`, mono: true, detail: firstLine(command.description, 110), icon: command.icon, search: command.description, group: command.icon === "sparkles" ? "skills" : "builtin", ...(command.hint ? { badges: [{ text: command.hint }] } : {}) })),
      searchable: true,
      tabs: [
        { id: "all", label: "All", test: () => true },
        { id: "skills", label: "Skills and plugins", test: item => item.group === "skills" },
        { id: "builtin", label: "Built in", test: item => item.group === "builtin" },
      ],
      actions: chooseActions("Use"),
      preview: id => {
        const command = remote.find(entry => entry.name === id);
        return command ? [h("text", { key: "about", wrap: "word", spans: [s(command.description, "muted")] })] : [];
      },
      choose: id => {
        this.#app.picker = null;
        this.#app.editor.set(`/${id} `);
      },
    });
  }

  /** `/status` and `/cost`: the session, the account, and what the session spent. */
  async session(): Promise<void> {
    const conv = this.#app.conv;
    // The sheet opens at once; the cost and time rows fill in when Claude Code has counted them.
    let session: Record<string, any> = {};
    let models: [string, any][] = [];
    let counted = false;
    void this.#app.cc
      .request("get_usage", {}, 60_000)
      .then(usage => {
        session = usage?.session ?? {};
        models = Object.entries<any>(session.model_usage ?? {});
      })
      .catch(() => undefined)
      .finally(() => ((counted = true), this.#app.schedule()));
    const path = conv.sessionId ? sessionFile(this.#app.cwd, conv.sessionId) : "";
    this.#app.sheet = {
      id: "session",
      head: conv.sessionName || "Session",
      size: "md",
      body: () => [
        conv.contextWindow ? h("meter", { key: "context", style: "bar", size: "lg", value: Math.min(1, conv.contextTokens / conv.contextWindow), label: `${Math.round((conv.contextTokens / conv.contextWindow) * 100)}%`, total: tokens(conv.contextWindow), thresholds: { warn: 0.7, bad: 0.9 } }) : null,
        h("kv", {
          key: "facts",
          items: [
            kv("Model", `${this.#app.modelName()}  (${conv.model})`),
            kv("Effort", conv.effort || "default"),
            kv("Mode", MODES[conv.permissionMode]?.label ?? conv.permissionMode),
            kv("Output style", this.#app.outputStyle),
            kv("Cost", money(session.total_cost_usd ?? conv.cost) || "$0.00"),
            ...(counted
              ? [kv("Time", `${duration(session.total_api_duration_ms ?? 0) || "0s"} in the API · ${duration(session.total_duration_ms ?? 0) || "0s"} in all`), kv("Code changes", `+${session.total_lines_added ?? 0} −${session.total_lines_removed ?? 0} lines`)]
              : [kv("Time", "counting…")]),
            ...models.map(([name, model]) => kv(modelLabel(name), `${tokens(model.inputTokens)} in · ${tokens(model.outputTokens)} out · ${tokens(model.cacheReadInputTokens)} cache read · ${tokens(model.cacheCreationInputTokens)} cache write${model.costUSD ? ` · ${money(model.costUSD)}` : ""}`)),
            kv("Account", [this.#app.account.email, this.#app.accountLine()].filter(Boolean).join(" · ") || "not signed in"),
            kv("Folder", showPath(this.#app.cwd, "")),
            kv("Session id", conv.sessionId || "not started"),
            kv("File", path && existsSync(path) ? showPath(path, "") : "not saved yet"),
            kv("Claude Code", `${this.#app.claudeVersion || "unknown"}  ·  claude-tsp ${VERSION}`),
            ...(this.#app.mcp.length ? [kv("MCP", this.#app.mcp.map(server => `${server.name} (${server.status})`).join(", "))] : []),
            kv("Config", showPath(configDir(), "")),
          ],
        }),
      ],
      extra: () => [h("button", { key: "copy", text: "Copy session id", size: "md", onClick: () => this.#app.copy(conv.sessionId, "Session id") })],
    };
    this.#app.schedule();
  }

  /** `/usage`: the plan's windows, and what Claude Code says is spending them. */
  async usage(): Promise<void> {
    // The limits already known draw at once; what uses them is counted by Claude Code and added when it answers.
    let usage: Record<string, any> | null = null;
    let counted = false;
    const windows = new Map(this.#app.conv.rateWindows);
    void this.#app.cc
      .request("get_usage", {}, 60_000)
      .then(result => {
        usage = result;
        for (const [name, window] of Object.entries<any>(result?.rate_limits ?? {})) {
          if (window && typeof window.utilization === "number") windows.set(name, { utilization: window.utilization > 1 ? window.utilization / 100 : window.utilization, resetsAt: Number(window.resets_at ?? window.resetsAt) || 0 });
        }
      })
      .catch(() => undefined)
      .finally(() => ((counted = true), this.#app.schedule()));
    const label: Record<string, string> = { five_hour: "5-hour window", seven_day: "7-day window", seven_day_opus: "7-day window, Opus", seven_day_sonnet: "7-day window, Sonnet", seven_day_overage_included: "7-day window, with extra usage" };
    const behaviors = (span: string, title: string): (Node | null)[] => {
      const data = usage?.behaviors?.[span];
      const recs: any[] = Array.isArray(data?.recommendations) ? data.recommendations : [];
      if (!data) return [];
      return [
        h("text", { key: `${span}-head`, spans: [s(title, "strong"), s(`  ${data.request_count ?? 0} requests · ${data.session_count ?? 0} sessions`, "muted")] }),
        recs.length ? h("kv", { key: `${span}-recs`, items: recs.map(rec => ({ k: [s(`${rec.pct}%`, "mono")], v: [s(String(rec.title ?? "")), ...(rec.detail ? [s(`  ${rec.detail}`, "muted")] : [])] })) }) : null,
      ];
    };
    this.#app.sheet = {
      id: "usage",
      head: this.#app.accountLine() ? `Usage · ${this.#app.accountLine()}` : "Usage",
      size: "md",
      body: () => [
        ...[...windows].map(([name, window]) =>
          h("col", { key: `w-${name}`, gap: "none" }, [
            h("text", { key: "name", spans: [s(label[name] ?? name.replace(/_/g, " ")), s(window.resetsAt ? `  resets ${new Date(window.resetsAt * 1000).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}` : "", "muted")] }),
            h("meter", { key: "meter", style: "bar", value: Math.min(1, window.utilization), label: `${Math.round(window.utilization * 100)}%`, thresholds: { warn: 0.7, bad: 0.9 } }),
          ]),
        ),
        windows.size ? null : h("text", { key: "none", wrap: "word", spans: [s("The plan's limits are reported with the first reply of a session.", "muted")] }),
        counted ? null : h("text", { key: "counting", spans: [s("Counting what used it…", "muted")] }),
        ...behaviors("day", "Last 24 hours"),
        ...behaviors("week", "Last 7 days"),
        h("text", { key: "note", wrap: "word", spans: [s("Shares are approximate, from sessions on this machine, and overlap.", "dim")] }),
      ],
    };
    this.#app.schedule();
  }

  /** `/context`: what fills the window, by Claude Code's own categories. */
  async context(): Promise<void> {
    const usage = await this.#app.load("get_context_usage");
    if (!usage) return;
    if (!usage?.maxTokens) {
      this.#app.toast("Claude Code did not report the context", "warning");
      return;
    }
    // claude-pi's routed models have their own window; Claude Code reports the one of the Claude model they stand in for.
    const real = PROFILE.pi ? realWindow(this.#app.conv.model) : undefined;
    const window: number = real ?? usage.maxTokens;
    const palette = ["accent", "success", "warning", "info", "user", "pending", "muted"];
    const used = (Array.isArray(usage.categories) ? usage.categories : []).filter((category: any) => category.kind === "used" && category.tokens > 0);
    const other = (Array.isArray(usage.categories) ? usage.categories : []).filter((category: any) => category.kind !== "used" && category.tokens > 0);
    const list = (title: string, rows: any[], name: (row: any) => string): (Node | null)[] =>
      rows.length ? [h("text", { key: `${title}-head`, spans: [s(title, "strong")] }), h("kv", { key: `${title}-rows`, items: rows.slice(0, 40).map(row => ({ k: [s(name(row), "mono")], v: [s(tokens(row.tokens), "mono")] })) })] : [];
    this.#app.sheet = {
      id: "context",
      head: "Context window",
      size: "md",
      body: () => [
        h("meter", { key: "meter", style: "bar", size: "lg", value: Math.min(1, usage.totalTokens / window), parts: used.map((category: any, index: number) => ({ value: category.tokens / window, token: palette[index % palette.length], label: String(category.name) })), label: `${Math.round((usage.totalTokens / window) * 100)}%`, total: tokens(window), thresholds: { warn: 0.7, bad: 0.9 } }),
        h("kv", {
          key: "rows",
          items: [
            ...used.map((category: any, index: number) => ({ k: [s(String(category.name), palette[index % palette.length])], v: [s(tokens(category.tokens), "mono"), s(`  ${((category.tokens / window) * 100).toFixed(1)}%`, "dim mono")] })),
            // With a routed model's own window, the free space is counted against that window.
            ...other.map((category: any) => ({ k: [s(String(category.name), "muted")], v: [s(tokens(real && /free/i.test(String(category.name)) ? Math.max(0, real - usage.totalTokens) : category.tokens), "mono")] })),
          ],
        }),
        ...list("Memory files", Array.isArray(usage.memoryFiles) ? usage.memoryFiles : [], row => showPath(String(row.path ?? row.name ?? ""), this.#app.cwd)),
        ...list("MCP tools", Array.isArray(usage.mcpTools) ? usage.mcpTools : [], row => String(row.name)),
        ...list("Agents", Array.isArray(usage.agents) ? usage.agents : [], row => String(row.agentType ?? row.name)),
        h("text", { key: "note", wrap: "word", spans: [s(`${tokens(usage.totalTokens)} of ${tokens(window)} tokens for ${real ? this.#app.modelName() : modelLabel(usage.model)}.${usage.isAutoCompactEnabled ? ` Claude Code auto-compacts at ${tokens(usage.autoCompactThreshold)}.` : " Auto-compact is off."}`, "muted")] }),
      ],
      extra: () => [h("button", { key: "compact", text: "Compact now", size: "md", onClick: () => (this.#app.closeSheet(), this.#app.sendCommand("/compact")) })],
    };
    this.#app.schedule();
  }

  hotkeys(): void {
    const bound = (action: Action, what: string): [string, string][] => (this.#app.keymap.label(action) ? [[this.#app.keymap.label(action), what]] : []);
    const rows: [string, string][] = [
      ["Enter", "Send; while Claude works, send for its next step"],
      ["Shift+Enter  or  \\ Enter", "New line"],
      ...bound("app.message.followUp", "Queue for after the current turn"),
      ...bound("app.message.dequeue", "Bring queued messages back to edit"),
      ...bound("app.interrupt", "Stop Claude, or a running !command"),
      ["Esc Esc", "Rewind to an earlier message"],
      ...bound("app.clear", "Clear the draft, or stop; twice to exit"),
      ...bound("app.mode.cycle", "Step the permission mode"),
      ...bound("app.model.select", "Switch model"),
      ...bound("app.thinking.switch", "Turn thinking on or off"),
      ...bound("app.thinking.cycle", "Step the effort"),
      ...bound("app.background", "Send the running command or subagent to the background"),
      ...bound("app.tasks.toggle", "Show or hide the task list"),
      ["↑ / ↓", "Move in the draft, then prompt history"],
      ...bound("app.history.search", "Search prompt history"),
      ["Tab", "Take the suggested prompt; complete a file"],
      ["/", "Commands and skills"],
      ["@", "Files"],
      ["!cmd", "Run a shell command (!! keeps it from Claude)"],
      ...bound("app.stash", "Set the draft aside, or bring it back"),
      ...bound("app.tools.expand", "Expand or collapse every block"),
      ...bound("app.thinking.toggle", "Show or hide thinking"),
      ...bound("app.effort.increase", "More effort"),
      ...bound("app.effort.decrease", "Less effort"),
      ...bound("app.fast.toggle", "Fast mode on or off"),
      ...bound("app.agents.pane", "Show or hide the agents pane"),
      ...bound("app.agents.tray", "Move through the tray's cards"),
      ...bound("app.agents.kill", "Stop every subagent and background task"),
      ...bound("app.clipboard.pasteImage", "Paste an image or text from the clipboard"),
      ...bound("app.editor.external", "Edit the draft in $EDITOR"),
      ...bound("app.message.copy", "Copy the last answer"),
      ...bound("app.retry", "Retry the last message"),
      ...bound("app.settings", "Settings"),
      ["Ctrl+Z / Ctrl+Shift+Z", "Undo / redo in the draft"],
      ["PgUp / PgDn", "Scroll the transcript"],
      ...bound("app.exit", "Exit (empty draft)"),
    ];
    const commands = this.#app.commands().filter(command => command.run && !["new", "quit", "settings", "hotkeys"].includes(command.name));
    this.#app.sheet = {
      id: "hotkeys",
      head: "Keys and commands",
      size: "md",
      body: () => [
        h("kv", { key: "keys", items: rows.map(([key, what]) => ({ k: [s(key, "key")], v: [s(what)] })) }),
        h("text", { key: "head", spans: [s("Commands", "strong"), s(`  ${this.#app.remote.length} more from Claude Code, skills and plugins: /skills`, "muted")] }),
        h("kv", { key: "commands", items: commands.map(command => ({ k: [s(`/${command.name}`, "mono accent")], v: [s(command.description)] })) }),
      ],
    };
  }

  /** `/keybindings`: the surface's own bindings file, started from the defaults, in `$EDITOR`; applied when it closes. */
  async editKeys(): Promise<void> {
    const path = join(stateDir(), "keybindings.json");
    try {
      if (!existsSync(path)) writeFileSync(path, `${JSON.stringify(DEFAULT_KEYS, null, 2)}\n`, { mode: 0o600 });
    } catch (error) {
      this.#app.toast(`Could not write ${showPath(path, "")}: ${(error as Error).message}`, "error");
      return;
    }
    const command = process.env.VISUAL || process.env.EDITOR;
    if (!command) {
      this.#app.copy(path, "Path of the key bindings file");
      this.hotkeys();
      return;
    }
    const [bin, ...rest] = command.split(" ").filter(Boolean);
    try {
      await this.#app.external(bin!, [...rest, path]);
      this.#app.keymap = Keymap.load(stateDir());
      this.#app.toast("Key bindings applied");
    } catch (error) {
      this.#app.toast(`Could not run ${command}: ${(error as Error).message}`, "error");
    }
  }

  /** `/doctor`: Claude Code's own installation check, in a sheet. */
  doctor(): void {
    let output = "Checking the installation…";
    this.#app.sheet = {
      id: "doctor",
      head: "Claude Code doctor",
      size: "md",
      // One text node per line, so long lines break between words rather than mid-word.
      body: () =>
        output
          .replace(/^\s*Claude Code doctor\s*\n/, "")
          .split("\n")
          .map((line, index) => (line.trim() ? h("text", { key: `l${index}`, wrap: "word", spans: [s(line, /^[A-Z][A-Za-z ]+$/.test(line.trim()) ? "strong" : "mono")] }) : h("spacer", { key: `l${index}`, size: "xs" }))),
      extra: () => [
        h("button", { key: "compat", text: "Check the surface", size: "md", title: "Ask this Claude Code for everything claude-tsp relies on. No prompt is sent", onClick: () => void compat() }),
        h("button", { key: "full", text: "Full checkup in Claude Code", size: "md", onClick: () => (this.#app.closeSheet(), void this.#app.tui("/doctor")) }),
        h("button", { key: "copy", text: "Copy", size: "md", onClick: () => this.#app.copy(output, "Report") }),
      ],
    };
    // Whether this Claude Code still answers what the surface asks of it: a session of its own, no prompt, nothing of the user's read.
    const compat = async (): Promise<void> => {
      output = "Checking what claude-tsp relies on…";
      // The report's lines are wider than the doctor's own.
      if (this.#app.sheet?.id === "doctor") this.#app.sheet.size = "lg";
      this.#app.schedule();
      const dir = mkdtempSync(join(tmpdir(), "claude-tsp-check-"));
      try {
        output = `claude-tsp and this Claude Code\n${formatReport(await checkBinary(stockPath(), dir), supported(), VERSION)}`;
      } catch (error) {
        output = `claude-tsp and this Claude Code\nThe check could not run: ${(error as Error).message}`;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      this.#app.schedule();
    };
    execFile(stockPath(), ["doctor"], { cwd: this.#app.cwd, timeout: 90_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      output = (stdout || stderr || error?.message || "No output").trim();
      this.#app.schedule();
    });
  }

  /** `/install-slack-app`: where the Claude app for Slack is installed. */
  slackApp(): void {
    this.#app.linkSheet("slack", "Install the Claude Slack app", "Claude in Slack is installed from the Slack Marketplace, for a workspace you can add apps to. Open the page below.", "https://slack.com/marketplace/A08SF47R6P4-claude");
  }

  /** `/mobile`: where the Claude mobile app is downloaded. */
  mobileApp(): void {
    this.#app.linkSheet("mobile", "Claude on your phone", "Get the Claude app from the page below (open it on your phone), sign in with the same account, and your Claude Code sessions are under Code.", "https://claude.ai/mobile?entrypoint=claude_code_cli");
  }

  /** `/stickers`: the page where Claude Code stickers are ordered. */
  stickers(): void {
    this.#app.linkSheet("stickers", "Claude Code stickers", "Stickers are ordered on the page below.", "https://www.stickermule.com/claudecode");
  }

  /** `/radio`: Claude FM. */
  radio(): void {
    this.#app.linkSheet("radio", "Claude FM", "Lo-fi radio to code to. It plays in your browser: open the page below.", "https://clau.de/radio");
  }

  /** `/rate-limit-options` (and `/pro-trial-expired`): what can be done about a usage limit. */
  async limitOptions(): Promise<void> {
    const windows = [...this.#app.conv.rateWindows.entries()].map(([name, window]) => `${name.replace(/_/g, " ")} ${Math.round(window.utilization * 100)}%`).join(" · ");
    const has = (name: string): boolean => this.#app.remote.some(command => command.name === name);
    const choice = await this.#app.pickOne({ title: "Usage limits", subtitle: windows || this.#app.accountLine() || "Your plan's limits", icon: "gauge" }, [
      { id: "usage", label: "See what is using the limits", detail: "/usage" },
      { id: "upgrade", label: "Upgrade your plan", detail: "/upgrade" },
      ...(has("extra-usage") ? [{ id: "extra", label: "Turn on extra usage", detail: "Keep working past the limit at API rates (/extra-usage)" }] : []),
      ...(has("usage-credits") ? [{ id: "credits", label: "Usage credits", detail: "/usage-credits" }] : []),
      { id: "model", label: "Switch to another model", detail: "/model" },
      { id: "wait", label: "Wait for the limit to reset" },
    ]);
    if (choice === "usage") await this.usage();
    else if (choice === "upgrade") this.upgrade();
    else if (choice === "extra") this.#app.sendCommand("/extra-usage");
    else if (choice === "credits") this.#app.sendCommand("/usage-credits");
    else if (choice === "model") this.#app.dials.pickModel();
  }

  /** `/upgrade`: the page where the plan is changed. */
  upgrade(): void {
    const plan = this.#app.accountLine();
    this.#app.linkSheet("upgrade", "Upgrade your plan", `${plan ? `You are on ${plan}. ` : ""}Plans are changed on claude.ai; open the page below, then run /login here so the session uses the new plan.`, "https://claude.ai/upgrade/max?utm_source=claude_code&utm_medium=cli&utm_campaign=claude_tsp");
  }

  /** `/privacy-settings`: where the account's data settings are reviewed and changed. */
  privacy(): void {
    this.#app.linkSheet("privacy", "Privacy settings", "Whether your chats and coding sessions may be used to train and improve Anthropic's models is a setting of your account. Review and change it on the page below.", "https://claude.ai/settings/data-privacy-controls");
  }

  /** `/release-notes`: Claude Code's changelog, the installed version's entry first in view. */
  releaseNotes(): void {
    const page = "https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md";
    let text = "Fetching the release notes…";
    this.#app.sheet = {
      id: "release-notes",
      head: `Release notes${this.#app.claudeVersion ? `  ·  you have ${this.#app.claudeVersion}` : ""}`,
      size: "lg",
      body: () => [h("md", { key: "notes", text })],
      extra: () => [h("button", { key: "copy", text: "Copy link", size: "md", onClick: () => this.#app.copy(page, "Link") })],
    };
    this.#app.schedule();
    fetch("https://raw.githubusercontent.com/anthropics/claude-code/refs/heads/main/CHANGELOG.md", { signal: AbortSignal.timeout(20_000) })
      .then(async reply => {
        if (!reply.ok) throw new Error(`HTTP ${reply.status}`);
        text = releaseNotes(await reply.text(), this.#app.claudeVersion);
      })
      .catch((error: Error) => {
        text = `The release notes could not be fetched (${firstLine(error.message, 120)}).\n\nThey are at <${page}>.`;
      })
      .finally(() => this.#app.schedule());
  }

  /** `/stats`: what the stored sessions add up to. */
  stats(): void {
    let stats: Stats | null = null;
    let progress = "";
    const body = (): (Node | null)[] => {
      if (!stats) return [h("text", { key: "wait", spans: [s(`Counting your sessions…${progress ? `  ${progress}` : ""}`, "muted")] })];
      const models = [...stats.models.entries()].sort((a, b) => b[1].input + b[1].output - (a[1].input + a[1].output));
      const total = models.reduce((sum, [, model]) => sum + model.input + model.output, 0);
      const busiest = [...stats.days.entries()].sort((a, b) => b[1] - a[1])[0];
      const peak = stats.hours.indexOf(Math.max(...stats.hours));
      // The last four weeks, a bar per day.
      const recent: { label: string; value: number }[] = [];
      for (let back = 27; back >= 0; back -= 1) {
        const date = new Date();
        date.setDate(date.getDate() - back);
        const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
        recent.push({ label: key.slice(5), value: stats.days.get(key) ?? 0 });
      }
      const top = Math.max(1, ...recent.map(entry => entry.value));
      const bars = recent.map(entry => "▁▂▃▄▅▆▇█"[Math.min(7, Math.floor((entry.value / top) * 7.999))] ?? "▁").join("");
      return [
        h("kv", {
          key: "facts",
          items: [
            kv("Sessions", String(stats.sessions)),
            kv("Prompts", `${stats.prompts}  ·  ${stats.replies} replies  ·  ${stats.toolCalls} tool calls`),
            kv("Active days", `${stats.days.size}${stats.firstDay ? `  ·  since ${stats.firstDay}` : ""}`),
            kv("Streak", `${stats.currentStreak} ${stats.currentStreak === 1 ? "day" : "days"} now  ·  ${stats.longestStreak} longest`),
            ...(busiest ? [kv("Busiest day", `${busiest[0]}  ·  ${busiest[1]} messages`)] : []),
            ...(stats.replies ? [kv("Peak hour", `${String(peak).padStart(2, "0")}:00`)] : []),
            ...(stats.longest.messages ? [kv("Longest session", `${stats.longest.messages} messages${stats.longest.minutes ? `  ·  ${duration(stats.longest.minutes * 60_000)}` : ""}`)] : []),
            kv("Tokens", `${tokens(total)} in and out`),
            kv("Last 4 weeks", bars),
          ],
        }),
        models.length ? h("text", { key: "models-head", spans: [s("Models", "strong")] }) : null,
        ...models.slice(0, 8).map(([name, model], index) =>
          h("meter", { key: `model-${index}`, style: "bar", size: "md", value: total ? (model.input + model.output) / total : 0, label: modelLabel(name), total: `${tokens(model.input)} in · ${tokens(model.output)} out · ${tokens(model.cacheRead)} cached` }),
        ),
        stats.skipped ? h("text", { key: "skipped", spans: [s(`${stats.skipped} older session files were left out to keep this quick.`, "muted")] }) : null,
      ];
    };
    this.#app.sheet = { id: "stats", head: "Your Claude Code statistics", size: "md", body };
    this.#app.schedule();
    void collectStats(configDir(), 20_000, (done, total) => {
      progress = `${done} of ${total}`;
      this.#app.schedule();
    })
      .then(result => {
        stats = result;
      })
      .catch(() => {
        stats = emptyStats();
      })
      .finally(() => this.#app.schedule());
  }

  /** `/feedback`: a report to Anthropic through Claude Code, or saved on this machine. */
  async feedback(args: string): Promise<void> {
    const description = await this.#app.askText({ title: "Send feedback about Claude Code", detail: "Describe what happened or what you would like. Nothing is sent until you choose where it goes.", placeholder: "What went wrong, or what would be better?", multiline: true, text: args.trim() });
    if (!description?.trim()) return;
    const where = await this.#app.pickOne({ title: "Where should this report go?", subtitle: firstLine(description, 100), icon: "info" }, [
      { id: "send", label: "Send to Anthropic", detail: "With this session's transcript and a sanitized error log, as /feedback does in Claude Code" },
      { id: "save", label: "Save on this machine only", detail: "A redacted zip is written here; nothing is sent" },
      { id: "cancel", label: "Cancel" },
    ]);
    if (where !== "send" && where !== "save") return;
    this.#app.toast(where === "send" ? "Sending the report…" : "Saving the report…");
    try {
      const answer = await this.#app.cc.request("submit_feedback", { description: description.trim(), surface: "sdk", ...(where === "save" ? { save_locally: true } : {}) }, 120_000);
      const reason = [answer?.unavailable_reason, answer?.failure_reason].filter(Boolean).join(" · ");
      if (answer?.bundle_path) {
        this.#app.toast(`Report saved to ${showPath(String(answer.bundle_path), "")}`, "success");
        this.#app.conv.add({ kind: "notice", text: `Feedback report saved to ${String(answer.bundle_path)}`, tone: "muted" }, "n");
      } else if (answer?.feedback_id) {
        this.#app.toast("Thank you: the report was sent", "success");
        this.#app.conv.add({ kind: "notice", text: `Feedback sent (id ${String(answer.feedback_id)})`, tone: "muted" }, "n");
      } else {
        this.#app.toast(`The report was not sent: ${firstLine(reason || "Claude Code gave no reason", 240)}`, "warning");
        this.#app.conv.add({ kind: "notice", text: `Feedback was not sent: ${firstLine(reason || "Claude Code gave no reason", 400)}`, tone: "warning" }, "n");
      }
    } catch (error) {
      this.#app.toast(`The report was not sent: ${firstLine((error as Error).message, 200)}`, "error");
    }
    this.#app.schedule();
  }
}
