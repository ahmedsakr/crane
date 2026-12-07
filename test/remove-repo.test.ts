import "../src/application.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { Store } from "@crane/storage";
import { OperatorActions } from "@crane/factory/actions";
import { createApp } from "@crane/http-server";

function setup() {
  const store = new Store(":memory:");
  const app = store.addRepo({ path: "/app", name: "app" });
  const factory = store.addRepo({ path: "/factory", name: "crane", isFactory: true });
  return { store, actions: new OperatorActions(store), app, factory };
}

test("removeRepo: disconnects a repo, keeps the factory's own, and ignores an unknown id", (t) => {
  const { store, actions, app, factory } = setup();
  t.after(() => store.close());

  const host = { kind: "host", name: "test" } as const;
  actions.removeRepo(host, "r-missing");
  actions.removeRepo(host, factory.id);
  assert.deepEqual(store.listRepos().map((r) => r.id).sort(), [app.id, factory.id].sort());

  actions.removeRepo(host, app.id);
  assert.equal(store.getRepo(app.id), null);
  assert.deepEqual(store.listRepos().map((r) => r.id), [factory.id]);
});

test("api: removing a repo answers ok whether or not anything changed", async (t) => {
  const { store, app, factory } = setup();
  t.after(() => store.close());
  const server = createApp(store);
  const remove = (id: string) => server.request(`/api/repos/${id}`, { method: "DELETE" });

  for (const id of ["r-missing", factory.id, app.id]) {
    const response = await remove(id);
    assert.equal(response.status, 200, id);
    assert.deepEqual(await response.json(), { ok: true }, id);
  }
  assert.deepEqual(store.listRepos().map((r) => r.id), [factory.id]);
});
