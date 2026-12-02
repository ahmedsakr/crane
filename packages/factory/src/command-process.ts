import { spawn } from "node:child_process";
import { elapsed } from "./elapsed.js";
import { StorageDiagnostics } from "./storage-diagnostics.js";

/** Shorter than the factory's own stop grace, so a stopping factory sees its commands end. */
const STOP_GRACE_MS = 3000;
/** Reports are rewritten whole on every update. Keep the end of noisy output. */
const MAX_LOG_CHARS = 1024 * 1024;

export interface CheckExit {
  code: number | null;
  /** Why it ended, when that wasn't simply finishing. */
  note: string | null;
  /** It ended without giving a verdict on the candidate. */
  noVerdict: boolean;
  logs: string;
}

interface CommandProcessOptions {
  timeoutMs: number;
  signal?: AbortSignal | undefined;
  env?: NodeJS.ProcessEnv;
  /** Characters of command output to retain, before the omission marker and storage diagnostics. */
  maxLogChars?: number;
  /** What the command is, for the note when it runs out of time. */
  kind?: string;
}

function exitNote(code: number | null, killedBy: NodeJS.Signals | null): string | null {
  if (killedBy) return `Killed by ${killedBy}`;
  if (code) return `Exited with code ${code}`;
  return null;
}

function signalGroup(pid: number | undefined, name: NodeJS.Signals): void {
  try {
    if (pid) process.kill(-pid, name);
  } catch {
    // Already gone.
  }
}

/** Run in a separate process group so stopping the command also stops its descendants. */
export function runCommand(command: string, cwd: string,
  { timeoutMs, signal, env, maxLogChars = MAX_LOG_CHARS, kind = "check" }: CommandProcessOptions): Promise<CheckExit> {
  return new Promise((resolve) => {
    const child = spawn("/bin/sh", ["-c", command], {
      cwd, detached: true, stdio: ["ignore", "pipe", "pipe"], env: env && { ...process.env, ...env },
    });
    const storage = new StorageDiagnostics(cwd);
    let logs = "";
    let omitted = 0;
    let problem: string | null = null;
    let forced: NodeJS.Timeout | undefined;
    const collect = (chunk: string) => {
      logs += chunk;
      if (logs.length <= maxLogChars) return;
      const excess = logs.length - maxLogChars;
      omitted += excess;
      logs = logs.slice(excess);
    };
    child.stdout.setEncoding("utf8").on("data", chunk => { storage.collect("stdout", chunk); collect(chunk); });
    child.stderr.setEncoding("utf8").on("data", chunk => { storage.collect("stderr", chunk); collect(chunk); });

    const stop = () => {
      if (forced) return;
      signalGroup(child.pid, "SIGTERM");
      forced = setTimeout(() => {
        signalGroup(child.pid, "SIGKILL");
        // Something that left the group may still hold the pipes, and `close` waits for them.
        child.stdout.destroy();
        child.stderr.destroy();
      }, STOP_GRACE_MS);
    };
    const limit = setTimeout(() => {
      problem = `Stopped after ${elapsed(timeoutMs)}, the most one ${kind} may run`;
      stop();
    }, timeoutMs);
    signal?.addEventListener("abort", stop, { once: true });

    child.once("error", (err) => {
      problem ??= `Couldn't run it: ${err.message}`;
      storage.collect("spawn", `${err.message}\n`);
    });
    child.once("close", async (code, killedBy) => {
      clearTimeout(limit);
      clearTimeout(forced);
      signal?.removeEventListener("abort", stop);
      // A spawn that failed "closes" with a negative code, which no command exited with.
      const exitCode = child.pid ? code : null;
      resolve({
        code: exitCode,
        note: problem ?? exitNote(exitCode, killedBy),
        noVerdict: problem !== null || exitCode === null,
        logs: (omitted ? `[${omitted} earlier characters omitted]\n${logs}` : logs) + await storage.finish(),
      });
    });
  });
}
