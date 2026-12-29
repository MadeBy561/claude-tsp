/**
 * The controller: Claude Code's stream-json session on one side, a Tern
 * surface on the other. It owns input focus (composer, picker, dialog,
 * sheet), runs commands and redraws the view from state.
 *
 * What a command does beyond that is in `features/`, a class for each kind. A
 * member here without a `#` is one the features use: together those are
 * `Host` (`features/host.ts`), and each feature names the few it needs.
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import type { Key, Session, Surface, TspEvent } from "@stencil-hq/tern";
import { type Launch, resumeArgs, spawnArgs, type SpawnState } from "./args.js";
import { Claude, lastWords } from "./cc.js";
import { isImagePath, readClipboardFilePaths, readClipboardImage, readClipboardText, readImageFile } from "./clipboard.js";
import { standing, supported } from "./compat.js";
import { TextEditor } from "./editor.js";
import { Agents } from "./features/agents.js";
import { Browse } from "./features/browse.js";
import { Config } from "./features/config.js";
import { Dials } from "./features/dials.js";
import { Handoff } from "./features/handoff.js";
import type { Command, CompletionState, Field, Host, ModelInfo, Sheet } from "./features/host.js";
import { Info } from "./features/info.js";
import { Marketplace } from "./features/marketplace.js";
import { Rewind } from "./features/rewind.js";
import { SelfUpdate } from "./features/selfupdate.js";
import { Sessions } from "./features/sessions.js";
import { Settings } from "./features/settings.js";
import { Setup } from "./features/setup.js";
import { FileIndex } from "./files.js";
import { rank } from "./fuzzy.js";
import { Keymap, type Action } from "./keymap.js";
import { Conversation, modelLabel, sameModel, toolActivity, type Image, type Item, type Queued } from "./model.js";
import { configDir, sessionFile, stateDir, stockPath } from "./paths.js";
import { LOCAL_ALIAS, LOCAL_EFFORTS, localEffort, realWindow, storedReasoning, withReasoning } from "./pi.js";
import { chooseActions, Picker, type PickerOptions } from "./picker.js";
import { drawn, uiButtons, uiNodes, type UiNode, type UiPress } from "./pluginui.js";
import { Preferences } from "./preferences.js";
import { PROFILE, SURFACE } from "./profile.js";
import { providerIcon } from "./provider.js";
import { BlockRegion } from "./region.js";
import { bytes, latestSession, listSessions, readEntries, type SessionRow } from "./sessions.js";
import type { ShellPrefs } from "./shell.js";
import { RESUME_TOKEN_ENV, Signals, takeResumeToken, type RunStatus } from "./signals.js";
import { installSplice } from "./splice.js";
import { terminal } from "./terminal.js";
import { coverCss, flareCss, paneCss, stylesheet } from "./theme.js";
import { dropTraces, takeTrace, traced, traceFile, untraced, usesTracing } from "./trace.js";
import { VERSION } from "./version.js";
import { agentLive, paneLayout } from "./view/agents.js";
import { dock, EDITOR_ID, errorBanner, MODES, type Attachment, type DockActions, type DockState } from "./view/dock.js";
import { trayAct } from "./view/tray.js";
import { fileHref, firstLine, h, money, plural, s, showPath, type EditEvent, type Node, type ViewCtx } from "./view/h.js";
import { approvalPanel, completionPopup, fieldDialog, fieldInputId, pickerNode, QUESTION_INPUT_ID, questionPanel, sheet, toastNodes, type PickerItem, type Toast } from "./view/overlays.js";
import { commandPane, diffHunks, toolTitle } from "./view/tools.js";
import { greeting, TIPS, TranscriptView, welcome, type Power } from "./view/transcript.js";
import { Vim } from "./vim.js";

const META_AS_CTRL = process.env.CLAUDE_TSP_META_AS_CTRL === "1";

/**
 * How this surface names itself to plugins. A plugin draws from the element
 * table of a surface it knows, and `desktop`'s is the one for a graphical
 * host: Box, Text, Button, Link, Code and Markdown are drawn here.
 */
const UI_SURFACE = "desktop";
const UI_CLIENT = "claude-tsp";

interface Choice {
  id: string;
  label: string;
  deny: boolean;
  detail?: string;
  /** What answers the request when this is chosen; `null` asks for a message first. */
  answer: (() => Record<string, any>) | null;
}

interface Approval {
  /** The control request this answers. */
  id: string;
  toolUseId: string;
  title: string;
  /** The title and what it is about, in a line: for a notification and the terminal's status. */
  summary: string;
  origin?: string;
  reason?: string;
  preview: () => (Node | null)[];
  details: string[];
  choices: Choice[];
  selected: string;
  expanded: boolean;
  expandable: boolean;
}

interface Question {
  id: string;
  toolUseId: string;
  input: Record<string, any>;
  questions: { question: string; header: string; multi: boolean; options: { label: string; description: string }[] }[];
  at: number;
  /** Chosen labels per question; the free answer is kept apart. */
  picked: Set<string>[];
  other: string[];
  selected: number;
  editor: TextEditor | null;
}

/** Commands that only Claude Code's own terminal UI can run: they open it on this session. */
const TUI_COMMANDS: Record<string, string> = {
  "autofix-pr": "Monitor and autofix any issues with the current PR",
  passes: "Share a free week of Claude Code with friends",
  powerup: "Discover Claude Code features through quick interactive lessons",
  "remote-env": "Choose the default environment for cloud agents",
  voice: "Toggle voice mode",
};

export interface AppOptions {
  session: Session;
  launch: Launch;
  cwd: string;
}

/** How long Clawd's powering down is played before the start screen is plain again. */
const POWER_DOWN_MS = 1500;
/** A stored conversation this large takes long enough to read that the wait is announced. */
const SLOW_TO_OPEN = 100 * 1024 * 1024;
/** Claude Code is brought back on its own once in this long: one that keeps going down is not started in a loop. */
const REVIVE_ONCE_IN = 120_000;

export class App implements Host {
  readonly conv = new Conversation();
  readonly editor = new TextEditor();
  session: Session;
  surface: Surface;
  cc!: Claude;
  launch: Launch;
  cwd: string;
  #transcript = new TranscriptView();
  /** The transcript region, reconciled block by block instead of through the SDK's whole-view diff. */
  main = new BlockRegion("main");
  files: FileIndex;
  models: ModelInfo[] = [];
  /** The picker value of the model in use (`opus`, `claude-…`). */
  modelValue = "";
  remote: Command[] = [];
  agentTypes: { name: string; description: string; model?: string }[] = [];
  account: Record<string, any> = {};
  outputStyle = "default";
  outputStyles: string[] = [];
  mcp: { name: string; status: string }[] = [];
  plugins: { name: string; path?: string; source?: string; version?: string }[] = [];
  /** What plugins draw: the band above the prompt, and the panes they opened. */
  #uiAttached = false;
  #uiBand: UiNode | undefined;
  #uiPanes: { id: string; title: string; plugin: string; tree?: UiNode }[] = [];
  #uiSeq = 0;
  #uiPanesKnown = false;
  /** The status-line command Claude Code is configured with (empty: none), and when it was last run. */
  statusLineCommand = "";
  statusLineAt = 0;
  #tools: string[] = [];
  claudeVersion = "";
  #versionNoted = false;
  #tip = TIPS[Math.floor(Math.random() * TIPS.length)] ?? "";
  #starting = true;
  #stopping = false;
  /** The process is being replaced (resume, rewind, fork): its exit is expected. */
  swapping = false;
  #visible = true;
  /** What the terminal is told beside the drawing: the run status, the session's name, its folder. */
  readonly #signals: Signals;
  /** The program a terminal runs to bring this session back, and the arguments the user gave it. */
  readonly #launcher: string;
  readonly #typed: readonly string[];
  /** The session whose file is known to exist: only a stored conversation can be resumed. */
  #storedSession = "";
  /** Tern's features once it changed them (a setting was flipped, another window attached); null until then. */
  #features: readonly string[] | null = null;
  /** A send asked for while Claude Code was starting: it is made when the start is over. */
  #heldSend: { priority: Queued["priority"] } | null = null;
  /** When Claude Code was last started again after going down. */
  #revivedAt = 0;
  /** How the last turn of this session left it: finished, failed, or at rest (also after a stop). */
  #settledStatus: RunStatus = { state: "idle" };
  #settledSession = "";
  #interrupted = false;
  /** Another program has the terminal (an editor, Claude Code's own interface): nothing is reported meanwhile. */
  #handedOver = false;
  /** MCP servers waiting on an answer from the user, by request id: what each asked. */
  #asking = new Map<string, string>();
  /** Whether a background subagent is still at work, as of the conversation's change `at`. */
  #behind = { at: -1, running: false };
  // Display state.
  fold = new Map<string, boolean>();
  #shellPrefs = new Map<string, ShellPrefs>();
  foldRev = 0;
  /** Set to start claude-tsp again once this surface has closed: the arguments to start it with. */
  relaunch: string[] | null = null;
  #traceFiles = new Map<string, string>();
  #replayTimer: NodeJS.Timeout | null = null;
  /** The item whose command pane is open in the inspector sheet. */
  #inspecting = "";
  /** Extended thinking is switched off for this session (Alt+T). */
  thinkingOff = false;
  vim = new Vim(this.editor);
  /** The pinned error: which error row it shows, and whether it is opened or dismissed. */
  #banner = { id: "", expanded: false, dismissed: false };
  // Focus owners, innermost first: sheet, prefs, picker, field, question, approval, composer.
  picker: Picker | null = null;
  approvals: Approval[] = [];
  questions: Question[] = [];
  field: Field | null = null;
  sheet: Sheet | null = null;
  /** The stylesheet in force while a pane is open beside the conversation (empty: none). */
  #paneStyled = "";
  #flareStyled = false;
  #coverStyled = false;
  /** Ultracode was on at the last look, and until when its switching off is still being played. */
  #powered = false;
  #spentUntil = 0;
  completion: CompletionState | null = null;
  #completionDismissed = "";
  attachments: Attachment[] = [];
  #stash: { text: string; attachments: Attachment[] } | null = null;
  #toasts: Toast[] = [];
  #toastSeq = 0;
  #blobs = new WeakMap<object, string>();
  #renderTimer: NodeJS.Timeout | null = null;
  /** A frame was left out because the pane was behind; one is drawn when it has caught up. */
  #paneLate = false;
  #tick: NodeJS.Timeout | null = null;
  focus: string | null | undefined;
  #lastCtrlC = 0;
  #lastEscape = 0;
  #resyncAt = 0;
  #blockedSince = 0;
  keymap = Keymap.load(stateDir());
  lastError = "";
  #shellChild: ChildProcess | null = null;
  /** A run ended: after the next frame, tell Tern its blocks are final. */
  #settlePending = false;
  #settled = new Set<string>();
  #contextAt = 0;
  /** Bumped by every key press: a sheet that was still loading when the user moved on does not open. */
  #keySeq = 0;

  /** What the user set for this surface, kept between sessions. */
  readonly prefs: Preferences = new Preferences();

  // The commands, each kind in a file of its own under features/, given the part of the app it needs (`Host`).
  /** The model, the effort, the permission mode, extended thinking. */
  readonly dials: Dials = new Dials(this);
  /** Resuming, starting anew, branching, naming, going back to an earlier message. */
  readonly sessions: Sessions = new Sessions(this);
  /** The rewind page. */
  readonly rewind: Rewind = new Rewind(this);
  /** Subagents and background work: the pane beside the conversation, and the lists. */
  readonly #agents: Agents = new Agents(this);
  /** Claude Code's own configuration: MCP servers, permission rules, hooks, memory, the sandbox. */
  readonly config: Config = new Config(this);
  /** Plugins and their marketplaces. */
  readonly #marketplace: Marketplace = new Marketplace(this);
  /** Ways through the conversation: copy, the outline, the history, the diff, an export. */
  readonly #browse: Browse = new Browse(this);
  /** Sheets that tell: status, usage, the context window, statistics, the keys, `/doctor`. */
  readonly #info: Info = new Info(this);
  /** The session at work somewhere else: remote control, the background, a subtask, the cloud. */
  readonly #handoff: Handoff = new Handoff(this);
  /** The GitHub app, Amazon Bedrock and Google Vertex AI, set up step by step. */
  readonly #setup: Setup = new Setup(this);
  /** Updates of claude-tsp itself. */
  readonly update: SelfUpdate = new SelfUpdate(this);
  /** The settings screen. */
  readonly #settings: Settings = new Settings(this);

