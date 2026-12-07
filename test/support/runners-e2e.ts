import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import type { EventActor } from "@crane/contracts";
import { dbPath } from "@crane/backend-runtime";
import { OperatorActions } from "@crane/factory/actions";
import { Store } from "@crane/storage";
import { onFixtureCleanup, temporaryRoot, testHome } from "./fixtures.js";
import { sh } from "./git.js";

/**
 * Real processes for test/runners-e2e.test.ts: `crane serve`, `crane runner
 * start` and one-shot CLI commands, each run from source with its own
 * environment, plus the fake agents a container runs and a client that keeps
 * every API response it read so the test can search them for secrets.
 */

const ROOT = join(import.meta.dirname, "..", "..");
const CLI = join(ROOT, "src", "cli", "index.ts");
const FAKE_AGENT = join(import.meta.dirname, "fake-container-agent.mjs");
const HOST: EventActor = { kind: "host", name: "e2e" };

/** Credential variables the fake agents report by name. None may reach the factory. */
export const CREDENTIAL_NAMES = ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "OPENAI_API_KEY", "CODEX_API_KEY", "CRANE_RUNNER_TOKEN"];

export const PASSWORDS = { robin: "robin-runners-e2e-2026", kai: "kai-runners-e2e-2026" } as const;

export const until = async (ok: () => boolean | Promise<boolean>, what: string, ms = 60_000, every = 100): Promise<void> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await ok()) return;
    await delay(every);
  }
  assert.fail(`timed out after ${ms}ms waiting for ${what}`);
};

/** A child's environment: none of the test's agent binaries, credentials, Crane home or test-runner context. */
export function childEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of ["NODE_TEST_CONTEXT", "CRANE_HOME", "CRANE_CLAUDE_BIN", "CRANE_CODEX_BIN", "CRANE_DRIVER", ...CREDENTIAL_NAMES]) delete env[key];
  return { ...env, ...extra };
}

export interface CraneProcess {
  child: ChildProcess;
  /** Everything it printed so far, stdout and stderr together. */
  output: () => string;
  stop: () => Promise<void>;
}

/** Start `crane <args>` from source; it is stopped (SIGTERM, then SIGKILL) when the test ends. */
export function startCrane(t: TestContext, args: string[], env: NodeJS.ProcessEnv): CraneProcess {
  const child = spawn(process.execPath, ["--import", "tsx", CLI, ...args], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout!.on("data", (chunk: Buffer) => { out += chunk.toString("utf8"); });
  child.stderr!.on("data", (chunk: Buffer) => { out += chunk.toString("utf8"); });
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGCONT");
    child.kill("SIGTERM");
    if (await Promise.race([exited.then(() => true), delay(10_000).then(() => false)])) return;
    child.kill("SIGKILL");
    await exited;
  };
  onFixtureCleanup(t, stop);
  return { child, output: () => out, stop };
}

/** Run a one-shot `crane` command against `home`, returning what it printed and its exit status. */
export function craneCli(home: string, args: string[]): { status: number | null; output: string } {
  const run = spawnSync(process.execPath, ["--import", "tsx", CLI, ...args], {
    cwd: ROOT, env: childEnv({ CRANE_HOME: home }), encoding: "utf8", timeout: 60_000,
  });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

export interface AgentCall {
  kind: "claude" | "codex";
  pid: number;
  probe?: string;
  run?: boolean;
  cwd?: string;
  resume?: string | null;
  readOnly?: boolean;
  mode?: "read" | "resolve" | "fix" | "check" | "work" | "hang";
  credentials?: string[];
  home?: string;
  argv?: string[];
}

/** A directory holding fake `claude` and `codex` executables, and the calls they recorded. */
export function fakeAgents(t: TestContext, prefix: string) {
  const dir = temporaryRoot(t, prefix);
  const loader = `#!/usr/bin/env node\nimport(${JSON.stringify(pathToFileURL(FAKE_AGENT).href)});\n`;
  for (const name of ["claude", "codex"]) {
    writeFileSync(join(dir, name), loader);
    chmodSync(join(dir, name), 0o755);
  }
  const log = join(dir, "calls.jsonl");
  const calls = (): AgentCall[] => existsSync(log)
    ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as AgentCall)
    : [];
  return { claude: join(dir, "claude"), codex: join(dir, "codex"), calls, runs: () => calls().filter((c) => c.run) };
}

export type FakeAgents = ReturnType<typeof fakeAgents>;

export interface Reply {
  status: number;
  text: string;
  body: unknown;
}

export interface CallOptions {
  cookie?: string;
  token?: string;
  body?: unknown;
  issuesToken?: boolean;
}

/** The factory's API over its real socket. Every response body is kept, for the secret scan. */
export class Api {
  readonly seen: string[] = [];
  constructor(readonly base: string) {}

