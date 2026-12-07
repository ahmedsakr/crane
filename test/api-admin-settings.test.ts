import "../src/application.js";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { ADMIN_ONLY, canAdminister } from "@crane/contracts";
import { OperatorActions } from "@crane/factory/actions";
import { createApp } from "@crane/http-server";
import { Store } from "@crane/storage";
import { call, cookieFrom } from "./support/api-client.js";
import { temporaryRoot } from "./support/fixtures.js";
import { sh } from "./support/git.js";

/**
 * Settings that decide what runs on the host are for admins and the host. A signed-in operator who isn't an admin
 * gets 403 and changes nothing; an admin, and the dashboard on loopback before anyone signs in, can change each one.
 */

const HOST = { kind: "host", name: "test" } as const;
const PASSWORD = "test password for admin settings";

type Restricted = { name: string; method: string; path: string; body: unknown; status?: number; refusal: string };

/** Every admin-only route, in an order an admin can run straight through: allow comes back after disallow. */
function restricted(repoId: string, checkout: string): Restricted[] {
  const repo = `/api/repos/${repoId}`;
  return [
    { name: "connect a repo", method: "POST", path: "/api/repos", body: { path: checkout, name: "app" }, status: 201, refusal: ADMIN_ONLY.repos },
    { name: "set checks", method: "PUT", path: `${repo}/checks`, body: ["npm test"], refusal: ADMIN_ONLY.checks },
    { name: "disallow a command", method: "POST", path: `${repo}/tools/disallow`, body: { rule: "npm ci" }, refusal: ADMIN_ONLY.commands },
    { name: "allow a command", method: "POST", path: `${repo}/tools/allow`, body: { rule: "npm ci" }, refusal: ADMIN_ONLY.commands },
    { name: "choose command access", method: "PUT", path: `${repo}/tools/commands`, body: { commands: "most" }, refusal: ADMIN_ONLY.commands },
    { name: "tune an agent", method: "POST", path: "/api/drivers/claude-code", body: { effort: "high" }, refusal: ADMIN_ONLY.agents },
    { name: "choose the default agent", method: "POST", path: "/api/factory/driver", body: { driver: "simulated" }, refusal: ADMIN_ONLY.agents },
    { name: "set retention", method: "POST", path: "/api/factory/retention", body: { finishedTaskDays: 30 }, refusal: ADMIN_ONLY.factory },
    { name: "set post-mortems", method: "POST", path: "/api/factory/postmortem", body: { when: "always" }, refusal: ADMIN_ONLY.factory },
    { name: "configure a crew member", method: "POST", path: "/api/agents/a-jib", body: { active: false }, refusal: ADMIN_ONLY.crew },
    { name: "remove a repo", method: "DELETE", path: repo, body: {}, refusal: ADMIN_ONLY.repos },
  ];
}

/** An app on loopback with a connected repo that allows `npm ci`, a crew member, and a git checkout to connect. */
function fixture(t: TestContext) {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const actions = new OperatorActions(store);
  const app = createApp(store, { log: () => {} });
  const shop = store.addRepo({ path: "/shop", name: "shop" });
  actions.allowTool(HOST, shop.id, "npm ci");
  store.upsertAgent({ id: "a-jib", name: "Jib", driver: "simulated" });
  const checkout = temporaryRoot(t, "crane-admin-settings-");
  sh(checkout, "init", "-q", "-b", "main");
  sh(checkout, "commit", "--allow-empty", "-qm", "init");
  const request = (method: string, path: string, body?: unknown, cookie?: string) => call(app, method, path, { body, cookie });
  const add = async (username: string, role: "admin" | "operator") => {
    const operator = await actions.addOperator(HOST, { username, name: username, role, password: PASSWORD });
    const res = await request("POST", "/api/auth/sign-in", { username, password: PASSWORD });
    assert.equal(res.status, 200);
    return { id: operator.id, cookie: cookieFrom(res) };
  };
  return { store, actions, request, add, routes: restricted(shop.id, checkout), shop };
}

/** Everything the restricted routes can change. */
async function settings(store: Store, actions: OperatorActions, repoId: string) {
  return JSON.stringify({
    repos: store.listRepos().map((r) => r.path),
    checks: store.repoChecks(repoId),
    tools: store.repoTools(repoId),
    drivers: (await actions.drivers()).map(({ name, isDefault, model, effort }) => ({ name, isDefault, model, effort })),
    retention: store.retentionSettings(),
    postmortem: store.postmortemSettings(),
    crew: store.listAgents().map(({ id, active }) => ({ id, active })),
  });
}

async function expectStatus(res: Promise<Response>, status: number, what: string) {
  const response = await res;
  const body = await response.json() as { error?: string };
  assert.equal(response.status, status, `${what}: ${JSON.stringify(body)}`);
  return body;
}

async function runAll(routes: Restricted[], request: (m: string, p: string, b?: unknown, c?: string) => Promise<Response>, cookie?: string) {
  for (const route of routes) await expectStatus(request(route.method, route.path, route.body, cookie), route.status ?? 200, route.name);
}

