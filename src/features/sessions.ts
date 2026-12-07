/**
 * The session itself: resuming another, starting anew, branching, naming, moving to another folder,
 * and going back to an earlier message (`/fork`, `/tree`).
 */
import { randomUUID } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { FileIndex } from "../files.js";
import { branchSummaryMessage, liveBranch, modelLabel, sessionTree, type Item } from "../model.js";
import { sessionFile } from "../paths.js";
import { chooseActions } from "../picker.js";
import { listSessions, readEntries, type SessionRow } from "../sessions.js";
import { clock, firstLine, h, plainLabel, s, showPath } from "../view/h.js";
import type { PickerItem } from "../view/overlays.js";
import type { Host } from "./host.js";

/** What this needs of the app. */
type Needs = Pick<Host, "conv" | "editor" | "session" | "cc" | "launch" | "cwd" | "files" | "models" | "modelName" | "modelValue" | "picker" | "attachments" | "lastError" | "start" | "restart" | "schedule" | "toast" | "interrupt" | "openPicker" | "openField" | "pickOne" | "askText" | "rewind">;

export class Sessions {
  readonly #app: Needs;

  constructor(app: Needs) {
    this.#app = app;
  }

  #items(rows: SessionRow[]): PickerItem[] {
    return rows.map(row => ({
      id: row.path,
      label: row.name || row.title || "(empty session)",
      detail: [row.cwd === this.#app.cwd ? "" : showPath(row.cwd, ""), row.name ? row.title : row.preview].filter(Boolean).join(" · ") || undefined,
      icon: "session",
      search: `${row.title} ${row.name} ${row.cwd} ${row.id}`,
      group: row.cwd === this.#app.cwd ? "here" : "elsewhere",
      facts: { when: row.when, size: row.size },
      ...(row.branch ? { badges: [{ text: row.branch }] } : {}),
    }));
  }