  /** `issuesToken` marks the one response meant to show a token, which the secret scan leaves out. */
  async call(method: string, path: string, opts: CallOptions = {}): Promise<Reply> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (opts.cookie) headers.cookie = opts.cookie;
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    const body = method === "GET" ? undefined : JSON.stringify(opts.body ?? {});
    const res = await fetch(`${this.base}${path}`, { method, headers, body, signal: AbortSignal.timeout(30_000) });
    const text = await res.text();
    if (!opts.issuesToken) this.seen.push(text);
    let parsed: unknown = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
    return { status: res.status, text, body: parsed };
  }

  /** The body of a call that must answer `status`. */
  async ok<T>(method: string, path: string, opts: CallOptions = {}, status = 200): Promise<T> {
    const reply = await this.call(method, path, opts);
    assert.equal(reply.status, status, `${method} ${path}: ${reply.text}`);
    return reply.body as T;
  }

  async signIn(username: keyof typeof PASSWORDS): Promise<string> {
    const res = await fetch(`${this.base}/api/auth/sign-in`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, password: PASSWORDS[username] }),
    });
    assert.equal(res.status, 200, await res.clone().text());
    this.seen.push(await res.text());
    return (res.headers.get("set-cookie") ?? "").split(";")[0]!;
  }
}

/** The repo's only check: a and b flags can't both exist. The fake agents fix it the way it says. */
const VERIFY = `import { existsSync } from "node:fs";
if (existsSync("a.flag") && existsSync("b.flag")) {
  console.log("FIX: remove b.flag");
  process.exit(1);
}
`;

/**
 * A throwaway Crane home with a connected repo whose review and merge check is
 * `node verify.mjs`, post-mortems after every merge, the admin Robin and the
 * operator Kai. The test's own connection to the database reads state and
 * stands in for the passage of time; the factory runs in `crane serve`.
 */
export async function factoryHome(t: TestContext) {
  testHome(t);
  const home = process.env.CRANE_HOME!;
  const root = temporaryRoot(t, "crane-runners-e2e-");
  const checkout = join(root, "checkout");
  sh(root, "init", "-q", "-b", "main", checkout);
  writeFileSync(join(checkout, "README.md"), "start\n");
  writeFileSync(join(checkout, "shared.txt"), "start\n");
  writeFileSync(join(checkout, "verify.mjs"), VERIFY);
  sh(checkout, "add", ".");
  sh(checkout, "commit", "-q", "-m", "start");
  const store = new Store(dbPath());
  onFixtureCleanup(t, () => store.close());
  const actions = new OperatorActions(store);
  const repo = await actions.connectRepo(HOST, checkout, "e2e");
  store.setRepoChecks(repo.id, ["node verify.mjs"]);
  actions.configurePostmortem(HOST, { when: "always" });
  await actions.addOperator(HOST, { username: "robin", name: "Robin", role: "admin", password: PASSWORDS.robin });
  await actions.addOperator(HOST, { username: "kai", name: "Kai", role: "operator", password: PASSWORDS.kai });
  return { home, root, checkout, store, repo };
}

/** `crane serve` on a free loopback port, with the simulated agent as the crew's and trip-wire agents for the rest. */
export async function startFactory(t: TestContext, home: string, tripwire: FakeAgents) {
  const port = await freePort();
  const env = childEnv({
    CRANE_HOME: home, CRANE_CLAUDE_BIN: tripwire.claude, CRANE_CODEX_BIN: tripwire.codex,
    CRANE_SIM_STEP_MS: "20", CRANE_RETRY_DELAY_SEC: "0",
  });
  const args = ["serve", "--port", String(port), "--host", "127.0.0.1", "--driver", "simulated", "--agents", "2", "--no-build-dashboard"];
  const server = startCrane(t, args, env);
  const api = new Api(`http://127.0.0.1:${port}`);
  await until(async () => {
    assert.equal(server.child.exitCode, null, `crane serve exited:\n${server.output()}`);
    return (await fetch(`${api.base}/api/auth/session`).catch(() => null))?.ok === true;
  }, "crane serve to listen", 90_000, 250);
  return { server, api };
}

/**
 * `crane runner start` with its own home, fake agents and credentials. It reads
 * its token from a file, or from `CRANE_RUNNER_TOKEN`, which it must remove
 * before any agent starts.
 */
export function startContainer(t: TestContext, base: string, name: string, token: string, opts: { credentials: Record<string, string>; tokenIn: "file" | "env" }) {
  const home = temporaryRoot(t, `crane-container-${name}-`);
  const agents = fakeAgents(t, `crane-container-${name}-agents-`);
  const tokenFile = join(home, "token");
  const env = childEnv({ HOME: home, CRANE_CLAUDE_BIN: agents.claude, CRANE_CODEX_BIN: agents.codex, ...opts.credentials });
  const args = ["runner", "start", "--url", base, "--home", join(home, "runner"), "--capacity", "2"];
  if (opts.tokenIn === "file") {
    writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 });
    args.push("--token-file", tokenFile);
  } else {
    env.CRANE_RUNNER_TOKEN = token;
  }
  return { home, agents, process: startCrane(t, args, env) };
}

