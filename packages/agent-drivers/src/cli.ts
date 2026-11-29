import { REPORT_FENCE, type RunContext } from "@crane/agent-protocol";
import { errorMessage } from "@crane/contracts";
import { execFile, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";

/** Long enough for a loaded machine, since "not available" fails the task that asked. */
const VERSION_CHECK_MS = 30_000;

/**
 * Whether an agent's CLI is installed and working: `<bin> --version` exits
 * cleanly. Callers wait on this with a crew slot held, and nothing else can
 * stop it, so a CLI that hangs counts as unavailable.
 */
export function cliAnswers(bin: string, timeoutMs = VERSION_CHECK_MS): Promise<boolean> {
  return new Promise((resolve) => {
    const p = spawn(bin, ["--version"], { stdio: "ignore", timeout: timeoutMs, killSignal: "SIGKILL" });
    p.on("error", () => resolve(false));
    p.on("exit", (code) => resolve(code === 0));
  });
}

export interface ClaudeIsolation {
  args: string[];
  disableAutoMemory: boolean;
}

export function claudeIsolationFrom(help: string, version: string): ClaudeIsolation {
  const flags = new Set(Array.from(help.matchAll(/^[ \t]+(--[\w-]+)(?=[\s,]|$)/gm), (match) => match[1]));
  const args: string[] = [];
  if (flags.has("--strict-mcp-config") && flags.has("--mcp-config")) {
    args.push("--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}');
  }
  if (flags.has("--setting-sources")) args.push("--setting-sources", "project,local");

  // Auto memory first shipped in 2.1.59. The setting isn't listed in --help.
  const [, major = 0, minor = 0, patch = 0] = version.trim().match(/^(\d+)\.(\d+)\.(\d+)(?=\s|$)/)?.map(Number) ?? [];
  const disableAutoMemory = flags.has("--settings") &&
    (major > 2 || (major === 2 && (minor > 1 || (minor === 1 && patch >= 59))));
  return { args, disableAutoMemory };
}

function cliOutput(bin: string, flag: string, env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve) => {
    execFile(bin, [flag], { env, timeout: VERSION_CHECK_MS, killSignal: "SIGKILL" }, (err, stdout) => {
      resolve(err ? "" : stdout);
    });
  });
}

const claudeIsolationByBin = new Map<string, Promise<ClaudeIsolation>>();

/** Share the probes across runs, including concurrent runs and resume retries. */
export function detectClaudeIsolation(bin: string, env: NodeJS.ProcessEnv): Promise<ClaudeIsolation> {
  const cached = claudeIsolationByBin.get(bin);
  if (cached) return cached;
  const detected = Promise.all([cliOutput(bin, "--help", env), cliOutput(bin, "--version", env)])
    .then(([help, version]) => claudeIsolationFrom(help, version));
  claudeIsolationByBin.set(bin, detected);
  return detected;
}

/** Show what an agent said, up to the report it ends its final message with. */
export function emitAgentText(emit: RunContext["emit"], text: string) {
  const visible = text.split("```" + REPORT_FENCE)[0]!.trim();
  if (visible) emit("note", visible.slice(0, 1200), { routine: true });
}

/**
 * Hand each JSON object an agent's CLI prints to `onMessage`, skipping anything
 * else it prints. This runs in a stream listener, where a throw is uncaught and
 * ends the factory with every agent in it, so a message whose shape surprises
 * the handler costs that one message. `onUnreadable` hears only the first: when
 * a CLI's format changes, most of its messages may not parse.
 */
export function readMessages(
  input: Readable,
  onMessage: (msg: Record<string, any>) => void,
  onUnreadable: (reason: string) => void,
) {
  let told = false;
  createInterface({ input }).on("line", (line) => {
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;
    try {
      onMessage(msg as Record<string, any>);
    } catch (err) {
      if (!told) onUnreadable(errorMessage(err));
      told = true;
    }
  });
}
