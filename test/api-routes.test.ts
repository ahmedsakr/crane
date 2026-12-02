import "../src/application.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Store } from "@crane/storage";
import { createApp } from "@crane/http-server";

/** Every route the API answers. Paths and methods are the dashboard's and CLI's contract, so they mustn't drift. */
const ROUTES = [
  "DELETE /api/agents/:id/schedules/:scheduleId",
  "DELETE /api/auth/me/sessions/:id",
  "DELETE /api/operators/:id",
  "DELETE /api/operators/invites/:id",
  "DELETE /api/repos/:id",
  "DELETE /api/repos/:id/after-merge/editors/:username",
  "DELETE /api/repos/:id/after-merge/steps",
  "DELETE /api/runners/:id",
  "DELETE /api/tasks/:id/pre-approve",
  "GET /*",
  "GET /api/after-merge/proposals/:id",
  "GET /api/agents",
  "GET /api/agents/:id/schedules",
  "GET /api/analytics",
  "GET /api/auth/me/sessions",
  "GET /api/auth/session",
  "GET /api/blocked",
  "GET /api/crew/schedules",
  "GET /api/drivers",
  "GET /api/factory/postmortem",
  "GET /api/factory/retention",
  "GET /api/goals",
  "GET /api/goals/:id",
  "GET /api/operators",
  "GET /api/operators/invites",
  "GET /api/overview",
  "GET /api/repos",
  "GET /api/repos/:id/after-merge",
  "GET /api/repos/:id/after-merge/changes",
  "GET /api/repos/:id/after-merge/runs",
  "GET /api/repos/:id/checks",
  "GET /api/runner/jobs/:id/bundle",
  "GET /api/runners",
  "GET /api/runners/default",
  "GET /api/settings/runners-required",
  "GET /api/tasks",
  "GET /api/tasks/:id",
  "GET /api/tasks/:id/after-merge-runs",
  "GET /api/tasks/:id/diff",
  "GET /api/tasks/:id/screenshots/:name",
  "GET /api/tasks/:id/stream",
  "GET /api/tasks/queue",
  "PATCH /api/runners/:id",
  "POST /api/after-merge/proposals/:id/approve",
  "POST /api/after-merge/proposals/:id/discard",
  "POST /api/after-merge/proposals/:id/feedback",
  "POST /api/after-merge/runs/:id/cancel",
  "POST /api/after-merge/runs/:id/rerun",
  "POST /api/agents/:id",
  "POST /api/agents/:id/run",
  "POST /api/agents/:id/schedules",
  "POST /api/agents/:id/schedules/:scheduleId",
  "POST /api/auth/invites/accept",
  "POST /api/auth/invites/check",
  "POST /api/auth/me/name",
  "POST /api/auth/me/password",
  "POST /api/auth/me/sessions/sign-out-others",
  "POST /api/auth/sign-in",
  "POST /api/auth/sign-out",
  "POST /api/drivers/:name",
  "POST /api/factory/driver",
  "POST /api/factory/pause",
  "POST /api/factory/postmortem",
  "POST /api/factory/resume",
  "POST /api/factory/retention",
  "POST /api/goals",
  "POST /api/goals/:id/approve",
  "POST /api/goals/:id/cancel",
  "POST /api/goals/:id/feedback",
  "POST /api/goals/:id/plan/tasks/:key/agent",
  "POST /api/goals/:id/tasks/:taskId/retry",
  "POST /api/instruct/draft",
  "POST /api/operators/:id/reset",
  "POST /api/operators/:id/role",
  "POST /api/operators/:id/sign-out",
  "POST /api/operators/invites",
  "POST /api/repos",
  "POST /api/repos/:id/after-merge/discover",
  "POST /api/repos/:id/after-merge/editors",
  "POST /api/repos/:id/tools/allow",
  "POST /api/repos/:id/tools/disallow",
  "POST /api/repos/:id/tools/keep-blocked",
  "POST /api/runner/heartbeat",
  "POST /api/runner/jobs/:id/events",
  "POST /api/runner/jobs/:id/result",
  "POST /api/runner/jobs/:id/session",
  "POST /api/runner/jobs/claim",
  "POST /api/runners",
  "POST /api/runners/:id/rotate",
  "POST /api/tasks",
  "POST /api/tasks/:id/agent",
  "POST /api/tasks/:id/approve",
  "POST /api/tasks/:id/cancel",
  "POST /api/tasks/:id/follow-up",
  "POST /api/tasks/:id/merge",
  "POST /api/tasks/:id/move",
  "POST /api/tasks/:id/pre-approve",
  "POST /api/tasks/:id/reject",
  "POST /api/tasks/:id/retry",
  "POST /api/tasks/:id/schedule",
  "POST /api/tasks/:id/send-back",
  "POST /api/tasks/:id/visual-review",
  "POST /api/tasks/:id/waive-prerequisites",
  "PUT /api/after-merge/proposals/:id/plan",
  "PUT /api/goals/:id/plan",
  "PUT /api/repos/:id/after-merge/enabled",
  "PUT /api/repos/:id/after-merge/steps",
  "PUT /api/repos/:id/checks",
  "PUT /api/repos/:id/tools/commands",
  "PUT /api/runner/jobs/:id/screenshots/:name",
  "PUT /api/runners/default",
  "PUT /api/settings/runners-required",
  "PUT /api/tasks/:id/runner",
];