test("admin settings API: an operator who isn't an admin gets 403 on each route and changes nothing", async (t) => {
  const { store, actions, request, add, routes, shop } = fixture(t);
  await add("sam", "admin");
  const kim = await add("kim", "operator");
  const before = await settings(store, actions, shop.id);

  for (const route of routes) {
    const body = await expectStatus(request(route.method, route.path, route.body, kim.cookie), 403, route.name);
    assert.equal(body.error, route.refusal, route.name);
  }
  const probe = await expectStatus(request("POST", "/api/repos", { path: "/etc" }, kim.cookie), 403, "probe a host path");
  assert.equal(probe.error, ADMIN_ONLY.repos, "refused before Crane looks at the path");
  assert.equal(await settings(store, actions, shop.id), before);
});

test("admin settings API: an admin can change each setting", async (t) => {
  const { store, actions, request, add, routes, shop } = fixture(t);
  const sam = await add("sam", "admin");
  const before = await settings(store, actions, shop.id);

  await runAll(routes, request, sam.cookie);
  assert.notEqual(await settings(store, actions, shop.id), before);
  assert.equal(store.getRepo(shop.id), null, "the last route removed the repo");
  assert.ok(store.listRepos().some((r) => r.name === "app"), "the checkout is connected");
  assert.equal(store.retentionSettings().finishedTaskDays, 30);
  assert.equal(store.postmortemSettings().when, "always");
  assert.equal(store.listAgents().find((a) => a.id === "a-jib")?.active, false);
});

test("admin settings API: with no operators on loopback, the dashboard changes each setting as the host", async (t) => {
  const { store, request, routes, shop } = fixture(t);

  assert.equal((await request("GET", "/api/auth/session")).status, 200);
  await runAll(routes, request);
  assert.equal(store.getRepo(shop.id), null);
  assert.deepEqual(store.repoChecks(store.listRepos().find((r) => r.name === "app")!.id), []);
  assert.equal(store.retentionSettings().finishedTaskDays, 30);
});

test("admin settings API: operators keep reading, pausing, and keeping commands blocked; a demotion applies next request", async (t) => {
  const { request, add, shop } = fixture(t);
  const sam = await add("sam", "admin");
  const kim = await add("kim", "operator");

  await expectStatus(request("GET", `/api/repos/${shop.id}/checks`, undefined, kim.cookie), 200, "read checks");
  await expectStatus(request("GET", "/api/factory/retention", undefined, kim.cookie), 200, "read retention");
  await expectStatus(request("POST", `/api/repos/${shop.id}/tools/keep-blocked`, { rule: "make deploy" }, kim.cookie), 200, "keep blocked");
  await expectStatus(request("POST", "/api/factory/pause", {}, kim.cookie), 200, "pause");
  await expectStatus(request("POST", "/api/factory/resume", {}, kim.cookie), 200, "resume");

  await expectStatus(request("POST", `/api/operators/${kim.id}/role`, { role: "admin" }, sam.cookie), 200, "promote");
  await expectStatus(request("PUT", `/api/repos/${shop.id}/checks`, ["npm test"], kim.cookie), 200, "as an admin");
  await expectStatus(request("POST", `/api/operators/${kim.id}/role`, { role: "operator" }, sam.cookie), 200, "demote");
  await expectStatus(request("PUT", `/api/repos/${shop.id}/checks`, [], kim.cookie), 403, "after the demotion");
});

test("canAdminister: admins, and anyone when sign-in isn't required; not operators, and not before the status is known", () => {
  const profile = (role: "admin" | "operator") => ({ id: "op-1", username: "kim", name: "Kim", role, createdAt: "", lastSeenAt: null });
  assert.equal(canAdminister(null), false);
  assert.equal(canAdminister({ required: false, operator: null }), true);
  assert.equal(canAdminister({ required: true, operator: null }), false);
  assert.equal(canAdminister({ required: true, operator: profile("operator") }), false);
  assert.equal(canAdminister({ required: true, operator: profile("admin") }), true);
});

test("admin settings actions: the host counts as an admin, and an unknown operator is refused", async (t) => {
  const { store, actions, shop } = fixture(t);
  const ghost = { kind: "operator", id: "op-missing", name: "Ghost" } as const;
  assert.deepEqual(actions.configureChecks(HOST, shop.id, [" npm test "]), ["npm test"]);
  assert.throws(() => actions.configureChecks(ghost, shop.id, []), { status: 403, message: ADMIN_ONLY.checks });
  await assert.rejects(actions.configureCrew(ghost, "a-jib", { active: false }), { status: 403, message: ADMIN_ONLY.crew });
  await assert.rejects(actions.setDefaultDriver(ghost, "simulated"), { status: 403, message: ADMIN_ONLY.agents });
  assert.deepEqual(store.repoChecks(shop.id), ["npm test"]);
});