  /** A stored model id as the model chip would name it. */
  #model(id: string): string {
    const row = this.#app.models.find(entry => (entry.resolvedModel ?? entry.value) === id);
    return row ? this.#app.modelName(row) : modelLabel(id);
  }

  pick(query = ""): void {
    let rows = listSessions(this.#app.cwd);
    const byPath = (): Map<string, SessionRow> => new Map(rows.map(row => [row.path, row]));
    let index = byPath();
    const current = this.#app.conv.sessionId ? sessionFile(this.#app.cwd, this.#app.conv.sessionId) : "";
    const picker = this.#app.openPicker({
      props: {
        icon: "history",
        noun: "sessions",
        size: "lg",
        layout: "cards",
        preview: "side",
        placeholder: `Search sessions in ${showPath(this.#app.cwd, "").split("/").at(-1)}…`,
        columns: [
          { id: "when", format: "dim" },
          { id: "size", format: "dim" },
        ],
      },
      items: this.#items(rows),
      current: current ? [current] : [],
      searchable: true,
      scopes: [
        { id: "here", label: "This folder", icon: "folder", test: item => item.group === "here" },
        { id: "all", label: "All projects", icon: "list", test: () => true },
      ],
      scope: rows.some(row => row.cwd === this.#app.cwd) ? "here" : "all",
      actions: [
        { id: "resume", label: "Resume", keys: ["enter"], primary: true },
        { id: "fork", label: "Fork", keys: ["ctrl", "f"] },
        { id: "delete", label: "Delete", keys: ["ctrl", "d"], danger: true },
        { id: "scope", label: "All projects", short: "All", keys: ["ctrl", "a"] },
        { id: "close", label: "Close", keys: ["esc"], end: true },
      ],
      empty: "No sessions yet",
      preview: id => {
        const row = id ? index.get(id) : undefined;
        if (!row) return [];
        return [
          h("text", { key: "title", role: "omp.picker.title", text: row.name || row.title || "(empty session)" }),
          h("text", { key: "meta", spans: [s([row.size, row.when, row.branch, this.#model(row.model)].filter(Boolean).join(" · "), "muted")] }),
          h("text", { key: "cwd", truncate: "middle", spans: [s(showPath(row.cwd, ""), "mono dim")] }),
          h("md", { key: "recent", text: row.previewMessages.map(message => `**${message.role === "user" ? "You" : "Claude"}** ${message.text}`).join("\n\n") }),
        ];
      },
      choose: async id => {
        const row = index.get(id);
        this.#app.picker = null;
        if (row && id !== current) await this.#resume(row, false);
      },
      act: async (act, id, picker) => {
        const row = id ? index.get(id) : undefined;
        if (act === "scope") {
          picker.scope = picker.scope === "all" ? "here" : "all";
          picker.refilter(true);
        } else if (act === "fork" && row) {
          this.#app.picker = null;
          await this.#resume(row, true);
        } else if (act === "delete" && row) {
          if (row.path === current) {
            this.#app.toast("The open session cannot be deleted", "warning");
            return;
          }
          picker.confirm = { text: `Delete “${firstLine(row.name || row.title || "this session", 60)}”? This removes the session file.`, act: "delete-confirm", label: "Delete" };
        } else if (act === "delete-confirm" && row) {
          picker.confirm = null;
          try {
            rmSync(row.path);
            rmSync(row.path.replace(/\.jsonl$/, ""), { recursive: true, force: true });
            rows = rows.filter(entry => entry !== row);
            index = byPath();
            picker.setItems(this.#items(rows));
            this.#app.toast("Session deleted");
          } catch (error) {
            this.#app.toast(`Could not delete: ${(error as Error).message}`, "error");
          }
        }
      },
    });
    if (query) {
      picker.query.set(query);
      picker.refilter(true);
    }
  }

  /** Opens a stored session: in its own folder, as itself or as a copy. */
  async #resume(row: SessionRow, fork: boolean): Promise<void> {
    if (this.#app.conv.busy) await this.#app.interrupt();
    if (row.cwd && row.cwd !== this.#app.cwd && existsSync(row.cwd)) {
      this.#app.cwd = row.cwd;
      this.#app.files = new FileIndex(row.cwd);
      this.#app.toast(`Working in ${showPath(row.cwd, "")}`);
    }
    // No model is named: Claude Code puts the session back on the one it was using, not on this one's.
    await this.#app.restart({ resume: row.id, fork, model: null }, row.path);
    if (fork) this.#app.toast("Forked into a new session");
  }

  async continueLast(): Promise<void> {
    const row = listSessions(this.#app.cwd, 60).find(entry => entry.cwd === this.#app.cwd && entry.id !== this.#app.conv.sessionId);
    if (!row) {
      this.#app.toast("No earlier session in this folder", "warning");
      return;
    }
    await this.#resume(row, false);
  }

  /** `/clear`: Claude Code starts a new conversation in the same process. */
  async startNew(): Promise<void> {
    if (this.#app.conv.busy) await this.#app.interrupt();
    this.#app.attachments = [];
    if (this.#app.cc.exited) return this.#app.start({ model: this.#app.modelValue || null, permissionMode: this.#app.conv.permissionMode, effort: this.#app.conv.effort || null, sessionId: randomUUID() });
    const uuid = randomUUID();
    this.#app.conv.silence(uuid);
    this.#app.cc.user("/clear", { uuid });
  }

  /** `/branch`: this conversation, copied into a new session. */
  async branch(): Promise<void> {
    const id = this.#app.conv.sessionId;
    if (!id || !existsSync(sessionFile(this.#app.cwd, id))) {
      this.#app.toast("Nothing to copy yet", "warning");
      return;
    }
    if (this.#app.conv.busy) await this.#app.interrupt();
    await this.#app.restart({ resume: id, fork: true }, sessionFile(this.#app.cwd, id));
    this.#app.toast("Copied into a new session");
  }

  rename(args: string): void {
    const apply = async (name: string): Promise<void> => {
      try {
        await this.#app.cc.request("rename_session", { title: name, source: "host" });
        this.#app.conv.sessionName = name;
        this.#app.toast(`Session named “${firstLine(name, 60)}”`);
      } catch (error) {
        this.#app.toast(`Could not rename: ${firstLine((error as Error).message, 160)}`, "error");
      }
      this.#app.schedule();
    };
    if (args.trim()) return void apply(args.trim());
    this.#app.openField({ title: "Name this session", placeholder: "Session name", multiline: false, text: this.#app.conv.sessionName, done: value => void (value?.trim() && apply(value.trim())) });
  }

  async addDir(args: string): Promise<void> {
    const raw = args.trim().replace(/^['"]|['"]$/g, "");
    if (!raw) {
      this.#app.toast("Usage: /add-dir <path>", "warning");
      return;
    }
    const path = raw.startsWith("~/") ? join(homedir(), raw.slice(2)) : isAbsolute(raw) ? raw : resolve(this.#app.cwd, raw);
    if (!existsSync(path)) {
      this.#app.toast(`No such folder: ${raw}`, "error");
      return;
    }
    // Working folders are fixed when Claude Code starts: the session goes on in a process that has this one too.
    this.#app.launch.base.push("--add-dir", path);
    const id = this.#app.conv.sessionId;
    const stored = id && existsSync(sessionFile(this.#app.cwd, id));
    if (this.#app.conv.busy) await this.#app.interrupt();
    await this.#app.restart(stored ? { resume: id } : { sessionId: randomUUID() }, stored ? sessionFile(this.#app.cwd, id) : null);
    this.#app.toast(`Added ${showPath(path, this.#app.cwd)}`);
  }

  /** Continues the session from just before `item`, as itself or as a copy; the message returns to the composer. */
  async goBack(item: Item, fork: boolean): Promise<void> {
    const id = this.#app.conv.sessionId;
    const at = this.#app.conv.items.indexOf(item);
    // The session is resumed at the last thing Claude said before the message.
    const before = this.#app.conv.items.slice(0, at).findLast(entry => (entry.kind === "assistant" || entry.kind === "tool" || entry.kind === "agent") && entry.uuid);
    const path = id ? sessionFile(this.#app.cwd, id) : "";
    if (!before?.uuid || !path || !existsSync(path)) await this.#app.restart({ sessionId: randomUUID() }, null);
    else await this.#resumeAt(id, before.uuid, path, fork);
    this.#app.editor.set(item.text);
    this.#app.attachments = (item.images ?? []).map((image, index) => ({ ...image, name: `image ${index + 1}` }));
  }

  pickFork(): void {
    if (this.#app.conv.busy) {
      this.#app.toast("Stop Claude before forking", "warning");
      return;
    }
    const entries = this.#app.rewind.points();
    if (!entries.length) {
      this.#app.toast("No messages to fork from yet", "warning");
      return;
    }
    const byId = new Map(entries.map(item => [item.id, item]));
    this.#app.openPicker({
      props: { title: "Fork from a message", icon: "branch", noun: "messages", size: "lg", layout: "timeline", preview: "side", placeholder: "Search your messages…" },
      items: entries.map(item => ({ id: item.id, label: firstLine(item.text, 110) || "(image)", node: "user" as const, facts: { when: clock(item.at, this.#app.session.caps.hour12) } })),
      selected: entries.at(-1)?.id ?? null,
      actions: chooseActions("Fork here"),
      preview: id => (id && byId.get(id) ? [h("md", { key: "text", text: byId.get(id)!.text })] : []),
      choose: async id => {
        this.#app.picker = null;
        const item = byId.get(id);
        if (!item) return;
        try {
          await this.goBack(item, true);
          this.#app.toast("Forked: edit the message and send");
        } catch (error) {
          this.#app.toast(`Could not fork: ${firstLine((error as Error).message, 160)}`, "error");
        }
      },
    });
  }

  /** Continues the session from one of its messages; if Claude Code refuses the point, the session is opened as it was. */
  async #resumeAt(id: string, uuid: string, path: string, fork = false): Promise<void> {
    await this.#app.restart({ resume: id, resumeAt: uuid, fork }, path, uuid);
    if (!this.#app.cc.exited) return;
    this.#app.lastError = "";
    await this.#app.restart({ resume: id }, path);
    this.#app.toast("Claude Code could not continue from that message; the session is as it was", "warning");
  }

  /** `/tree`: every message of the session, old branches included; Enter continues from one. */
  pickTree(): void {
    if (this.#app.conv.busy) {
      this.#app.toast("Stop Claude before moving in the session", "warning");
      return;
    }
    const id = this.#app.conv.sessionId;
    const path = id ? sessionFile(this.#app.cwd, id) : "";
    if (!path || !existsSync(path)) {
      this.#app.toast("This session has no history yet", "warning");
      return;
    }
    let entries: Record<string, any>[];
    try {
      entries = readEntries(path);
    } catch (error) {
      this.#app.toast(firstLine((error as Error).message, 160), "error");
      return;
    }
    const nodes = sessionTree(entries);
    if (!nodes.length) {
      this.#app.toast("This session has no history yet", "warning");
      return;
    }
    const byId = new Map(nodes.map(node => [node.uuid, node]));
    const leaf = nodes.findLast(node => node.live)?.uuid ?? null;
    let summary = "";
    this.#app.openPicker({
      props: { title: "Session tree", icon: "branch", noun: "messages", size: "lg", layout: "tree", preview: "side", placeholder: "Search the session…" },
      items: nodes.map(node => ({ id: node.uuid, label: plainLabel(firstLine(node.text, 110)), node: node.role, depth: node.depth, search: node.text.slice(0, 2000), ...(node.live ? {} : { badges: [{ text: "other branch", tone: "muted" }] }) })),
      selected: leaf,
      current: leaf ? [leaf] : [],
      searchable: true,
      actions: [
        { id: "go", label: "Go here", keys: ["enter"], primary: true },
        { id: "summarize", label: "Go here, summarizing what is left", short: "Summarize the rest", keys: ["ctrl", "s"] },
        { id: "close", label: "Close", keys: ["esc"], end: true },
      ],
      preview: uuid => (uuid && byId.get(uuid) ? [h("md", { key: "text", text: byId.get(uuid)!.text.slice(0, 20_000) })] : []),
      act: async (act, uuid, picker) => {
        if (act !== "summarize" || !uuid || uuid === leaf) return;
        // The branch being left is put into a few lines by Claude, beside the conversation, before the move.
        picker.state = "loading";
        picker.message = "Summarizing the branch you are leaving…";
        this.#app.schedule();
        try {
          const result = await this.#app.cc.request("side_question", { question: `I am going back to an earlier point of this conversation, the message that begins "${firstLine(byId.get(uuid)?.text ?? "", 160)}". Summarize what happened after that point, for continuing from there: what was decided, which files or commands were touched and how, and what was left open. Plain sentences, under 150 words, no preamble.` }, 180_000);
          summary = String(result?.response ?? "").trim();
        } catch (error) {
          this.#app.toast(`Could not summarize: ${firstLine((error as Error).message, 160)}`, "warning");
        }
        picker.state = "ready";
        if (this.#app.picker === picker) await picker.options.choose(uuid, picker);
      },
      choose: async uuid => {
        const node = byId.get(uuid);
        this.#app.picker = null;
        if (!node) return;
        try {
          // Claude Code resumes only at a message of the live branch: a message on a branch that was
          // left is reached by going to where that branch forked, with the message back in the composer.
          const byUuid = new Map(entries.filter(entry => entry.uuid).map(entry => [String(entry.uuid), entry]));
          const liveUuids = new Set(nodes.filter(entry => entry.live).map(entry => entry.uuid));
          const liveChain = new Set(liveBranch(entries).map(entry => String(entry.uuid)));
          let at: Record<string, any> | undefined = node.role === "assistant" && node.live ? byUuid.get(uuid) : byUuid.get(String(byUuid.get(uuid)?.parentUuid ?? ""));
          while (at && !(at.type === "assistant" && liveChain.has(String(at.uuid)))) at = byUuid.get(String(at.parentUuid ?? at.logicalParentUuid ?? ""));
          if (at?.uuid) await this.#resumeAt(id, String(at.uuid), path);
          else await this.#app.restart({ sessionId: randomUUID() }, null);
          if (node.role === "user") this.#app.editor.set(node.text);
          else if (!liveUuids.has(uuid)) this.#app.toast("Claude Code continues only from the live branch: moved to where that branch forked", "warning");
          if (summary && !this.#app.cc.exited) this.#app.cc.user(branchSummaryMessage(summary), { uuid: randomUUID(), shouldQuery: false });
          this.#app.toast(summary ? "Moved, with a summary of the branch you left" : node.live ? "Moved back in the session" : "Switched to the other branch");
        } catch (error) {
          this.#app.toast(`Could not go there: ${firstLine((error as Error).message, 160)}`, "error");
        }
      },
    });
  }

  /** `/cd`: moves the session to another folder; Claude Code relocates the transcript with it. */
  async changeDir(args: string): Promise<void> {
    if (this.#app.conv.busy) {
      this.#app.toast("Wait for Claude to finish, or stop it, before moving the session", "warning");
      return;
    }
    const typed = args.trim() || (await this.#app.askText({ title: "Move this session to another folder", detail: "The conversation continues there; files and commands are then relative to it.", placeholder: "~/project" }))?.trim();
    if (!typed) return;
    const path = typed.startsWith("~") ? join(homedir(), typed.slice(1)) : resolve(this.#app.cwd, typed);
    try {
      let answer = await this.#app.cc.request("set_cwd", { path }, 30_000);
      if (answer?.status === "needs_trust") {
        const directory = String(answer.directory ?? path);
        const trust = await this.#app.pickOne({ title: "Do you trust this folder?", subtitle: `${showPath(directory, "")}  ·  Claude Code will be able to read, edit and run files there`, icon: "shield" }, [
          { id: "no", label: "No, stay here" },
          { id: "yes", label: "Yes, I trust this folder" },
        ], "no");
        if (trust !== "yes") return;
        answer = await this.#app.cc.request("set_cwd", { path, trust_accepted: true, trusted_directory: directory }, 30_000);
      }
      if (answer?.status !== "ok") {
        this.#app.toast(firstLine(String(answer?.message ?? `Could not move there (${String(answer?.reason ?? answer?.status ?? "refused")})`), 220), "error");
        return;
      }
      const cwd = String(answer.cwd ?? path);
      if (answer.changed === false) {
        this.#app.toast("The session is already in that folder");
        return;
      }
      this.#app.cwd = cwd;
      this.#app.files = new FileIndex(cwd);
      // A later restart of the process (resume, rewind) must start in the new folder.
      try {
        process.chdir(cwd);
      } catch {
        /* the folder went away: Claude Code will say so on the next command */
      }
      // Tern draws the pane's folder itself: tell it where the program is now.
      process.stdout.write(`\x1b]7;file://${hostname()}${cwd.split("/").map(encodeURIComponent).join("/")}\x07`);
      this.#app.conv.add({ kind: "notice", text: `Moved to ${showPath(cwd, "")}`, tone: "muted" }, "n");
      this.#app.toast(`Now in ${showPath(cwd, "")}`, "success");
    } catch (error) {
      this.#app.toast(`Could not move the session: ${firstLine((error as Error).message, 200)}`, "error");
    }
    this.#app.schedule();
  }
}
