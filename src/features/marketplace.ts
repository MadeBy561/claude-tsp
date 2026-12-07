/**
 * `/plugin`: the plugins installed, and the marketplaces they come from.
 */
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stockPath } from "../paths.js";
import { firstLine, h, s, showPath } from "../view/h.js";
import type { PickerItem } from "../view/overlays.js";
import type { Host } from "./host.js";

/** What this needs of the app. */
type Needs = Pick<Host, "launch" | "cwd" | "plugins" | "picker" | "schedule" | "toast" | "openPicker" | "askText">;

export class Marketplace {
  readonly #app: Needs;

  constructor(app: Needs) {
    this.#app = app;
  }

  /** `/plugin`: what this session loaded and what is installed; details, and on or off. */
  pick(): void {
    const bin = stockPath();
    const details = new Map<string, string>();
    let installed: any[] = [];
    let available: any[] = [];
    // Claude Code names the plugins it loaded with the first turn; before that, the ones given on the command line are read from disk.
    const given = (): { name: string; path?: string; version?: string }[] => {
      const out: { name: string; path?: string; version?: string }[] = [];
      const base = this.#app.launch.base;
      for (let index = 0; index < base.length - 1; index += 1) {
        if (base[index] !== "--plugin-dir") continue;
        const path = base[index + 1]!;
        try {
          const manifest = JSON.parse(readFileSync(join(path, ".claude-plugin", "plugin.json"), "utf8")) as { name?: string; version?: string };
          out.push({ name: String(manifest.name ?? path.split("/").at(-1)), path, ...(manifest.version ? { version: String(manifest.version) } : {}) });
        } catch {
          /* a folder of plugins, or not a plugin: Claude Code will say after the first turn */
        }
      }
      return out;
    };
    const items = (): PickerItem[] => {
      const loaded = this.#app.plugins.length ? this.#app.plugins : given();
      const session = loaded.map(plugin => ({
        id: `s:${plugin.name}`,
        label: plugin.name,
        detail: [plugin.version, plugin.path === "builtin" ? "built in" : plugin.path ? showPath(plugin.path, this.#app.cwd) : "", "loaded in this session"].filter(Boolean).join(" · "),
        dot: "success",
        group: "session",
      }));
      const names = new Set(loaded.map(plugin => plugin.name));
      const rest = installed
        .filter(plugin => !names.has(String(plugin.name ?? plugin.id ?? "").split("@")[0]!))
        .map(plugin => ({ id: `i:${String(plugin.id ?? plugin.name)}`, label: String(plugin.name ?? plugin.id), detail: [plugin.version, plugin.marketplace, plugin.enabled === false ? "disabled" : "enabled"].filter(Boolean).join(" · "), dot: plugin.enabled === false ? "muted" : "pending", group: "installed" }));
      const have = new Set(installed.map(plugin => String(plugin.id ?? plugin.name)));
      const market = available.map(plugin => ({
        id: `a:${String(plugin.pluginId ?? plugin.name)}`,
        label: String(plugin.name ?? plugin.pluginId),
        detail: [String(plugin.marketplaceName ?? String(plugin.pluginId ?? "").split("@")[1] ?? ""), firstLine(String(plugin.description ?? ""), 120)].filter(Boolean).join(" · "),
        group: "market",
        search: String(plugin.description ?? "").slice(0, 600),
        ...(have.has(String(plugin.pluginId)) ? { badges: [{ text: "installed", tone: "accent" }] } : {}),
      }));
      return [...session, ...rest.map(item => ({ ...item, group: "mine" })), ...market];
    };
    // Runs a `claude plugin …` command and says how it went; the lists are read again after it.
    const manage = (args: string[], doing: string, done: string): void => {
      this.#app.toast(`${doing}…`);
      execFile(bin, ["plugin", ...args], { cwd: this.#app.cwd, timeout: 180_000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
        if (error) this.#app.toast(firstLine((stderr || stdout || error.message).trim().split("\n").at(-1) ?? "", 220) || `${doing} failed`, "error");
        else this.#app.toast(`${done}. /reload-plugins applies it to this session`, "success");
        load();
        this.#app.schedule();
      });
    };
    const load = (): void => {
      execFile(bin, ["plugin", "list", "--available", "--json"], { cwd: this.#app.cwd, timeout: 60_000, maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => {
        if (error || this.#app.picker !== opened) return;
        try {
          const parsed: any = JSON.parse(stdout);
          installed = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.installed) ? parsed.installed : [];
          available = Array.isArray(parsed?.available) ? parsed.available : [];
          opened.setItems(items());
          this.#app.schedule();
        } catch {
          /* the session's own list stands */
        }
      });
    };
    const opened = this.#app.openPicker({
      props: { title: "Plugins", icon: "package", noun: "plugins", size: "lg", layout: "rows", preview: "side", placeholder: "Search plugins…" },
      items: items(),
      searchable: true,
      tabs: [
        { id: "mine", label: "Yours", test: item => item.group !== "market" },
        { id: "market", label: "Marketplace", test: item => item.group === "market" },
      ],
      tab: "mine",
      actions: [
        { id: "details", label: "Details", keys: ["enter"], primary: true },
        { id: "install", label: "Install", tab: "market", keys: ["ctrl", "o"] },
        { id: "remove", label: "Uninstall", tab: "mine", keys: ["ctrl", "d"] },
        { id: "toggle", label: "Enable / disable", short: "On / off", tab: "mine", keys: ["ctrl", "t"] },
        { id: "source", label: "Add marketplace", short: "Add source", tab: "market", keys: ["ctrl", "n"] },
        { id: "refresh", label: "Update marketplaces", short: "Update", tab: "market", keys: ["ctrl", "r"] },
        { id: "close", label: "Close", keys: ["esc"], end: true },
      ],
      empty: "No plugins",
      preview: id => {
        const text = id ? details.get(id) : undefined;
        return [text ? h("ansi", { key: "details", text }) : h("text", { key: "hint", spans: [s("Enter shows what the plugin adds and what it costs in tokens", "muted")] })];
      },
      choose: id => {
        const name = id.slice(2);
        if (id.startsWith("a:")) {
          const plugin = available.find(entry => String(entry.pluginId ?? entry.name) === name);
          details.set(id, [String(plugin?.name ?? name), "", String(plugin?.description ?? "No description"), "", plugin?.version ? `Version ${String(plugin.version)}` : "", `From ${String(plugin?.marketplaceName ?? name.split("@")[1] ?? "a marketplace")}`, "", "Ctrl+O installs it for you (user scope)."].filter((line, index, all) => line || all[index - 1]).join("\n"));
          this.#app.schedule();
          return;
        }
        // A plugin given with --plugin-dir is only known to a process started with it.
        const path = (this.#app.plugins.length ? this.#app.plugins : given()).find(plugin => plugin.name === name)?.path;
        details.set(id, "Reading…");
        this.#app.schedule();
        execFile(bin, [...(id.startsWith("s:") && path && path !== "builtin" ? ["--plugin-dir", path] : []), "plugin", "details", name], { cwd: this.#app.cwd, timeout: 30_000 }, (error, stdout, stderr) => {
          details.set(id, (stdout || stderr || error?.message || "No details").trim().slice(0, 20_000));
          this.#app.schedule();
        });
      },
      act: (act, id) => {
        if (act === "install") {
          if (!id?.startsWith("a:")) this.#app.toast("Pick a plugin on the Marketplace tab to install", "warning");
          else manage(["install", id.slice(2), "--scope", "user"], `Installing ${id.slice(2).split("@")[0]}`, `Installed ${id.slice(2).split("@")[0]}`);
        } else if (act === "remove") {
          const plugin = installed.find(entry => `i:${String(entry.id ?? entry.name)}` === id || `a:${String(entry.id ?? entry.name)}` === id);
          if (!plugin) this.#app.toast("Only installed plugins can be uninstalled", "warning");
          else manage(["uninstall", String(plugin.id ?? plugin.name), ...(plugin.scope ? ["--scope", String(plugin.scope)] : [])], `Uninstalling ${String(plugin.name ?? plugin.id)}`, `Uninstalled ${String(plugin.name ?? plugin.id)}`);
        } else if (act === "refresh") manage(["marketplace", "update"], "Updating the marketplaces", "Marketplaces updated");
        else if (act === "source") {
          // The dialog takes the picker's place. Not awaited: it needs the keys this handler would hold up.
          this.#app.picker = null;
          void this.#app.askText({ title: "Add a marketplace", detail: "A GitHub repository (owner/repo), a git URL, or a folder.", placeholder: "owner/repo" }).then(source => {
            if (!source?.trim()) return;
            this.#app.toast("Adding the marketplace…");
            execFile(bin, ["plugin", "marketplace", "add", source.trim()], { cwd: this.#app.cwd, timeout: 180_000 }, (error, stdout, stderr) => {
              if (error) this.#app.toast(firstLine((stderr || stdout || error.message).trim().split("\n").at(-1) ?? "", 220), "error");
              else {
                this.#app.toast("Marketplace added", "success");
                this.pick();
              }
              this.#app.schedule();
            });
          });
        } else if (act === "toggle" && id) {
          const plugin = installed.find(entry => `i:${String(entry.id ?? entry.name)}` === id);
          if (!plugin) {
            this.#app.toast("A plugin given with --plugin-dir is on for the session; installed ones can be switched", "warning");
            return;
          }
          execFile(bin, ["plugin", plugin.enabled === false ? "enable" : "disable", String(plugin.id ?? plugin.name)], { cwd: this.#app.cwd, timeout: 30_000 }, (error, stdout, stderr) => {
            if (error) this.#app.toast(firstLine(stderr || error.message, 160), "error");
            else {
              plugin.enabled = plugin.enabled === false;
              opened.setItems(items());
              this.#app.toast(`${firstLine(stdout, 100) || "Done"}. /reload-plugins applies it to this session`);
            }
            this.#app.schedule();
          });
        }
      },
    });
    load();
  }
}
