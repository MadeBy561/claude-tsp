/**
 * Ways through the conversation and out of it: a message to copy, the outline, the prompts sent before,
 * the todo list, the diff of the working tree, an export to a file, a question on the side.
 */
import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { chooseActions } from "../picker.js";
import { clock, fileHref, firstLine, h, plainLabel, s, showPath } from "../view/h.js";
import type { PickerItem } from "../view/overlays.js";
import { toolTitle } from "../view/tools.js";
import type { Host } from "./host.js";

/** What this needs of the app. */
type Needs = Pick<Host, "conv" | "editor" | "session" | "surface" | "cc" | "cwd" | "main" | "picker" | "sheet" | "schedule" | "render" | "toast" | "copy" | "openPicker" | "load">;

export class Browse {
  readonly #app: Needs;

  constructor(app: Needs) {
    this.#app = app;
  }

  copy(): void {
    const rows = this.#app.conv.items.filter(item => (item.kind === "user" || item.kind === "assistant") && item.text.trim());
    if (!rows.length) {
      this.#app.toast("Nothing to copy yet", "warning");
      return;
    }
    const byId = new Map(rows.map(item => [item.id, item]));
    this.#app.openPicker({
      props: { title: "Copy a message", icon: "copy", noun: "messages", size: "lg", layout: "timeline", preview: "side", placeholder: "Search messages…" },
      items: rows.map(item => ({ id: item.id, label: plainLabel(firstLine(item.text, 110)), node: item.kind === "user" ? ("user" as const) : ("assistant" as const), facts: { when: clock(item.at, this.#app.session.caps.hour12) }, search: item.text.slice(0, 2000) })),
      selected: rows.at(-1)?.id ?? null,
      searchable: true,
      actions: chooseActions("Copy"),
      preview: id => (id && byId.get(id) ? [h("md", { key: "text", text: byId.get(id)!.text })] : []),
      choose: id => {
        this.#app.picker = null;
        const item = byId.get(id);
        if (item) this.#app.copy(item.text, item.kind === "user" ? "Message" : "Answer");
      },
    });
  }

  /** The transcript's landmarks (your messages, tool calls, subagents, failures); Enter scrolls to one. */
  outline(): void {
    const rows = this.#app.conv.items.flatMap((item): PickerItem[] => {
      const args = item.args ?? {};
      switch (item.kind) {
        case "user":
          return [{ id: item.id, label: firstLine(item.text, 110) || "(image)", node: "user", facts: { when: clock(item.at, this.#app.session.caps.hour12) } }];
        case "tool":
          // Reads are grouped under the first of a run, which is not always this one.
          if (item.name === "Read" || /^Task(Create|Update|Get|List)$/.test(String(item.name))) return [];
          return [{ id: item.id, label: `${toolTitle(String(item.name))}  ${firstLine(args.command ?? args.file_path ?? args.path ?? args.pattern ?? args.query ?? args.url ?? "", 90)}`.trim(), node: "tool", depth: 1, ...(item.status === "error" ? { tone: "error" } : {}) }];
        case "agent":
          return [{ id: item.id, label: `${item.agentType ?? "agent"}  ${firstLine(args.description ?? args.prompt ?? "", 90)}`.trim(), node: "tool", depth: 1 }];
        case "bash":
          return [{ id: item.id, label: `!${firstLine(item.text, 100)}`, node: "tool", depth: 1 }];
        case "error":
          return [{ id: item.id, label: firstLine(item.text, 110), node: "marker", tone: "error", depth: 1 }];
        case "compaction":
          return [{ id: item.id, label: "Compacted", node: "marker" }];
        default:
          return [];
      }
    });
    if (!rows.length) {
      this.#app.toast("Nothing in the transcript yet", "warning");
      return;
    }
    this.#app.openPicker({
      props: { title: "Outline", icon: "list", noun: "entries", size: "md", layout: "timeline", preview: "none", placeholder: "Search the transcript…" },
      items: rows,
      selected: rows.at(-1)?.id ?? null,
      searchable: true,
      actions: chooseActions("Go there"),
      choose: id => {
        this.#app.picker = null;
        this.#app.conv.showItem(id);
        this.#app.render();
        const target = this.#app.main.locate(id);
        if (target) this.#app.surface.reveal(target, "start");
      },
    });
  }

  history(): void {
    const history = [...new Set([...this.#app.editor.history].reverse())];
    if (!history.length) {
      this.#app.toast("No prompt history yet", "warning");
      return;
    }
    this.#app.openPicker({
      props: { title: "Prompt history", icon: "history", noun: "prompts", size: "lg", layout: "rows", preview: "below", placeholder: "Search your prompts…" },
      items: history.map((text, index) => ({ id: String(index), label: firstLine(text, 140), search: text.slice(0, 2000) })),
      searchable: true,
      actions: chooseActions("Use prompt"),
      preview: id => (id !== null && history[Number(id)]?.includes("\n") ? [h("code", { key: "text", text: history[Number(id)]!, wrap: true })] : []),
      choose: id => {
        this.#app.picker = null;
        this.#app.editor.set(history[Number(id)] ?? "");
      },
    });
  }

  /** `/btw`: a question answered from the conversation so far, beside it; works while Claude is busy. */
  async sideQuestion(args: string): Promise<void> {
    const question = args.trim();
    if (!question) {
      this.#app.toast("Usage: /btw <question>", "warning");
      return;
    }
    this.#app.toast("Asking on the side…");
    let answer: string;
    try {
      const result = await this.#app.cc.request("side_question", { question }, 300_000);
      answer = String(result?.response ?? "").trim() || "(no answer)";
    } catch (error) {
      this.#app.toast(`Side question: ${firstLine((error as Error).message, 160)}`, "error");
      return;
    }
    this.#app.sheet = {
      id: "btw",
      head: firstLine(question, 80),
      size: "md",
      body: () => [h("text", { key: "note", spans: [s("Answered on the side: not part of the conversation.", "muted")] }), h("md", { key: "answer", text: answer })],
      extra: () => [h("button", { key: "copy", text: "Copy", size: "md", onClick: () => this.#app.copy(answer, "Answer") })],
    };
    this.#app.schedule();
  }

  todos(): void {
    const phases = this.#app.conv.todos;
    if (!phases?.length) {
      this.#app.toast("No tasks in this session", "warning");
      return;
    }
    this.#app.sheet = {
      id: "todos",
      head: "Tasks",
      size: "md",
      body: () => [h("checklist", { key: "list", mode: "full", phases: (this.#app.conv.todos ?? []).map(phase => ({ id: phase.id, title: phase.name, items: phase.items.map(item => ({ id: `${phase.id}.${item.id}`, text: item.text, status: item.status, ...(item.note ? { note: item.note } : {}) })) })) })],
    };
  }

  /** `/diff`: the uncommitted changes of the workspace, as Claude Code's own diff dialog counts them. */
  async diff(): Promise<void> {
    const answer = await this.#app.load("get_workspace_diff", 30_000);
    if (!answer) return;
    const diff = answer.diff ?? {};
    const stats = diff.stats ?? {};
    const files: any[] = Array.isArray(diff.perFileStats) ? diff.perFileStats : [];
    const hunks = new Map<string, any[]>((Array.isArray(diff.hunks) ? diff.hunks : []).map((entry: any) => [String(entry.path), entry.hunks ?? []]));
    const base = diff.source?.kind === "working-tree" || !diff.source ? "against HEAD" : `against ${String(diff.source.baseRef ?? diff.source.base ?? diff.source.kind)}`;
    this.#app.sheet = {
      id: "diff",
      head: files.length ? `Changes  ·  ${stats.filesCount ?? files.length} ${files.length === 1 ? "file" : "files"}  +${stats.linesAdded ?? 0} −${stats.linesRemoved ?? 0}  ${base}` : "Changes",
      size: "lg",
      body: () =>
        files.length
          ? files.flatMap((file, index) => {
              const own = (hunks.get(String(file.path)) ?? []).map((hunk: any) => ({ oldStart: Number(hunk.oldStart) || 1, newStart: Number(hunk.newStart) || 1, lines: (hunk.lines ?? []).map(String) }));
              const note = file.isBinary ? "binary" : file.isUntracked ? "untracked" : String(file.status ?? "");
              return [
                h("row", { key: `f${index}`, role: "claude.diff.file", gap: "sm", align: "center" }, [
                  h("text", { key: "path", truncate: "middle", grow: 1, shrink: 1, spans: [s(String(file.path), "mono strong", { href: fileHref(String(file.path), this.#app.cwd) })] }),
                  note ? h("badge", { key: "note", text: note }) : null,
                  h("text", { key: "count", spans: [s(`+${file.added ?? 0}`, "success mono"), s(` −${file.removed ?? 0}`, "error mono")] }),
                ]),
                own.length ? h("diff", { key: `d${index}`, path: String(file.path), hunks: own }) : null,
              ];
            })
          : [h("text", { key: "none", spans: [s(answer.diff ? "No uncommitted changes." : "This folder is not a git repository.", "muted")] })],
    };
    this.#app.schedule();
  }

  /** `/export`: the conversation as Markdown, in the project folder unless a path is given. */
  export(args: string): void {
    const lines: string[] = [`# ${this.#app.conv.sessionName || "Claude Code session"}`, "", `Session \`${this.#app.conv.sessionId}\` · ${showPath(this.#app.cwd, "")} · ${new Date().toLocaleString()}`, ""];
    for (const item of this.#app.conv.items) {
      switch (item.kind) {
        case "user":
          lines.push("## You", "", item.text, "");
          break;
        case "assistant":
          if (item.text.trim()) lines.push(item.text, "");
          break;
        case "tool": {
          const args_ = item.args ?? {};
          const what = String(args_.command ?? args_.file_path ?? args_.path ?? args_.pattern ?? args_.query ?? args_.url ?? "");
          lines.push(`> **${toolTitle(String(item.name))}** ${what ? `\`${firstLine(what, 200)}\`` : ""}${item.status === "error" ? " (failed)" : ""}`, "");
          if (item.name === "Bash" && item.output) lines.push("```", item.output.slice(0, 4000), "```", "");
          break;
        }
        case "agent":
          lines.push(`> **Subagent** ${firstLine(item.args?.description ?? item.agentType ?? "", 200)}`, "", ...(item.output ? [item.output, ""] : []));
          break;
        case "bash":
          lines.push(`> **!** \`${firstLine(item.text, 200)}\``, "", ...(item.output ? ["```", item.output.slice(0, 4000), "```", ""] : []));
          break;
        case "compaction":
          lines.push("---", "*Conversation compacted*", "", ...(item.text ? [item.text, ""] : []));
          break;
        case "error":
          lines.push(`> **Error** ${firstLine(item.text, 400)}`, "");
          break;
        default:
          break;
      }
    }
    const raw = args.trim().replace(/^['"]|['"]$/g, "") || `claude-session-${(this.#app.conv.sessionId || "new").slice(0, 8)}.md`;
    const path = raw.startsWith("~/") ? join(homedir(), raw.slice(2)) : isAbsolute(raw) ? raw : resolve(this.#app.cwd, raw);
    try {
      writeFileSync(path, lines.join("\n"));
      this.#app.toast(`Exported to ${showPath(path, this.#app.cwd)}`, "info", { act: "copy", label: "Copy path", run: () => this.#app.copy(path, "Path") });
    } catch (error) {
      this.#app.toast(`Could not export: ${firstLine((error as Error).message, 160)}`, "error");
    }
  }
}
