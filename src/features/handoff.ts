/**
 * The session at work somewhere else: remote control from claude.ai, a copy sent to the background,
 * a subtask on a fork of the conversation, a cloud session brought here (`/teleport`).
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { spawnArgs, type SpawnState } from "../args.js";
import { sessionFile, stockPath } from "../paths.js";
import { firstLine, h } from "../view/h.js";
import type { Host } from "./host.js";

/** What this needs of the app. */
type Needs = Pick<Host, "conv" | "cc" | "launch" | "cwd" | "modelValue" | "swapping" | "sheet" | "restart" | "schedule" | "toast" | "submit" | "external" | "tui" | "load" | "pickOne" | "askText" | "linkSheet" | "claudeCli">;

export class Handoff {
  readonly #app: Needs;
  /** Subtasks (forked copies of the conversation) still at work. */
  subtasks = 0;
  /** The link of this session while remote control is on. */
  remoteLink: { url: string } | null = null;

  constructor(app: Needs) {
    this.#app = app;
  }

  /** `/background`: the session goes on as a background session of Claude Code; this pane starts a new one. */
  async background(): Promise<void> {
    const id = this.#app.conv.sessionId;
    if (!id || !existsSync(sessionFile(this.#app.cwd, id))) {
      this.#app.toast("There is no conversation to send to the background yet", "warning");
      return;
    }
    if (this.#app.conv.busy) {
      this.#app.toast("Wait for Claude to finish, or stop it, first", "warning");
      return;
    }
    const go = await this.#app.pickOne({ title: "Send this session to the background?", subtitle: "It keeps running under Claude Code's background service; this pane starts a new session", icon: "list" }, [
      { id: "go", label: "Send to the background" },
      { id: "cancel", label: "Cancel" },
    ]);
    if (go !== "go") return;
    this.#app.toast("Sending the session to the background…");
    // The session's process must be gone before another one resumes it.
    const state = { model: this.#app.modelValue || undefined, permissionMode: this.#app.conv.permissionMode } as SpawnState;
    this.#app.swapping = true;
    await this.#app.cc.stop();
    const result = await this.#app.claudeCli([...spawnArgs(this.#app.launch, { ...state, resume: id }), "--bg"], 60_000);
    const short = result.stdout.match(/claude attach (\S+)/)?.[1] ?? id.slice(0, 8);
    await this.#app.restart({ ...state, sessionId: randomUUID() }, null);
    if (result.ok) {
      this.#app.conv.add({ kind: "notice", text: `The previous session runs in the background as ${short}. \`claude attach ${short}\` opens it in a terminal, \`claude stop ${short}\` stops it; /resume brings it back here once stopped.`, tone: "muted" }, "n");
      this.#app.toast(`In the background as ${short}`, "success");
    } else this.#app.toast(`Could not send it to the background: ${firstLine(result.stderr, 200)}`, "error");
    this.#app.schedule();
  }

  /** `/subtask`: a copy of this conversation works on a task on its own; what it reports comes back here. */
  async subtask(args: string): Promise<void> {
    const id = this.#app.conv.sessionId;
    if (!id || !existsSync(sessionFile(this.#app.cwd, id))) {
      this.#app.toast("A subtask starts from a conversation: send a message first", "warning");
      return;
    }
    const task = args.trim() || (await this.#app.askText({ title: "Send a subagent off with your full context", detail: "It starts as a copy of this conversation, works on the task on its own, and its result comes back here.", placeholder: "What should it do?", multiline: true }))?.trim();
    if (!task) return;
    const label = firstLine(task, 70);
    this.#app.conv.add({ kind: "notice", text: `Subtask started: ${label}`, tone: "muted" }, "n");
    this.#app.toast("Subtask started");
    this.subtasks += 1;
    this.#app.schedule();
    const result = await this.#app.claudeCli([...spawnArgs(this.#app.launch, { model: this.#app.modelValue || undefined, permissionMode: this.#app.conv.permissionMode, resume: id, fork: true } as SpawnState), "-p", "--output-format", "json", task], 30 * 60_000);
    this.subtasks -= 1;
    let text = "";
    let failed = !result.ok;
    try {
      const parsed = JSON.parse(result.stdout.trim().split("\n").at(-1) ?? "{}");
      text = String(parsed.result ?? "");
      failed ||= parsed.is_error === true;
    } catch {
      text = result.stdout.trim();
    }
    if (failed || !text) {
      this.#app.conv.add({ kind: "notice", text: `Subtask failed: ${label}${text || result.stderr ? ` — ${firstLine(text || result.stderr, 300)}` : ""}`, tone: "warning" }, "n");
      this.#app.toast("The subtask failed", "error");
    } else {
      // The result is given to Claude as the next message, as a subagent's report would be.
      this.#app.toast("The subtask finished", "success");
      await this.#app.submit(`Result of the subtask "${label}":\n\n${text}`, "later");
    }
    this.#app.schedule();
  }

  /** `/teleport`: the account's cloud sessions; one is opened in Claude Code's own window, which is where a cloud session is driven from. */
  async teleport(args: string): Promise<void> {
    if (args.trim()) return this.#app.external(stockPath(), [...this.#app.launch.base, "--teleport", args.trim()]).then(() => this.#app.schedule());
    const answer = await this.#app.load("list_cloud_sessions", 40_000);
    if (!answer) return;
    if (answer.status !== "ok") {
      this.#app.toast(firstLine(String(answer.message ?? "Cloud sessions could not be read"), 220), "warning");
      return;
    }
    const sessions: any[] = Array.isArray(answer.sessions) ? answer.sessions : [];
    const choice = await this.#app.pickOne({ title: "Cloud sessions", subtitle: sessions.length ? "Choose one to resume here" : "None yet", icon: "history", size: "lg" }, [
      ...sessions.map(session => ({ id: `s:${String(session.id)}`, label: String(session.title || session.id), detail: [session.status ?? "idle", session.branch, session.updated_at ? new Date(session.updated_at).toLocaleString() : ""].filter(Boolean).join(" · ") })),
      { id: "send", label: "Send this session to the cloud…", detail: "Opens Claude Code's own window on this session to hand it over" },
    ]);
    if (!choice) return;
    if (choice === "send") await this.#app.tui("/teleport");
    else await this.#app.external(stockPath(), [...this.#app.launch.base, "--teleport", choice.slice(2)]);
    this.#app.schedule();
  }

  /** `/remote-control`: makes this session reachable from claude.ai and the mobile app, or stops that. */
  async remoteControl(args: string): Promise<void> {
    const show = (): void => {
      const remote = this.remoteLink;
      if (!remote) return;
      this.#app.linkSheet("remote", "Remote control is on", "This session can be continued from claude.ai or the Claude mobile app while this window stays open. Open the page below on the other device.", remote.url, () => []);
      const sheet = this.#app.sheet!;
      const base = sheet.extra!;
      sheet.extra = () => [h("button", { key: "off", text: "Disconnect", size: "md", onClick: () => void this.#remoteOff() }), ...base()];
    };
    if (/^(off|stop|disconnect)$/i.test(args.trim())) return this.#remoteOff();
    if (this.remoteLink) return show();
    this.#app.toast("Connecting remote control…");
    try {
      const answer = await this.#app.cc.request("remote_control", { enabled: true, ...(args.trim() ? { name: args.trim() } : this.#app.conv.sessionName ? { name: this.#app.conv.sessionName } : {}) }, 60_000);
      const url = String(answer?.session_url ?? answer?.connect_url ?? "");
      if (!url) throw new Error("Claude Code did not return a link for the session");
      this.remoteLink = { url };
      show();
    } catch (error) {
      // Claude Code turns this on per account and build; where it refuses a host, its own window may still offer it.
      const reason = firstLine((error as Error).message, 200);
      void this.#app.pickOne({ title: "Remote control could not be turned on", subtitle: `Claude Code said: ${reason}`, icon: "warning" }, [
        { id: "close", label: "Close" },
        { id: "tui", label: "Try in Claude Code's own window", detail: "Opens /remote-control there on this session; you come back here when you leave it" },
      ]).then(choice => (choice === "tui" ? this.#app.tui(`/remote-control${args.trim() ? ` ${args.trim()}` : ""}`) : undefined));
    }
    this.#app.schedule();
  }

  async #remoteOff(): Promise<void> {
    if (this.#app.sheet?.id === "remote") this.#app.sheet = null;
    if (!this.remoteLink) {
      this.#app.toast("Remote control is not on");
      return;
    }
    this.remoteLink = null;
    await this.#app.cc.request("remote_control", { enabled: false }, 30_000).catch(() => null);
    this.#app.toast("Remote control disconnected");
    this.#app.schedule();
  }
}
