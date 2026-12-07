/**
 * Claude Code's own configuration, shown and changed from here: MCP servers, permission rules,
 * the output style, the IDE, hooks, memory files, the sandbox.
 */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { configDir, stockPath } from "../paths.js";
import { chooseActions, type Picker } from "../picker.js";
import { addRule, removeRule, SCOPES, settingsPath, validRule, type Behavior, type Scope } from "../settingsfile.js";
import { MODES } from "../view/dock.js";
import { firstLine, h, s, showPath, tokens } from "../view/h.js";
import { kv, type PickerItem } from "../view/overlays.js";
import type { Host } from "./host.js";

/** What this needs of the app. */
type Needs = Pick<Host, "conv" | "cc" | "launch" | "cwd" | "outputStyle" | "outputStyles" | "mcp" | "picker" | "respawn" | "schedule" | "toast" | "copy" | "editFile" | "openPicker" | "load" | "pickOne" | "askText" | "dials">;

export class Config {
  readonly #app: Needs;

  constructor(app: Needs) {
    this.#app = app;
  }

  async mcp(): Promise<void> {
    // What the session reported at its start draws at once; the full status replaces it when it arrives.
    let servers: any[] = this.#app.mcp.map(server => ({ ...server }));
    const fresh = this.#app.cc.request("mcp_status", {}, 30_000).catch(() => null);
    if (!servers.length) {
      const status = await fresh;
      servers = status?.mcpServers ?? [];
      if (!servers.length) {
        this.#app.toast("No MCP servers are configured. `claude mcp add` adds one.", "warning");
        return;
      }
    }
    const tone: Record<string, string> = { connected: "success", failed: "error", "needs-auth": "warning", pending: "pending", disabled: "muted" };
    const items = (): PickerItem[] =>
      servers.map(server => ({
        id: String(server.name),
        label: String(server.name),
        detail: [server.status, server.transport ?? server.config?.type, server.scope, server.source].filter(Boolean).join(" · "),
        dot: tone[String(server.status)] ?? "muted",
        facts: { tools: Array.isArray(server.tools) ? String(server.tools.length) : "" },
      }));
    const reload = async (picker: Picker): Promise<void> => {
      servers = (await this.#app.cc.request("mcp_status", {}, 15_000).catch(() => ({ mcpServers: servers }))).mcpServers ?? servers;
      picker.setItems(items());
    };
    void fresh.then(status => {
      if (!status?.mcpServers || this.#app.picker !== opened) return;
      servers = status.mcpServers;
      this.#app.mcp = servers.map(server => ({ name: String(server.name), status: String(server.status) }));
      opened.setItems(items());
      this.#app.schedule();
    });
    const opened = this.#app.openPicker({
      props: { title: "MCP servers", icon: "plug", noun: "servers", size: "lg", layout: "rows", preview: "side", columns: [{ id: "tools", head: "Tools", format: "num" }] },
      items: items(),
      searchable: servers.length > 8,
      actions: [
        { id: "reconnect", label: "Reconnect", keys: ["enter"], primary: true },
        { id: "toggle", label: "Enable / disable", short: "On / off", keys: ["ctrl", "t"] },
        { id: "close", label: "Close", keys: ["esc"], end: true },
      ],
      preview: id => {
        const server = servers.find(entry => entry.name === id);
        if (!server) return [];
        const tools: any[] = Array.isArray(server.tools) ? server.tools : [];
        return [
          h("text", { key: "title", role: "omp.picker.title", text: String(server.name) }),
          h("kv", { key: "facts", items: [kv("Status", String(server.status)), ...(server.serverInfo?.name ? [kv("Server", `${server.serverInfo.name} ${server.serverInfo.version ?? ""}`.trim())] : []), ...(server.scope ? [kv("Scope", String(server.scope))] : []), ...(server.error ? [kv("Error", firstLine(server.error, 200))] : [])] }),
          tools.length ? h("md", { key: "tools", text: tools.slice(0, 60).map(tool => `- \`${tool.name}\`${tool.description ? ` ${firstLine(tool.description, 100)}` : ""}`).join("\n") }) : h("text", { key: "none", spans: [s("No tools listed", "muted")] }),
        ];
      },
      choose: async (id, picker) => {
        try {
          await this.#app.cc.request("mcp_reconnect", { serverName: id }, 30_000);
          this.#app.toast(`Reconnected ${id}`);
        } catch (error) {
          this.#app.toast(`${id}: ${firstLine((error as Error).message, 160)}`, "error");
        }
        await reload(picker);
      },
      act: async (act, id, picker) => {
        const server = servers.find(entry => entry.name === id);
        if (act !== "toggle" || !server) return;
        try {
          await this.#app.cc.request("mcp_toggle", { serverName: id, enabled: server.status === "disabled" }, 30_000);
        } catch (error) {
          this.#app.toast(`${id}: ${firstLine((error as Error).message, 160)}`, "error");
        }
        await reload(picker);
      },
    });
  }

