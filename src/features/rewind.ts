/**
 * `/rewind`: a page over the conversation where an earlier message is chosen,
 * and the conversation, the files, or both are taken back to it.
 */
import { Node as TernNode, type Key, type Surface } from "@stencil-hq/tern";
import type { Item } from "../model.js";
import { SURFACE } from "../profile.js";
import { stylesheet } from "../theme.js";
import { rewindPanel } from "../view/dock.js";
import { firstLine, h, type Node } from "../view/h.js";
import type { Host } from "./host.js";

/** The user messages that can be rewound to, and which one is chosen. */
export interface RewindState {
  entries: Item[];
  at: number;
  mode: "both" | "conversation" | "files";
  files: Map<string, string>;
}

/** What this needs of the app. */
type Needs = Pick<Host, "conv" | "session" | "cc" | "completion" | "focus" | "schedule" | "render" | "toast" | "prefs" | "sessions">;

export class Rewind {
  readonly #app: Needs;
  state: RewindState | null = null;
  page: Surface | null = null;

  constructor(app: Needs) {
    this.#app = app;
  }

  /** The user messages a conversation can go back to. */
  points(): Item[] {
    return this.#app.conv.items.filter(item => item.kind === "user" && item.uuid && item.confirmed !== false && !/^\/\S/.test(item.text));
  }

  /**
   * Opens the rewind page: the transcript stays in view with the chosen
   * message marked and what follows it dimmed, until Enter goes back to it.
   */
  async open(item?: Item): Promise<void> {
    if (this.#app.conv.busy) {
      this.#app.toast("Stop Claude before rewinding", "warning");
      return;
    }
    const entries = this.points();
    if (!entries.length) {
      this.#app.toast("Nothing to rewind to yet", "warning");
      return;
    }
    const at = item ? entries.indexOf(item) : entries.length - 1;
    this.#app.completion = null;
    this.state = { entries, at: at < 0 ? entries.length - 1 : at, mode: "both", files: new Map() };
    this.#reveal();
  }

  /** What going back to the chosen message would do to the files, asked once per message. */
  #files(rewind: RewindState): string {
    const item = rewind.entries[rewind.at]!;
    const known = rewind.files.get(item.id);
    if (known !== undefined) return known;
    rewind.files.set(item.id, "Checking the files…");
    void this.#app.cc
      .request("rewind_files", { user_message_id: item.uuid, dry_run: true }, 15_000)
      .then(result => {
        const count = Array.isArray(result?.filesChanged) ? result.filesChanged.length : 0;
        rewind.files.set(item.id, result?.canRewind === false ? "No file checkpoint here: files are left as they are." : count ? `${count} ${count === 1 ? "file is" : "files are"} restored (+${result.insertions ?? 0} −${result.deletions ?? 0}).` : "No files changed since.");
      })
      .catch(() => rewind.files.set(item.id, "No file checkpoint here: files are left as they are."))
      .finally(() => this.#app.schedule());
    return rewind.files.get(item.id)!;
  }

  /**
   * The rewind page: a screen of its own replaying the transcript, the chosen
   * message marked and everything after it dimmed, over the panel that
   * confirms. The session's own surface stays as it is underneath.
   */
  render(rewind: RewindState, built: readonly Node[]): void {
    const page = (this.page ??= (() => {
      const opened = this.#app.session.open({ id: `${SURFACE.id}-rewind`, mode: "screen", title: "Rewind", role: "omp.rewind", font: "sans" });
      if (this.#app.session.caps.features.includes("styles")) opened.stylesheet("claude-tsp", stylesheet(this.#app.prefs.clay));
      return opened;
    })());
    const order = new Map(this.#app.conv.items.map((item, index) => [item.id, index]));
    const pick = order.get(rewind.entries[rewind.at]!.id) ?? 0;
    let dropped = 0;
    const blocks = built.map(node => {
      const at = order.get(String(node.props["key"])) ?? -1;
      if (at < pick) return node;
      if (at > pick) dropped += 1;
      return new TernNode(node.kind, { ...node.props, mark: at === pick ? "pick" : "drop" }, node.children, node.handlers, node.slots);
    });
    const panel = rewindPanel(
      { text: firstLine(rewind.entries[rewind.at]!.text, 200), dropped, index: rewind.at + 1, total: rewind.entries.length, files: this.#files(rewind), mode: rewind.mode },
      {
        confirm: () => void this.#confirm(),
        cancel: () => this.close(),
        mode: () => {
          rewind.mode = rewind.mode === "both" ? "conversation" : rewind.mode === "conversation" ? "files" : "both";
          this.#app.schedule();
        },
      },
    );
    page.render({ main: h("col", { key: "main" }, blocks), dock: h("col", { key: "dock" }, [panel]) });
  }

  close(): void {
    this.state = null;
    const page = this.page;
    this.page = null;
    void page?.close({ keep: false });
    this.#app.focus = undefined;
    this.#app.schedule();
  }

  #reveal(): void {
    const rewind = this.state;
    if (!rewind) return;
    this.#app.conv.showItem(rewind.entries[rewind.at]!.id);
    this.#app.render();
    this.page?.reveal(`main.${rewind.entries[rewind.at]!.id}`, "nearest");
  }

  key(rewind: RewindState, key: Key): Promise<void> | void {
    switch (key.name) {
      case "escape":
        return this.close();
      case "enter":
        return this.#confirm();
      case "tab":
        rewind.mode = rewind.mode === "both" ? "conversation" : rewind.mode === "conversation" ? "files" : "both";
        return;
      case "up":
      case "k":
        rewind.at = Math.max(0, rewind.at - 1);
        return this.#reveal();
      case "down":
      case "j":
        rewind.at = Math.min(rewind.entries.length - 1, rewind.at + 1);
        return this.#reveal();
      case "home":
        rewind.at = 0;
        return this.#reveal();
      case "end":
        rewind.at = rewind.entries.length - 1;
        return this.#reveal();
      default:
        return;
    }
  }

  async #confirm(): Promise<void> {
    const rewind = this.state;
    const item = rewind?.entries[rewind.at];
    this.close();
    if (!rewind || !item) return;
    try {
      if (rewind.mode !== "conversation") {
        const result = await this.#app.cc.request("rewind_files", { user_message_id: item.uuid }, 30_000).catch(() => null);
        if (rewind.mode === "files") {
          this.#app.toast(result?.canRewind === false ? "No file checkpoint at that message" : "Files restored", result?.canRewind === false ? "warning" : "info");
          return;
        }
      }
      await this.#app.sessions.goBack(item, false);
      this.#app.toast("Rewound: edit the message and send");
    } catch (error) {
      this.#app.toast(`Could not rewind: ${firstLine((error as Error).message, 160)}`, "error");
    }
  }
}
