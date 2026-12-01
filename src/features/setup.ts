/**
 * Setups that Claude Code walks through in its terminal, done here step by step:
 * the GitHub app and its workflows, Amazon Bedrock, Google Vertex AI.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync } from "node:fs";
import { API_KEY_SECRET, APP_URL, inspect, MANUAL_URL, OAUTH_SECRET, parseRepo, plainText, preflight, secretFor, setup, tokenIn, workflowFile, type WorkflowKind } from "../github.js";
import { configDir, sessionFile, stockPath } from "../paths.js";
import { readEnv, setEnv, settingsPath } from "../settingsfile.js";
import { firstLine, h, s, showPath } from "../view/h.js";
import type { Host } from "./host.js";

/** What this needs of the app. */
type Needs = Pick<Host, "conv" | "cwd" | "field" | "sheet" | "restart" | "schedule" | "toast" | "copy" | "openField" | "pickOne" | "askText" | "linkSheet">;

export class Setup {
  readonly #app: Needs;

  constructor(app: Needs) {
    this.#app = app;
  }

  /** `/setup-bedrock` and `/setup-vertex`: which cloud provider Claude Code calls, written to the user's settings. */
  async provider(kind: "bedrock" | "vertex"): Promise<void> {
    const path = settingsPath("userSettings", configDir(), this.#app.cwd);
    const now = readEnv(path);
    const name = kind === "bedrock" ? "Amazon Bedrock" : "Google Vertex AI";
    const flag = kind === "bedrock" ? "CLAUDE_CODE_USE_BEDROCK" : "CLAUDE_CODE_USE_VERTEX";
    const fields: { key: string; title: string; detail: string; placeholder: string; optional?: boolean }[] =
      kind === "bedrock"
        ? [
            { key: "AWS_REGION", title: "AWS region", detail: "The region your Bedrock models are enabled in.", placeholder: "us-east-1" },
            { key: "AWS_PROFILE", title: "AWS profile", detail: "A profile of your AWS credentials file. Leave empty to use the default credential chain (environment, SSO, instance role).", placeholder: "default", optional: true },
            { key: "ANTHROPIC_MODEL", title: "Model pin", detail: "A Bedrock model id or inference profile to use by default. Leave empty for Claude Code's default.", placeholder: "us.anthropic.claude-…", optional: true },
          ]
        : [
            { key: "ANTHROPIC_VERTEX_PROJECT_ID", title: "Google Cloud project", detail: "The project id Vertex AI is enabled in.", placeholder: "my-project" },
            { key: "CLOUD_ML_REGION", title: "Region", detail: "A Vertex region, or `global`.", placeholder: "global" },
            { key: "ANTHROPIC_MODEL", title: "Model pin", detail: "A Vertex model id to use by default. Leave empty for Claude Code's default.", placeholder: "claude-…", optional: true },
          ];
    const on = now[flag] === "1";
    const action = await this.#app.pickOne({ title: `${name}`, subtitle: on ? `In use · ${fields.map(field => now[field.key]).filter(Boolean).join(" · ")}` : "Not in use: Claude Code calls Anthropic directly", icon: "key" }, [
      { id: "set", label: on ? "Change the configuration" : `Use ${name}` },
      ...(on ? [{ id: "off", label: `Stop using ${name}`, detail: "Back to your Anthropic account" }] : []),
      { id: "cancel", label: "Cancel" },
    ]);
    if (action !== "set" && action !== "off") return;
    const env: Record<string, string | null> = {};
    if (action === "off") {
      env[flag] = null;
      for (const field of fields) if (field.key !== "ANTHROPIC_MODEL") env[field.key] = null;
    } else {
      for (const field of fields) {
        const value = await this.#app.askText({ title: `${name}: ${field.title}`, detail: field.detail, placeholder: field.placeholder, text: now[field.key] ?? "" });
        if (value === null) return;
        if (!value.trim() && !field.optional) {
          this.#app.toast(`${field.title} is needed`, "warning");
          return;
        }
        env[field.key] = value.trim() || null;
      }
      env[flag] = "1";
      // One provider at a time.
      env[kind === "bedrock" ? "CLAUDE_CODE_USE_VERTEX" : "CLAUDE_CODE_USE_BEDROCK"] = null;
    }
    try {
      const changed = setEnv(path, env);
      if (!changed.length) {
        this.#app.toast("Nothing changed");
        return;
      }
    } catch (error) {
      this.#app.toast(`Could not write ${showPath(path, "")}: ${firstLine((error as Error).message, 160)}`, "error");
      return;
    }
    this.#app.toast(action === "off" ? `${name} is off` : `${name} is set up`, "success");
    // The provider is read when Claude Code starts: the session starts again on it.
    const id = this.#app.conv.sessionId;
    const stored = id && existsSync(sessionFile(this.#app.cwd, id));
    await this.#app.restart(stored ? { resume: id } : { sessionId: randomUUID() }, stored ? sessionFile(this.#app.cwd, id) : null);
  }

  /** `/install-github-app`: Claude GitHub Actions for a repository, set up with the GitHub CLI. */
  async githubApp(): Promise<void> {
    this.#app.toast("Checking the GitHub CLI…");
    const ready = await preflight(this.#app.cwd);
    if (ready.problem) {
      this.#app.linkSheet("github", "Set up Claude GitHub Actions", ready.problem, MANUAL_URL);
      return;
    }
    // 1. Which repository.
    let repo = ready.repo ?? "";
    if (repo) {
      const which = await this.#app.pickOne({ title: "Set up Claude GitHub Actions", subtitle: "Which repository?", icon: "plug" }, [
        { id: "here", label: `Use this folder's repository`, detail: repo, mono: false },
        { id: "other", label: "Enter a different repository…" },
      ]);
      if (!which) return;
      if (which === "other") repo = "";
    }
    while (!repo) {
      const typed = await this.#app.askText({ title: "Which repository?", detail: "As owner/repo, or a github.com link.", placeholder: "owner/repo" });
      if (typed === null) return;
      repo = parseRepo(typed) ?? "";
      if (!repo) this.#app.toast("Enter a repository as owner/repo or a github.com link", "warning");
    }
    this.#app.toast(`Looking at ${repo}…`);
    const found = await inspect(repo, this.#app.cwd);
    if (found.problem) {
      this.#app.linkSheet("github", "Set up Claude GitHub Actions", found.problem, MANUAL_URL);
      return;
    }
    const warnings = [...ready.warnings, ...found.warnings];
    if (warnings.length) {
      const go = await this.#app.pickOne({ title: "There may be a problem", subtitle: warnings.join("  ·  "), icon: "warning" }, [
        { id: "go", label: "Continue anyway" },
        { id: "stop", label: "Stop and fix it first" },
      ]);
      if (go !== "go") return;
    }
    // 2. The GitHub App.
    const installed = await this.#app.pickOne({ title: "Install the Claude GitHub App", subtitle: `Open ${APP_URL} and grant it access to ${repo}`, icon: "plug" }, [
      { id: "open", label: "Copy the link", detail: APP_URL },
      { id: "done", label: "It is installed: continue" },
    ]);
    if (!installed) return;
    if (installed === "open") {
      this.#app.copy(APP_URL, "Link");
      const after = await this.#app.pickOne({ title: "Install the Claude GitHub App", subtitle: `Install it for ${repo} at ${APP_URL} (the link is on your clipboard), then continue`, icon: "plug" }, [{ id: "done", label: "It is installed: continue" }]);
      if (!after) return;
    }
    // 3. Which workflows.
    let workflows: WorkflowKind[] = [];
    let keep = false;
    if (found.hasWorkflow) {
      const action = await this.#app.pickOne({ title: "A Claude workflow already exists", subtitle: `${repo} has .github/workflows/claude.yml`, icon: "plug" }, [
        { id: "update", label: "Update the workflow files to the latest version" },
        { id: "skip", label: "Skip the workflow files and set up the secret only" },
        { id: "exit", label: "Stop without changing anything" },
      ]);
      if (!action || action === "exit") return;
      keep = action === "skip";
    }
    if (!keep) {
      const chosen = await this.#app.pickOne({ title: "Which workflows?", subtitle: "Added on a new branch, for a pull request you open", icon: "plug" }, [
        { id: "both", label: "@Claude Code and Claude Code Review", detail: "Answer @claude in issues and pull requests, and review every new pull request" },
        { id: "claude", label: "@Claude Code only", detail: "Answer @claude in issue and pull request comments" },
        { id: "claude-review", label: "Claude Code Review only", detail: "Review every new pull request" },
      ]);
      if (!chosen) return;
      workflows = chosen === "both" ? ["claude", "claude-review"] : [chosen as WorkflowKind];
    }
    // 4. The credential the workflows run with.
    let secret = API_KEY_SECRET;
    let value: string | undefined;
    const have = [API_KEY_SECRET, OAUTH_SECRET].filter(name => found.secrets.includes(name));
    const how = await this.#app.pickOne({ title: "How should the workflows sign in?", subtitle: have.length ? `${repo} already has ${have.join(" and ")}` : `Saved as an Actions secret of ${repo}`, icon: "key" }, [
      ...have.map(name => ({ id: `use:${name}`, label: `Use the existing ${name} secret` })),
      { id: "token", label: "Create a subscription token", detail: "Signs in with your Claude account for a long-lived token (claude setup-token)" },
      { id: "paste", label: "Paste an API key or a token", detail: "An Anthropic API key (sk-ant-api…) or a token from `claude setup-token` (sk-ant-oat…)" },
    ]);
    if (!how) return;
    if (how.startsWith("use:")) secret = how.slice(4);
    else {
      const pasted = how === "token" ? await this.#token() : await this.#app.askText({ title: "Paste the API key or token", detail: `It is saved as an Actions secret of ${repo} and nowhere else.`, placeholder: "sk-ant-…" });
      if (!pasted?.trim()) return;
      value = pasted.trim();
      secret = secretFor(value);
      if (found.secrets.includes(secret)) {
        const replace = await this.#app.pickOne({ title: `${secret} already exists in ${repo}`, icon: "key" }, [
          { id: "replace", label: "Replace it with the new value" },
          { id: "keep", label: "Keep the existing secret" },
        ]);
        if (!replace) return;
        if (replace === "keep") value = undefined;
      }
    }
    // 5. Say exactly what will change, then do it.
    const plan = [...(workflows.length ? [`create a branch in ${repo}`, ...workflows.map(kind => `add ${workflowFile(kind).path}`)] : []), ...(value !== undefined ? [`save the ${secret} secret`] : [`use the existing ${secret} secret`])];
    const go = await this.#app.pickOne({ title: `Set up ${repo}?`, subtitle: `This will ${plan.join(", ")}.`, icon: "plug" }, [
      { id: "go", label: "Set it up" },
      { id: "cancel", label: "Cancel" },
    ]);
    if (go !== "go") return;
    let step = "Starting…";
    let outcome: { url: string | null; done: string[] } | null = null;
    let failure = "";
    let completed: string[] = [];
    this.#app.sheet = {
      id: "github",
      head: `Claude GitHub Actions for ${repo}`,
      size: "md",
      body: () =>
        outcome
          ? [
              h("text", { key: "ok", wrap: "word", spans: [s("Done: ", "success strong"), s(`${outcome.done.join(", ") || "nothing needed changing"}.`)] }),
              outcome.url ? h("text", { key: "next", wrap: "word", text: "Open the page below to create the pull request. The workflows start working once it is merged." }) : null,
              outcome.url ? h("text", { key: "link", wrap: "char", spans: [s(outcome.url.split("?")[0] ?? outcome.url, "accent mono", { href: outcome.url })] }) : null,
            ]
          : failure
            ? [
                h("text", { key: "bad", wrap: "word", spans: [s("Setup failed. ", "error strong"), s(failure)] }),
                completed.length ? h("text", { key: "done", wrap: "word", spans: [s(`Already done: ${completed.join(", ")}.`, "muted")] }) : null,
                h("text", { key: "manual", wrap: "char", spans: [s("Manual setup: ", "muted"), s(MANUAL_URL, "accent mono", { href: MANUAL_URL })] }),
              ]
            : [h("text", { key: "step", spans: [s(`${step}…`, "muted")] })],
      extra: () => (outcome?.url ? [h("button", { key: "copy", text: "Copy pull request link", size: "md", onClick: () => this.#app.copy(outcome!.url!, "Link") })] : []),
    };
    this.#app.schedule();
    try {
      outcome = await setup({ repo, workflows, secret, ...(value !== undefined ? { value } : {}), cwd: this.#app.cwd, step: text => ((step = text), this.#app.schedule()) });
      if (outcome.url) process.stdout.write(`\x1b]52;c;${Buffer.from(outcome.url, "utf8").toString("base64")}\x07`);
    } catch (error) {
      failure = (error as Error).message;
      completed = (error as { done?: string[] }).done ?? [];
    }
    this.#app.schedule();
  }

  /**
   * A long-lived subscription token from `claude setup-token`. That command
   * draws a terminal UI, so it runs in a pseudo-terminal of its own: the
   * sign-in link is read from what it draws, the code is typed into it, and
   * the token is read from its last screen.
   */
  #token(): Promise<string | null> {
    return new Promise(resolve => {
      let child: ChildProcess;
      try {
        child = spawn("script", ["-qfec", `stty cols 500 rows 50 2>/dev/null; exec "${stockPath()}" setup-token`, "/dev/null"], { cwd: this.#app.cwd, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, BROWSER: "true" } });
      } catch {
        resolve(null);
        return;
      }
      let output = "";
      let asked = false;
      let settled = false;
      const finish = (token: string | null): void => {
        if (settled) return;
        settled = true;
        child.kill("SIGTERM");
        if (this.#app.field?.title === "Create a subscription token") this.#app.field = null;
        if (!token) this.#app.toast("No token was created: paste one from `claude setup-token` instead", "warning");
        this.#app.schedule();
        resolve(token);
      };
      child.stdin?.on("error", () => undefined);
      child.on("error", () => finish(null));
      child.on("exit", () => finish(tokenIn(output)));
      let submitted = 0;
      const take = (chunk: Buffer): void => {
        output += chunk.toString("utf8");
        // For diagnosing a sign-in that goes wrong: what the command drew, with any token masked.
        if (process.env.CLAUDE_TSP_TOKEN_LOG) appendFileSync(process.env.CLAUDE_TSP_TOKEN_LOG, plainText(chunk.toString("utf8")).replace(/sk-ant-[\w-]+/g, "sk-ant-…"));
        const token = tokenIn(output);
        if (token) return finish(token);
        // Claude Code refused the code: say why, in its words.
        const refused = submitted ? plainText(output.slice(submitted)).match(/OAuth error:\s*([^\n]{0,300})/)?.[1] : undefined;
        if (refused) {
          this.#app.toast(`Sign-in failed: ${firstLine(refused.replace(/\s*Press Enter to retry\.?/, ""), 240)}`, "error");
          return finish(null);
        }
        const url = output.match(/https:\/\/[^\s\x07\x1b\\]+oauth\/authorize[^\s\x07\x1b\\]*/)?.[0];
        if (!url || asked) return;
        asked = true;
        process.stdout.write(`\x1b]52;c;${Buffer.from(url, "utf8").toString("base64")}\x07`);
        this.#app.openField({
          title: "Create a subscription token",
          detail: "Open the page below (it is also on your clipboard), sign in, and paste the code it gives you here.",
          link: url,
          placeholder: "Paste the code",
          multiline: false,
          text: "",
          done: value => {
            if (settled) return;
            if (value === null || !value.trim()) return finish(null);
            submitted = output.length;
            // The code and Enter go separately: together they read as one paste, and a paste's line end is dropped.
            child.stdin?.write(value.trim());
            setTimeout(() => child.stdin?.write("\r"), 400);
            this.#app.toast("Checking the code…");
            setTimeout(() => finish(tokenIn(output)), 90_000);
          },
        });
      };
      child.stdout?.on("data", take);
      child.stderr?.on("data", take);
      setTimeout(() => !asked && finish(null), 30_000);
    });
  }
}