  async permissions(): Promise<void> {
    const source: Record<string, string> = { userSettings: "user settings", projectSettings: "project settings", localSettings: "local settings", policySettings: "managed", flagSettings: "command line", cliArg: "command line", session: "this session", toolsNarrowing: "--tools", command: "command" };
    // The picker opens at once and fills in when Claude Code has listed its rules.
    const build = (state: Record<string, any>): PickerItem[] => {
      // Tools left out with --tools are not rules anyone wrote.
      const rules: any[] = (Array.isArray(state.rules) ? state.rules : []).filter((rule: any) => rule.source !== "toolsNarrowing");
      listedRules = rules;
      const dirs: any[] = Array.isArray(state.workspaceDirectories) ? state.workspaceDirectories : [];
      return [
      ...rules.map((rule, index) => ({
        id: `r${index}`,
        label: String(rule.rule ?? ""),
        mono: true,
        detail: [source[String(rule.source)] ?? String(rule.source ?? ""), rule.notInEffect ? "not in effect" : ""].filter(Boolean).join(" · "),
        dot: rule.behavior === "allow" ? "success" : rule.behavior === "deny" ? "error" : "warning",
        group: String(rule.behavior),
      })),
      ...dirs.map((dir, index) => ({ id: `d${index}`, label: showPath(String(dir.path ?? dir), ""), mono: true, detail: source[String(dir.source)] ?? String(dir.source ?? ""), icon: "folder", group: "dirs" })),
      { id: "cwd", label: showPath(String(state.originalCwd ?? this.#app.cwd), ""), mono: true, detail: "where the session started", icon: "folder", group: "dirs" },
      ];
    };
    let listedRules: any[] = [];
    let items = build({});
    const count = (group: string): number => items.filter(item => item.group === group).length;
    void this.#app.cc
      .request("list_permission_rules", {}, 60_000)
      .then(listed => {
        if (this.#app.picker !== opened) return;
        items = build(listed?.state ?? {});
        opened.state = "ready";
        opened.tab = count("allow") ? "allow" : count("ask") ? "ask" : count("deny") ? "deny" : "dirs";
        opened.setItems(items);
      })
      .catch(error => {
        if (this.#app.picker !== opened) return;
        opened.state = "error";
        opened.message = firstLine((error as Error).message, 160);
      })
      .finally(() => this.#app.schedule());
    const opened = this.#app.openPicker({
      props: { title: "Permissions", subtitle: `Mode: ${MODES[this.#app.conv.permissionMode]?.label ?? this.#app.conv.permissionMode}`, icon: "shield", noun: "rules", size: "lg", layout: "rows", preview: "none", placeholder: "Search rules…" },
      items,
      searchable: true,
      tabs: [
        { id: "allow", label: "Allow", test: item => item.group === "allow" },
        { id: "ask", label: "Ask", test: item => item.group === "ask" },
        { id: "deny", label: "Deny", test: item => item.group === "deny" },
        { id: "dirs", label: "Folders", test: item => item.group === "dirs" },
      ],
      tab: "allow",
      actions: [
        { id: "copy", label: "Copy rule", short: "Copy", keys: ["enter"], primary: true },
        { id: "mode", label: "Change mode", short: "Mode", keys: ["ctrl", "t"] },
        { id: "add", label: "Add rule", short: "Add", keys: ["ctrl", "n"] },
        { id: "remove", label: "Remove rule", short: "Remove", keys: ["ctrl", "d"] },
        { id: "close", label: "Close", keys: ["esc"], end: true },
      ],
      empty: "No rules here",
      choose: id => this.#app.copy(items.find(item => item.id === id)?.label ?? "", "Rule"),
      act: (act, id, picker) => {
        if (act === "mode") {
          this.#app.picker = null;
          this.#app.dials.pickMode();
        } else if (act === "add") {
          const behavior = (["allow", "ask", "deny"].includes(picker.tab ?? "") ? picker.tab : "allow") as Behavior;
          this.#app.picker = null;
          void this.#addRule(behavior);
        } else if (act === "remove") {
          const index = id?.startsWith("r") ? Number(id.slice(1)) : -1;
          const rule = listedRules[index];
          if (!rule) return;
          if (!(String(rule.source) in SCOPES)) {
            this.#app.toast(`This rule comes from ${source[String(rule.source)] ?? String(rule.source)} and cannot be removed here`, "warning");
            return;
          }
          try {
            const path = settingsPath(rule.source as Scope, configDir(), this.#app.cwd);
            if (!removeRule(path, rule.behavior as Behavior, String(rule.rule))) throw new Error(`it is not in ${showPath(path, "")}`);
            this.#app.toast(`Removed ${String(rule.rule)}`, "success");
          } catch (error) {
            this.#app.toast(`Could not remove the rule: ${firstLine((error as Error).message, 160)}`, "error");
            return;
          }
          this.#app.picker = null;
          void this.#rulesSettled(String(rule.rule), false).then(() => this.permissions());
        }
      },
    });
    opened.state = "loading";
    opened.message = "Asking Claude Code for its rules…";
  }

  /** A new permission rule: what it matches, then which settings file holds it. */
  async #addRule(behavior: Behavior): Promise<void> {
    const typed = await this.#app.askText({ title: `Add a rule: ${behavior}`, detail: "A tool name, or a tool with a pattern: `Bash(npm run test:*)`, `Read(~/.zshrc)`, `WebFetch(domain:example.com)`, `mcp__server__tool`.", placeholder: "Bash(npm run test:*)" });
    const rule = typed?.trim();
    if (!rule) return;
    if (!validRule(rule)) {
      this.#app.toast("A rule is a tool name, optionally with a pattern in brackets", "warning");
      return;
    }
    const scope = await this.#app.pickOne({ title: `Where should "${firstLine(rule, 60)}" be saved?`, subtitle: `${behavior[0]!.toUpperCase()}${behavior.slice(1)} rule`, icon: "shield" }, (Object.keys(SCOPES) as Scope[]).reverse().map(scope => ({ id: scope, label: SCOPES[scope], detail: showPath(settingsPath(scope, configDir(), this.#app.cwd), "") })));
    if (!scope) return;
    try {
      const path = settingsPath(scope as Scope, configDir(), this.#app.cwd);
      this.#app.toast(addRule(path, behavior, rule) ? `Rule added to ${showPath(path, "")}` : "That rule is already there", "success");
    } catch (error) {
      this.#app.toast(`Could not add the rule: ${firstLine((error as Error).message, 160)}`, "error");
      return;
    }
    if (!(await this.#rulesSettled(rule, true))) this.#app.toast("Saved, but this session does not read that settings file (it was started with --setting-sources): the rule applies to sessions that do", "warning");
    await this.permissions();
  }

  /** Waits until Claude Code has noticed a settings file change: the rule listed, or gone. False when it never does. */
  async #rulesSettled(rule: string, present: boolean): Promise<boolean> {
    for (let attempt = 0; attempt < 12; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 500));
      const listed = await this.#app.cc.request("list_permission_rules", {}, 20_000).catch(() => null);
      const rules: any[] = Array.isArray(listed?.state?.rules) ? listed.state.rules : [];
      if (rules.some(entry => String(entry.rule) === rule) === present) return true;
    }
    return false;
  }

  outputStyle(args: string): void {
    const apply = async (style: string): Promise<void> => {
      try {
        await this.#app.cc.request("update_settings", { source: "localSettings", settings: { outputStyle: style } });
        this.#app.outputStyle = style;
        this.#app.toast(`Output style: ${style}`);
      } catch (error) {
        this.#app.toast(firstLine((error as Error).message, 200), "error");
      }
      this.#app.schedule();
    };
    const named = this.#app.outputStyles.find(style => style.toLowerCase() === args.trim().toLowerCase());
    if (named) return void apply(named);
    if (!this.#app.outputStyles.length) {
      this.#app.toast("No output styles are available", "warning");
      return;
    }
    const about: Record<string, string> = { default: "Claude completes coding tasks efficiently and concisely", Explanatory: "Claude explains its choices and the codebase's patterns", Learning: "Claude pauses and asks you to write small pieces of code", Concise: "Short answers", Proactive: "Claude takes the next step without being asked" };
    this.#app.openPicker({
      props: { title: "Output style", subtitle: "Saved for this project", icon: "edit", noun: "styles", size: "md", layout: "rows", preview: "none" },
      items: this.#app.outputStyles.map(style => ({ id: style, label: style, detail: about[style] ?? "" })),
      selected: this.#app.outputStyle,
      current: [this.#app.outputStyle],
      searchable: false,
      actions: chooseActions("Select"),
      choose: async id => {
        this.#app.picker = null;
        await apply(id);
      },
    });
  }

  /** `/ide`: the IDEs that announce a Claude Code extension; choosing one starts the session again connected to it. */
  ide(): void {
    const dir = join(configDir(), "ide");
    const found: { id: string; name: string; folders: string[]; port: string }[] = [];
    try {
      for (const name of readdirSync(dir)) {
        if (!name.endsWith(".lock")) continue;
        try {
          const lock = JSON.parse(readFileSync(join(dir, name), "utf8")) as { ideName?: string; workspaceFolders?: string[]; pid?: number };
          // A lock whose IDE is gone is stale.
          if (lock.pid) process.kill(lock.pid, 0);
          found.push({ id: name, name: String(lock.ideName ?? "IDE"), folders: Array.isArray(lock.workspaceFolders) ? lock.workspaceFolders.map(String) : [], port: name.replace(/\.lock$/, "") });
        } catch {
          /* unreadable, or its IDE has exited */
        }
      }
    } catch {
      /* no IDE has ever announced itself */
    }
    if (!found.length) {
      this.#app.toast("No IDE with the Claude Code extension is running. Open your project in VS Code or a JetBrains IDE with the extension, then /ide again", "warning");
      return;
    }
    const connected = this.#app.launch.base.includes("--ide");
    this.#app.openPicker({
      props: { title: "Connect to an IDE", subtitle: connected ? "This session starts connected (--ide)" : "", icon: "plug", noun: "IDEs", size: "md", layout: "rows", preview: "none" },
      items: found.map(ide => ({ id: ide.id, label: ide.name, detail: [ide.folders.map(folder => showPath(folder, "")).join(", "), ide.folders.some(folder => this.#app.cwd === folder || this.#app.cwd.startsWith(`${folder}/`)) ? "this project" : ""].filter(Boolean).join(" · "), icon: "plug" })),
      searchable: false,
      actions: chooseActions("Connect"),
      choose: async () => {
        this.#app.picker = null;
        if (!this.#app.launch.base.includes("--ide")) this.#app.launch.base.push("--ide");
        await this.#app.respawn();
        this.#app.toast(this.#app.mcp.some(server => /ide/i.test(server.name)) ? "Connected to the IDE" : "Started with --ide: Claude Code connects when exactly one IDE has this project open");
      },
    });
  }

  /** `/sandbox`: how commands are confined, set through Claude Code's own settings editor. */
  async sandbox(): Promise<void> {
    const state = await this.#app.load("get_sandbox_dialog");
    if (!state) return;
    if (!state.supported) {
      this.#app.toast(state.unsupported_reason === "wsl1" ? "Sandboxing needs WSL2" : "Sandboxing is not available on this platform", "warning");
      return;
    }
    const missing: string[] = state.dependencies?.errors ?? [];
    const blocked = state.locked ? "Set by a higher-priority configuration" : missing.length ? `Needs ${missing.join("; ")}` : "";
    const mode = String(state.mode ?? "disabled");
    const excluded: string[] = state.excluded_commands ?? [];
    const restrictions = Object.entries<any>(state.restrictions ?? {}).filter(([, value]) => (Array.isArray(value) ? value.length : value === true));
    const mark = (id: string): Partial<PickerItem> => (mode === id ? { badges: [{ text: "current", tone: "accent" }] } : {});
    const items: PickerItem[] = [
      { id: "mode:auto-allow", label: "Sandbox commands, and run sandboxed ones without asking", group: "Mode", ...mark("auto-allow"), ...(blocked || !state.auto_allow_available ? { disabled: blocked || "Not available on this platform" } : {}) },
      { id: "mode:regular", label: "Sandbox commands, with the regular permission prompts", group: "Mode", ...mark("regular"), ...(blocked ? { disabled: blocked } : {}) },
      { id: "mode:disabled", label: "No sandbox", group: "Mode", ...mark("disabled"), ...(state.locked || state.no_sandbox_allowed === false ? { disabled: "Sandboxing is required here" } : {}) },
      {
        id: "fallback",
        label: state.unsandboxed_fallback ? "Unsandboxed fallback: allowed" : "Unsandboxed fallback: not allowed",
        detail: "Whether a command that cannot run in the sandbox may ask to run outside it",
        group: "Overrides",
        ...(state.overrides_locked ? { disabled: "Set by a higher-priority configuration" } : {}),
      },
      { id: "exclude", label: "Exclude a command from the sandbox…", detail: excluded.length ? `Excluded now: ${excluded.join(", ")}` : "None excluded", group: "Overrides", ...(state.locked ? { disabled: "Set by a higher-priority configuration" } : {}) },
      ...restrictions.map(([name, value], index) => ({ id: `r${index}`, label: name.replace(/_/g, " "), detail: Array.isArray(value) ? value.join(", ") : "yes", group: "Restrictions (from settings)", disabled: true as const })),
    ];
    this.#app.openPicker({
      props: { title: "Sandbox", subtitle: missing.length ? `The sandbox cannot run yet: ${missing.join("; ")}` : state.enabled ? "Commands run in the sandbox" : "Commands run without a sandbox", icon: "shield", noun: "settings", size: "md", layout: "rows", preview: "none" },
      items,
      selected: `mode:${mode}`,
      grouped: true,
      searchable: false,
      actions: chooseActions("Set"),
      // Not awaited: a key handler that waits for a dialog's answer would hold up the keys that give it.
      choose: id => void (async () => {
        let edit: Record<string, unknown> | null = null;
        if (id.startsWith("mode:")) edit = { mode: id.slice(5) };
        else if (id === "fallback") edit = { allowUnsandboxedCommands: !state.unsandboxed_fallback };
        else if (id === "exclude") {
          this.#app.picker = null;
          const pattern = await this.#app.askText({ title: "Exclude a command from the sandbox", detail: "A command pattern, as in a permission rule: for example `docker:*` or `npm run build`. It is added to this project's local settings.", placeholder: "docker:*" });
          if (pattern?.trim()) edit = { excludeCommand: pattern.trim() };
        }
        if (!edit) return;
        this.#app.picker = null;
        const result = await this.#editSettings("edit-sandbox-settings", edit);
        if (result.ok) this.#app.toast(id === "exclude" ? "Command excluded from the sandbox" : id === "fallback" ? `Unsandboxed fallback ${edit.allowUnsandboxedCommands ? "allowed" : "not allowed"}` : `Sandbox: ${String(edit.mode).replace("disabled", "off").replace("auto-allow", "on, sandboxed commands run without asking").replace("regular", "on, regular permissions")}`, "success");
        else this.#app.toast(firstLine(result.error, 220), "error");
        if (result.ok && id !== "exclude") {
          // The edit lands in the project's local settings; a session started without them (--setting-sources) does not read it.
          const now = await this.#app.cc.request("get_sandbox_dialog", {}, 20_000).catch(() => null);
          const landed = now && (id === "fallback" ? now.unsandboxed_fallback === edit.allowUnsandboxedCommands : now.mode === edit.mode);
          if (now && !landed) this.#app.toast("Saved to this project's local settings, which this session was started without: it applies to sessions that read project settings", "warning");
        }
        await this.sandbox();
      })(),
    });
  }

  /** Applies one edit with a `claude edit-…-settings --json` command, the way Claude Code's editor extension writes settings. */
  #editSettings(command: string, edit: Record<string, unknown>): Promise<{ ok: true } | { ok: false; error: string }> {
    return new Promise(resolve => {
      const child = execFile(stockPath(), [command, "--json"], { cwd: this.#app.cwd, timeout: 30_000 }, (error, stdout, stderr) => {
        if (!error) return resolve({ ok: true });
        resolve({ ok: false, error: (stderr || stdout || error.message).trim() || "The setting could not be changed" });
      });
      child.stdin?.on("error", () => undefined);
      child.stdin?.end(JSON.stringify(edit));
    });
  }

  /** `/hooks`: the hooks in force, or the events a hook can be set on. */
  async hooks(): Promise<void> {
    const listing = await this.#app.load("get_hooks_listing");
    if (!listing) return;
    const hooks: any[] = Array.isArray(listing.hooks) ? listing.hooks : [];
    const catalog: any[] = Array.isArray(listing.eventCatalog) ? listing.eventCatalog : [];
    // What a hook runs, in Claude Code's own words for it where it gives them (`displayText`), else the command.
    const describe = (hook: any): string => String(hook.displayText ?? hook.commandText ?? hook.command ?? hook.prompt ?? hook.url ?? hook.name ?? hook.hook?.command ?? JSON.stringify(hook.hook ?? hook));
    // Where it comes from: the plugin by its name, else the settings file as Claude Code calls it.
    const origin = (hook: any): string => (hook.pluginName ? `plugin ${String(hook.pluginName).split("@")[0]}` : String(hook.sourceLabel ?? hook.source ?? hook.scope ?? ""));
    const items: PickerItem[] = [
      ...hooks.map((hook, index) => ({
        id: `h${index}`,
        label: firstLine(describe(hook), 110),
        mono: true,
        detail: [hook.event ?? hook.hookEvent ?? hook.hook_event, hook.matcher ? `matcher ${hook.matcher}` : "", hook.condition ? `if ${firstLine(hook.condition, 60)}` : "", origin(hook)].filter(Boolean).join(" · "),
        group: "hooks",
        search: JSON.stringify(hook).slice(0, 2000),
      })),
      ...catalog.map((event, index) => ({ id: `e${index}`, label: String(event.name), detail: String(event.summary ?? ""), group: "events", ...(hooks.some(hook => (hook.event ?? hook.hookEvent ?? hook.hook_event) === event.name) ? { badges: [{ text: "set", tone: "accent" }] } : {}) })),
    ];
    this.#app.openPicker({
      props: { title: "Hooks", subtitle: hooks.length ? `${hooks.length} configured` : "None configured", icon: "plug", noun: "hooks", size: "lg", layout: "rows", preview: "below", placeholder: "Search hooks…" },
      items,
      searchable: true,
      tabs: [
        { id: "hooks", label: "Configured", test: item => item.group === "hooks" },
        { id: "events", label: "Events", test: item => item.group === "events" },
      ],
      tab: hooks.length ? "hooks" : "events",
      actions: [
        { id: "copy", label: "Copy", keys: ["enter"], primary: true },
        { id: "edit", label: "Edit settings", keys: ["ctrl", "e"] },
        { id: "close", label: "Close", keys: ["esc"], end: true },
      ],
      empty: "No hooks are configured",
      preview: id => {
        const hook = id?.startsWith("h") ? hooks[Number(id.slice(1))] : undefined;
        return hook ? [h("code", { key: "json", lang: "json", wrap: true, text: JSON.stringify(hook, null, 2).slice(0, 8000) })] : [];
      },
      choose: id => this.#app.copy(id?.startsWith("h") ? describe(hooks[Number(id.slice(1))]) : (items.find(item => item.id === id)?.label ?? ""), "Hook"),
      act: act => {
        if (act !== "edit") return;
        this.#app.picker = null;
        // Hooks live in the settings files: the one chosen opens in the editor, at its "hooks" block.
        void this.#app.pickOne({ title: "Edit hooks in which settings?", subtitle: 'Hooks are the "hooks" block of a settings file', icon: "plug" }, (Object.keys(SCOPES) as Scope[]).map(scope => ({ id: scope, label: SCOPES[scope], detail: showPath(settingsPath(scope, configDir(), this.#app.cwd), "") }))).then(async scope => {
          if (!scope) return;
          const path = settingsPath(scope as Scope, configDir(), this.#app.cwd);
          if (!existsSync(path)) {
            mkdirSync(dirname(path), { recursive: true });
            writeFileSync(path, `${JSON.stringify({ hooks: {} }, null, 2)}\n`);
          }
          if (await this.#app.editFile(path)) this.#app.toast("Claude Code reads the hooks again when the file changes");
        });
      },
    });
  }

  /** `/memory`: the CLAUDE.md files Claude reads here; Enter opens one in `$EDITOR`. */
  async memory(): Promise<void> {
    const usage = await this.#app.load("get_context_usage");
    if (!usage) return;
    const loaded = new Map<string, number>((Array.isArray(usage.memoryFiles) ? usage.memoryFiles : []).map((file: any) => [String(file.path), Number(file.tokens) || 0]));
    const places: [string, string][] = [
      [join(this.#app.cwd, "CLAUDE.md"), "project memory, shared with the repository"],
      [join(this.#app.cwd, "CLAUDE.local.md"), "project memory, just you"],
      [join(configDir(), "CLAUDE.md"), "your memory, for every project"],
    ];
    for (const path of loaded.keys()) if (!places.some(([known]) => known === path)) places.push([path, "loaded"]);
    const items: PickerItem[] = places.map(([path, what]) => ({
      id: path,
      label: showPath(path, this.#app.cwd),
      mono: true,
      detail: [what, existsSync(path) ? "" : "not created yet"].filter(Boolean).join(" · "),
      icon: "file",
      facts: { tokens: loaded.has(path) ? tokens(loaded.get(path)!) : "" },
      ...(loaded.has(path) ? { badges: [{ text: "loaded", tone: "success" }] } : {}),
    }));
    this.#app.openPicker({
      props: { title: "Memory", subtitle: "Files Claude reads at the start of every conversation here", icon: "file", noun: "files", size: "lg", layout: "rows", preview: "below", columns: [{ id: "tokens", head: "Tokens", format: "num" }] },
      items,
      searchable: false,
      actions: [
        { id: "open", label: "Open in editor", keys: ["enter"], primary: true },
        { id: "close", label: "Close", keys: ["esc"], end: true },
      ],
      preview: id => {
        if (!id || !existsSync(id)) return [h("text", { key: "none", spans: [s("Not created yet: opening it starts the file.", "muted")] })];
        try {
          return [h("md", { key: "text", text: readFileSync(id, "utf8").slice(0, 6000) })];
        } catch {
          return [];
        }
      },
      choose: async id => {
        this.#app.picker = null;
        if (await this.#app.editFile(id)) this.#app.toast("Memory is read again from the next conversation (/clear)");
      },
    });
  }
}