  constructor(options: AppOptions) {
    terminal.free();
    this.session = options.session;
    this.launch = options.launch;
    this.cwd = options.cwd;
    this.#signals = new Signals(text => void process.stdout.write(text), "claude-tsp", options.cwd, takeResumeToken());
    // What a launcher of ours says about itself: its path, and how many of the arguments are its own.
    this.#launcher = process.env.CLAUDE_TSP_LAUNCHER || process.argv[1] || "";
    this.#typed = process.argv.slice(2 + (Number(process.env.CLAUDE_TSP_WRAPPED) || 0));
    delete process.env.CLAUDE_TSP_LAUNCHER;
    delete process.env.CLAUDE_TSP_WRAPPED;
    // However the process ends, no status record of ours outlives it.
    process.once("exit", () => this.#signals.close());
    this.files = new FileIndex(options.cwd);
    installSplice();
    this.surface = this.session.open(SURFACE);
    this.#loadHistory();
    this.prefs.load();
    this.applyStyles();
    this.vim.reset();
    this.conv.onToast = (text, tone) => this.toast(text, tone);
    this.conv.since = Date.now();
    this.conv.permissionMode = options.launch.permissionMode ?? "default";
  }

  applyStyles(): void {
    if (!this.session.caps.features.includes("styles")) return;
    let css = stylesheet(this.prefs.clay);
    // A stylesheet to try in place of the built-in one, for working on the look.
    if (process.env.CLAUDE_TSP_CSS) {
      try {
        css = readFileSync(process.env.CLAUDE_TSP_CSS, "utf8");
      } catch {
        /* the built-in one stands */
      }
    }
    this.surface.stylesheet("claude-tsp", css);
  }

  // ───────────────────────────────────────────────────────────── lifecycle

  /** Runs until the user quits or Claude Code cannot be started. */
  async run(): Promise<number> {
    this.applyStyles();
    this.render();
    void this.#open();
    void this.update.atStartup();
    for await (const input of this.session) {
      try {
        if (input.type === "key") await this.#onKey(input.key);
        else if (input.type === "event") this.#onEvent(input.event);
      } catch (error) {
        this.toast(`claude-tsp: ${(error as Error).message}`, "error");
      }
      this.schedule();
      if (this.#stopping) break;
    }
    return 0;
  }

  /** The first process of the session: a new conversation, or the one the command line names. */
  async #open(): Promise<void> {
    const launch = this.launch;
    const state: SpawnState = { model: launch.model, permissionMode: launch.permissionMode, effort: launch.effort, name: launch.name };
    let resume: SessionRow | null = null;
    if (typeof launch.resume === "string") {
      const rows = listSessions(this.cwd);
      resume = rows.find(row => row.id === launch.resume) ?? rows.find(row => row.name === launch.resume) ?? rows.find(row => row.cwd === this.cwd && row.name.toLowerCase().includes(String(launch.resume).toLowerCase())) ?? null;
      state.resume = resume?.id ?? launch.resume;
    } else if (launch.continue) {
      resume = latestSession(this.cwd);
      if (resume) state.resume = resume.id;
    }
    if (state.resume) state.fork = launch.fork;
    else state.sessionId = launch.sessionId ?? randomUUID();
    await this.start(state, resume?.path ?? (state.resume ? sessionFile(this.cwd, state.resume) : null));
    if (launch.resume === true) this.sessions.pick();
    else if (launch.prompt) void this.submit(launch.prompt);
  }

  /**
   * Starts a `claude` process and reads what the surface needs from it. With
   * `transcript`, the stored conversation is drawn first (up to `leaf`).
   */
  async start(state: SpawnState, transcript: string | null = null, leaf?: string): Promise<void> {
    const bin = stockPath();
    this.#starting = true;
    if (transcript) await this.#sayOpening(transcript);
    this.conv.reset();
    this.fold.clear();
    this.foldRev += 1;
    this.conv.sessionId = state.fork ? "" : (state.resume ?? state.sessionId ?? "");
    if (transcript && existsSync(transcript)) {
      try {
        this.conv.loadEntries(withReasoning(readEntries(transcript), storedReasoning(basename(transcript, ".jsonl"))), leaf);
      } catch (error) {
        this.toast(`Could not read the session: ${(error as Error).message}`, "error");
      }
      if (!state.fork) this.conv.sessionId = state.resume ?? "";
      // With no model asked for, the chip names the session's own from the first frame, not the last one's.
      if (!state.model) this.modelValue = "";
    }
    if (state.name) this.conv.sessionName = state.name;
    this.schedule();
    const env: Record<string, string> = { ...(this.prefs.autoCompact ? {} : { DISABLE_AUTO_COMPACT: "1" }), ...(this.prefs.autoRetry ? {} : { CLAUDE_CODE_MAX_RETRIES: "0" }) };
    const cc = new Claude({ bin, args: [...(this.prefs.suggestions ? ["--prompt-suggestions=true"] : []), ...spawnArgs(this.launch, state)], cwd: this.cwd, env });
    this.cc = cc;
    cc.on("message", (record: Record<string, any>) => cc === this.cc && this.#onMessage(record));
    cc.on("request", ({ id, request }: { id: string; request: Record<string, any> }) => cc === this.cc && this.#onRequest(id, request));
    cc.on("cancel", (id: string) => cc === this.cc && this.#onCancel(id));
    cc.on("error", (error: NodeJS.ErrnoException) => {
      if (cc !== this.cc) return;
      this.#fatal(error.code === "ENOENT" ? `Could not run Claude Code at ${bin}. Install it on PATH or set CLAUDE_TSP_BIN.` : `Claude Code failed to start: ${error.message}`);
    });
    cc.on("exit", ({ code, signal }: { code: number | null; signal: string | null }) => {
      if (this.#stopping || this.swapping || cc !== this.cc) return;
      void this.#wentDown(signal ? `crashed (${signal})` : `exited (${code})`, lastWords(cc.stderr));
    });
    try {
      const init = await cc.request("initialize", { hooks: { PreToolUse: [{ matcher: "Bash", hookCallbackIds: ["trace"] }] }, promptSuggestions: this.prefs.suggestions, agentProgressSummaries: true, forwardSubagentText: true, perTaskStopAffordance: true }, 60_000);
      if (cc !== this.cc) return;
      this.models = Array.isArray(init.models) ? init.models : [];
      this.#setCommands(init.commands);
      this.agentTypes = Array.isArray(init.agents) ? init.agents : [];
      this.account = init.account ?? {};
      this.outputStyle = String(init.output_style ?? "default");
      this.outputStyles = Array.isArray(init.available_output_styles) ? init.available_output_styles.map(String) : [];
      this.claudeVersion = String(init.claude_code_version ?? "");
      // Said once: below the oldest supported, requests the surface needs may be missing.
      if (!this.#versionNoted && standing(this.claudeVersion) === "older") {
        this.#versionNoted = true;
        this.toast(`Claude Code ${this.claudeVersion} is older than claude-tsp supports (${supported().minimum} and up). Update Claude Code if something misbehaves`, "warning");
      }
      if (init.current_permission_mode) this.conv.permissionMode = String(init.current_permission_mode);
      // This surface joins the session as one that draws what plugins render.
      this.#uiAttached = false;
      this.#uiBand = undefined;
      this.#uiPanes = [];
      this.#uiPanesKnown = false;
      void cc
        .request("ui_attach", { surface: UI_SURFACE, client_id: UI_CLIENT, viewport: { columns: 140, rows: 40, isFullscreen: true } }, 15_000)
        .then(() => {
          if (cc !== this.cc) return;
          this.#uiAttached = true;
          void this.#refreshPluginUi();
        })
        .catch(() => undefined);
      await this.refreshSettings(state.model ?? null);
      if (this.thinkingOff) await cc.request("set_max_thinking_tokens", { max_thinking_tokens: 0 }).catch(() => undefined);
      await this.refreshContext(true);
    } catch (error) {
      if (cc === this.cc && !cc.exited) this.#fatal(`Claude Code did not answer: ${(error as Error).message}`);
      return;
    }
    if (!this.claudeVersion) {
      execFile(bin, ["--version"], { timeout: 4000 }, (error, stdout) => {
        if (!error) this.claudeVersion = stdout.trim().split(/\s+/)[0] ?? "";
        this.schedule();
      });
    }
    // Startup is over: Tern now sends what it kept while the composer was not ready.
    this.#starting = false;
    this.lastError = "";
    this.statusLineAt = 0;
    this.runStatusLine();
    this.schedule();
    const held = this.#heldSend;
    this.#heldSend = null;
    if (held && cc === this.cc) void this.submit(undefined, held.priority);
  }

  /**
   * Claude Code went down unasked. A session that was running is started again where it stood. One that never
   * came up, or that goes down again within two minutes, stays down and says why: a send then tries once more.
   */
  async #wentDown(how: string, words: string): Promise<void> {
    // One that does not come up (a session it refuses to resume, a flag it does not know) has its own reason to give.
    const again = !this.#starting && Date.now() - this.#revivedAt < REVIVE_ONCE_IN;
    if (this.#starting || again || !this.#storedPath()) {
      this.#fatal(`Claude Code ${how}${again ? " again and was left down. A message starts it once more." : ""}${words ? `\n\n${words}` : ""}`);
      return;
    }
    const lost = this.#underWay();
    if (!(await this.#revive(`Claude Code ${how}`))) return;
    const said = `Claude Code ${how} and was started again in this session.${lost ? ` ${lost}: send a message to go on.` : ""}`;
    this.conv.add({ kind: "notice", text: `${said}${words ? `\n\n${words}` : ""}`, tone: "warning" }, "n");
    if (lost) this.#settle({ state: "error", msg: said });
    if (!this.#visible) this.#notify(`${PROFILE.name} was started again`, said);
    this.schedule();
  }

  /** What goes down with Claude Code, in words: the turn, and the work in the background (agents, commands, monitors). */
  #underWay(): string {
    const agents = this.conv.items.filter(item => item.kind === "agent" && agentLive(item)).length;
    // A command the turn itself is waiting on is the turn's, not the background's.
    const waited = new Set(this.conv.items.filter(step => step.status === "running" || step.status === "pending").map(step => step.toolCallId));
    const tasks = [...this.conv.background.values()].filter(task => !(task.toolUseId && waited.has(task.toolUseId))).length;
    const behind = [agents ? plural(agents, "agent") : "", tasks ? plural(tasks, "background task") : ""].filter(Boolean).join(" and ");
    return [this.conv.busy ? "The turn under way was cut off" : "", behind ? `${behind} ended with it` : ""].filter(Boolean).join(", and ");
  }

  /** The stored conversation of the session on screen, if it has one. */
  #storedPath(): string | null {
    const path = this.conv.sessionId ? sessionFile(this.cwd, this.conv.sessionId) : "";
    return path && existsSync(path) ? path : null;
  }

  /** Starts Claude Code again in the session on screen, as the sitting left it (its model, mode and effort). */
  async #revive(why: string): Promise<boolean> {
    const stored = this.#storedPath();
    if (!stored) return false;
    this.#revivedAt = Date.now();
    this.lastError = "";
    this.toast(`${why}: starting it again in this session…`, "warning");
    await this.restart({ resume: this.conv.sessionId }, stored);
    return !this.cc.exited;
  }

  /** A conversation of hundreds of megabytes takes seconds to read and nothing is drawn meanwhile: said first. */
  async #sayOpening(transcript: string): Promise<void> {
    const size = statSync(transcript, { throwIfNoEntry: false })?.size ?? 0;
    if (size < SLOW_TO_OPEN) return;
    this.toast(`Opening a session of ${bytes(size)}…`);
    this.render();
    await terminal.flushed(250);
  }

  /** Replaces the running process: a resume, a rewind, a fork, or a restart after the TUI had the session. */
  async restart(state: SpawnState, transcript: string | null, leaf?: string): Promise<void> {
    // Ultracode is a switch of the process, not of the conversation: it goes to the process that takes over.
    const ultracode = this.conv.ultracode;
    this.swapping = true;
    this.#denyAll();
    try {
      await this.cc?.stop();
    } finally {
      this.swapping = false;
    }
    await this.start({ model: this.modelValue || null, permissionMode: this.conv.permissionMode, effort: this.conv.effort || null, ...state }, transcript, leaf);
    if (ultracode && this.conv.ultracodeAvailable && !this.conv.ultracode) {
      try {
        await this.cc.request("apply_flag_settings", { settings: { ultracode: true } });
        await this.refreshSettings();
      } catch {
        /* the chip then shows it is off, which is the truth */
      }
      this.schedule();
    }
  }

  /** Starts the session's process again as it stands (a setting that Claude Code reads only at start changed). */
  async respawn(): Promise<void> {
    if (this.conv.busy) await this.interrupt();
    const id = this.conv.sessionId;
    const stored = id && existsSync(sessionFile(this.cwd, id));
    await this.restart(stored ? { resume: id } : { sessionId: randomUUID() }, stored ? sessionFile(this.cwd, id) : null);
  }

  #setCommands(commands: unknown): void {
    this.remote = (Array.isArray(commands) ? commands : []).map((command: any) => ({
      name: String(command.name),
      description: firstLine(String(command.description ?? ""), 200),
      icon: command.builtin === false ? "sparkles" : "terminal",
      ...(command.argumentHint ? { hint: String(command.argumentHint) } : {}),
    }));
  }

  /** The model and effort the session runs on, as Claude Code resolved them. */
  async refreshSettings(asked: string | null = this.modelValue || null): Promise<void> {
    const settings = await this.cc.request("get_settings").catch(() => null);
    const applied = settings?.applied ?? {};
    if (applied.model) this.conv.model = String(applied.model);
    const line = settings?.effective?.statusLine;
    this.statusLineCommand = line?.type === "command" && typeof line.command === "string" ? line.command : "";
    this.conv.effort = applied.effort ? String(applied.effort) : "";
    this.conv.ultracode = applied.ultracode === true;
    this.conv.ultracodeAvailable = applied.ultracodeAvailable === true;
    const wanted = asked ?? (typeof settings?.effective?.model === "string" ? settings.effective.model : null);
    const resolved = (entry: ModelInfo): string => entry.resolvedModel ?? entry.value;
    const named = this.models.find(entry => entry.value === wanted);
    // Unasked, the settings name only the default. A resumed session is put back on its own model by Claude
    // Code, and the chip must name the one that will answer.
    const stands = named && (asked !== null || !this.conv.model || sameModel(resolved(named), this.conv.model));
    const model = (stands ? named : undefined) ?? this.models.find(entry => entry.value !== "default" && resolved(entry) === this.conv.model) ?? this.models.find(entry => resolved(entry) === this.conv.model) ?? named;
    this.modelValue = model?.value ?? wanted ?? "";
    // claude-pi's local model takes its effort from the plugin, not from Claude Code.
    if (this.local()) {
      this.conv.effort = localEffort();
      this.conv.ultracode = false;
      this.conv.ultracodeAvailable = false;
    }
    this.conv.touch();
  }

  modelInfo(): ModelInfo | undefined {
    return this.models.find(entry => entry.value === this.modelValue) ?? this.models.find(entry => (entry.resolvedModel ?? entry.value) === this.conv.model);
  }

  /** A model as people name it: `Fable 5.2`, or the label a custom row gives it. */
  modelName(model: ModelInfo | undefined = this.modelInfo()): string {
    if (!model) return modelLabel(this.conv.model);
    if (/^claude-/.test(model.value)) {
      // A custom row's label says what it stands for ("DeepSeek …"); Claude's own row may give the family alone.
      const own = modelLabel(model.value);
      return model.displayName && !own.startsWith(model.displayName) ? model.displayName : own;
    }
    const resolved = modelLabel(model.resolvedModel ?? "");
    return resolved && !/^claude-/.test(resolved) ? resolved : firstLine(model.description.split(" · ")[0] ?? model.displayName, 40) || model.displayName;
  }

  modelIcon(model: ModelInfo | undefined = this.modelInfo()): string {
    const name = this.modelName(model);
    // A custom row may stand for another maker's model (a local one, a ChatGPT one): its label says which.
    const maker = providerIcon("", name.toLowerCase());
    return maker && maker !== "provider:" ? maker : "provider:anthropic";
  }

  /** Whether the session runs on claude-pi's local model. */
  local(model: ModelInfo | undefined = this.modelInfo()): boolean {
    return PROFILE.pi && (model?.resolvedModel ?? model?.value ?? this.conv.model) === LOCAL_ALIAS;
  }

  levels(model: ModelInfo | undefined = this.modelInfo()): string[] {
    if (this.local(model)) return [...LOCAL_EFFORTS];
    return model?.supportsEffort ? (model.supportedEffortLevels ?? []) : [];
  }

  /** What fills the context window, from Claude Code's own count. */
  async refreshContext(force = false): Promise<void> {
    if (!force && Date.now() - this.#contextAt < 1500) return;
    this.#contextAt = Date.now();
    try {
      const usage = await this.cc.request("get_context_usage", {}, 20_000);
      // An alias id reports the window of the Claude model it borrows; claude-pi knows the real one.
      const real = PROFILE.pi ? realWindow(this.conv.model) : undefined;
      if (real) this.conv.contextWindow = real;
      else if (typeof usage.maxTokens === "number") this.conv.contextWindow = usage.maxTokens;
      if (typeof usage.totalTokens === "number") this.conv.contextTokens = usage.totalTokens;
      this.conv.touch();
      this.schedule();
    } catch {
      /* the meter is a nicety */
    }
  }

  /**
   * Claude Code's configured status line (`statusLine.command` in its
   * settings): run as Claude Code runs it, with the session's facts as JSON on
   * stdin, and its first line drawn among the composer's facts.
   */
  runStatusLine(): void {
    const key = "status line";
    if (!this.prefs.statusLine || !this.statusLineCommand) {
      if (this.conv.statuses.delete(key)) this.conv.touch();
      return;
    }
    if (Date.now() - this.statusLineAt < 800) return;
    this.statusLineAt = Date.now();
    const conv = this.conv;
    const model = this.modelInfo();
    const input = {
      hook_event_name: "Status",
      session_id: conv.sessionId,
      transcript_path: conv.sessionId ? sessionFile(this.cwd, conv.sessionId) : "",
      cwd: this.cwd,
      model: { id: conv.model, display_name: model?.displayName ?? modelLabel(conv.model) },
      workspace: { current_dir: this.cwd, project_dir: this.cwd },
      version: this.claudeVersion,
      output_style: { name: this.outputStyle },
      cost: { total_cost_usd: conv.cost },
      effort: conv.effort,
      permission_mode: conv.permissionMode,
      context_window: { context_window_size: conv.contextWindow, used_percentage: conv.contextWindow ? Math.round((conv.contextTokens / conv.contextWindow) * 100) : 0, current_usage: { input_tokens: conv.contextTokens, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 0 } },
    };
    try {
      const child = spawn("sh", ["-c", this.statusLineCommand], { cwd: this.cwd, stdio: ["pipe", "pipe", "ignore"], env: { ...process.env, CLAUDE_CONFIG_DIR: configDir() } });
      let out = "";
      const timer = setTimeout(() => child.kill("SIGTERM"), 5000);
      child.stdout.on("data", (chunk: Buffer) => (out = (out + chunk.toString("utf8")).slice(0, 4000)));
      child.stdin.on("error", () => undefined);
      child.on("error", () => clearTimeout(timer));
      child.on("close", () => {
        clearTimeout(timer);
        // eslint-disable-next-line no-control-regex
        const text = out.replace(/\x1b\[[0-9;]*[a-zA-Z]|\x1b\][^\x07]*\x07/g, "").split("\n").map(line => line.trim()).find(Boolean) ?? "";
        if (text) conv.statuses.set(key, text.slice(0, 160));
        else conv.statuses.delete(key);
        conv.touch();
        this.schedule();
      });
      child.stdin.end(JSON.stringify(input));
    } catch {
      /* a status line that cannot run is left out */
    }
  }

  /** Asks the plugins again for what they draw: the band above the prompt and each open pane. */
  async #refreshPluginUi(): Promise<void> {
    if (!this.#uiAttached || this.cc.exited) return;
    const cc = this.cc;
    const seq = ++this.#uiSeq;
    const ask = (component: string, instance: string, props: Record<string, unknown>): Promise<Record<string, any> | null> =>
      cc.request("ui_render", { surface: UI_SURFACE, client_id: UI_CLIENT, component, instance_id: instance, props }, 15_000).catch(() => null);
    const [band, listed] = await Promise.all([ask("AbovePrompt", "above-prompt", { hasSurvey: false, isCollapsed: false, isWorking: this.conv.busy, maxRows: 8 }), cc.request("ui_panes", { client_id: UI_CLIENT }, 15_000).catch(() => null)]);
    const panes: { id: string; title: string; plugin: string; tree?: UiNode }[] = (Array.isArray(listed?.panes) ? listed.panes : []).map((pane: any) => ({ id: String(pane.id), title: String(pane.title || pane.id), plugin: String(pane.plugin ?? "") }));
    await Promise.all(
      panes.map(async pane => {
        const tree = drawn(await ask("Pane", pane.id, { title: pane.title, isFocused: false, bodyColumns: 96, placement: "inline" }));
        if (tree !== undefined) pane.tree = tree;
      }),
    );
    // A later ask may have answered first.
    if (seq !== this.#uiSeq || cc !== this.cc) return;
    // A pane a plugin has just opened comes forward, as it would in Claude Code's own window.
    const fresh = this.#uiPanesKnown ? panes.find(pane => !this.#uiPanes.some(old => old.id === pane.id)) : undefined;
    this.#uiPanesKnown = true;
    this.#uiBand = drawn(band);
    this.#uiPanes = panes;
    if (fresh && !this.sheet) this.#openPane(fresh.id);
    this.schedule();
  }

  /** A Button a plugin drew was pressed: its closure runs in the plugin, then the drawing is asked for again. */
  #pluginPress = (target: UiPress): void => {
    void this.cc
      .request("ui_press", { plugin: target.plugin, handle: target.handle, ...(target.key ? { key: target.key } : {}), surface: UI_SURFACE, client_id: UI_CLIENT }, 15_000)
      .catch(() => null)
      .then(() => this.#refreshPluginUi());
  };

  /** What plugins draw above the composer: their band, and a tab for each pane they opened. */
  #pluginBand(): Node | null {
    const band = this.#uiBand ? uiNodes(this.#uiBand, this.#pluginPress, "band") : [];
    const panes = this.#uiPanes.map(pane =>
      h("button", { key: `pane-${pane.id.replace(/[^\w-]/g, "_")}`, role: "omp.btn", text: pane.title, size: "sm", icon: "sidebar", title: `Open the ${pane.title} pane${pane.plugin ? ` (${pane.plugin})` : ""}`, onClick: () => this.#openPane(pane.id) }),
    );
    if (!band.length && !panes.length) return null;
    return h("col", { key: "plugin-ui", role: "claude.plugin.band", gap: "xs" }, [...band, panes.length ? h("row", { key: "panes", gap: "xs", wrap: true }, panes) : null]);
  }

  /** A pane a plugin opened, as a sheet; closing the sheet closes the pane for the plugin too. */
  #openPane(id: string): void {
    const find = (): { id: string; title: string; plugin: string; tree?: UiNode } | undefined => this.#uiPanes.find(pane => pane.id === id);
    const pane = find();
    if (!pane) return;
    this.sheet = {
      id: "pane",
      head: pane.title,
      size: "md",
      body: () => {
        const now = find();
        const nodes = now?.tree ? uiNodes(now.tree, this.#pluginPress, "pane") : [];
        return nodes.length ? nodes : [h("text", { key: "empty", spans: [s(now ? "The plugin drew nothing in this pane." : "The plugin closed this pane.", "muted")] })];
      },
      extra: () => [
        h("button", {
          key: "shut",
          text: "Close pane",
          size: "md",
          title: "Close the pane for the plugin too",
          onClick: () => {
            this.closeSheet();
            void this.cc.request("ui_close", { id, client_id: UI_CLIENT }, 15_000).catch(() => null).then(() => this.#refreshPluginUi());
          },
        }),
      ],
    };
    this.schedule();
  }

  /** `/widgets`: what plugins draw, by keyboard: the buttons of their band and the panes they opened. */
  #pickWidgets(): void {
    const buttons = uiButtons(this.#uiBand);
    const items: PickerItem[] = [
      ...buttons.map((button, index) => ({ id: `b${index}`, label: button.label, detail: button.press.plugin, group: "buttons" })),
      ...this.#uiPanes.map((pane, index) => ({ id: `p${index}`, label: pane.title, detail: pane.plugin ? `pane · ${pane.plugin}` : "pane", group: "panes" })),
    ];
    this.openPicker({
      props: { title: "Plugin widgets", subtitle: items.length ? `${buttons.length} buttons · ${this.#uiPanes.length} panes` : "No plugin draws anything here", icon: "plug", noun: "widgets", size: "md", layout: "rows", placeholder: "Search widgets…" },
      items,
      searchable: true,
      actions: [
        { id: "run", label: "Press", keys: ["enter"], primary: true },
        { id: "close", label: "Close", keys: ["esc"], end: true },
      ],
      empty: "No plugin draws anything here",
      choose: id => {
        this.picker = null;
        const index = Number(id.slice(1));
        if (id.startsWith("b") && buttons[index]) this.#pluginPress(buttons[index]!.press);
        else if (id.startsWith("p") && this.#uiPanes[index]) this.#openPane(this.#uiPanes[index]!.id);
        this.schedule();
      },
    });
  }

  #fatal(message: string): void {
    this.conv.busy = false;
    this.conv.retry = null;
    if (this.lastError !== message) {
      this.lastError = message;
      this.conv.add({ kind: "notice", text: message, tone: "error" }, "n");
    }
    this.#settle({ state: "error", msg: message });
    this.#starting = false;
    this.#heldSend = null;
    this.schedule();
  }

  /**
   * Ends the session. `by` the user (a command, the keys): the terminal is told
   * not to bring it back. Otherwise the pane or the terminal went away, and the
   * session is one to restore.
   */
  async quit(by: "user" | "end" = "end"): Promise<void> {
    if (this.#stopping) return;
    this.#stopping = true;
    if (by === "user" && !this.relaunch) this.#signals.forget();
    // The same command started again in this tab reports for itself: it needs the token back.
    else if (this.relaunch && this.#signals.resumeToken) process.env[RESUME_TOKEN_ENV] = this.#signals.resumeToken;
    if (this.#tick) clearInterval(this.#tick);
    if (this.#renderTimer) clearTimeout(this.#renderTimer);
    this.#saveHistory();
    this.#shellChild?.kill("SIGTERM");
    if (this.#replayTimer) clearInterval(this.#replayTimer);
    dropTraces();
    if (this.rewind.page) await this.rewind.page.close({ keep: false });
    await Promise.race([this.cc?.stop() ?? Promise.resolve(), new Promise(done => setTimeout(done, 2600))]);
    this.#signals.close();
    await this.session.close();
    // The last writes put the terminal's modes back: they are given two seconds to arrive.
    await terminal.flushed(2000);
    terminal.hold();
  }

  /** Gives the terminal back without a session having run: stock Claude Code takes it from here. */
  release(): void {
    this.#stopping = true;
    // Stock Claude Code is not a program that reports: it may pass the token on.
    if (this.#signals.resumeToken) process.env[RESUME_TOKEN_ENV] = this.#signals.resumeToken;
    this.#signals.close();
    terminal.hold();
  }

  /**
   * The command that brings this session back: the launcher with the flags it
   * was given, on this conversation once it is stored. The model and effort are
   * left to the session, which keeps its own.
   */
  #resumeCommand(): string[] {
    const id = this.conv.sessionId;
    if (id && id !== this.#storedSession && existsSync(sessionFile(this.cwd, id))) this.#storedSession = id;
    return [this.#launcher, ...resumeArgs(this.#typed, id && id === this.#storedSession ? id : null)];
  }

  // ───────────────────────────────────────────────────────────── Claude's records

  #onMessage(record: Record<string, any>): void {
    if (record.session_id && typeof record.session_id === "string" && record.type !== "conversation_reset") this.conv.sessionId = record.session_id;
    switch (record.type) {
      case "conversation_reset":
        this.#denyAll();
        this.conv.reset();
        this.fold.clear();
        this.foldRev += 1;
        this.attachments = [];
        void this.refreshContext(true);
        break;
      case "system":
        if (record.subtype === "init") {
          this.#tools = Array.isArray(record.tools) ? record.tools.map(String) : this.#tools;
          this.mcp = Array.isArray(record.mcp_servers) ? record.mcp_servers : this.mcp;
          this.plugins = Array.isArray(record.plugins) ? record.plugins : this.plugins;
          if (record.output_style) this.outputStyle = String(record.output_style);
          if (record.claude_code_version) this.claudeVersion = String(record.claude_code_version);
          const before = this.conv.model;
          this.conv.onMessage(record);
          if (before !== this.conv.model) void this.refreshSettings();
        } else if (record.subtype === "commands_changed") this.#setCommands(record.commands);
        else if (record.subtype === "ui_invalidate" || record.subtype === "ui_panes") void this.#refreshPluginUi();
        else if (record.subtype === "bridge_state") {
          // Remote control's connection: when it drops for good, the link is no longer worth showing.
          if (this.#handoff.remoteLink && /^(failed|disconnected|stopped|closed)$/.test(String(record.state))) {
            this.#handoff.remoteLink = null;
            if (this.sheet?.id === "remote") this.sheet = null;
            this.toast(`Remote control ${String(record.state)}${record.detail ? `: ${firstLine(String(record.detail), 160)}` : ""}`, "warning");
          }
        }
        else if (record.subtype === "ui_notify") this.toast(`${firstLine(record.title || record.plugin || "Plugin", 60)}: ${firstLine(record.text ?? "", 220)}`);
        else if (record.subtype === "ui_log") {
          if (record.text) this.conv.add({ kind: "notice", text: `${String(record.plugin ?? "plugin")}: ${String(record.text).slice(0, 2000)}`, tone: "muted" }, "n");
        }
        else this.conv.onMessage(record);
        break;
      case "result": {
        const wasBusy = this.conv.busy;
        this.conv.onMessage(record);
        this.#settlePending = true;
        this.#turnEnded(record, wasBusy);
        void this.refreshContext(true).then(() => this.runStatusLine());
        void this.#refreshPluginUi();
        // A command Claude Code ran may have changed the model or effort under us.
        if (!wasBusy || record.num_turns === 0) void this.refreshSettings().then(() => this.schedule());
        if (wasBusy && !this.#visible) this.#notify(`${PROFILE.name} is done`, firstLine(this.conv.lastAnswer(), 120));
        break;
      }
      case "user": {
        this.conv.onMessage(record);
        if (!this.#traceFiles.size || !Array.isArray(record.message?.content)) break;
        for (const block of record.message.content) {
          const file = block?.type === "tool_result" ? this.#traceFiles.get(String(block.tool_use_id)) : undefined;
          if (!file) continue;
          this.#traceFiles.delete(String(block.tool_use_id));
          const trace = takeTrace(file);
          const item = this.conv.findToolDeep(String(block.tool_use_id));
          if (trace && item) {
            item.details = { ...(item.details ?? {}), trace };
            this.conv.bump(item);
          }
        }
        break;
      }
      default:
        this.conv.onMessage(record);
    }
    this.schedule();
  }

  /** Claude Code asks the surface something: a permission, a question, an MCP server's form. */
  #onRequest(id: string, request: Record<string, any>): void {
    switch (request.subtype) {
      case "can_use_tool":
        if (request.tool_name === "AskUserQuestion") this.#ask(id, request);
        else this.#permit(id, request);
        break;
      case "elicitation":
        this.#elicit(id, request);
        break;
      case "hook_callback": {
        // Our one hook: with tracing on, a Bash call gets the prelude that records which lines run.
        const input = request.input ?? {};
        const command = input.tool_input?.command;
        const toolUseId = String(request.tool_use_id ?? input.tool_use_id ?? "");
        if (request.callback_id === "trace" && this.prefs.traceCalls && toolUseId && typeof command === "string" && command.trim() && !usesTracing(command)) {
          const file = traceFile();
          this.#traceFiles.set(toolUseId, file);
          this.cc.respond(id, { hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: { ...input.tool_input, command: traced(command, file) } } });
        } else this.cc.respond(id, {});
        break;
      }
      default:
        this.cc.respondError(id, `claude-tsp does not handle ${String(request.subtype)}`);
    }
    this.schedule();
  }

  /** Claude Code withdrew a request (the turn was interrupted, another client answered). */
  #onCancel(id: string): void {
    const approval = this.approvals.find(entry => entry.id === id);
    if (approval) {
      this.approvals.splice(this.approvals.indexOf(approval), 1);
      this.conv.setAwaiting(approval.toolUseId, false);
    }
    const question = this.questions.find(entry => entry.id === id);
    if (question) {
      this.questions.splice(this.questions.indexOf(question), 1);
      this.conv.setAwaiting(question.toolUseId, false);
    }
    this.#asking.delete(id);
    this.schedule();
  }

  /** Answers every open request with a refusal: the session is ending or being replaced. */
  #denyAll(): void {
    for (const approval of this.approvals.splice(0)) this.cc?.respond(approval.id, { behavior: "deny", message: "The request was cancelled.", interrupt: true });
    for (const question of this.questions.splice(0)) this.cc?.respond(question.id, { behavior: "deny", message: "The questions were cancelled.", interrupt: true });
    this.#asking.clear();
  }

  // ───────────────────────────────────────────────────────────── permissions

  /** A label for a rule Claude Code offers to save with the approval. */
  #suggestionLabel(suggestion: Record<string, any>): string {
    const where: Record<string, string> = { session: "this session", localSettings: "this project (just you)", projectSettings: "this project", userSettings: "all projects" };
    const scope = where[String(suggestion.destination)] ?? String(suggestion.destination ?? "");
    switch (suggestion.type) {
      case "setMode":
        return suggestion.mode === "acceptEdits" ? `Yes, and accept all edits for ${scope}` : `Yes, and switch to ${MODES[String(suggestion.mode)]?.label ?? suggestion.mode} mode`;
      case "addDirectories":
        return `Yes, and allow ${(suggestion.directories ?? []).map((dir: string) => showPath(dir, this.cwd)).join(", ")} for ${scope}`;
      case "addRules":
      case "replaceRules": {
        const rules = (suggestion.rules ?? []).map((rule: any) => (rule.ruleContent ? `${rule.toolName}(${rule.ruleContent})` : String(rule.toolName)));
        return `Yes, and don't ask again for ${rules.join(", ")} in ${scope}`;
      }
      default:
        return `Yes, and remember for ${scope}`;
    }
  }

  /** What a call would do, drawn the way its result will be. */
  #preview(tool: string, input: Record<string, any>): (Node | null)[] {
    const path = String(input.file_path ?? input.notebook_path ?? input.path ?? "");
    switch (tool) {
      case "Bash":
        return [h("code", { key: "command", lang: "bash", wrap: true, text: untraced(String(input.command ?? "")) })];
      case "Edit":
      case "MultiEdit":
      case "NotebookEdit": {
        const hunks = diffHunks({}, input.new_source !== undefined ? { old_string: "", new_string: String(input.new_source) } : input);
        return hunks.length ? [h("diff", { key: "diff", path: path || undefined, hunks })] : [h("text", { key: "path", truncate: "middle", spans: [s(showPath(path, this.cwd), "mono", { href: fileHref(path, this.cwd) })] })];
      }
      case "Write":
        return [h("code", { key: "content", path: path || undefined, numbers: true, wrap: true, text: String(input.content ?? "").slice(0, 60_000) })];
      case "ExitPlanMode":
        return [h("md", { key: "plan", role: "claude.plan", text: String(input.plan ?? "") })];
      case "WebFetch":
        return [h("text", { key: "url", wrap: "char", spans: [s(String(input.url ?? ""), "mono", /^https?:/.test(String(input.url)) ? { href: String(input.url) } : {})] }), input.prompt ? h("text", { key: "prompt", wrap: "word", spans: [s(firstLine(input.prompt, 300), "muted")] }) : null];
      case "WebSearch":
        return [h("text", { key: "query", wrap: "word", spans: [s(String(input.query ?? ""), "mono")] })];
      case "Read":
      case "Glob":
      case "Grep":
      case "LS":
        return [h("text", { key: "what", wrap: "char", spans: [s([input.pattern, path ? showPath(path, this.cwd) : ""].filter(Boolean).join("  in  "), "mono")] })];
      default: {
        const keys = Object.keys(input);
        if (!keys.length) return [];
        return [this.session.caps.kinds.includes("json") ? h("json", { key: "input", value: input as never }) : h("code", { key: "input", lang: "json", wrap: true, text: JSON.stringify(input, null, 2).slice(0, 20_000) })];
      }
    }
  }

  /** A tool permission request, as the approval panel above the composer. */
  #permit(id: string, request: Record<string, any>): void {
    const tool = String(request.tool_name ?? "tool");
    const input: Record<string, any> = request.input && typeof request.input === "object" ? request.input : {};
    const toolUseId = String(request.tool_use_id ?? "");
    const allow = (extra: Record<string, any> = {}) => (): Record<string, any> => ({ behavior: "allow", updatedInput: input, ...extra });
    const deny = (message: string, interrupt: boolean) => (): Record<string, any> => ({ behavior: "deny", message, interrupt });
    const refusal = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.";
    let title: string;
    let choices: Choice[];
    if (tool === "ExitPlanMode") {
      title = "Ready to code? Here is Claude's plan";
      choices = [
        ...(this.models.find(model => model.value === this.modelValue)?.supportsAutoMode ? [{ id: "auto", label: "Yes, and use auto mode", deny: false, answer: allow({ updatedPermissions: [{ type: "setMode", mode: "auto", destination: "session" }] }) }] : []),
        { id: "edits", label: "Yes, and accept edits automatically", deny: false, answer: allow({ updatedPermissions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }] }) },
        { id: "manual", label: "Yes, and approve each edit", deny: false, answer: allow({ updatedPermissions: [{ type: "setMode", mode: "default", destination: "session" }] }) },
        { id: "tell", label: "No, keep planning", detail: "tell Claude what to change", deny: true, answer: null },
      ];
    } else {
      const display = String(request.display_name ?? toolTitle(tool));
      const verb: Record<string, string> = { Bash: "Run this command?", Edit: "Make this edit?", MultiEdit: "Make these edits?", Write: input.file_path && existsSync(String(input.file_path)) ? "Overwrite this file?" : "Create this file?", NotebookEdit: "Edit this notebook?", WebFetch: "Fetch this page?", WebSearch: "Search the web?", Read: "Read this file?" };
      title = request.title ? String(request.title) : (verb[tool] ?? `Allow ${display}?`);
      const suggestions: Record<string, any>[] = request.suppress_always_allow_rule ? [] : Array.isArray(request.permission_suggestions) ? request.permission_suggestions : [];
      choices = [
        { id: "yes", label: "Yes", deny: false, answer: allow() },
        ...suggestions.slice(0, 3).map((suggestion, index) => ({ id: `s${index}`, label: this.#suggestionLabel(suggestion), deny: false, answer: allow({ updatedPermissions: [suggestion] }) })),
        { id: "no", label: "No", deny: true, detail: "stops the turn", answer: deny(refusal, true) },
        { id: "tell", label: "No, and tell Claude what to do instead", deny: true, answer: null },
      ];
    }
    const shownPath = String(input.file_path ?? input.notebook_path ?? "");
    const details = [request.description && tool !== "Bash" && !(shownPath && shownPath.endsWith(String(request.description))) ? String(request.description) : "", typeof input.description === "string" && tool === "Bash" ? input.description : "", request.blocked_path ? `Outside the allowed folders: ${showPath(String(request.blocked_path), this.cwd)}` : ""].filter(Boolean);
    // eslint-disable-next-line no-control-regex
    const reason = request.decision_reason ? String(request.decision_reason).replace(/\x1b\[[0-9;]*m/g, "") : "";
    const agent = request.agent_id ? this.conv.agents().find(item => item.taskId === request.agent_id) : undefined;
    const lines = tool === "Bash" ? String(input.command ?? "").split("\n").length : tool === "Write" ? String(input.content ?? "").split("\n").length : JSON.stringify(input).length / 80;
    const approval: Approval = {
      id,
      toolUseId,
      title,
      summary: `${title} ${firstLine(input.command ?? input.file_path ?? input.url ?? "", 100)}`.trim(),
      ...(request.agent_id ? { origin: `subagent${agent?.agentType ? ` · ${agent.agentType}` : ""}` } : {}),
      ...(reason && request.decision_reason_type !== "mode" ? { reason } : {}),
      preview: () => this.#preview(tool, input),
      details,
      choices,
      selected: request.default_to_no ? "no" : choices[0]!.id,
      expanded: false,
      expandable: lines > 12 || tool === "ExitPlanMode" || tool === "Edit" || tool === "MultiEdit",
    };
    this.approvals.push(approval);
    this.conv.setAwaiting(toolUseId, true);
    if (!this.#visible) this.#notify(`${PROFILE.name} needs your approval`, approval.summary);
  }

  /** Answers an approval with one of its choices; `null` refuses and stops the turn. */
  #answerApproval(approval: Approval, choiceId: string | null): void {
    const choice = approval.choices.find(entry => entry.id === choiceId);
    const settle = (response: Record<string, any>): void => {
      const at = this.approvals.indexOf(approval);
      if (at < 0) return;
      this.approvals.splice(at, 1);
      this.conv.setAwaiting(approval.toolUseId, false);
      this.cc.respond(approval.id, { ...response, toolUseID: approval.toolUseId });
      this.schedule();
    };
    if (!choice) return settle({ behavior: "deny", message: "The user doesn't want to proceed with this tool use. The tool use was rejected. STOP what you are doing and wait for the user to tell you how to proceed.", interrupt: true });
    if (choice.answer) return settle(choice.answer());
    // "No, and tell Claude…": the refusal carries what the user types.
    this.openField({
      title: "What should Claude do instead?",
      detail: "Your note is sent with the refusal; the turn goes on.",
      placeholder: "Tell Claude what to change",
      multiline: false,
      text: "",
      done: value => {
        if (value === null) return;
        settle({ behavior: "deny", message: value.trim() ? `The user doesn't want to proceed with this tool use. The tool use was rejected. The user said:\n${value.trim()}` : "The user doesn't want to proceed with this tool use. The tool use was rejected.", interrupt: !value.trim() });
      },
    });
  }

  // ───────────────────────────────────────────────────────────── questions

  /** AskUserQuestion: the question panel takes the composer's place. */
  #ask(id: string, request: Record<string, any>): void {
    const input: Record<string, any> = request.input && typeof request.input === "object" ? request.input : {};
    const questions = (Array.isArray(input.questions) ? input.questions : []).map((question: any) => ({
      question: String(question?.question ?? ""),
      header: String(question?.header ?? ""),
      multi: Boolean(question?.multiSelect),
      options: (Array.isArray(question?.options) ? question.options : []).map((option: any) => ({ label: String(option?.label ?? ""), description: String(option?.description ?? "") })),
    }));
    if (!questions.length) {
      this.cc.respond(id, { behavior: "allow", updatedInput: input });
      return;
    }
    this.questions.push({ id, toolUseId: String(request.tool_use_id ?? ""), input, questions, at: 0, picked: questions.map(() => new Set<string>()), other: questions.map(() => ""), selected: 0, editor: null });
    this.conv.setAwaiting(String(request.tool_use_id ?? ""), true);
    this.completion = null;
    if (!this.#visible) this.#notify(`${PROFILE.name} has a question`, firstLine(questions[0]!.question, 120));
  }

  #finishQuestion(question: Question, answered: boolean): void {
    const at = this.questions.indexOf(question);
    if (at < 0) return;
    this.questions.splice(at, 1);
    this.conv.setAwaiting(question.toolUseId, false);
    const answers: Record<string, string> = {};
    if (answered) {
      question.questions.forEach((entry, index) => {
        const parts = [...question.picked[index]!, ...(question.other[index]!.trim() ? [question.other[index]!.trim()] : [])];
        if (parts.length) answers[entry.question] = parts.join(", ");
      });
    }
    this.cc.respond(question.id, { behavior: "allow", updatedInput: { ...question.input, answers }, toolUseID: question.toolUseId });
    this.schedule();
  }

  /** The options of the question shown now, the free answer last. */
  #questionOptions(question: Question): { id: string; label: string; detail?: string; checked: boolean }[] {
    const entry = question.questions[question.at]!;
    const picked = question.picked[question.at]!;
    const other = question.other[question.at]!;
    return [
      ...entry.options.map((option, index) => ({ id: `o${index}`, label: option.label, ...(option.description ? { detail: option.description } : {}), checked: picked.has(option.label) })),
      { id: "other", label: other ? `Other: ${firstLine(other, 60)}` : "Other…", detail: "Type your own answer", checked: Boolean(other) },
    ];
  }

  /** Takes option `index` of the question shown: a single choice moves on, a multiple one toggles. */
  #takeOption(question: Question, index: number): void {
    const entry = question.questions[question.at]!;
    question.selected = index;
    if (index >= entry.options.length) {
      question.editor = new TextEditor();
      question.editor.set(question.other[question.at]!);
      return;
    }
    const picked = question.picked[question.at]!;
    const label = entry.options[index]!.label;
    if (entry.multi) {
      if (picked.has(label)) picked.delete(label);
      else picked.add(label);
      return;
    }
    picked.clear();
    picked.add(label);
    question.other[question.at] = "";
    this.#nextQuestion(question);
  }

  #nextQuestion(question: Question): void {
    if (question.editor) {
      question.other[question.at] = question.editor.text.trim();
      if (question.other[question.at] && !question.questions[question.at]!.multi) question.picked[question.at]!.clear();
      question.editor = null;
    }
    if (question.at >= question.questions.length - 1) return this.#finishQuestion(question, true);
    question.at += 1;
    question.selected = 0;
  }

  #questionKey(question: Question, key: Key): boolean {
    const options = this.#questionOptions(question);
    if (question.editor) {
      if (key.name === "escape") {
        question.editor = null;
        return true;
      }
      if (key.name === "enter") {
        this.#nextQuestion(question);
        return true;
      }
      this.#textKey(question.editor, key, false);
      return true;
    }
    switch (key.name) {
      case "up":
        question.selected = Math.max(0, question.selected - 1);
        return true;
      case "down":
        question.selected = Math.min(options.length - 1, question.selected + 1);
        return true;
      case "space":
        this.#takeOption(question, question.selected);
        return true;
      case "enter":
        if (question.questions[question.at]!.multi && question.selected < options.length - 1) this.#nextQuestion(question);
        else this.#takeOption(question, question.selected);
        return true;
      case "tab":
        if (key.shift) {
          if (question.at > 0) question.at -= 1;
          question.selected = 0;
        } else this.#nextQuestion(question);
        return true;
      case "escape":
        this.#finishQuestion(question, false);
        return true;
      default:
        if (!key.ctrl && !key.alt && /^[1-9]$/.test(key.name) && Number(key.name) <= options.length) {
          this.#takeOption(question, Number(key.name) - 1);
          return true;
        }
        return true;
    }
  }

  /** An MCP server asks for input: a link to open, or a form filled one field at a time. */
  #elicit(id: string, request: Record<string, any>): void {
    const server = String(request.display_name ?? request.mcp_server_name ?? "MCP server");
    const title = `${server}: ${firstLine(request.message ?? request.title ?? "needs your input", 160)}`;
    this.#asking.set(id, title);
    const answer = (reply: Record<string, unknown>): void => {
      this.#asking.delete(id);
      this.cc.respond(id, reply);
    };
    if (request.mode === "url" && request.url) {
      this.openPicker({
        props: { title, subtitle: String(request.url), noun: "options", size: "md", layout: "rows", preview: "none" },
        items: [
          { id: "accept", label: "I have opened the link and finished there", detail: String(request.url) },
          { id: "copy", label: "Copy the link" },
          { id: "decline", label: "Decline" },
        ],
        searchable: false,
        actions: [
          { id: "confirm", label: "Select", keys: ["enter"], primary: true },
          { id: "close", label: "Cancel", keys: ["esc"], end: true },
        ],
        choose: (choice, picker) => {
          if (choice === "copy") return this.copy(String(request.url), "Link");
          picker.options.cancel = undefined;
          this.picker = null;
          answer({ action: choice === "accept" ? "accept" : "decline" });
        },
        cancel: () => answer({ action: "cancel" }),
      });
      return;
    }
    const properties: Record<string, any> = request.requested_schema?.properties && typeof request.requested_schema.properties === "object" ? request.requested_schema.properties : {};
    const order: string[] = Array.isArray(request.property_order) ? request.property_order.filter((name: string) => name in properties) : Object.keys(properties);
    const content: Record<string, unknown> = {};
    const step = (index: number): void => {
      const name = order[index];
      if (name === undefined) {
        answer({ action: "accept", content });
        return;
      }
      const schema = properties[name] ?? {};
      this.openField({
        title: `${server}: ${String(schema.title ?? name)}`,
        detail: [firstLine(request.message ?? "", 200), schema.description ? String(schema.description) : "", Array.isArray(schema.enum) ? `One of: ${schema.enum.join(", ")}` : ""].filter(Boolean).join("\n"),
        placeholder: schema.type === "boolean" ? "yes or no" : String(schema.default ?? ""),
        multiline: false,
        text: schema.default !== undefined ? String(schema.default) : "",
        done: value => {
          if (value === null) return answer({ action: "cancel" });
          const text = value.trim();
          content[name] = schema.type === "boolean" ? /^(y|yes|true|1)$/i.test(text) : schema.type === "number" || schema.type === "integer" ? Number(text) : text;
          step(index + 1);
        },
      });
    };
    if (!order.length) answer({ action: "accept", content: {} });
    else step(0);
  }

  // ───────────────────────────────────────────────────────────── rendering

  /**
   * Tern paces frames by acknowledging them. If an acknowledgement is lost
   * the surface would wait for it forever, so after five seconds of waiting
   * the outstanding frames are taken as received and drawing goes on.
   */
  #unstall(): void {
    // Tern is not reading the pane at all: no acknowledgement was lost, and another frame would only wait.
    if (!this.surface.blocked || terminal.waiting) {
      this.#blockedSince = 0;
      return;
    }
    this.#blockedSince ||= Date.now();
    if (Date.now() - this.#blockedSince < 5000) return;
    this.#blockedSince = 0;
    this.surface.acknowledge(this.surface.seq);
  }

  /**
   * The pane is not taking what was written (see `terminal.ts`): this frame is left out, and the state as it
   * stands by then is drawn once the pane has caught up.
   */
  #drawWhenRead(): void {
    if (this.#paneLate) return;
    this.#paneLate = true;
    terminal.caughtUp(() => {
      this.#paneLate = false;
      this.schedule();
    });
  }

  /** Redraws soon; many changes in one tick make one frame. */
  schedule(): void {
    this.#unstall();
    if (this.#renderTimer || this.#stopping) return;
    this.#renderTimer = setTimeout(() => {
      this.#renderTimer = null;
      this.render();
    }, 16);
  }

  #blob = (image: { data?: string; mimeType?: string }): string | undefined => {
    if (!image?.data || !this.session.caps.features.includes("blobs")) return undefined;
    const known = this.#blobs.get(image);
    if (known) return known;
    try {
      const id = this.session.blob(Buffer.from(image.data, "base64"), image.mimeType || "image/png");
      this.#blobs.set(image, id);
      return id;
    } catch {
      return undefined;
    }
  };

