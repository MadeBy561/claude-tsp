/**
 * Updates of claude-tsp itself: the note at the start, `/update` and its sheet, the restart on the new code.
 * What is asked of GitHub and done to the install is in `../update.ts`.
 */
import { existsSync } from "node:fs";
import { spawnArgs } from "../args.js";
import { sessionFile, stateDir } from "../paths.js";
import { applyUpdate, checkForUpdate, compareVersions, installOf, KIND_LABEL, loadUpdateState, manualUpdate, notesOf, saveUpdateState, updateKind, updateSteps, type Release } from "../update.js";
import { VERSION } from "../version.js";
import { h, s, type Node } from "../view/h.js";
import type { Host } from "./host.js";

/** What this needs of the app. */
type Needs = Pick<Host, "conv" | "surface" | "launch" | "cwd" | "modelValue" | "relaunch" | "sheet" | "local" | "quit" | "schedule" | "toast" | "copy" | "interrupt" | "closeSheet" | "prefs">;

export class SelfUpdate {
  readonly #app: Needs;
  /** The releases newer than what runs, newest first. */
  newer: Release[] = [];
  /** A version the user does not want to hear about again. */
  #skipped = "";

  constructor(app: Needs) {
    this.#app = app;
  }

  /** The newest release worth offering: newer than what runs, and not one the user skipped. */
  offer(): Release | null {
    const newest = this.newer[0];
    return newest && newest.version !== this.#skipped ? newest : null;
  }