function routeTable(app: ReturnType<typeof createApp>) {
  return app.routes.filter((r) => r.method !== "ALL").map((r) => `${r.method} ${r.path}`);
}

test("api routes: paths and methods stay as they are", () => {
  const store = new Store(":memory:");
  try {
    const table = routeTable(createApp(store));
    assert.deepEqual([...table].sort(), ROUTES);
    // Hono tries routes in order: the queue must win over a task called "queue", and the web app catches only the rest.
    assert.ok(table.indexOf("GET /api/tasks/queue") < table.indexOf("GET /api/tasks/:id"));
    assert.equal(table.at(-1), "GET /*");
  } finally { store.close(); }
});

test("api routes: route source never uses Hono's unbounded JSON reader", () => {
  const dir = fileURLToPath(new URL("../packages/http-server/src/routes/", import.meta.url));
  const files = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((name) => /\.[jt]sx?$/.test(name));
  assert.ok(files.includes("auth.ts"));
  for (const file of files) {
    assert.doesNotMatch(readFileSync(join(dir, file), "utf8"), /\bc\s*\.\s*req\s*\.\s*(?:raw\s*\.\s*)?json\s*[<(]/, file);
  }
});

test("api routes: analytics days and blocked minimums reach storage as bounded integers", async (t) => {
  const store = new Store(":memory:");
  try {
    const app = createApp(store);
    const analytics = t.mock.method(store, "analytics");
    const blocked = t.mock.method(store, "blockedTools");
    const tests = [
      { route: "/api/analytics", param: "days", fallback: 30, max: 366, read: () => analytics.mock.calls.at(-1)?.arguments[0] },
      { route: "/api/blocked", param: "min", fallback: 1, max: 10_000, read: () => blocked.mock.calls.at(-1)?.arguments[0]?.minTasks },
    ];
    for (const { route, param, fallback, max, read } of tests) {
      const cases = [[undefined, fallback], ["", fallback], ["abc", fallback], ["0", 1], ["-99", 1],
        ["2.9", 2], [String(max), max], ["999999999", max], ["Infinity", max]] as const;
      for (const [input, expected] of cases) {
        const path = input === undefined ? route : `${route}?${param}=${input}`;
        assert.equal((await app.request(path)).status, 200, path);
        assert.equal(read(), expected, path);
      }
    }
  } finally { store.close(); }
});

test("api routes: operator JSON accepts 1 MiB and rejects larger bodies", async () => {
  const store = new Store(":memory:");
  try {
    const app = createApp(store);
    const body = JSON.stringify({ text: "Review the documentation" }).padEnd(1024 * 1024);
    const draft = (text: string) => app.request("/api/instruct/draft", { method: "POST", body: text });
    assert.equal((await draft(body)).status, 200);
    assert.equal((await draft(body + " ")).status, 413);

    const decision = await app.request("/api/tasks/missing/approve", { method: "POST", body: body + " " });
    assert.equal(decision.status, 413);
  } finally { store.close(); }
});

test("api routes: cross-origin and non-loopback requests are refused before any route", async () => {
  const store = new Store(":memory:");
  try {
    const repo = store.addRepo({ path: "/repo" });
    const task = store.createTask({ kind: "maintenance", title: "Refused", brief: "", repoId: repo.id, autonomy: "propose" });
    store.updateTask(task.id, { status: "needs_review", branch: `crane/${task.id}` });
    const app = createApp(store);
    const snapshot = () => ({ tasks: store.listTasks(), events: store.eventsSince(0), repos: store.listRepos(), agents: store.listAgents() });
    const before = snapshot();
    // Real ids, so a route that ran would act on something instead of answering 404.
    const params: Record<string, string> = { id: task.id, taskId: task.id, name: "shot.png", key: "a", scheduleId: "s" };
    const paths = ROUTES.map((route) => {
      const [method, path] = route.split(" ") as [string, string];
      return [method, path === "/*" ? "/tasks" : path.replace(/:(\w+)/g, (_, p: string) => params[p] ?? p)] as const;
    });
    const forgeries: Record<string, string>[] = [{ origin: "https://evil.example" }, { "sec-fetch-site": "cross-site" }];
    for (const [method, path] of paths) {
      const rebound = await app.request(`http://evil.example:4471${path}`, { method });
      assert.equal(rebound.status, 403, `rebound: ${method} ${path}`);
      assert.deepEqual(await rebound.json(), { error: "This dashboard only answers on localhost" });
      if (method === "GET") continue;
      for (const headers of forgeries) {
        const forged = await app.request(`http://localhost${path}`, {
          method, headers: { "content-type": "text/plain", ...headers }, body: "{}",
        });
        assert.equal(forged.status, 403, `forged: ${method} ${path}`);
        assert.deepEqual(await forged.json(), { error: "Cross-origin requests can't change anything" });
      }
    }
    assert.deepEqual(snapshot(), before);
  } finally { store.close(); }
});