  /** The two spacers around the welcome block: the same nodes every frame. */
  #mainHead = { top: h("spacer", { key: "top", size: "sm" }), gap: h("spacer", { key: "gap", size: "sm" }) };
  #welcomeNode: { sig: string; node: Node } | null = null;

  accountLine(): string {
    const plan = this.account.subscriptionType ? `Claude ${String(this.account.subscriptionType).replace(/^claude\s+/i, "").replace(/^./, ch => ch.toUpperCase())}` : this.account.apiProvider && this.account.apiProvider !== "firstParty" ? String(this.account.apiProvider) : "";
    return [plan, this.account.organization && !/'s Organization$/.test(String(this.account.organization)) ? String(this.account.organization) : ""].filter(Boolean).join(" · ");
  }

  /**
   * Where Ultracode stands for the start screen. Switching it off is a scene of its own (`spent`) for a moment,
   * and a redraw is booked for when that moment is over.
   */
  #power(): Power {
    const on = this.conv.ultracode === true;
    if (on) this.#powered = true;
    else if (this.#powered) {
      this.#powered = false;
      this.#spentUntil = Date.now() + POWER_DOWN_MS;
      setTimeout(() => this.render(), POWER_DOWN_MS + 30).unref();
    }
    return on ? "on" : Date.now() < this.#spentUntil ? "spent" : this.#spentUntil ? "rest" : "off";
  }

