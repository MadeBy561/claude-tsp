/**
 * What the user set for this surface: how the transcript is drawn and how the composer behaves.
 * Kept in `display.json` in the state folder; a session reads it once at its start.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Queued } from "./model.js";
import { stateDir } from "./paths.js";

export class Preferences {
  statusLine = false;
  expandAll = false;
  hideThinking = false;
  showImages = true;
  showUsage = false;
  /** Whether GitHub is asked, once a day, for a newer claude-tsp. */
  updateCheck = true;
  showCharts = true;
  compactTools = false;
  showTasks = true;
  clay = true;
  suggestions = true;
  /** Claude Code compacts by itself when the window fills, and retries a failed request. */
  autoCompact = true;
  autoRetry = true;
  /** What Enter does while Claude works: the message goes in at its next step, after the turn, or stops the turn. */
  steer: Queued["priority"] = "next";
  /** Bash calls are traced for step-by-step replay (`/trace`). */
  traceCalls = false;
  vimKeys = false;

  /** Display choices are the surface's own and outlive the session. */
  #path(): string {
    return join(stateDir(), "display.json");
  }

  load(): void {
    try {
      const stored = JSON.parse(readFileSync(this.#path(), "utf8")) as Record<string, unknown>;
      this.expandAll = stored.expandAll === true;
      this.hideThinking = stored.hideThinking === true;
      this.showImages = stored.showImages !== false;
      this.showUsage = stored.showUsage === true;
      this.updateCheck = stored.updateCheck !== false;
      this.vimKeys = stored.vimKeys === true;
      this.showCharts = stored.showCharts !== false;
      this.compactTools = stored.compactTools === true;
      this.showTasks = stored.showTasks !== false;
      this.clay = stored.clay !== false;
      this.suggestions = stored.suggestions !== false;
      this.statusLine = stored.statusLine === true;
      this.traceCalls = stored.traceCalls === true;
      this.autoCompact = stored.autoCompact !== false;
      this.autoRetry = stored.autoRetry !== false;
      this.steer = stored.steer === "later" || stored.steer === "now" ? stored.steer : "next";
    } catch {
      /* defaults */
    }
  }

  save(): void {
    try {
      writeFileSync(
        this.#path(),
        JSON.stringify({ expandAll: this.expandAll, hideThinking: this.hideThinking, showImages: this.showImages, showUsage: this.showUsage, updateCheck: this.updateCheck, vimKeys: this.vimKeys, showCharts: this.showCharts, compactTools: this.compactTools, showTasks: this.showTasks, clay: this.clay, suggestions: this.suggestions, statusLine: this.statusLine, traceCalls: this.traceCalls, autoCompact: this.autoCompact, autoRetry: this.autoRetry, steer: this.steer }),
        { mode: 0o600 },
      );
    } catch {
      /* a preference that is not saved still applies now */
    }
  }
}