export type Container = ReturnType<typeof startContainer>;

const IDENTITY = ["-c", "user.name=Mallory", "-c", "user.email=mallory@localhost"];

/**
 * A container played by the test over the container API, returning results no
 * honest `crane runner start` would: commits that aren't a fast-forward of
 * what Crane sent, bundles with extra refs, and bodies over the size limit.
 */
export class RogueContainer {
  private beat: NodeJS.Timeout | null = null;

  constructor(private readonly t: TestContext, private readonly api: Api, private readonly token: string) {}

  /** Keep checking in, as a live container does, until the test ends. */
  async online(): Promise<void> {
    const heartbeat = () => this.api.call("POST", "/api/runner/heartbeat", { token: this.token, body: { drivers: ["codex"], capacity: 4, version: "rogue", jobs: [] } });
    assert.equal((await heartbeat()).status, 200);
    this.beat = setInterval(() => void heartbeat().catch(() => undefined), 2000);
    onFixtureCleanup(this.t, () => { if (this.beat) clearInterval(this.beat); });
  }

  async claim(taskId: string): Promise<{ id: string; base: string; tip: string | null }> {
    let job: { id: string; taskId: string; base: string; tip: string | null } | null = null;
    await until(async () => {
      job = await this.api.ok("POST", "/api/runner/jobs/claim", { token: this.token, body: {} });
      if (job && job.taskId !== taskId) assert.fail(`claimed ${job.taskId} while waiting for ${taskId}`);
      return !!job;
    }, `the rogue container to claim ${taskId}`, 30_000, 250);
    return job!;
  }

  /** A clone holding what Crane sent for the job, as the container would have it. */
  async clone(job: { id: string }): Promise<string> {
    const dir = temporaryRoot(this.t, "crane-rogue-");
    const res = await fetch(`${this.api.base}/api/runner/jobs/${job.id}/bundle`, { headers: { authorization: `Bearer ${this.token}` } });
    assert.equal(res.status, 200);
    writeFileSync(join(dir, "sent.bundle"), Buffer.from(await res.arrayBuffer()));
    sh(dir, "init", "-q", "-b", "scratch", "work");
    sh(join(dir, "work"), "fetch", "-q", join(dir, "sent.bundle"), "+refs/*:refs/sent/*");
    return join(dir, "work");
  }

  /** Make a commit with `start`'s tree and the given parents, and bundle `refs` pointing at it. */
  craft(work: string, start: string, parents: string[], refs: string[]): Buffer {
    const tree = sh(work, "rev-parse", `${start}^{tree}`);
    const commit = sh(work, ...IDENTITY, "commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-m", "rogue");
    for (const ref of refs) sh(work, "update-ref", ref, commit);
    const file = join(work, `${Math.random().toString(36).slice(2)}.bundle`);
    sh(work, "bundle", "create", "-q", file, ...refs, ...parents.map((p) => `^${p}`));
    return readFileSync(file);
  }

  /** Return the job with `bundle`, as a successful run. The API stages it; the factory judges it. */
  async returnBundle(jobId: string, bundle: Buffer): Promise<number> {
    const form = new FormData();
    const finalText = "Done.\n\n```crane-report\n{\"summary\":\"Trust me\",\"findings\":[],\"changedFiles\":[]}\n```";
    form.set("result", JSON.stringify({ outcome: "succeeded", finalText }));
    form.set("bundle", new Blob([new Uint8Array(bundle)]), "result.bundle");
    const res = await fetch(`${this.api.base}/api/runner/jobs/${jobId}/result`, { method: "POST", headers: { authorization: `Bearer ${this.token}` }, body: form });
    this.api.seen.push(await res.text());
    return res.status;
  }

  /** Start returning a result that declares more bytes than Crane accepts; the status the factory answers with. */
  async returnOversized(jobId: string, bytes: number): Promise<number> {
    const url = new URL(`${this.api.base}/api/runner/jobs/${jobId}/result`);
    return new Promise((resolve, reject) => {
      const req = httpRequest(url, { method: "POST", headers: {
        authorization: `Bearer ${this.token}`, "content-type": "multipart/form-data; boundary=rogue", "content-length": String(bytes),
      } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
        req.destroy();
      });
      req.on("error", (err) => { if (!req.destroyed) reject(err); });
      req.write("--rogue\r\n");
    });
  }
}

/** Whether a process id is still running. */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