  #welcome(fresh: boolean): Node {
    const hello = greeting(new Date().getHours());
    const power = this.#power();
    const sig = `${this.claudeVersion}|${hello}|${power}|${fresh}|${this.accountLine()}`;
    if (this.#welcomeNode?.sig !== sig) this.#welcomeNode = { sig, node: welcome({ name: PROFILE.name, version: VERSION, claudeVersion: this.claudeVersion, tip: this.#tip, account: this.accountLine(), greeting: hello, power, fresh }) };
    return this.#welcomeNode.node;
  }

  viewCtx(): ViewCtx {
    return {
      cwd: this.cwd,
      kinds: new Set(this.session.caps.kinds),
      hour12: this.session.caps.hour12,
      expandAll: this.prefs.expandAll,
      hideThinking: this.prefs.hideThinking,
      showImages: this.prefs.showImages,
      showUsage: this.prefs.showUsage,
      showCharts: this.prefs.showCharts,
      compactTools: this.prefs.compactTools,
      narrow: this.#narrow(),
      fold: this.fold,
      shell: this.#shellPrefs,
      foldRev: this.foldRev,
      blob: this.#blob,
      on: {
        toggle: (id, collapsed) => {
          this.fold.set(id, collapsed);
          this.foldRev += 1;
          this.schedule();
        },
        copy: (text, what) => this.copy(text, what),
        rewind: item => void this.rewind.open(item),
        editTurn: item => {
          this.editor.set(item.text);
          this.toast("Message copied to the composer");
        },
        retry: () => void this.#retry(),
        showEarlier: all => {
          // What was the top stays where the reading was: the stretch before it opens above.
          const top = this.conv.drawnFrom;
          this.conv.showEarlier(all ? Number.POSITIVE_INFINITY : undefined);
          this.render();
          const target = top ? this.main.locate(top) : undefined;
          if (target) this.surface.reveal(target, "start");
        },
        pickModel: () => this.dials.pickModel(),
        login: () => void this.#login(""),
        openAgent: item => this.#agents.togglePane(item),
        stopTask: item => void this.stopTask(item.taskId ?? "", firstLine(item.args?.description ?? "subagent", 60)),
        open: () => undefined,
        shell: (id, value) => this.#shellControl(id, value),
      },
    };
  }

  /**
   * A control of a command pane: how it is shown, and the replay of its run.
   * Replay moves a cursor through the trace's steps, one per 80 ms when
   * playing, and the pane is redrawn as the run stood at that step.
   */
  #shellControl(id: string, value: string): void {
    const item = this.conv.items.find(entry => entry.id === id) ?? this.conv.agents().flatMap(agent => agent.sub?.items ?? []).find(entry => entry.id === id);
    const steps: number = item?.details?.trace?.steps?.length ?? 0;
    const prefs: ShellPrefs = { ...(this.#shellPrefs.get(id) ?? { view: "pseudo", color: true }) };
    const [verb, arg] = value.split(":");
    switch (verb) {
      case "view":
        if (arg === "raw" || arg === "pseudo") prefs.view = arg;
        break;
      case "layer":
        if (arg === "color") prefs.color = !prefs.color;
        break;
      case "inspect":
        if (item) this.#inspectShell(item);
        return;
      case "play":
        if (!steps) return;
        if (prefs.cursor === undefined || prefs.cursor >= steps) prefs.cursor = 0;
        prefs.playing = true;
        break;
      case "pause":
        prefs.playing = false;
        break;
      case "step":
        prefs.playing = false;
        prefs.cursor = Math.min(steps, (prefs.cursor ?? 0) + 1);
        break;
      case "reset":
        prefs.playing = false;
        prefs.cursor = 0;
        break;
      case "live":
        prefs.playing = false;
        delete prefs.cursor;
        break;
      case "seek":
        prefs.playing = false;
        prefs.cursor = Math.max(0, Math.min(steps, Number(arg) || 0));
        break;
      case "speed":
        prefs.speed = Math.max(0.25, Math.min(8, Number(arg) || 1));
        break;
      default:
        return;
    }
    this.#shellPrefs.set(id, prefs);
    this.foldRev += 1;
    const playing = [...this.#shellPrefs.values()].some(entry => entry.playing);
    if (playing && !this.#replayTimer) this.#replayTimer = setInterval(() => this.#replayTick(), 80);
    this.schedule();
  }

  #replayTick(): void {
    let playing = false;
    const all = [...this.conv.items, ...this.conv.agents().flatMap(agent => agent.sub?.items ?? [])];
    for (const [id, prefs] of this.#shellPrefs) {
      if (!prefs.playing) continue;
      const steps: number = all.find(entry => entry.id === id)?.details?.trace?.steps?.length ?? 0;
      const next = (prefs.cursor ?? 0) + Math.max(1, Math.round(prefs.speed ?? 1));
      // At the end the pane goes back to showing the finished run.
      if (next >= steps) this.#shellPrefs.set(id, { ...prefs, playing: false, cursor: steps });
      else {
        this.#shellPrefs.set(id, { ...prefs, cursor: next });
        playing = true;
      }
    }
    if (!playing && this.#replayTimer) {
      clearInterval(this.#replayTimer);
      this.#replayTimer = null;
    }
    this.foldRev += 1;
    this.schedule();
  }

  /** The command pane on a sheet of its own, with the replay controls and the whole output. */
  #inspectShell(item: Item): void {
    const script = String(item.kind === "tool" ? (item.args?.command ?? "") : item.text).trimEnd();
    this.#inspecting = item.id;
    this.sheet = {
      id: "shell",
      head: firstLine(script, 80) || "Command",
      size: "lg",
      body: () => [
        commandPane(item, script, "omp.tool.bash", this.viewCtx(), true),
        item.output ? h("ansi", { key: "output", role: "omp.tool.bash.output", text: item.output.slice(-200_000), preview: { lines: 16 } }) : null,
        !item.details?.trace ? h("text", { key: "note", wrap: "word", spans: [s(item.kind === "bash" ? "This run was not traced (bash 5 is needed), so there are no steps to replay." : "This run was not traced, so there are no steps to replay. /trace turns tracing of Claude's Bash calls on.", "muted")] }) : null,
      ],
      extra: () => [h("button", { key: "copy", text: "Copy output", size: "md", onClick: () => this.copy(item.output ?? "", "Output") })],
    };
    this.schedule();
  }

  #inspectLast(): void {
    const last = this.conv.items.findLast(item => (item.kind === "tool" && item.name === "Bash") || item.kind === "bash");
    if (last) this.#inspectShell(last);
    else this.toast("No shell command in this session yet", "warning");
  }

  /** Records how a turn that just ended left the session: failed, stopped, or finished with a result to read. */
  #turnEnded(record: Record<string, any>, wasBusy: boolean): void {
    const last = this.conv.items.findLast(item => item.kind !== "usage");
    const errored = Boolean(record.is_error) || String(record.subtype || "").startsWith("error");
    // A turn the user stopped also ends "in error", with nothing added to the transcript: that is rest, not failure.
    if (last?.kind === "error") this.#settle({ state: "error", msg: last.text ?? "" });
    else if (errored || this.#interrupted) this.#settle({ state: "idle" });
    else if (wasBusy) this.#settle({ state: "done" });
    this.#interrupted = false;
  }

  #settle(status: RunStatus): void {
    this.#settledStatus = status;
    this.#settledSession = this.conv.sessionId;
  }

