import "../src/application.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { EventActor } from "@crane/contracts";
import { Store } from "@crane/storage";
import { OperatorActions } from "@crane/factory/actions";
import { AccessError } from "../packages/factory/src/actions/access-errors.js";
import {
  afterMergeView,
  canChangeAfterMerge,
  grantEditor,
  requireAfterMergeEditor,
  revokeEditor,
} from "../packages/factory/src/actions/after-merge-access.js";

const HOST: EventActor = { kind: "host", name: "ahmed" };
const AT = Date.parse("2026-12-01T12:00:00.000Z");

/** An in-memory factory with one repo, an admin, and two plain operators. */
async function setup() {
  const store = new Store(":memory:");
  const actions = new OperatorActions(store, () => AT);
  const deps = { store, now: () => AT };
  const repo = store.addRepo({ path: "/site" });
  const other = store.addRepo({ path: "/api" });
  const add = async (username: string, role: "admin" | "operator") => {
    const p = await actions.addOperator(HOST, { username, name: username, role, password: `${username} password!!` });
    return { kind: "operator", id: p.id, name: p.name } as EventActor & { kind: "operator" };
  };
  const [admin, alex, blake] = [await add("sam", "admin"), await add("alex", "operator"), await add("blake", "operator")];
  return { store, actions, deps, repo, other, admin, alex, blake };
}

const changeRows = (store: Store, repoId: string) =>
  store.afterMerge.changes(repoId, 50).map(({ by, action, detail }) => ({ by, action, detail }));

test("after-merge access: host, admins and granted editors can change steps; others cannot", async () => {
  const { store, deps, repo, other, admin, alex, blake } = await setup();
  grantEditor(deps, admin, repo.id, "alex");
  const can = (actor: EventActor | null, repoId = repo.id) => canChangeAfterMerge(store, actor, repoId);
  assert.equal(can(HOST), true);
  assert.equal(can(admin), true);
  assert.equal(can(admin, other.id), true, "admins can change every repo");
  assert.equal(can(alex), true);
  assert.equal(can(alex, other.id), false, "a grant covers only its repo");
  assert.equal(can(blake), false);
  assert.equal(can(null), false);
  assert.equal(can({ kind: "operator", id: "o-missing", name: "ghost" }), false, "an unknown operator id has no access");
  assert.doesNotThrow(() => requireAfterMergeEditor(store, alex, repo.id));
  for (const actor of [blake, null]) {
    assert.throws(() => requireAfterMergeEditor(store, actor, repo.id), (err: unknown) =>
      err instanceof AccessError && err.status === 403 && /after-merge editors can change its after-merge steps/.test(err.message));
  }
});

test("after-merge access: an admin demoted to operator loses access unless granted", async () => {
  const { store, actions, deps, repo, other, admin } = await setup();
  const casey = await actions.addOperator(HOST, { username: "casey", name: "casey", role: "admin", password: "casey password!!" });
  const caseyActor: EventActor = { kind: "operator", id: casey.id, name: casey.name };
  assert.equal(canChangeAfterMerge(store, caseyActor, repo.id), true);
  assert.throws(() => grantEditor(deps, admin, repo.id, "casey"), /is an admin and can already change/);
  actions.setOperatorRole(admin, casey.id, "operator");
  assert.equal(canChangeAfterMerge(store, caseyActor, repo.id), false, "demotion takes effect immediately");
  grantEditor(deps, admin, repo.id, "casey");
  assert.equal(canChangeAfterMerge(store, caseyActor, repo.id), true);
  assert.equal(canChangeAfterMerge(store, caseyActor, other.id), false);
  revokeEditor(deps, admin, repo.id, "casey");
  assert.equal(canChangeAfterMerge(store, caseyActor, repo.id), false, "revoking takes effect immediately");
});

test("after-merge access: removing an operator revokes their access and their grants", async () => {
  const { store, actions, deps, repo, admin, alex } = await setup();
  grantEditor(deps, admin, repo.id, "alex");
  actions.removeOperator(admin, alex.id);
  assert.equal(canChangeAfterMerge(store, alex, repo.id), false);
  assert.deepEqual(store.afterMerge.editors(repo.id), []);
  assert.equal(store.afterMerge.isEditor(repo.id, alex.id), false);
});

