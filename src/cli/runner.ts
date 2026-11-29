import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { errorMessage } from "@crane/contracts";
import { factoryRoot } from "@crane/backend-runtime";
import type { Runner } from "@crane/runner";
import type { RunnerStartOptions } from "./commands/runner.js";
import * as ui from "./ui.js";

const TOKEN_ENV = "CRANE_RUNNER_TOKEN";

function firstStdinLine(): Promise<string> {
  return new Promise((resolve) => {
    const lines = createInterface({ input: process.stdin, terminal: false });
    let first = "";
    lines.once("line", (line) => {
      first = line;
      lines.close();
    });
    lines.once("close", () => resolve(first));
  });
}

/**
 * The container's token, from exactly one of `--token-file`, `--token-stdin`
 * or `CRANE_RUNNER_TOKEN`. The variable is removed from this process's
 * environment either way, so the agents it starts never inherit it.
 */
export async function runnerToken(
  opts: Pick<RunnerStartOptions, "tokenFile" | "tokenStdin">, env: NodeJS.ProcessEnv = process.env, readLine = firstStdinLine,
): Promise<string> {
  const fromEnv = env[TOKEN_ENV];
  delete env[TOKEN_ENV];
  const sources = [opts.tokenFile !== undefined, !!opts.tokenStdin, !!fromEnv].filter(Boolean).length;
  if (sources > 1) throw new Error(`Give the token one way: --token-file, --token-stdin or ${TOKEN_ENV}`);
  let token = fromEnv ?? "";
  if (opts.tokenFile !== undefined) token = readFileSync(opts.tokenFile, "utf8");
  else if (opts.tokenStdin) token = await readLine();
  token = token.trim();
  if (!token) throw new Error(`Give the container's token with --token-file <path>, --token-stdin or ${TOKEN_ENV}`);
  return token;
}

function version(): string {
  try {
    return (JSON.parse(readFileSync(join(factoryRoot(), "package.json"), "utf8")) as { version?: string }).version ?? "unknown";
  } catch {
    return "unknown";
  }
}

/** Run the container until it is interrupted. A second interrupt exits without waiting for results to be sent. */
export async function startRunner(opts: RunnerStartOptions): Promise<void> {
  let runner: Runner;
  try {
    const token = await runnerToken(opts);
    const { Runner } = await import("@crane/runner");
    const capacity = opts.capacity === undefined ? undefined : Number(opts.capacity);
    runner = new Runner({ url: opts.url, token, home: opts.home ?? join(homedir(), ".crane-runner"), capacity, version: version() });
  } catch (err) {
    ui.fail(errorMessage(err));
  }
  let interrupts = 0;
  const stop = () => {
    if (++interrupts > 1) process.exit(130);
    console.log("Stopping: sending back what the agents finished. Interrupt again to quit now.");
    runner.stop();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  ui.ok(`Container connecting to ${opts.url}`);
  try {
    await runner.start();
  } catch (err) {
    ui.fail(errorMessage(err));
  }
}