  /** At start: says so when this is the first run of a newer version, and looks for a newer one still. */
  async atStartup(): Promise<void> {
    const dir = stateDir();
    const state = loadUpdateState(dir);
    this.#skipped = state.skipped ?? "";
    if (state.ran !== VERSION) {
      saveUpdateState(dir, { ...state, ran: VERSION });
      if (state.ran && compareVersions(VERSION, state.ran) > 0) this.#app.toast(`Updated to claude-tsp ${VERSION}`, "success", { act: "notes", label: "What's new", run: () => void this.show(false) });
    }
    if (!this.#app.prefs.updateCheck || process.env.CLAUDE_TSP_NO_UPDATE_CHECK === "1") return;
    const result = await checkForUpdate(dir, VERSION);
    this.newer = result.newer;
    const offer = this.offer();
    // Said once a day, when GitHub was asked; between checks the composer's own note stands.
    if (offer && result.fresh) this.#app.toast(`claude-tsp ${offer.version} is out: ${KIND_LABEL[updateKind(VERSION, offer.version) ?? "patch"]}`, "info", { act: "update", label: "See what's new", run: () => void this.show(false) });
    this.#app.schedule();
  }

  /** `/update`: what the newer releases change, and a button that installs the newest. */
  async show(force = true): Promise<void> {
    const dir = stateDir();
    const install = installOf();
    let phase: "checking" | "ready" | "applying" | "done" | "failed" = "checking";
    let progress = "";
    let failure = "";
    let trouble = "";
    let newer: Release[] = this.newer;
    const current = (): Release | undefined => loadUpdateState(dir).releases.find(release => release.version === VERSION);
    const body = (): (Node | null)[] => {
      const newest = newer[0];
      if (phase === "checking") return [h("row", { key: "wait", gap: "sm", align: "center" }, [h("spinner", { key: "spin", style: "dots" }), h("text", { key: "text", spans: [s("Asking GitHub for the releases…", "muted")] })])];
      if (phase === "applying") return [h("row", { key: "wait", gap: "sm", align: "center" }, [h("spinner", { key: "spin", style: "dots" }), h("text", { key: "text", spans: [s(`${progress || "Updating"}…`, "strong")] })]), h("text", { key: "note", wrap: "word", spans: [s("Keep this pane open until it finishes. Your session is not touched.", "muted")] })];
      if (phase === "done") return [h("text", { key: "done", wrap: "word", spans: [s(`claude-tsp ${newest?.version ?? ""} is installed.`, "strong success")] }), h("text", { key: "note", wrap: "word", spans: [s("This pane still runs the version it started with. Restart to use the new one: the conversation comes back as it is.", "muted")] })];
      if (phase === "failed")
        return [h("text", { key: "failed", wrap: "word", spans: [s("The update did not go through.", "strong error")] }), h("code", { key: "why", wrap: true, text: failure }), newest ? h("text", { key: "manual", wrap: "word", spans: [s("By hand: ", "muted"), s(manualUpdate(install, newest), "mono")] }) : null];
      if (!newest) {
        const mine = current();
        return [
          h("text", { key: "newest", wrap: "word", spans: [s(`You have the newest claude-tsp, ${VERSION}.`, "strong")] }),
          trouble ? h("text", { key: "trouble", wrap: "word", spans: [s(`GitHub could not be asked just now (${trouble}); this is what was last known.`, "warning")] }) : null,
          mine?.notes ? h("md", { key: "notes", text: `## In this version

${notesOf([mine])}` }) : null,
        ];
      }
      const kind = updateKind(VERSION, newest.version) ?? "patch";
      const how =
        install.kind === "git"
          ? "This copy is a clone of the repository: updating moves it to the release and rebuilds it. A clone with changes of its own is left alone."
          : install.kind === "npm"
            ? "npm installs the release over this copy."
            : "This copy is updated by hand:";
      return [
        h("text", { key: "offer", wrap: "word", spans: [s(`claude-tsp ${newest.version}`, "strong accent"), s(` is out: ${KIND_LABEL[kind]}. You have ${VERSION}.`)] }),
        trouble ? h("text", { key: "trouble", wrap: "word", spans: [s(`GitHub could not be asked just now (${trouble}); this is what was last known.`, "warning")] }) : null,
        h("text", { key: "how", wrap: "word", spans: [s(how, "muted")] }),
        updateSteps(install, newest) ? null : h("code", { key: "cmd", wrap: true, text: manualUpdate(install, newest) }),
        h("md", { key: "notes", text: notesOf(newer) }),
      ];
    };
    const apply = async (): Promise<void> => {
      const newest = newer[0];
      if (!newest || phase !== "ready") return;
      phase = "applying";
      this.#app.schedule();
      const outcome = await applyUpdate(install, newest, label => {
        progress = label;
        this.#app.schedule();
      });
      if (outcome.ok) phase = "done";
      else {
        phase = "failed";
        failure = `${outcome.error ?? "Unknown error"}${outcome.restored ? "\n\nThe version you had was put back." : ""}`;
      }
      this.#app.schedule();
    };
    this.#app.sheet = {
      id: "update",
      head: "claude-tsp update  ·  the Tern surface, not Claude Code",
      size: "lg",
      body,
      extra: () => {
        const newest = newer[0];
        if (phase === "done") return [h("button", { key: "restart", text: "Restart now", size: "md", variant: "primary", onClick: () => void this.#relaunch() })];
        if (phase === "failed") return [h("button", { key: "copy", text: "Copy the error", size: "md", onClick: () => this.#app.copy(failure, "Error") })];
        if (phase !== "ready" || !newest) return [];
        return [
          h("button", { key: "skip", text: "Skip this version", size: "md", title: "Do not offer this version again", onClick: () => this.#skip(newest.version) }),
          h("button", { key: "page", text: "Copy link", size: "md", onClick: () => this.#app.copy(newest.url, "Link") }),
          updateSteps(install, newest) ? h("button", { key: "apply", text: `Update to ${newest.version}`, size: "md", variant: "primary", onClick: () => void apply() }) : h("button", { key: "cmd", text: "Copy the command", size: "md", variant: "primary", onClick: () => this.#app.copy(manualUpdate(install, newest), "Command") }),
        ];
      },
    };
    this.#app.schedule();
    const result = await checkForUpdate(dir, VERSION, { force });
    newer = result.newer;
    this.newer = result.newer;
    trouble = result.error ?? "";
    // The sheet may have been closed, or another opened, while GitHub answered.
    if (phase === "checking") phase = "ready";
    this.#app.schedule();
  }

  #skip(version: string): void {
    const dir = stateDir();
    saveUpdateState(dir, { ...loadUpdateState(dir), skipped: version });
    this.#skipped = version;
    this.#app.closeSheet();
    this.#app.toast(`claude-tsp ${version} will not be offered again. /update still shows it`);
  }

  /** Ends this surface and starts claude-tsp again on the same conversation: after an update, on the new code. */
  async #relaunch(): Promise<void> {
    if (this.#app.conv.busy) await this.#app.interrupt();
    const id = this.#app.conv.sessionId;
    const stored = Boolean(id && existsSync(sessionFile(this.#app.cwd, id)));
    this.#app.relaunch = spawnArgs(this.#app.launch, { model: this.#app.modelValue || null, permissionMode: this.#app.conv.permissionMode, effort: this.#app.local() ? null : this.#app.conv.effort || null, ...(stored ? { resume: id } : {}) });
    // The new surface draws the conversation again: this one leaves nothing behind in the pane.
    await this.#app.surface.close({ keep: false }).catch(() => undefined);
    await this.#app.quit();
  }
}