test("after-merge access: only admins grant or revoke editors", async () => {
  const { store, deps, repo, admin, alex, blake } = await setup();
  grantEditor(deps, admin, repo.id, "alex");
  const refused = (err: unknown) => err instanceof AccessError && err.status === 403 && err.message === "Only admins can choose after-merge editors";
  assert.throws(() => grantEditor(deps, alex, repo.id, "blake"), refused, "an editor is not an admin");
  assert.throws(() => grantEditor(deps, blake, repo.id, "blake"), refused);
  assert.throws(() => revokeEditor(deps, blake, repo.id, "alex"), refused);
  assert.throws(() => grantEditor(deps, { kind: "operator", id: "o-missing", name: "ghost" }, repo.id, "blake"), refused);
  assert.deepEqual(store.afterMerge.editors(repo.id).map((e) => e.username), ["alex"]);
  assert.equal(changeRows(store, repo.id).length, 1, "refused changes are not logged");
});

test("after-merge access: granting an admin, an unknown user or an unknown repo is refused", async () => {
  const { store, deps, repo, admin } = await setup();
  assert.throws(() => grantEditor(deps, HOST, repo.id, "sam"), /sam is an admin/);
  assert.throws(() => grantEditor(deps, HOST, repo.id, "nobody"), /No operator nobody/);
  assert.throws(() => grantEditor(deps, HOST, repo.id, 42), /No operator 42/);
  assert.throws(() => grantEditor(deps, admin, "r-missing", "alex"), /No repo r-missing/);
  assert.throws(() => revokeEditor(deps, admin, repo.id, "blake"), /blake isn't an after-merge editor/);
  assert.deepEqual(store.afterMerge.editors(repo.id), []);
  assert.deepEqual(changeRows(store, repo.id), []);
});

test("after-merge access: every grant and revoke is logged with who did it", async () => {
  const { store, deps, repo, admin } = await setup();
  const editors = grantEditor(deps, admin, repo.id, " Alex ");
  assert.deepEqual(editors.map(({ username, grantedBy, grantedAt }) => ({ username, grantedBy, grantedAt })),
    [{ username: "alex", grantedBy: { kind: "operator", id: admin.id, name: "sam" }, grantedAt: "2026-12-01T12:00:00.000Z" }]);
  grantEditor(deps, HOST, repo.id, "alex");
  grantEditor(deps, HOST, repo.id, "blake");
  assert.deepEqual(revokeEditor(deps, HOST, repo.id, "alex").map((e) => e.username), ["blake"]);
  assert.deepEqual(changeRows(store, repo.id).reverse(), [
    { by: { kind: "operator", id: admin.id, name: "sam" }, action: "granted", detail: "Granted alex" },
    { by: { kind: "host", name: "ahmed" }, action: "granted", detail: "Granted blake" },
    { by: { kind: "host", name: "ahmed" }, action: "revoked", detail: "Revoked alex" },
  ], "a repeated grant changes nothing and logs nothing");
});

test("after-merge access: the view says what the actor may do", async () => {
  const { store, deps, repo, admin, alex, blake } = await setup();
  grantEditor(deps, admin, repo.id, "alex");
  const view = (actor: EventActor | null) => {
    const { canChange, canManageEditors } = afterMergeView(store, actor, repo.id);
    return { canChange, canManageEditors };
  };
  assert.deepEqual(view(HOST), { canChange: true, canManageEditors: true });
  assert.deepEqual(view(admin), { canChange: true, canManageEditors: true });
  assert.deepEqual(view(alex), { canChange: true, canManageEditors: false });
  assert.deepEqual(view(blake), { canChange: false, canManageEditors: false });
  assert.deepEqual(view(null), { canChange: false, canManageEditors: false });
  const full = afterMergeView(store, blake, repo.id);
  assert.deepEqual([full.config.repoId, full.config.enabled, full.config.steps], [repo.id, false, []]);
  assert.equal(full.proposal, null);
  assert.deepEqual(full.editors.map((e) => e.username), ["alex"]);
  assert.deepEqual(full.recentChanges.map((c) => c.action), ["granted"]);
  for (let i = 0; i < 25; i++) store.afterMerge.recordChange(repo.id, HOST, "enabled", `change ${i}`, "2026-12-01T12:00:00.000Z");
  assert.equal(afterMergeView(store, HOST, repo.id).recentChanges.length, 20);
  assert.throws(() => afterMergeView(store, HOST, "r-missing"), /No repo r-missing/);
});