  /** The session's state as the terminal shows it on its tab: see `signals.ts`. */
  #runStatus(): RunStatus {
    const approval = this.approvals[0];
    if (approval) return { state: "blocked", kind: "permission", msg: approval.summary };
    const question = this.questions[0];
    if (question) return { state: "blocked", kind: "question", msg: question.questions[question.at]?.question ?? "" };
    const asked = this.#asking.values().next();
    if (!asked.done) return { state: "blocked", kind: "question", msg: asked.value };
    const conv = this.conv;
    if (conv.busy || conv.compacting || conv.retry || conv.shell || this.#agentsBehind()) return { state: "working" };
    // What an earlier session left says nothing about the one now open (/clear, /resume).
    return this.#settledSession === conv.sessionId ? this.#settledStatus : { state: "idle" };
  }

  /**
   * A subagent still at work behind a finished turn will wake Claude when it ends: the session is not at rest.
   * A background command is not counted: a server left running would keep the tab busy for good.
   * The conversation is read again only when it has changed, so a frame at rest (a key typed) costs no scan.
   */
  #agentsBehind(): boolean {
    const at = this.conv.changed;
    if (this.#behind.at !== at) this.#behind = { at, running: this.conv.items.some(item => item.kind === "agent" && item.background && (item.agentStatus === "running" || item.agentStatus === "pending")) };
    return this.#behind.running;
  }

