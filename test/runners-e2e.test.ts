import "../src/application.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { RUNNER_LIMITS, type RunnerSummary, type Task, type TaskDetail } from "@crane/contracts";
import { assertSecretFree } from "./support/auth-e2e.js";
import { sh } from "./support/git.js";
import {
  RogueContainer, alive, craneCli, factoryHome, fakeAgents, startContainer, startFactory, until, type AgentCall,
  type Container,
} from "./support/runners-e2e.js";

/**
 * Crane containers end to end: `crane serve` with the simulated agent as its
 * crew, the admin Robin and the operator Kai, and a real `crane runner start`
 * for each with its own home, its own fake `claude` and `codex` and its own
 * credentials. The factory's own `claude` and `codex` are trip wires that
 * record any call, so a run there would show. A third container, played by the
 * test over the container API, returns results Crane must refuse.
 */

const ROBIN_SECRET = "robin-anthropic-secret-value-e2e";
const KAI_SECRET = "kai-openai-secret-value-e2e";
const iso = (ms: number) => new Date(ms).toISOString();

test("runners end to end: two operators' containers beside the crew, through review, merge and refusal", { timeout: 600_000 }, async (t) => {
  const s = await factoryHome(t);
  const tripwire = fakeAgents(t, "crane-factory-agents-");
  const { server, api } = await startFactory(t, s.home, tripwire);
  const robin = await api.signIn("robin");
  const kai = await api.signIn("kai");
  const cliOutput: string[] = [];
  const cli = (...args: string[]) => {
    const run = craneCli(s.home, args);
    cliOutput.push(run.output);
    assert.equal(run.status, 0, run.output);
    return run.output;
  };
  const status = (id: string) => s.store.getTask(id)!.status;
  const detail = (id: string, cookie = robin) => api.ok<TaskDetail>("GET", `/api/tasks/${id}`, { cookie });
  const create = async (cookie: string, body: Record<string, unknown>) =>
    (await api.ok<Task>("POST", "/api/tasks", { cookie, body: { kind: "maintenance", repoId: s.repo.id, autonomy: "propose", ...body } }, 201)).id;
  const settled = async (ids: string[], states: string[], what: string, ms = 120_000) => {
    try {
      await until(() => ids.every((id) => states.includes(status(id))), what, ms, 200);
    } catch (err) {
      const where = ids.map((id) => `${id} ${status(id)}:\n  ${s.store.listEvents(id).slice(-15).map((e) => `${e.type}: ${e.message}`).join("\n  ")}`);
      throw new Error(`${(err as Error).message}\n${where.join("\n")}\n${server.output().slice(-3000)}`);
    }
  };
  const runsOn = (box: Container, id: string) => box.agents.runs().filter((c) => c.cwd?.includes(id) || c.argv?.join(" ").includes(id));

  // Robin registers through the API; the host registers Kai's through the CLI. Each shows its token once.
  const robinIssued = await api.ok<{ runner: RunnerSummary; token: string }>("POST", "/api/runners",
    { cookie: robin, body: { name: "laptop", capacity: 2 }, issuesToken: true }, 201);
  const kaiAdded = craneCli(s.home, ["runners", "add", "box", "--operator", "kai", "--capacity", "2"]);
  assert.equal(kaiAdded.status, 0, kaiAdded.output);
  const kaiToken = kaiAdded.output.match(/'([A-Za-z0-9_-]{43})' \| crane runner start/)?.[1];
  assert.ok(kaiToken, `the CLI printed Kai's start command:\n${kaiAdded.output}`);
  const robinRunner = robinIssued.runner.id;
  const kaiRunner = (await api.ok<RunnerSummary[]>("GET", "/api/runners", { cookie: kai })).find((r) => r.name === "box")!.id;
  const tokens = [robinIssued.token, kaiToken];
  assert.ok(!JSON.stringify(s.store.runners.byId(robinRunner)).includes(robinIssued.token), "Crane keeps only a digest");

  const robinBox = startContainer(t, api.base, "robin", robinIssued.token, { credentials: { ANTHROPIC_API_KEY: ROBIN_SECRET }, tokenIn: "file" });
  const kaiBox = startContainer(t, api.base, "kai", kaiToken, { credentials: { OPENAI_API_KEY: KAI_SECRET }, tokenIn: "env" });
  await until(async () => {
    const all = await api.ok<RunnerSummary[]>("GET", "/api/runners", { cookie: robin });
    return all.filter((r) => r.online && r.drivers.includes("claude-code") && r.drivers.includes("codex")).length === 2;
  }, "both containers to check in with both agents", 90_000, 500);

  const ids = { r1: "", k1: "", h1: "", r2: "", k2: "" };

  await t.test("each operator's task runs only on their own container, with that container's login", async () => {
    ids.r1 = await create(robin, { title: "Robin's change", brief: "FAKE: write robin.txt robin's change\nFAKE: write shared.txt robin side", runnerId: robinRunner });
    ids.k1 = await create(kai, { title: "Kai's change", brief: "FAKE: write kai.txt kai's change\nFAKE: write b.flag kai", runnerId: kaiRunner, driver: "codex" });
    cli("do", "--repo", "e2e", "--autonomy", "propose", "--yes", "Tidy the host's notes");
    ids.h1 = s.store.listTasks({}).find((task) => task.title.includes("Tidy"))!.id;
    await settled([ids.r1, ids.k1, ids.h1], ["needs_review", "failed", "blocked"], "the first three tasks to finish");
    for (const id of [ids.r1, ids.k1, ids.h1]) assert.equal(status(id), "needs_review", JSON.stringify(s.store.listEvents(id).map((e) => e.message)));

    const [robinRun] = runsOn(robinBox, ids.r1);
    const [kaiRun] = runsOn(kaiBox, ids.k1);
    assert.deepEqual([robinRun?.kind, robinRun?.mode, robinRun?.credentials, robinRun?.home], ["claude", "work", ["ANTHROPIC_API_KEY"], robinBox.home]);
    assert.deepEqual([kaiRun?.kind, kaiRun?.mode, kaiRun?.credentials, kaiRun?.home], ["codex", "work", ["OPENAI_API_KEY"], kaiBox.home]);
    assert.deepEqual(runsOn(robinBox, ids.k1), [], "Kai's task never reached Robin's container");
    assert.deepEqual(runsOn(kaiBox, ids.r1), [], "Robin's task never reached Kai's container");
    assert.ok(robinRun!.cwd!.startsWith(robinBox.home) && kaiRun!.cwd!.startsWith(kaiBox.home), "agents work in the container's own directories");
    for (const [id, runner, driver] of [[ids.r1, robinRunner, "claude-code"], [ids.k1, kaiRunner, "codex"]] as const) {
      const runs = s.store.listRuns(id);
      assert.ok(runs.length > 0 && runs.every((r) => r.runnerId === runner && r.driver === driver && r.agentId?.startsWith("r-")), JSON.stringify(runs));
    }
    const [hostRun] = s.store.listRuns(ids.h1);
    assert.deepEqual([hostRun?.runnerId, hostRun?.driver, hostRun?.agentId?.startsWith("a-")], [null, "simulated", true], "the host's task stays with the crew");
  });

  await t.test("the factory starts no agent CLI for routed work and never holds the containers' credentials", () => {
    assert.deepEqual(tripwire.runs(), [], "the factory's claude and codex were only ever asked for their version");
    assert.ok(tripwire.calls().every((c) => c.probe), JSON.stringify(tripwire.calls()));
    assertSecretFree([server.output()], [ROBIN_SECRET, KAI_SECRET], s.home);
  });

  await t.test("activity, session, usage and commits reach the task, and Crane's own review checks pass", async () => {
    const robinDetail = await detail(ids.r1);
    assert.match(robinDetail.task.sessionId ?? "", /^claude-session-/);
    assert.match(robinDetail.task.report?.summary ?? "", /claude work with credentials: ANTHROPIC_API_KEY$/);
    const tool = robinDetail.events.find((e) => e.type === "tool" && e.message === "Read README.md");
    assert.equal(typeof tool?.data?.runnerJob, "string", "container activity is labelled with its job");
    const robinUsage = robinDetail.runs[0]!;
    assert.deepEqual([robinUsage.costUsd, robinUsage.inputTokens, robinUsage.outputTokens], [0.42, 1200, 80]);
    const kaiDetail = await detail(ids.k1, kai);
    assert.match(kaiDetail.task.sessionId ?? "", /^codex-session-/);
    assert.match(kaiDetail.task.report?.summary ?? "", /codex work with credentials: OPENAI_API_KEY$/);
    assert.ok(kaiDetail.runs[0]!.inputTokens > 0 && kaiDetail.runs[0]!.outputTokens === 120, JSON.stringify(kaiDetail.runs));
    assert.ok(kaiDetail.events.some((e) => e.type === "tool" && e.message === "Edited b.flag"));

    for (const [id, file, text] of [[ids.r1, "robin.txt", "robin's change"], [ids.k1, "kai.txt", "kai's change"]] as const) {
      const task = s.store.getTask(id)!;
      assert.equal(sh(s.checkout, "show", `${task.branch}:${file}`), text, "the container's commit is on Crane's branch");
      const tip = sh(task.worktree!, "rev-parse", "HEAD");
      const review = task.report?.validation?.filter((v) => v.phase === "review" && v.command === "node verify.mjs") ?? [];
      assert.deepEqual(review.map((v) => [v.status, v.commit]), [["passed", tip]], "Crane ran the repo's review check on the commit it landed");
    }
  });

  await t.test("approval merges through landTask; conflicts and failed merge checks go back to the owner's container", async () => {
    // The default branch moves on: shared.txt now conflicts with Robin's branch, and a.flag fails Kai's merge check.
    const commitMain = (file: string, text: string) => {
      writeFileSync(join(s.checkout, file), text);
      sh(s.checkout, "add", file);
      sh(s.checkout, "commit", "-q", "-m", `main: ${file}`);
    };
    commitMain("shared.txt", "main side\n");
    commitMain("a.flag", "a\n");
    const before = { robin: robinBox.agents.runs().length, kai: kaiBox.agents.runs().length };

    const approve = async (id: string, cookie: string) => {
      let reply = await api.call("POST", `/api/tasks/${id}/approve`, { cookie, body: { merge: true } });
      if (reply.status === 400 && /visual inspection/.test(reply.text)) {
        // The crew's simulated report doesn't say whether UI changed, so the operator waives it, as they would.
        const task = s.store.getTask(id)!;
        const commit = sh(task.worktree!, "rev-parse", "HEAD");
        await api.ok("POST", `/api/tasks/${id}/visual-review`, { cookie, body: { status: "waived", commit, note: "No UI in this repo" } });
        reply = await api.call("POST", `/api/tasks/${id}/approve`, { cookie, body: { merge: true } });
      }
      assert.equal(reply.status, 200, reply.text);
    };
    await approve(ids.r1, robin);
    await approve(ids.k1, kai);
    await approve(ids.h1, robin);
    await settled([ids.r1, ids.k1, ids.h1], ["merged", "failed", "needs_review", "blocked"], "the three approvals to land", 90_000);
    for (const id of [ids.r1, ids.k1, ids.h1]) {
      assert.equal(status(id), "merged", JSON.stringify(s.store.listEvents(id).slice(-12).map((e) => e.message)));
    }

    const robinMerge = robinBox.agents.runs().slice(before.robin);
    const kaiMerge = kaiBox.agents.runs().slice(before.kai);
    assert.ok(robinMerge.some((c) => c.mode === "resolve" && c.kind === "claude"), `Robin's container resolved the conflict: ${JSON.stringify(robinMerge)}`);
    assert.ok(kaiMerge.some((c) => c.mode === "fix" && c.kind === "codex"), `Kai's container fixed the merge check: ${JSON.stringify(kaiMerge)}`);
    assert.ok(!robinMerge.some((c) => c.mode === "fix") && !kaiMerge.some((c) => c.mode === "resolve"), "neither container got the other's merge");
    assert.ok(s.store.listRuns(ids.r1).some((r) => r.kind === "resolve_conflicts" && r.runnerId === robinRunner));
    assert.ok(s.store.listRuns(ids.k1).some((r) => r.kind === "fix_checks" && r.runnerId === kaiRunner));
    for (const id of [ids.r1, ids.k1]) {
      const merge = s.store.getTask(id)!.report?.validation?.filter((v) => v.phase === "merge") ?? [];
      assert.ok(merge.some((v) => v.command === "node verify.mjs" && v.status === "passed"), `Crane ran its merge check: ${JSON.stringify(merge)}`);
    }

    // landTask moved main in the operator's checkout, with Robin's resolution and Kai's fix in it.
    const shared = sh(s.checkout, "show", "main:shared.txt");
    assert.match(shared, /main side/);
    assert.match(shared, /robin side/);
    assert.doesNotMatch(shared, /^(<{7}|={7}|>{7})/m);
    assert.equal(sh(s.checkout, "show", "main:robin.txt"), "robin's change");
    assert.equal(sh(s.checkout, "show", "main:kai.txt"), "kai's change");
    assert.equal(sh(s.checkout, "ls-tree", "--name-only", "main", "b.flag"), "", "Kai's container removed what the check named");
    assert.equal(sh(s.checkout, "status", "--porcelain"), "", "the operator's checkout is clean");
    assert.deepEqual(tripwire.runs(), []);
  });

  await t.test("post-mortems inherit the container, and the crew's stay with the crew", async () => {
    const postmortem = (id: string) => s.store.listTasks({}).find((task) => task.postmortemOf === id);
    await until(() => [ids.r1, ids.k1, ids.h1].every((id) => !!postmortem(id)), "three post-mortems to be queued", 30_000);
    const [pr, pk, ph] = [postmortem(ids.r1)!, postmortem(ids.k1)!, postmortem(ids.h1)!];
    assert.deepEqual([pr.runnerId, pk.runnerId, ph.runnerId], [robinRunner, kaiRunner, null]);
    await settled([pr.id, pk.id, ph.id], ["done", "needs_review", "failed", "blocked"], "the post-mortems to finish");
    assert.ok(runsOn(robinBox, pr.id).some((c) => c.readOnly && c.mode === "read"), "Robin's post-mortem ran investigate-only on Robin's container");
    assert.ok(runsOn(kaiBox, pk.id).some((c) => c.readOnly && c.kind === "codex"), "Kai's ran on Kai's container, with the agent Kai chose");
    assert.ok(s.store.listRuns(ph.id).every((r) => r.runnerId === null && r.agentId?.startsWith("a-")));
    assert.deepEqual(tripwire.runs(), []);
  });

  await t.test("cancelling a routed task stops the agent on its container", async () => {
    ids.r2 = await create(robin, { title: "Robin's long job", brief: "FAKE: hang", runnerId: robinRunner });
    await until(() => runsOn(robinBox, ids.r2).some((c) => c.mode === "hang"), "Robin's agent to start the long job");
    const { pid } = runsOn(robinBox, ids.r2).find((c) => c.mode === "hang")!;
    assert.ok(alive(pid));
    await api.ok("POST", `/api/tasks/${ids.r2}/cancel`, { cookie: robin });
    await until(() => !alive(pid), "the container to stop its agent at its next heartbeat", 45_000, 250);
    assert.equal(status(ids.r2), "cancelled");
    assert.equal(s.store.runners.latestJobFor(ids.r2)?.state, "cancelled");
  });

  await t.test("an offline container's lease expires, its task waits, and resumes the session when it's back", async () => {
    ids.k2 = await create(kai, { title: "Kai's second change", brief: "FAKE: write kai2.txt second\nFAKE: hang-once", runnerId: kaiRunner, driver: "codex" });
    await until(() => runsOn(kaiBox, ids.k2).some((c) => c.mode === "hang"), "Kai's agent to start");
    const first = runsOn(kaiBox, ids.k2).find((c) => c.mode === "hang")!;
    await until(() => !!s.store.runners.openJobFor(ids.k2)?.sessionId, "the session to reach Crane");
    const job = s.store.runners.openJobFor(ids.k2)!;
    // The container goes silent, and Crane's clock is moved past its lease and the offline threshold.
    kaiBox.process.child.kill("SIGSTOP");
    try {
      const past = Date.now() - (RUNNER_LIMITS.leaseSeconds + RUNNER_LIMITS.offlineAfterSeconds + 30) * 1000;
      assert.ok(s.store.runners.extendLease(job.id, kaiRunner, iso(past)));
      s.store.runners.touch(kaiRunner, iso(Date.now() - (RUNNER_LIMITS.offlineAfterSeconds + 30) * 1000));
      await until(() => s.store.runners.job(job.id)?.state === "expired", "the lease to expire", 30_000);
      // The run retries once, sending a fresh job that resumes the session; it waits for the container.
      await until(() => !!s.store.runners.openJobFor(ids.k2), "the retry to be sent", 30_000);
      await delay(3000);
      const waiting = s.store.runners.openJobFor(ids.k2)!;
      assert.notEqual(waiting.id, job.id);
      assert.equal(waiting.state, "queued", "nobody claimed it while the container was silent");
      assert.equal((waiting.payload as { resumeSession?: string }).resumeSession, job.sessionId);
      assert.equal(status(ids.k2), "running", "the task waits on its container rather than moving to the crew");
      assert.ok(s.store.listEvents(ids.k2).some((e) => /stopped answering, so its job expired/.test(e.message)));
      assert.ok(s.store.listRuns(ids.k2).every((r) => r.runnerId === kaiRunner));
      assert.ok(alive(first.pid), "the stopped container's agent is still out there");
    } finally {
      kaiBox.process.child.kill("SIGCONT");
    }
    await until(() => !alive(first.pid), "the returning container to be told to stop the expired job", 45_000, 250);
    await settled([ids.k2], ["needs_review", "failed", "blocked"], "the task to run again on Kai's container");
    assert.equal(status(ids.k2), "needs_review", JSON.stringify(s.store.listEvents(ids.k2).map((e) => e.message)));
    const again = runsOn(kaiBox, ids.k2).filter((c) => c.mode !== "hang");
    assert.ok(again.some((c) => c.resume === job.sessionId), `the retry resumed session ${job.sessionId}: ${JSON.stringify(again)}`);
    assert.equal(sh(s.checkout, "show", `${s.store.getTask(ids.k2)!.branch}:kai2.txt`), "second");
    assert.ok(s.store.listRuns(ids.k2).every((r) => r.runnerId === kaiRunner));
  });

  await t.test("with containers required, an operator's task without one is refused, and the host's still goes to the crew", async () => {
    await api.ok("PUT", "/api/settings/runners-required", { cookie: robin, body: { value: "on" } });
    const base = { kind: "maintenance", repoId: s.repo.id, autonomy: "propose", title: "Crew work", brief: "anything" };
    const crew = await api.call("POST", "/api/tasks", { cookie: kai, body: { ...base, runnerId: null } });
    assert.equal(crew.status, 403, crew.text);
    const unrouted = await api.call("POST", "/api/tasks", { cookie: kai, body: base });
    assert.equal(unrouted.status, 403, unrouted.text);
    const others = await api.call("POST", "/api/tasks", { cookie: kai, body: { ...base, runnerId: robinRunner } });
    assert.equal(others.status, 403, "only the owner can route work to a container");
    assert.equal(s.store.listTasks({}).filter((task) => task.title === "Crew work").length, 0);
    assert.match(cli("runners", "required"), /on/);

    cli("do", "--repo", "e2e", "--autonomy", "propose", "--yes", "Host work while containers are required");
    const host = s.store.listTasks({}).find((task) => task.title.includes("Host work"))!;
    await settled([host.id], ["needs_review", "failed", "blocked"], "the host's task to finish");
    assert.equal(status(host.id), "needs_review");
    assert.ok(s.store.listRuns(host.id).every((r) => r.runnerId === null && r.agentId?.startsWith("a-")));
    await api.ok("PUT", "/api/settings/runners-required", { cookie: robin, body: { value: "off" } });
  });

  await t.test("a container's malicious results are refused and change nothing", async () => {
    const issued = await api.ok<{ runner: RunnerSummary; token: string }>("POST", "/api/runners",
      { cookie: kai, body: { name: "rogue", capacity: 4 }, issuesToken: true }, 201);
    tokens.push(issued.token);
    const rogue = new RogueContainer(t, api, issued.token);
    await rogue.online();
    const routed = async (title: string) => create(kai, { title, brief: title, runnerId: issued.runner.id, driver: "codex" });

    const cases = [
      { title: "Not a fast-forward", refs: ["refs/heads/evil"], parents: () => [] as string[], refused: /isn't a fast-forward/ },
      { title: "Extra refs", refs: ["refs/heads/one", "refs/heads/two"], parents: (start: string) => [start], refused: /has 2 refs; Crane accepts exactly one/ },
    ];
    for (const c of cases) {
      const id = await routed(c.title);
      const job = await rogue.claim(id);
      const start = job.tip ?? job.base;
      const task = s.store.getTask(id)!;
      const work = await rogue.clone(job);
      assert.equal(await rogue.returnBundle(job.id, rogue.craft(work, start, c.parents(start), c.refs)), 204, "the API stages it; the factory judges it");
      await settled([id], ["failed", "needs_review", "blocked", "queued"], `${c.title} to be judged`, 30_000);
      const refusal = s.store.listEvents(id).find((e) => e.data?.refused === true);
      assert.match(refusal?.message ?? "", c.refused, JSON.stringify(s.store.listEvents(id).map((e) => e.message)));
      assert.notEqual(status(id), "needs_review");
      assert.equal(sh(task.worktree ?? s.checkout, "rev-parse", task.branch!), start, "Crane's branch didn't move");
      assert.equal(sh(s.checkout, "branch", "--list", "evil", "one", "two"), "", "no ref of the container's reached Crane's repo");
    }

    const id = await routed("Too big");
    const job = await rogue.claim(id);
    assert.equal(await rogue.returnOversized(job.id, RUNNER_LIMITS.bundleBytes + 1), 413);
    assert.equal(s.store.runners.job(job.id)?.state, "claimed", "nothing was taken");
    await api.ok("POST", `/api/tasks/${id}/cancel`, { cookie: kai });
  });

  await t.test("no container token appears in events, API responses, CLI output or the factory's files", async () => {
    const all = s.store.listTasks({});
    for (const task of all) {
      await detail(task.id);
      cli("show", task.id, "--json");
      cli("show", task.id, "--events");
    }
    await api.ok("GET", "/api/runners", { cookie: robin });
    await api.ok("GET", "/api/runners", { cookie: kai });
    await api.ok("GET", "/api/overview", { cookie: robin });
    cli("tasks", "--all", "--json");
    cli("runners", "list");
    cli("runners", "list", "--json");
    const events = JSON.stringify(all.map((task) => s.store.listEvents(task.id)));
    const outputs = [events, ...api.seen, ...cliOutput, server.output(), robinBox.process.output(), kaiBox.process.output()];
    const agentCalls: AgentCall[] = [...robinBox.agents.calls(), ...kaiBox.agents.calls()];
    assert.ok(agentCalls.every((c) => !c.credentials?.includes("CRANE_RUNNER_TOKEN")), "no agent inherited CRANE_RUNNER_TOKEN");
    outputs.push(JSON.stringify(agentCalls));
    assertSecretFree(outputs, [...tokens, ROBIN_SECRET, KAI_SECRET], s.home);
  });
});