  /** What the tab is called: the session's name, or, as in the session list, the first thing asked. */
  #tabTitle(): string {
    if (this.conv.sessionName) return this.conv.sessionName;
    const asked = this.conv.items.find(item => item.kind === "user" && item.text && !item.text.startsWith("/"));
    return asked ? firstLine(asked.text, 48) : "";
  }

  /** Tells the terminal the session's state, name and folder; each is written only when it changes. */
  #signal(): void {
    if (this.#handedOver) return;
    this.#signals.status(this.#runStatus());
    if (!process.env.CLAUDE_CODE_DISABLE_TERMINAL_TITLE) this.#signals.title(this.#tabTitle());
    this.#signals.folder(this.cwd);
    if (this.#signals.resumeToken && this.#launcher) this.#signals.resume(this.#resumeCommand(), this.cwd);
  }

  #activity(): string {
    if (this.approvals.length) return "Waiting for your approval";
    if (this.questions.length) return "Waiting for your answer";
    for (let index = this.conv.items.length - 1; index >= 0; index -= 1) {
      const item = this.conv.items[index]!;
      if (item.kind === "user") break;
      if (item.kind === "agent" && !item.background && (item.agentStatus === "running" || item.agentStatus === "pending")) {
        // "Running agent: Running …" said it twice: who works, then what it runs.
        const who = item.agentType && item.agentType !== "general-purpose" ? item.agentType : "";
        return item.activity ? `${who ? `${who.charAt(0).toUpperCase()}${who.slice(1)}` : "Subagent"}: ${firstLine(item.activity, 60).replace(/^Running\s+/, "")}` : `Running ${who || "a subagent"}`;
      }
      if (item.kind === "tool" && (item.status === "running" || item.status === "pending")) return toolActivity({ ...item, args: { ...item.args, ...(item.args?.file_path ? { file_path: showPath(String(item.args.file_path), this.cwd) } : {}) } });
      if (item.kind === "thinking" && item.status === "running") return "Thinking";
      if (item.kind === "assistant" && item.status === "running") return "Writing";
    }
    if (this.conv.hook) return `Running hook ${firstLine(this.conv.hook, 60)}`;
    return this.conv.shell ? `Running ${firstLine(this.conv.shell.text, 60)}` : "Working";
  }

  /**
   * Whether the conversation's column is about a phone wide: a narrow pane, or a wider one that the agents pane
   * shares (an unfolded phone with the pane beside the conversation leaves it some 430px).
   */
  #narrow(): boolean {
    const cols = this.session.caps.cols;
    if (cols < 100) return true;
    if (!this.#agents.paneOpen) return false;
    const pane = paneLayout(cols);
    return pane.beside > 0 && pane.measure < 600;
  }

  #blocked(): boolean {
    return Boolean(this.picker || this.approvals.length || this.questions.length || this.field || this.sheet || this.#settings.screen || this.rewind.state || this.dials.effortUi);
  }

  #dockState(): DockState {
    return {
      editor: this.editor,
      attachments: this.attachments,
      vimMode: this.prefs.vimKeys ? this.vim.label : "",
      drawn: this.prefs.vimKeys ? this.vim.drawn() : null,
      modelName: this.modelName(),
      modelIcon: this.modelIcon(),
      effort: this.thinkingOff ? "off" : this.conv.effort,
      update: this.update.offer()?.version ?? "",
      narrow: this.#narrow(),
      reasoning: this.levels().length > 1 || this.thinkingOff,
      blocked: this.#blocked(),
      starting: this.#starting,
      activity: this.#activity(),
      showTasks: this.prefs.showTasks,
      stashed: Boolean(this.#stash),
      tray: this.#has("tray"),
      blob: this.#blob,
    };
  }

  /**
   * About how many letters one row of an approval's answers holds on a phone: the column's cells less the row's
   * number and padding. A column that the agents pane narrows is some 46 cells wide whatever the pane's count says.
   */
  #answerRoom(): number {
    return Math.min(this.session.caps.cols, 46) - 4;
  }

  /** Whether Tern offers a feature now: what its `hello` said, as later `features` events changed it. */
  #has(feature: string): boolean {
    return (this.#features ?? this.session.caps.features).includes(feature);
  }

  #dockActions(): DockActions {
    return {
      submit: () => void this.submit(),
      interrupt: () => void this.interrupt(),
      pickModel: () => this.dials.pickModel(),
      cycleEffort: () => void this.dials.cycleEffort(),
      showUpdate: () => void this.update.show(false),
      toggleAgents: () => this.#agents.togglePane(),
      toggleUltracode: () => void this.dials.setUltracode(!this.conv.ultracode),
      cycleMode: () => void this.dials.cycleMode(),
      showContext: () => void this.#info.context(),
      showSession: () => void this.#info.session(),
      showUsage: () => void this.#info.usage(),
      showBackground: () => this.#agents.pickBackground(),
      dequeue: () => void this.#dequeue(),
      detach: index => {
        this.attachments.splice(index, 1);
        this.schedule();
      },
      edit: event => {
        if (this.editor.applyEdit(event)) this.#updateCompletion();
        this.schedule();
      },
      undo: () => {
        this.editor.undo();
        this.schedule();
      },
      send: event => {
        // An explicit prompt from Tern: blank is a no-op, and the draft it
        // replaces is kept for recall rather than lost.
        const text = event.text ?? "";
        if (!text.trim() || this.#blocked()) return;
        if (this.editor.text.trim()) this.editor.remember(this.editor.expanded());
        this.editor.clear();
        void this.submit(text);
      },
    };
  }

  render(): void {
    if (this.#stopping) return;
    if (terminal.behind) return this.#drawWhenRead();
    this.#signal();
    if (this.surface.closed) return;
    const ctx = this.viewCtx();
    const conv = this.conv;
    const built = this.#transcript.build(conv, ctx);
    const blocks = new Set(built.map(node => String(node.props["key"])));
    const rewind = this.rewind.state;
    const main: Node[] = [this.#mainHead.top, this.#welcome(built.length === 0), this.#mainHead.gap, ...built];
    const approval = this.approvals[0];
    const above = approval
      ? approvalPanel(
          { title: approval.title, ...(approval.origin ? { origin: approval.origin } : {}), ...(approval.reason ? { reason: approval.reason } : {}), preview: approval.preview(), details: approval.details, choices: approval.choices, ...(this.#narrow() ? { room: this.#answerRoom() } : {}), selected: approval.selected, expanded: approval.expanded, expandable: approval.expandable },
          {
            take: id => this.#answerApproval(approval, id),
            approve: () => this.#answerApproval(approval, approval.choices.find(choice => !choice.deny)?.id ?? null),
            deny: () => this.#answerApproval(approval, null),
            expand: () => {
              approval.expanded = !approval.expanded;
              this.schedule();
            },
          },
        )
      : null;
    // A turn that ended on an error keeps it in view above the composer until the next turn.
    const failed = conv.busy ? undefined : conv.items.findLast(item => item.kind !== "usage");
    const pinned = failed?.kind === "error" ? failed : undefined;
    if (pinned && this.#banner.id !== pinned.id) this.#banner = { id: pinned.id, expanded: false, dismissed: false };
    const banner =
      pinned && !this.#banner.dismissed
        ? errorBanner(pinned.text, this.#banner.expanded, {
            details: () => ((this.#banner.expanded = !this.#banner.expanded), this.schedule()),
            dismiss: () => ((this.#banner.dismissed = true), this.schedule()),
          })
        : null;
    const field = this.field;
    const question = field ? undefined : this.questions[0];
    if (rewind) this.rewind.render(rewind, built);
    const instead = field
      ? fieldDialog(
          { title: field.title, detail: field.detail, placeholder: field.placeholder, multiline: field.multiline, editor: field.editor, ...(field.link ? { link: field.link } : {}) },
          {
            submit: () => this.#closeField(field.editor.text),
            cancel: () => this.#closeField(null),
            edit: (event: EditEvent) => {
              field.editor.applyEdit(event);
              this.schedule();
            },
            undo: () => {
              field.editor.undo();
              this.schedule();
            },
          },
        )
      : question
        ? questionPanel(
            {
              index: question.at,
              total: question.questions.length,
              header: question.questions[question.at]!.header,
              question: question.questions[question.at]!.question,
              multi: question.questions[question.at]!.multi,
              options: this.#questionOptions(question),
              selected: this.#questionOptions(question)[question.selected]?.id ?? "o0",
              other: question.editor,
              answered: question.picked.filter(set => set.size).length,
              narrow: this.#narrow(),
            },
            {
              take: id => {
                const index = this.#questionOptions(question).findIndex(option => option.id === id);
                if (index >= 0) this.#takeOption(question, index);
                this.schedule();
              },
              next: () => (this.#nextQuestion(question), this.schedule()),
              back: () => {
                if (question.at > 0) question.at -= 1;
                question.selected = 0;
                question.editor = null;
                this.schedule();
              },
              cancel: () => this.#finishQuestion(question, false),
              edit: (event: EditEvent) => {
                question.editor?.applyEdit(event);
                this.schedule();
              },
              undo: () => {
                question.editor?.undo();
                this.schedule();
              },
            },
          )
        : null;
    const layer: (Node | null)[] = [];
    const completion = this.completion;
    if (completion && !this.#blocked()) layer.push(completionPopup(completion.items, completion.selected, index => this.#acceptCompletion(index, true)));
    if (this.picker) {
      const picker = this.picker;
      layer.push(
        pickerNode(picker.view(this.#narrow()), {
          select: id => {
            picker.selected = id;
            picker.confirm = null;
            this.schedule();
          },
          activate: id => {
            picker.selected = id;
            void this.#choose(picker);
          },
          change: () => undefined,
        }),
      );
    }
    if (this.#settings.screen) layer.push(this.#settings.view());
    const paneAt = paneLayout(this.session.caps.cols);
    const agentPane = this.#agents.paneNode(paneAt);
    if (agentPane) layer.push(agentPane);
    // The conversation and the composer move over while the pane is beside them.
    const paneStyle = agentPane ? paneCss(paneAt) : "";
    // The powered-up Clawd's art travels only while Ultracode is on.
    const flare = this.conv.ultracode || Date.now() < this.#spentUntil;
    if (flare !== this.#flareStyled && this.session.caps.features.includes("styles")) {
      this.#flareStyled = flare;
      this.surface.stylesheet("claude-tsp-flare", flare ? flareCss() : null);
    }
    if (paneStyle !== this.#paneStyled && this.session.caps.features.includes("styles")) {
      this.#paneStyled = paneStyle;
      this.surface.stylesheet("claude-tsp-pane", paneStyle || null);
    }
    const effortUi = this.dials.effortNode();
    if (effortUi) layer.push(effortUi);
    const tapeUi = this.#has("tray") ? this.#agents.tapeNode() : null;
    if (tapeUi) layer.push(tapeUi);
    // What glows on the page would show through a dialog's glass: it is put out while one is open.
    const covered = Boolean(this.picker || this.#settings.screen || this.sheet || effortUi || tapeUi);
    if (covered !== this.#coverStyled && this.session.caps.features.includes("styles")) {
      this.#coverStyled = covered;
      this.surface.stylesheet("claude-tsp-cover", covered ? coverCss() : null);
    }
    if (this.sheet) {
      const open = this.sheet;
      layer.push(sheet(open.id, open.head, open.size, open.body(), () => this.closeSheet(), open.extra?.() ?? []));
    }
    layer.push(...toastNodes(this.#toasts));
    this.surface.render({ dock: dock(conv, this.#dockState(), this.#dockActions(), [banner, field ? null : above, field || above ? null : this.#pluginBand()], instead, this.#has("tray") ? this.#agents.tray() : null), layer: h("col", { key: "layer" }, layer) });

    const mainOps = this.main.ops(main, this.surface.id);
    if (mainOps.length) this.surface.send(mainOps);
    if (this.#settlePending && !conv.busy) {
      this.#settlePending = false;
      if (this.session.caps.features.includes("settle")) {
        const live = new Set<string>();
        for (const item of conv.items) {
          live.add(item.id);
          const done = item.kind === "agent" ? item.agentStatus !== "running" && item.agentStatus !== "pending" : item.status !== "running" && item.status !== "pending";
          // Only a block's first item is a node of `main`; the rest live inside it.
          if (done && !this.#settled.has(item.id) && blocks.has(item.id)) {
            this.#settled.add(item.id);
            this.surface.settle(`main.${item.id}`);
          }
        }
        for (const id of this.#settled) if (!live.has(id)) this.#settled.delete(id);
      }
    }
    const focus = this.picker || this.#settings.screen || this.sheet || this.rewind.state || this.dials.effortUi || tapeUi ? null : field ? fieldInputId(field.multiline) : question ? (question.editor ? QUESTION_INPUT_ID : null) : EDITOR_ID;
    if (focus !== this.focus) {
      this.focus = focus;
      this.surface.focus(focus);
    }
    // The retry wait counts down without an event to cause it.
    const ticking = Boolean(conv.retry) || Boolean(tapeUi);
    if (ticking && !this.#tick) this.#tick = setInterval(() => this.schedule(), 500);
    else if (!ticking && this.#tick) {
      clearInterval(this.#tick);
      this.#tick = null;
    }
  }

  toast(text: string, tone: Toast["tone"] = "info", action?: Toast["action"]): void {
    if (!text) return;
    const toast: Toast = { id: ++this.#toastSeq, text: text.length > 300 ? `${text.slice(0, 299)}…` : text, tone, ...(action ? { action } : {}) };
    this.#toasts.push(toast);
    setTimeout(
      () => {
        this.#toasts = this.#toasts.filter(entry => entry !== toast);
        this.schedule();
      },
      action ? 6200 : 2600,
    );
    this.schedule();
  }

  /** Copies through the terminal's clipboard (OSC 52). */
  copy(text: string, what = "Text"): void {
    if (!text) {
      this.toast("Nothing to copy", "warning");
      return;
    }
    process.stdout.write(`\x1b]52;c;${Buffer.from(text, "utf8").toString("base64")}\x07`);
    this.toast(`${what} copied`);
  }

  /** A desktop notification (OSC 99) for a pane the user is not looking at. */
  #notify(title: string, body: string): void {
    if (process.env.CLAUDE_TSP_NOTIFICATIONS === "0") return;
    const clean = (text: string): string => text.replace(/[\x00-\x1f\x7f]/g, " ");
    process.stdout.write(`\x1b]99;i=claude:d=0:p=title;${clean(title)}\x1b\\\x1b]99;i=claude:d=1:p=body;${clean(body)}\x1b\\`);
  }

  // ───────────────────────────────────────────────────────────── TSP events

  #onEvent(event: TspEvent): void {
    // The transcript is outside the SDK's view, so its nodes' handlers are run here.
    if (this.main.dispatch(event)) return;
    switch (event.ev) {
      case "visible":
        this.#visible = event.visible;
        break;
      case "resize":
        if (typeof event.visible === "boolean") this.#visible = event.visible;
        break;
      case "toggle":
        // A fold with no handler of its own: remember it by node id so a redraw keeps it.
        this.fold.set(event.id.split(".").at(-1) ?? event.id, event.collapsed === true);
        break;
      case "action": {
        const asked = trayAct(event.act, event.value);
        if (asked) {
          this.#agents.trayAction(asked.name, asked.ref);
          break;
        }
        if (event.id === "layer.picker" && this.picker) void this.#pickerAction(this.picker, event.act, typeof event.value === "string" ? event.value : undefined);
        else if (event.id === "layer.prefs" && this.#settings.screen) this.#settings.action(event.act, typeof event.value === "string" ? event.value : undefined);
        break;
      }
      case "unknown": {
        // The SDK this is built on does not know the event yet: Tern switched a feature on or off.
        const raw = event.raw as { ev?: unknown; features?: unknown };
        if (raw.ev === "features" && Array.isArray(raw.features)) {
          this.#features = raw.features.map(String);
          this.schedule();
        }
        break;
      }
      case "select":
        if (event.id === "layer.prefs" && this.#settings.screen) this.#settings.screen.focus = event.item;
        break;
      case "change":
        if (event.id === "layer.prefs" && this.#settings.screen) void this.#settings.change(String(event.item), event.value);
        break;
      case "error":
        // Tern rejected an op, so its document and ours may differ: send the
        // whole view again, at most once a few seconds.
        if (Date.now() - this.#resyncAt > 3000) {
          this.#resyncAt = Date.now();
          this.main.reset();
          this.surface.render(null);
          this.focus = undefined;
        }
        if (process.env.CLAUDE_TSP_TRACE) {
          try {
            writeFileSync(process.env.CLAUDE_TSP_TRACE, `${new Date().toISOString()} TSP error ${JSON.stringify(event.raw)}\n`, { flag: "a" });
          } catch {
            /* tracing is best effort */
          }
        }
        break;
      default:
        break;
    }
  }

  // ───────────────────────────────────────────────────────────── keys

  async #onKey(pressed: Key): Promise<void> {
    // Tern's scripted sessions send Ctrl as Meta; `CLAUDE_TSP_META_AS_CTRL=1` lets a scenario drive the Ctrl shortcuts.
    const key = META_AS_CTRL && pressed.meta ? { ...pressed, ctrl: true, meta: false } : pressed;
    this.#keySeq += 1;
    if (process.env.CLAUDE_TSP_KEYLOG) appendFileSync(process.env.CLAUDE_TSP_KEYLOG, `${JSON.stringify(pressed)}\n`);
    if (this.keymap.action(key) === "app.clear") return this.#ctrlC();
    if (this.dials.effortUi) return this.dials.effortKey(key);
    // The Tape is Tern's to move through; a key that reaches here anyway only closes it.
    if (this.#agents.tapeOpen) return void (key.name === "escape" && this.#agents.closeTape());
    if (this.sheet) return this.#sheetKey(key);
    if (this.#settings.screen) return this.#settings.key(key);
    if (this.picker) return this.#pickerKey(this.picker, key);
    if (this.rewind.state) return this.rewind.key(this.rewind.state, key);
    if (this.field) return this.#fieldKey(this.field, key);
    if (this.questions[0]) return void this.#questionKey(this.questions[0], key);
    if (this.approvals[0] && this.#approvalKey(this.approvals[0], key)) return;
    return this.#composerKey(key);
  }

  async #ctrlC(): Promise<void> {
    const now = Date.now();
    if (this.dials.effortUi) {
      this.dials.effortUi = null;
      return;
    }
    if (this.#agents.closeTape()) return;
    if (this.sheet) return this.closeSheet();
    if (this.#settings.screen) {
      this.#settings.screen = null;
      return;
    }
    if (this.picker) return this.#closePicker();
    if (this.rewind.state) return this.rewind.close();
    if (this.field) return this.#closeField(null);
    if (this.questions[0]) return this.#finishQuestion(this.questions[0], false);
    if (this.approvals[0]) return this.#answerApproval(this.approvals[0], null);
    if (now - this.#lastCtrlC < 1500) return this.quit("user");
    this.#lastCtrlC = now;
    if (!this.editor.empty) {
      this.editor.remember(this.editor.expanded());
      this.editor.clear();
      this.attachments = [];
      this.completion = null;
    } else if (this.conv.busy || this.conv.shell || this.conv.retry) await this.interrupt();
    this.toast("Press Ctrl+C again to exit");
  }

  #approvalKey(approval: Approval, key: Key): boolean {
    const at = approval.choices.findIndex(choice => choice.id === approval.selected);
    if (key.ctrl && (key.name === "enter" || key.name === "q")) {
      this.#answerApproval(approval, approval.choices.find(choice => !choice.deny)?.id ?? null);
      return true;
    }
    if (key.ctrl && key.name === "o") {
      approval.expanded = !approval.expanded;
      return true;
    }
    if (key.shift && key.name === "tab") {
      // As in Claude Code: Shift+Tab on an edit takes "accept all edits".
      const edits = approval.choices.find(choice => /accept (all )?edits/i.test(choice.label));
      if (edits) {
        this.#answerApproval(approval, edits.id);
        return true;
      }
    }
    // While a draft is being typed the keys belong to the composer.
    if (!this.editor.empty) return false;
    switch (key.name) {
      case "up":
        approval.selected = approval.choices[Math.max(0, at - 1)]?.id ?? approval.selected;
        return true;
      case "down":
        approval.selected = approval.choices[Math.min(approval.choices.length - 1, at + 1)]?.id ?? approval.selected;
        return true;
      case "enter":
        this.#answerApproval(approval, approval.selected);
        return true;
      case "escape":
        this.#answerApproval(approval, null);
        return true;
      default:
        if (!key.ctrl && !key.alt && /^[1-9]$/.test(key.name)) {
          const choice = approval.choices[Number(key.name) - 1];
          if (choice) {
            this.#answerApproval(approval, choice.id);
            return true;
          }
        }
        return false;
    }
  }

  #fieldKey(field: Field, key: Key): void {
    const editor = field.editor;
    if (key.name === "escape") return this.#closeField(null);
    if (key.name === "enter") {
      if (field.multiline && !key.ctrl && !key.meta) editor.insert("\n");
      else this.#closeField(editor.text);
      return;
    }
    this.#textKey(editor, key, field.multiline);
  }

  /** The editing keys shared by the composer and dialogs; true when handled. */
  #textKey(editor: TextEditor, key: Key, multiline: boolean): boolean {
    switch (this.keymap.action(key)) {
      case "tui.editor.cursorLeft":
        editor.left();
        return true;
      case "tui.editor.cursorRight":
        editor.right();
        return true;
      case "tui.editor.cursorWordLeft":
        editor.left(false, true);
        return true;
      case "tui.editor.cursorWordRight":
        editor.right(false, true);
        return true;
      case "tui.editor.cursorLineStart":
        editor.home();
        return true;
      case "tui.editor.cursorLineEnd":
        editor.end();
        return true;
      case "tui.editor.deleteCharBackward":
        editor.backspace();
        return true;
      case "tui.editor.deleteCharForward":
        editor.deleteForward();
        return true;
      case "tui.editor.deleteWordBackward":
        editor.backspace(true);
        return true;
      case "tui.editor.deleteWordForward":
        editor.deleteForward(true);
        return true;
      case "tui.editor.deleteToLineStart":
        editor.killToStart();
        return true;
      case "tui.editor.deleteToLineEnd":
        editor.killToEnd();
        return true;
      case "tui.editor.yank":
        editor.yank();
        return true;
      case "tui.editor.undo":
        editor.undo();
        return true;
      case "tui.editor.redo":
        editor.redo();
        return true;
      case "tui.input.newLine":
        if (multiline) editor.insert("\n");
        return true;
      default:
        break;
    }
    // Shift extends the selection; these are not remapped.
    switch (key.name) {
      case "paste":
        if (key.text) editor.paste(multiline ? key.text : key.text.replace(/\s*\n\s*/g, " "));
        return true;
      case "left":
        editor.left(key.shift, key.ctrl || key.alt);
        return true;
      case "right":
        editor.right(key.shift, key.ctrl || key.alt);
        return true;
      case "home":
        if (key.ctrl) editor.moveTo(0, key.shift);
        else editor.home(key.shift);
        return true;
      case "end":
        if (key.ctrl) editor.moveTo(editor.text.length, key.shift);
        else editor.end(key.shift);
        return true;
      case "up":
        return editor.vertical(-1, key.shift);
      case "down":
        return editor.vertical(1, key.shift);
      default:
        break;
    }
    if (key.ctrl && key.shift && !key.alt && key.name === "a") {
      editor.selectAll();
      return true;
    }
    if (!key.ctrl && !key.alt && !key.meta && key.text) {
      editor.insert(key.text);
      return true;
    }
    return false;
  }

  async #composerKey(key: Key): Promise<void> {
    const editor = this.editor;
    const completion = this.completion;
    const plain = !key.ctrl && !key.alt && !key.meta;

    if (completion) {
      if (key.name === "up" || (key.ctrl && key.name === "p")) {
        completion.selected = (completion.selected - 1 + completion.items.length) % completion.items.length;
        return;
      }
      if (key.name === "down" || (key.ctrl && key.name === "n")) {
        completion.selected = (completion.selected + 1) % completion.items.length;
        return;
      }
      if (key.name === "tab" && !key.shift) return this.#acceptCompletion(completion.selected, false);
      if (key.name === "enter" && plain && !key.shift) return this.#acceptCompletion(completion.selected, true);
      if (key.name === "escape") {
        this.#completionDismissed = editor.text;
        this.completion = null;
        return;
      }
    }

    if (this.prefs.vimKeys) {
      // Outside Insert mode the arrows are Vim's motions; in it they stay the editor's.
      const arrows: Record<string, string> = { left: "h", right: "l", up: "k", down: "j", home: "0", end: "$", backspace: "h", space: " " };
      const insert = this.vim.mode === "insert";
      const typed = key.name === "escape" ? "escape" : plain ? (insert ? undefined : (arrows[key.name] ?? key.text)) : undefined;
      if (typed !== undefined && this.vim.key(typed)) {
        this.#updateCompletion();
        return;
      }
      // Normal mode never types: only Enter and the application's shortcuts pass.
      if (!insert && plain && key.text && key.name !== "enter") return;
    }
    const action = this.keymap.action(key);
    if (action && (await this.#run(action))) {
      this.#updateCompletion();
      return;
    }

    switch (key.name) {
      case "enter":
        // A trailing backslash continues the line, as in Claude Code.
        if (action === "tui.input.submit" && editor.cursor === editor.text.length && editor.text.endsWith("\\")) {
          editor.backspace();
          editor.insert("\n");
        } else if (action === "tui.input.submit") await this.submit();
        else if (action === "tui.input.newLine") editor.insert("\n");
        this.#updateCompletion();
        return;
      case "escape": {
        if (editor.selection()) return editor.moveTo(editor.cursor);
        // Esc twice on an empty draft opens the rewind page, as in Claude Code.
        const now = Date.now();
        if (editor.empty && !this.conv.busy && now - this.#lastEscape < 600) {
          this.#lastEscape = 0;
          await this.rewind.open();
        } else this.#lastEscape = now;
        return;
      }
      case "tab":
        if (key.shift) return;
        if (editor.empty && this.conv.suggestion && !this.conv.busy) editor.set(this.conv.suggestion);
        else if (!this.#openFileCompletion()) editor.insert("  ");
        return;
      case "up":
        if (plain && !key.shift && !editor.vertical(-1)) editor.recall(-1);
        else if (key.shift) editor.vertical(-1, true);
        this.#updateCompletion();
        return;
      case "down":
        if (plain && !key.shift && !editor.vertical(1)) editor.recall(1);
        else if (key.shift) editor.vertical(1, true);
        this.#updateCompletion();
        return;
      case "page_up":
      case "page_down":
        if (this.session.caps.features.includes("scroll")) this.surface.scroll("main", key.name === "page_up" ? "page-up" : "page-down");
        return;
      case "paste":
        if (key.text !== undefined) this.#paste(key.text);
        this.#updateCompletion();
        return;
      default:
        break;
    }
    if (this.#textKey(editor, key, true)) this.#updateCompletion();
  }

  /** Runs a bound action from the composer; false when it does not apply now, so the key types as usual. */
  async #run(action: Action): Promise<boolean> {
    const editor = this.editor;
    switch (action) {
      case "app.interrupt":
        if (!this.conv.busy && !this.conv.shell && !this.conv.retry) return false;
        await this.interrupt();
        return true;
      case "app.exit":
        if (!editor.empty || this.conv.busy) return false;
        await this.quit("user");
        return true;
      case "app.editor.external":
        await this.#externalEditor();
        return true;
      case "app.clipboard.pasteImage":
        this.#pasteClipboard();
        return true;
      case "app.session.new":
        await this.sessions.startNew();
        return true;
      case "app.session.tree":
        this.sessions.pickTree();
        return true;
      case "app.session.fork":
        this.sessions.pickFork();
        return true;
      case "app.session.resume":
        this.sessions.pick();
        return true;
      case "app.model.select":
        this.dials.pickModel();
        return true;
      case "app.model.cycleForward":
        await this.dials.cycleModel();
        return true;
      case "app.mode.cycle":
        await this.dials.cycleMode();
        return true;
      case "app.thinking.cycle":
        await this.dials.cycleEffort();
        return true;
      case "app.effort.increase":
      case "app.effort.decrease": {
        // As in Claude Code: one step up or down, stopping at the ends.
        const levels = this.levels();
        const next = levels[levels.indexOf(this.conv.effort) + (action === "app.effort.increase" ? 1 : -1)];
        if (levels.length < 2) this.toast(`${this.modelName()} has no effort levels`, "warning");
        else if (next) await this.dials.setEffort(next);
        return true;
      }
      case "app.fast.toggle":
        if (this.remote.some(command => command.name === "fast")) this.sendCommand("/fast");
        else this.toast("Fast mode is not available for this model or account", "warning");
        return true;
      case "app.agents.pane":
        this.#agents.togglePane();
        return true;
      case "app.agents.tray":
        // Tern takes two Up in a row for this, on an empty draft; here the first Up brings back the last message.
        if (!this.#has("tray") || !this.#agents.focusTray()) this.toast("Nothing is running in the background");
        return true;
      case "app.agents.kill":
        await this.#agents.killAll();
        return true;
      case "app.thinking.switch":
        await this.dials.setThinking(this.thinkingOff);
        return true;
      case "app.thinking.toggle":
        this.prefs.hideThinking = !this.prefs.hideThinking;
        this.foldRev += 1;
        this.prefs.save();
        this.toast(this.prefs.hideThinking ? "Thinking hidden" : "Thinking shown");
        return true;
      case "app.tasks.toggle":
        this.prefs.showTasks = !this.prefs.showTasks;
        this.prefs.save();
        this.toast(this.prefs.showTasks ? "Task list shown" : "Task list hidden");
        return true;
      case "app.background":
        await this.#background();
        return true;
      case "app.stash":
        this.#toggleStash();
        return true;
      case "app.tools.expand":
        this.prefs.expandAll = !this.prefs.expandAll;
        this.fold.clear();
        this.foldRev += 1;
        this.prefs.save();
        this.toast(this.prefs.expandAll ? "Expanded every block" : "Collapsed to defaults");
        return true;
      case "app.message.copy":
        this.copy(this.conv.lastAnswer(), "Answer");
        return true;
      case "app.message.followUp":
        await this.#followUp();
        return true;
      case "app.message.dequeue":
        await this.#dequeue();
        return true;
      case "app.history.search":
        this.#browse.history();
        return true;
      case "app.retry":
        await this.#retry();
        return true;
      case "app.settings":
        this.#settings.open();
        return true;
      default:
        return false;
    }
  }

  /** Ctrl+S: sets the draft aside, or brings the one set aside back. */
  #toggleStash(): void {
    if (this.#stash && this.editor.empty && !this.attachments.length) {
      this.editor.set(this.#stash.text);
      this.attachments = this.#stash.attachments;
      this.#stash = null;
      this.toast("Draft restored");
    } else if (!this.editor.empty || this.attachments.length) {
      this.#stash = { text: this.editor.expanded(), attachments: this.attachments };
      this.editor.clear();
      this.attachments = [];
      this.toast("Draft set aside: Ctrl+S brings it back");
    } else this.toast("Nothing to set aside", "warning");
  }

  // ───────────────────────────────────────────────────────────── completion

  commands(): Command[] {
    const conv = this.conv;
    const percent = (): string => (conv.contextWindow ? `${Math.round((conv.contextTokens / conv.contextWindow) * 100)}%` : "");
    const local: Command[] = [
      { name: "model", description: "Switch model for this session", icon: "model", value: () => this.modelName(), run: args => this.dials.pickModel(args) },
      { name: "effort", description: "Set how hard the model thinks", icon: "gauge", value: () => conv.effort, run: args => this.dials.setEffort(args) },
      { name: "thinking", description: "Turn extended thinking on or off for this session", icon: "gauge", value: () => (this.thinkingOff ? "off" : "on"), hint: "[on|off]", run: args => this.dials.setThinking(args.trim() ? /^(on|true|1)$/i.test(args.trim()) : this.thinkingOff) },
      { name: "mode", description: "Set the permission mode: ask, accept edits, plan, auto", icon: "shield", value: () => MODES[conv.permissionMode]?.label ?? conv.permissionMode, run: args => this.dials.setModeArg(args) },
      { name: "plan", description: "Plan mode: Claude explores and proposes before it changes anything", icon: "plan", run: args => this.dials.plan(args) },
      { name: "resume", description: "Resume a different session", icon: "history", run: args => this.sessions.pick(args) },
      { name: "continue", description: "Resume the most recent session of this folder", icon: "history", run: () => this.sessions.continueLast() },
      { name: "new", description: "Start a new conversation (the current one stays on disk)", icon: "plus", run: () => this.sessions.startNew() },
      { name: "clear", description: "Start a new conversation (the current one stays on disk)", icon: "eraser", run: () => this.sessions.startNew() },
      { name: "rewind", description: "Go back to an earlier message and restore the files", icon: "rewind", run: () => this.rewind.open() },
      { name: "fork", description: "Start a new session from an earlier message", icon: "branch", run: () => this.sessions.pickFork() },
      { name: "tree", description: "Jump to any point of this session, on any branch", icon: "branch", run: () => this.sessions.pickTree() },
      { name: "branch", description: "Copy this conversation into a new session", icon: "copy", run: () => this.sessions.branch() },
      { name: "context", description: "Show what fills the context window", icon: "context", value: percent, run: () => this.#info.context() },
      { name: "usage", description: "Show your plan's usage limits and what uses them", icon: "gauge", run: () => this.#info.usage() },
      { name: "cost", description: "Show what this session has cost", icon: "info", value: () => money(conv.cost), run: () => this.#info.session() },
      { name: "status", description: "Show the session, account, model and version", icon: "info", run: () => this.#info.session() },
      { name: "rename", description: "Name this session", icon: "edit", value: () => conv.sessionName, hint: "[name]", run: args => this.sessions.rename(args) },
      { name: "agents", description: "Show this session's subagents and the agent types available", icon: "users", value: () => (conv.agents().length ? String(conv.agents().length) : ""), run: () => this.#agents.pick() },
      { name: "tasks", description: "Show background work and stop it", icon: "list", value: () => (this.#agents.backgroundCount() ? String(this.#agents.backgroundCount()) : ""), run: () => this.#agents.pickBackground() },
      { name: "todos", description: "Show the task list", icon: "list", run: () => this.#browse.todos() },
      { name: "mcp", description: "Show MCP servers; reconnect or switch them off", icon: "plug", value: () => (this.mcp.length ? String(this.mcp.length) : ""), run: () => this.config.mcp() },
      { name: "permissions", description: "Show the allow, ask and deny rules in force", icon: "shield", run: () => this.config.permissions() },
      { name: "skills", description: "Browse the skills and commands Claude can run", icon: "sparkles", run: () => this.#info.skills() },
      { name: "output-style", description: "Choose how Claude writes its replies", icon: "edit", value: () => this.outputStyle, run: args => this.config.outputStyle(args) },
      { name: "add-dir", description: "Let Claude work in another folder too", icon: "folder", hint: "<path>", run: args => this.sessions.addDir(args) },
      { name: "outline", description: "Jump to a message or tool call in the transcript", icon: "list", run: () => this.#browse.outline() },
      { name: "copy", description: "Copy a message from this session", icon: "copy", run: () => this.#browse.copy() },
      { name: "export", description: "Save this conversation as Markdown", icon: "export", hint: "[file]", run: args => this.#browse.export(args) },
      { name: "inspect", description: "Open the last shell command in the inspector and replay its run", icon: "terminal", run: () => this.#inspectLast() },
      { name: "ide", description: "Connect to an IDE running the Claude Code extension", icon: "plug", run: () => this.config.ide() },
      { name: "keybindings", description: "Edit this surface's key bindings", icon: "keyboard", run: () => this.#info.editKeys() },
      { name: "terminal-setup", description: "Shift+Enter for a new line (nothing to install in Tern)", icon: "keyboard", run: () => this.toast("Tern already sends Shift+Enter as a new line: nothing to set up") },
      { name: "trace", description: "Trace Claude's Bash calls so their runs can be replayed step by step", icon: "terminal", value: () => (this.prefs.traceCalls ? "on" : "off"), run: () => void this.#settings.change("trace-calls", !this.prefs.traceCalls) },
      { name: "btw", description: "Ask a side question without adding it to the conversation", icon: "message", hint: "<question>", run: args => this.#browse.sideQuestion(args) },
      { name: "attach", description: "Attach an image to the next message", icon: "image", hint: "<image path>", run: args => this.#attachPath(args) },
      { name: "retry", description: "Send the last message again", icon: "refresh", run: () => this.#retry() },
      { name: "config", description: "Open settings", icon: "settings", run: () => this.#settings.open() },
      { name: "settings", description: "Open settings", icon: "settings", run: () => this.#settings.open() },
      { name: "vim", description: "Turn Vim keys in the composer on or off", icon: "keyboard", value: () => (this.prefs.vimKeys ? "on" : "off"), run: () => void this.#settings.change("vim-keys", !this.prefs.vimKeys) },
      { name: "theme", description: "The surface follows Tern's theme; this picks the accent", icon: "appearance", value: () => (this.prefs.clay ? "Claude" : "Tern"), run: () => void this.#settings.change("clay", !this.prefs.clay) },
      { name: "doctor", description: "Check the health of the Claude Code installation", icon: "info", run: () => this.#info.doctor() },
      { name: "sandbox", description: "Choose how commands are sandboxed", icon: "shield", run: () => this.config.sandbox() },
      // claude-pi runs with Claude Code's non-essential traffic off: remote control and feedback reports are not offered there.
      ...(PROFILE.pi
        ? []
        : ([
          { name: "remote-control", description: "Continue this session from claude.ai or the mobile app", icon: "plug", hint: "[name|off]", value: () => (this.#handoff.remoteLink ? "on" : ""), run: args => void this.#handoff.remoteControl(args) },
          { name: "feedback", description: "Send feedback about Claude Code", icon: "info", hint: "[report]", run: args => void this.#info.feedback(args) },
          { name: "bug", description: "Send feedback about Claude Code", icon: "info", hint: "[report]", run: args => void this.#info.feedback(args) },
          ] as Command[])),
      { name: "release-notes", description: "Show Claude Code's release notes", icon: "info", run: () => this.#info.releaseNotes() },
      { name: "update", description: "Update claude-tsp, this Tern surface (not Claude Code): see what a newer release changes and install it", icon: "download", value: () => (this.update.offer() ? `${this.update.offer()!.version} available` : VERSION), run: () => void this.update.show() },
      { name: "stats", description: "Show your usage statistics", icon: "gauge", run: () => this.#info.stats() },
      { name: "upgrade", description: "Upgrade your plan", icon: "key", run: () => this.#info.upgrade() },
      { name: "background", description: "Send this session to the background and start a new one here", icon: "list", run: () => void this.#handoff.background() },
      { name: "bg", description: "Send this session to the background and start a new one here", icon: "list", run: () => void this.#handoff.background() },
      { name: "subtask", description: "Send a subagent off with your full context; its result comes back here", icon: "list", hint: "<task>", value: () => (this.#handoff.subtasks ? `${this.#handoff.subtasks} running` : ""), run: args => void this.#handoff.subtask(args) },
      { name: "stop-all", description: "Stop every subagent and background task", icon: "list", run: () => this.#agents.killAll() },
      { name: "workflows", description: "Browse running and completed workflows", icon: "list", run: () => this.#agents.pickWorkflows() },
      { name: "rate-limit-options", description: "Manage usage limits and upgrade options", icon: "gauge", run: () => void this.#info.limitOptions() },
      { name: "pro-trial-expired", description: "Options when a plan's Claude Code trial has ended", icon: "gauge", run: () => void this.#info.limitOptions() },
      { name: "setup-bedrock", description: "Configure Amazon Bedrock authentication, region and model pin", icon: "key", run: () => void this.#setup.provider("bedrock") },
      { name: "setup-vertex", description: "Configure Google Vertex AI project, region and model pin", icon: "key", run: () => void this.#setup.provider("vertex") },
      ...(PROFILE.pi ? [] : ([{ name: "teleport", description: "Resume a cloud session from claude.ai, or send this one to the cloud", icon: "history", hint: "[session]", run: (args: string) => void this.#handoff.teleport(args) }] as Command[])),
      { name: "diff", description: "Show the uncommitted changes of this folder", icon: "diff", run: () => this.#browse.diff() },
      { name: "cd", description: "Move this session to a new working directory", icon: "folder", hint: "<folder>", run: args => void this.sessions.changeDir(args) },
      { name: "install-slack-app", description: "Install the Claude Slack app", icon: "plug", run: () => this.#info.slackApp() },
      { name: "mobile", description: "Get the Claude mobile app", icon: "plug", run: () => this.#info.mobileApp() },
      { name: "ios", description: "Get the Claude mobile app", icon: "plug", run: () => this.#info.mobileApp() },
      { name: "android", description: "Get the Claude mobile app", icon: "plug", run: () => this.#info.mobileApp() },
      { name: "stickers", description: "Order Claude Code stickers", icon: "info", run: () => this.#info.stickers() },
      { name: "radio", description: "Listen to Claude FM lo-fi radio", icon: "info", run: () => this.#info.radio() },
      { name: "privacy-settings", description: "View and change your privacy settings", icon: "shield", run: () => this.#info.privacy() },
      { name: "install-github-app", description: "Set up Claude GitHub Actions for a repository", icon: "plug", run: () => void this.#setup.githubApp() },
      { name: "hooks", description: "Show the hooks configured for this session", icon: "plug", run: () => this.config.hooks() },
      { name: "widgets", description: "Press a button or open a pane that a plugin drew", icon: "plug", run: () => this.#pickWidgets() },
      { name: "memory", description: "Open Claude's memory files (CLAUDE.md) in your editor", icon: "file", run: () => this.config.memory() },
      { name: "plugin", description: "Show plugins; enable or disable them", icon: "package", value: () => (this.plugins.length ? String(this.plugins.length) : ""), run: () => this.#marketplace.pick() },
      { name: "statusline", description: "Draw Claude Code's configured status line among the composer's facts", icon: "info", value: () => (this.prefs.statusLine ? "on" : "off"), run: () => void this.#settings.change("status-line", !this.prefs.statusLine) },
      { name: "login", description: "Sign in to your Anthropic account", icon: "key", hint: "[--console|--sso]", run: args => this.#login(args) },
      { name: "logout", description: "Sign out of your Anthropic account", icon: "key", run: () => this.#logout() },
      { name: "tui", description: "Open this session in Claude Code's own terminal UI, then return here", icon: "terminal", hint: "[/command]", run: args => this.tui(args) },
      { name: "hotkeys", description: "Show keyboard shortcuts", icon: "keyboard", run: () => this.#info.hotkeys() },
      { name: "help", description: "Show keyboard shortcuts and commands", icon: "help", run: () => this.#info.hotkeys() },
      { name: "exit", description: `Exit ${PROFILE.name}`, icon: "x", run: () => this.quit("user") },
      { name: "quit", description: `Exit ${PROFILE.name}`, icon: "x", run: () => this.quit("user") },
    ];
    const names = new Set(local.map(command => command.name));
    const remote = this.remote.filter(command => !names.has(command.name) && !command.name.startsWith("__"));
    for (const command of remote) names.add(command.name);
    const tui: Command[] = Object.entries(TUI_COMMANDS)
      .filter(([name]) => !names.has(name))
      .map(([name, description]) => ({ name, description: `${description} (opens Claude Code's terminal UI)`, icon: "terminal", run: (args: string) => this.tui(`/${name}${args ? ` ${args}` : ""}`) }));
    return [...local, ...remote, ...tui];
  }

  /** Opens, refreshes or closes the popup to match the draft at the caret. */
  #updateCompletion(): void {
    const text = this.editor.text;
    if (text === this.#completionDismissed) return;
    this.#completionDismissed = "";
    const keep = this.completion?.items[this.completion.selected]?.id;
    let next: CompletionState | null = null;
    if (/^\/[^\s]*$/.test(text) && this.editor.cursor === text.length) {
      const query = text.slice(1);
      // A name typed in full comes first, then the names that start with what was typed: `/update` is never `/update-config`.
      const order = (name: string): number => (name === query ? 2 : name.startsWith(query) ? 1 : 0);
      const ranked = rank(query, this.commands(), command => command.name).sort((a, b) => order(b.item.name) - order(a.item.name));
      const items = ranked.slice(0, 100).map(({ item }) => ({
        id: item.name,
        label: item.hint ? `${item.name} ${item.hint}` : item.name,
        mark: item.name.startsWith(query) ? query.length : 0,
        detail: item.description,
        value: item.value?.() || undefined,
        icon: item.icon,
      }));
      if (items.length) next = { kind: "command", from: 0, items, selected: 0 };
    } else {
      const before = text.slice(0, this.editor.cursor);
      const match = before.match(/(?:^|\s)@([^\s@]*)$/);
      if (match) {
        const query = match[1] ?? "";
        const from = before.length - query.length - 1;
        const files = this.files.list(() => {
          this.#updateCompletion();
          this.schedule();
        });
        const ranked = rank(query, files, file => file).slice(0, 50);
        const items = ranked.map(({ item }) => ({ id: item, label: item, icon: item.endsWith("/") ? "folder" : "file" }));
        if (items.length) next = { kind: "file", from, items, selected: 0 };
      }
    }
    if (next && keep) {
      const at = next.items.findIndex(item => item.id === keep);
      if (at > 0 && this.completion?.selected !== 0) next.selected = at;
    }
    this.completion = next;
  }

  /** Tab on a path-like word with no popup: open file completion for it. */
  #openFileCompletion(): boolean {
    const before = this.editor.text.slice(0, this.editor.cursor);
    const match = before.match(/(?:^|\s)@([^\s@]*)$/);
    if (!match) return false;
    this.#updateCompletion();
    return true;
  }

  #acceptCompletion(index: number, run: boolean): void {
    const completion = this.completion;
    const item = completion?.items[index];
    if (!completion || !item) return;
    const editor = this.editor;
    if (completion.kind === "command") {
      const command = this.commands().find(entry => entry.name === item.id);
      this.completion = null;
      editor.set(`/${item.id} `);
      // Enter on a command that needs nothing more runs it at once.
      // Enter runs it at once, unless it is one of ours that cannot run without an argument (Tab only completes).
      if (run && command && !(command.run && /^</.test(command.hint ?? ""))) void this.submit();
      return;
    }
    const directory = item.id.endsWith("/");
    editor.splice(completion.from, editor.cursor, `@${item.id}${directory ? "" : " "}`);
    this.completion = null;
    if (directory) this.#updateCompletion();
    this.schedule();
  }

  // ───────────────────────────────────────────────────────────── prompts

  /** The content of a user message: its text, then its images. */
  #content(text: string, images: Image[]): string | Record<string, any>[] {
    if (!images.length) return text;
    return [...(text ? [{ type: "text", text }] : []), ...images.map(image => ({ type: "image", source: { type: "base64", media_type: image.mimeType, data: image.data } }))];
  }

  async submit(explicit?: string, priority: Queued["priority"] = this.prefs.steer): Promise<void> {
    const editor = this.editor;
    const text = (explicit ?? editor.expanded()).trim();
    const images = this.attachments;
    if (!text && !images.length) return;
    if (this.#starting) {
      // Sent too early is not sent in vain: it goes as soon as Claude Code is ready, as it then stands in the draft.
      if (explicit !== undefined) editor.set(text);
      if (!this.#heldSend) this.toast(`${PROFILE.name} is still starting: this is sent as soon as it is ready`);
      this.#heldSend = { priority };
      return;
    }
    if (this.cc?.exited) {
      if (explicit !== undefined) editor.set(text);
      // What is sent to a process that went down brings it back, and goes to it once it is ready.
      if (this.#storedPath()) {
        this.#heldSend = { priority };
        void this.#revive(`${PROFILE.name} is not running`);
      } else this.toast(`${PROFILE.name} is not running: /new starts it again`, "warning");
      return;
    }
    if (explicit === undefined) {
      editor.remember(editor.text);
      editor.clear();
    }
    this.completion = null;
    this.#completionDismissed = "";
    if (text.startsWith("/") && !text.startsWith("//")) {
      const [, name = "", args = ""] = text.match(/^\/(\S*)\s*([\s\S]*)$/) ?? [];
      const command = this.commands().find(entry => entry.name === name);
      if (command?.run) {
        await command.run(args.trim());
        return;
      }
      // Anything else is Claude Code's: a built-in, a skill, a plugin's command.
      this.attachments = [];
      return this.sendCommand(text);
    }
    if (text.startsWith("!")) {
      const excluded = text.startsWith("!!");
      const command = text.slice(excluded ? 2 : 1).trim();
      if (command) return this.#shell(command, excluded);
      return;
    }
    this.attachments = [];
    this.#banner.dismissed = true;
    if (this.conv.busy) {
      const queued = this.conv.enqueue(text, images, priority);
      this.cc.user(this.#content(text, images), { uuid: queued.uuid, priority });
      return;
    }
    const item = this.conv.addUser(text, images);
    this.#interrupted = false;
    this.conv.busy = true;
    this.conv.runStartedAt = Date.now();
    this.conv.suggestion = "";
    this.cc.user(this.#content(text, images), { uuid: item.uuid });
  }

  /** Sends a slash command for Claude Code to run; its echo is the user's row. */
  sendCommand(text: string): void {
    if (this.conv.busy) {
      this.toast("Wait for Claude to finish, or stop it, before running a command", "warning");
      this.editor.set(text);
      return;
    }
    const item = this.conv.addUser(text);
    this.cc.user(text, { uuid: item.uuid });
  }

  async #followUp(): Promise<void> {
    if (!this.editor.expanded().trim() && !this.attachments.length) return;
    if (!this.conv.busy) return this.submit();
    await this.submit(undefined, "later");
    this.toast("Queued for after the current turn");
  }

  /** Takes the queued messages back into the composer. */
  async #dequeue(): Promise<void> {
    const queued = [...this.conv.queue];
    if (!queued.length) {
      this.toast("No queued messages to restore");
      return;
    }
    const kept: Queued[] = [];
    for (const entry of queued) {
      try {
        const result = await this.cc.request("cancel_async_message", { message_uuid: entry.uuid }, 8000);
        if (result?.cancelled === false) continue;
        kept.push(entry);
      } catch {
        /* already taken */
      }
    }
    this.conv.queue = this.conv.queue.filter(entry => !kept.includes(entry));
    if (kept.length) {
      this.editor.set([this.editor.text, ...kept.map(entry => entry.text)].filter(Boolean).join("\n\n"));
      for (const entry of kept) for (const image of entry.images) this.attachments.push({ ...image, name: "image" });
      this.toast("Restored queued messages to the editor");
    } else this.toast("Claude had already taken them", "warning");
    this.conv.touch();
  }

  /** `!command`: runs in the user's shell; its output is shared with Claude unless it was `!!`. */
  async #shell(command: string, excluded: boolean): Promise<void> {
    if (this.conv.shell) {
      this.toast("A command is already running", "warning");
      return;
    }
    const item = this.conv.startShell(command, excluded);
    let stdout = "";
    let stderr = "";
    const cap = 2_000_000;
    const done = (code: number | null, cancelled: boolean, error?: string): void => {
      this.#shellChild = null;
      this.conv.finishShell(item, code, cancelled, error);
      if (!excluded && !this.cc.exited) {
        // The same record Claude Code keeps of a `!command`, sent without starting a turn.
        const uuid = randomUUID();
        this.conv.silence(uuid);
        const clip = (text: string): string => (text.length > 30_000 ? `${text.slice(0, 30_000)}\n… (truncated)` : text);
        this.cc.user(`<bash-input>${command}</bash-input>\n<bash-stdout>${clip(stdout)}</bash-stdout><bash-stderr>${clip(stderr)}${code ? `\nExit code ${code}` : ""}</bash-stderr>`, { uuid, shouldQuery: false });
      }
      this.schedule();
    };
    // Your own commands are always traced when bash can: nothing asks permission for them.
    const file = usesTracing(command) ? "" : traceFile();
    const finish = done;
    const done_ = (code: number | null, cancelled: boolean, error?: string): void => {
      const trace = file ? takeTrace(file) : null;
      if (trace) item.details = { ...(item.details ?? {}), trace };
      finish(code, cancelled, error);
    };
    try {
      const child = spawn(file ? "bash" : process.env.SHELL || "bash", ["-c", file ? traced(command, file) : command], { cwd: this.cwd, stdio: ["ignore", "pipe", "pipe"], detached: true, env: { ...process.env, CLAUDECODE: "1", TERM: "dumb" } });
      this.#shellChild = child;
      const take = (which: "out" | "err") => (chunk: Buffer): void => {
        const text = chunk.toString("utf8");
        if (which === "out") stdout = (stdout + text).slice(-cap);
        else stderr = (stderr + text).slice(-cap);
        item.output = ((item.output || "") + text).slice(-cap);
        this.conv.bump(item);
        this.schedule();
      };
      child.stdout!.on("data", take("out"));
      child.stderr!.on("data", take("err"));
      child.on("error", error => done_(null, false, error.message));
      child.on("close", (code, signal) => done_(code, Boolean(signal)));
    } catch (error) {
      done_(null, false, (error as Error).message);
    }
  }

  async interrupt(): Promise<void> {
    if (this.conv.shell && this.#shellChild?.pid) {
      try {
        process.kill(-this.#shellChild.pid, "SIGTERM");
      } catch {
        this.#shellChild.kill("SIGTERM");
      }
      return;
    }
    if (!this.conv.busy && !this.conv.retry && !this.conv.compacting) return;
    this.#interrupted = true;
    try {
      await this.cc.request("interrupt", {}, 8000);
    } catch (error) {
      this.toast(`Could not stop: ${(error as Error).message}`, "error");
    }
  }

  /** Ctrl+B: sends what runs in the foreground (a command, a subagent) to the background. */
  async #background(): Promise<void> {
    if (!this.conv.busy) {
      if (this.#agents.backgroundCount()) this.#agents.pickBackground();
      else this.toast("Nothing is running", "warning");
      return;
    }
    try {
      await this.cc.request("background_tasks", {}, 8000);
      this.toast("Sent to the background");
    } catch (error) {
      this.toast(firstLine((error as Error).message, 160), "error");
    }
  }

  async stopTask(taskId: string, what: string): Promise<void> {
    if (!taskId) return;
    try {
      await this.cc.request("stop_task", { task_id: taskId }, 8000);
      this.toast(`Stopped ${what}`);
    } catch (error) {
      this.toast(`Could not stop ${what}: ${firstLine((error as Error).message, 120)}`, "error");
    }
  }

  /** Sends the last user message again, replacing a failed answer. */
  async #retry(): Promise<void> {
    if (this.conv.busy) return;
    const last = [...this.conv.items].reverse().find(item => item.kind === "user");
    if (!last) {
      this.toast("Nothing to retry", "warning");
      return;
    }
    for (const item of [...this.conv.items]) if (item.kind === "error") this.conv.remove(item);
    await this.submit(last.text);
  }

  #paste(text: string): void {
    const trimmed = text.trim();
    // A pasted image path (a file dropped on the pane) attaches the image.
    if (trimmed && !trimmed.includes("\n") && isImagePath(trimmed)) {
      this.#attachImage(readImageFile(trimmed.replace(/^['"]|['"]$/g, "")));
      return;
    }
    if (!text) return this.#pasteClipboard();
    this.editor.paste(text);
  }

  #attachImage(image: Attachment | null): boolean {
    if (!image) return false;
    if (this.attachments.length >= 8) {
      this.toast("At most 8 images per message", "warning");
      return true;
    }
    this.attachments.push(image);
    return true;
  }

  #pasteClipboard(): void {
    if (this.#attachImage(readClipboardImage())) return;
    for (const path of readClipboardFilePaths()) if (isImagePath(path) && this.#attachImage(readImageFile(path))) return;
    const text = readClipboardText();
    if (!text) {
      this.toast("The clipboard has no image or text", "warning");
      return;
    }
    if (isImagePath(text.trim()) && this.#attachImage(readImageFile(text.trim()))) return;
    this.editor.paste(text);
  }

  #attachPath(args: string): void {
    const raw = args.trim().replace(/^['"]|['"]$/g, "");
    if (!raw) {
      this.toast("Usage: /attach <image path>", "warning");
      return;
    }
    const path = raw.startsWith("~/") ? join(homedir(), raw.slice(2)) : isAbsolute(raw) ? raw : resolve(this.cwd, raw);
    if (!this.#attachImage(readImageFile(path))) this.toast(`Not a readable image: ${raw}`, "error");
  }

  /** Opens a file in the user's editor in this pane; false when there is no editor to run. */
  async editFile(path: string): Promise<boolean> {
    const command = process.env.VISUAL || process.env.EDITOR || ["nano", "vim", "vi"].find(name => (process.env.PATH ?? "").split(":").some(dir => dir && existsSync(join(dir, name))));
    if (!command) {
      this.toast(`Set $EDITOR to edit ${showPath(path, this.cwd)} from here`, "warning");
      return false;
    }
    const [bin, ...rest] = command.split(" ").filter(Boolean);
    try {
      await this.external(bin!, [...rest, path]);
      return true;
    } catch (error) {
      this.toast(`Could not run ${command}: ${(error as Error).message}`, "error");
      return false;
    }
  }

  /**
   * Hands the pane to another program and takes it back when it exits.
   *
   * The surface is closed with its transcript kept, so Tern gives the pane
   * back to the grid, and this process stops reading the tty so the child has
   * it alone. Afterwards the surface is adopted again: the transcript is
   * still there, and the dock is drawn anew.
   */
  async external(bin: string, args: string[], env: Record<string, string> = {}, note = ""): Promise<void> {
    const adopt = this.session.caps.features.includes("adopt");
    this.#handedOver = true;
    this.#signals.release();
    if (adopt) await this.surface.close({ keep: true });
    else this.surface.suspend();
    process.stdin.setRawMode?.(false);
    process.stdin.pause();
    if (note) process.stdout.write(`${note}\n`);
    await terminal.flushed(2000);
    terminal.hold();
    try {
      await new Promise<void>((done, fail) => {
        const child = spawn(bin, args, { stdio: "inherit", cwd: this.cwd, env: { ...process.env, ...env } });
        child.on("error", fail);
        child.on("exit", () => done());
      });
    } finally {
      terminal.free();
      process.stdin.setRawMode?.(true);
      process.stdin.resume();
      // The child may have switched bracketed paste off on its way out.
      process.stdout.write("\x1b[?2004h");
      this.#handedOver = false;
      if (adopt) this.surface = this.session.open({ ...SURFACE, adopt: true });
      else this.surface.resume();
      this.applyStyles();
      this.main.reset();
      this.focus = undefined;
      this.schedule();
    }
  }

  /** Edits the draft in `$VISUAL`/`$EDITOR`. */
  async #externalEditor(): Promise<void> {
    const command = process.env.VISUAL || process.env.EDITOR;
    if (!command) {
      this.toast("Set $VISUAL or $EDITOR to edit the draft in your editor", "warning");
      return;
    }
    const path = join(stateDir(), `draft-${process.pid}.md`);
    const [bin, ...rest] = command.split(" ").filter(Boolean);
    try {
      writeFileSync(path, this.editor.expanded(), { mode: 0o600 });
      await this.external(bin!, [...rest, path]);
      this.editor.set(readFileSync(path, "utf8").replace(/\n$/, ""));
    } catch (error) {
      this.toast(`Could not run ${command}: ${(error as Error).message}`, "error");
    } finally {
      rmSync(path, { force: true });
    }
  }

  /**
   * What only Claude Code's own terminal UI can do (signing in, the plugin
   * manager, the hook and memory editors): this session is handed to it, on
   * the same conversation, and taken back when it exits.
   */
  async tui(args: string): Promise<void> {
    if (this.conv.busy) {
      this.toast("Wait for Claude to finish, or stop it, first", "warning");
      return;
    }
    const sessionId = this.conv.sessionId;
    const stored = sessionId && existsSync(sessionFile(this.cwd, sessionId));
    const state: SpawnState = { model: this.modelValue || null, permissionMode: this.conv.permissionMode, effort: this.conv.effort || null, ...(stored ? { resume: sessionId } : {}) };
    this.swapping = true;
    this.#denyAll();
    try {
      await this.cc.stop();
      await this.external(stockPath(), [...spawnArgs(this.launch, state), ...(args.trim() ? [args.trim()] : [])], {}, `claude-tsp: Claude Code's own UI has this session now. /exit returns here.`);
    } catch (error) {
      this.toast(`Could not open Claude Code: ${(error as Error).message}`, "error");
    } finally {
      this.swapping = false;
    }
    // The terminal UI may have gone on in this session or started another: take up the newest.
    const latest = latestSession(this.cwd);
    const resume = latest && (!stored || latest.mtime >= Date.now() - 6 * 3600_000) ? latest.id : stored ? sessionId : null;
    await this.start(resume ? { ...state, resume } : { ...state, resume: null, sessionId: randomUUID() }, resume ? sessionFile(this.cwd, resume) : null);
  }

  /**
   * `/login`: Claude Code's own sign-in (`claude auth login`), drawn here. It
   * prints the page to open and waits for the code that page gives; the
   * session's process is started again afterwards so it uses the new sign-in.
   */
  async #login(args: string): Promise<void> {
    if (this.conv.busy) {
      this.toast("Wait for Claude to finish, or stop it, before signing in", "warning");
      return;
    }
    const flags = args.split(/\s+/).filter(flag => ["--console", "--claudeai", "--sso"].includes(flag));
    const child = spawn(stockPath(), ["auth", "login", ...flags], { cwd: this.cwd, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, NO_COLOR: "1" } });
    let output = "";
    let asked = false;
    let finished = false;
    const done = new Promise<number | null>(resolve => {
      child.on("error", () => resolve(null));
      child.on("exit", code => resolve(code));
    });
    child.stdin.on("error", () => undefined);
    const take = (chunk: Buffer): void => {
      output += chunk.toString("utf8");
      const url = output.match(/https:\/\/[^\s\x07\x1b]+oauth[^\s\x07\x1b]*/)?.[0];
      if (!url || asked) return;
      asked = true;
      process.stdout.write(`\x1b]52;c;${Buffer.from(url, "utf8").toString("base64")}\x07`);
      this.openField({
        title: "Sign in to Claude",
        detail: "Open the page below (it is also on your clipboard), sign in, and paste the code it gives you here.",
        link: url,
        placeholder: "Paste the code",
        multiline: false,
        text: "",
        done: value => {
          if (finished) return;
          if (value === null || !value.trim()) {
            child.kill("SIGTERM");
            this.toast("Sign-in cancelled");
            return;
          }
          child.stdin.write(`${value.trim()}\n`);
          this.toast("Checking the code…");
        },
      });
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    const code = await done;
    finished = true;
    if (this.field?.title === "Sign in to Claude") this.field = null;
    if (code === 0) {
      this.toast("Signed in", "success");
      const id = this.conv.sessionId;
      const stored = id && existsSync(sessionFile(this.cwd, id));
      await this.restart(stored ? { resume: id } : { sessionId: randomUUID() }, stored ? sessionFile(this.cwd, id) : null);
    } else if (code !== null && asked) {
      // eslint-disable-next-line no-control-regex
      const reason = output.replace(/\x1b\][^\x07]*\x07|\x1b\[[0-9;]*[a-zA-Z]/g, "").split("\n").map(line => line.trim()).filter(line => line && !/^(Opening browser|If the browser|Paste code)/.test(line)).at(-1);
      if (reason) this.toast(`Sign-in failed: ${firstLine(reason, 200)}`, "error");
    } else if (code === null || !asked) this.toast(`Could not start the sign-in: ${firstLine(output.trim() || "claude auth login did not answer", 200)}`, "error");
    this.schedule();
  }

  /** `/logout`: asks first, then signs out with `claude auth logout`. */
  #logout(): void {
    this.openPicker({
      props: { title: "Sign out of your Anthropic account?", subtitle: this.account.email ? String(this.account.email) : "", noun: "options", size: "md", layout: "rows", preview: "none" },
      items: [
        { id: "no", label: "Stay signed in" },
        { id: "yes", label: "Sign out", tone: "error", detail: "Claude Code will ask you to sign in again" },
      ],
      selected: "no",
      searchable: false,
      actions: chooseActions("Select"),
      choose: id => {
        this.picker = null;
        if (id !== "yes") return;
        execFile(stockPath(), ["auth", "logout"], { cwd: this.cwd, timeout: 20_000 }, (error, stdout, stderr) => {
          if (error) this.toast(`Could not sign out: ${firstLine(stderr || error.message, 160)}`, "error");
          else {
            this.account = {};
            this.toast(firstLine(stdout, 120) || "Signed out");
          }
          this.schedule();
        });
      },
    });
  }

  // ───────────────────────────────────────────────────────────── pickers

  openPicker(options: PickerOptions): Picker {
    if (this.picker) this.#closePicker();
    this.completion = null;
    this.picker = new Picker(options);
    this.schedule();
    return this.picker;
  }

  #closePicker(): void {
    const picker = this.picker;
    this.picker = null;
    picker?.options.cancel?.();
    this.schedule();
  }

  async #choose(picker: Picker): Promise<void> {
    if (picker.confirm) return this.#pickerAction(picker, picker.confirm.act, undefined);
    const id = picker.selected;
    if (!id) return;
    const item = picker.items.find(entry => entry.id === id);
    if (item?.disabled) return;
    await picker.options.choose(id, picker);
    this.schedule();
  }

  async #pickerAction(picker: Picker, act: string, value: string | undefined): Promise<void> {
    if (act === "close" || act === "cancel") return this.#closePicker();
    if (act === "tab" && value) {
      picker.tab = value;
      picker.refilter(true);
    } else if (act === "scope" && value) {
      picker.scope = value;
      picker.refilter(true);
    } else if (picker.options.actions.find(action => action.id === act)?.primary) await this.#choose(picker);
    else await picker.options.act?.(act, picker.selected, picker);
    this.schedule();
  }

  async #pickerKey(picker: Picker, key: Key): Promise<void> {
    const result = picker.key(key);
    if (result.type === "close") this.#closePicker();
    else if (result.type === "choose") await this.#choose(picker);
    else if (result.type === "act") await this.#pickerAction(picker, result.act, undefined);
  }

  /** Asks Claude Code for what a sheet shows; `null` when it failed or the user moved on meanwhile. */
  async load(subtype: string, timeout = 20_000): Promise<any | null> {
    const ticket = this.#keySeq;
    const slow = setTimeout(() => ticket === this.#keySeq && this.toast("Asking Claude Code…"), 700);
    try {
      const result = await this.cc.request(subtype, {}, timeout);
      return ticket === this.#keySeq ? result : null;
    } catch (error) {
      if (ticket === this.#keySeq) this.toast(firstLine((error as Error).message, 160), "error");
      return null;
    } finally {
      clearTimeout(slow);
    }
  }

  // ───────────────────────────────────────────────────────────── dialogs, sheets

  openField(options: { title: string; detail?: string; link?: string; placeholder: string; multiline: boolean; text: string; done(value: string | null): void }): void {
    if (this.field) this.#closeField(null);
    const lines = options.title.split("\n");
    const editor = new TextEditor();
    editor.set(options.text);
    this.field = { title: lines[0]?.trim() ?? "", detail: [lines.slice(1).join("\n").trim(), options.detail ?? ""].filter(Boolean).join("\n"), placeholder: options.placeholder, multiline: options.multiline, editor, done: options.done, ...(options.link ? { link: options.link } : {}) };
    this.schedule();
  }

  #closeField(value: string | null): void {
    const field = this.field;
    if (!field) return;
    this.field = null;
    field.done(value);
    this.schedule();
  }

  closeSheet(): void {
    this.sheet = null;
    this.schedule();
  }

  #sheetKey(key: Key): void {
    if (key.name === "escape" || key.name === "enter" || key.name === "q") return this.closeSheet();
    if (this.sheet?.id === "shell") {
      // The inspector: Space plays or pauses, the arrows step, Home starts over.
      const id = this.#inspecting;
      const control = ({ space: this.#shellPrefs.get(id)?.playing ? "pause" : "play", right: "step", home: "reset", end: "live" } as Record<string, string>)[key.name];
      if (control) return this.#shellControl(id, control);
      if (key.name === "left") return this.#shellControl(id, `seek:${Math.max(0, (this.#shellPrefs.get(id)?.cursor ?? 0) - 1)}`);
    }
    if (!this.session.caps.features.includes("scroll") || !this.sheet) return;
    const id = `layer.${this.sheet.id}`;
    const by = ({ up: "line-up", down: "line-down", page_up: "page-up", page_down: "page-down", home: "start", end: "end", space: "page-down" } as const)[key.name as "up"];
    if (by) this.surface.scroll(id, by);
  }

  // ───────────────────────────────────────────────────────────── what a command asks and shows with

  /** A picker as a question: the chosen id, or null when it was closed. */
  pickOne(props: Record<string, unknown>, items: PickerItem[], selected?: string): Promise<string | null> {
    return new Promise(resolve => {
      let answered = false;
      const answer = (id: string | null): void => {
        if (answered) return;
        answered = true;
        resolve(id);
      };
      this.openPicker({
        props: { noun: "options", size: "md", layout: "rows", preview: "none", ...props },
        items,
        ...(selected ? { selected } : {}),
        searchable: false,
        actions: chooseActions("Select"),
        choose: id => {
          this.picker = null;
          answer(id);
        },
        cancel: () => answer(null),
      });
    });
  }

  /** A text dialog as a question: what was typed, or null when it was closed. */
  askText(options: { title: string; detail?: string; link?: string; placeholder: string; multiline?: boolean; text?: string }): Promise<string | null> {
    return new Promise(resolve => this.openField({ ...options, multiline: options.multiline ?? false, text: options.text ?? "", done: resolve }));
  }

  /** A sheet that says something and offers a page to open. */
  linkSheet(id: string, head: string, text: string, url: string, more: () => (Node | null)[] = () => []): void {
    this.sheet = {
      id,
      head,
      size: "md",
      body: () => [h("text", { key: "text", wrap: "word", text }), h("text", { key: "link", wrap: "char", spans: [s(url, "accent mono", { href: url })] }), ...more()],
      extra: () => [h("button", { key: "copy", text: "Copy link", size: "md", onClick: () => this.copy(url, "Link") })],
    };
    this.schedule();
  }

  /** Runs `claude` with this session's own arguments and returns what it printed. */
  claudeCli(args: string[], timeout = 120_000): Promise<{ ok: boolean; stdout: string; stderr: string }> {
    return new Promise(done => {
      execFile(stockPath(), args, { cwd: this.cwd, timeout, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => done({ ok: !error, stdout: String(stdout), stderr: String(stderr || error?.message || "") }));
    });
  }

  // ───────────────────────────────────────────────────────────── history file

  #historyPath(): string {
    return join(stateDir(), "history.json");
  }

  #loadHistory(): void {
    try {
      const stored = JSON.parse(readFileSync(this.#historyPath(), "utf8")) as unknown;
      if (Array.isArray(stored)) this.editor.history = stored.filter((entry): entry is string => typeof entry === "string").slice(-500);
    } catch {
      /* no history yet */
    }
  }

  #saveHistory(): void {
    try {
      writeFileSync(this.#historyPath(), JSON.stringify(this.editor.history.slice(-500)), { mode: 0o600 });
    } catch {
      /* history is a nicety */
    }
  }
}
