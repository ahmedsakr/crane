import type { Hono } from "hono";
import type { TaskRunOptions } from "@crane/contracts";
import { afterMergeActor } from "../auth.js";
import { boundedJsonObject } from "../body.js";
import type { RouteDeps } from "./deps.js";

const REPO = "/repos/:id/after-merge";
const PROPOSAL = "/after-merge/proposals/:id";
const RUN = "/after-merge/runs/:id";
const RECENT_HISTORY = 20;
const BODY_BYTES = 512 * 1024;

function registerRepoAfterMerge(api: Hono, { store, actions: { afterMerge } }: RouteDeps): void {
  api.use(`${REPO}/*`, async (c, next) => {
    const id = c.req.param("id");
    if (!id || !store.getRepo(id)) return c.json({ error: "No such repo" }, 404);
    return next();
  });
  api.get(REPO, (c) => c.json(afterMerge.view(afterMergeActor(c), c.req.param("id"))));
  api.put(`${REPO}/steps`, async (c) => {
    const { steps } = await boundedJsonObject<{ steps: unknown }>(c.req.raw, BODY_BYTES);
    return c.json(afterMerge.setSteps(afterMergeActor(c), c.req.param("id"), steps));
  });
  api.delete(`${REPO}/steps`, (c) => c.json(afterMerge.clear(afterMergeActor(c), c.req.param("id"))));
  api.put(`${REPO}/enabled`, async (c) => {
    const { enabled } = await boundedJsonObject<{ enabled: unknown }>(c.req.raw, BODY_BYTES);
    return c.json(afterMerge.setEnabled(afterMergeActor(c), c.req.param("id"), enabled));
  });
  api.post(`${REPO}/discover`, async (c) => {
    const { prompt, driver, model, effort } = await boundedJsonObject<TaskRunOptions & { prompt: unknown }>(c.req.raw, BODY_BYTES);
    return c.json(afterMerge.discover(afterMergeActor(c), c.req.param("id"), prompt, { driver, model, effort }), 201);
  });
  api.get(`${REPO}/runs`, (c) => {
    const repo = store.getRepo(c.req.param("id"));
    if (!repo) return c.json({ error: "No such repo" }, 404);
    return c.json(store.afterMerge.listForRepo(repo.id, RECENT_HISTORY));
  });
  api.get(`${REPO}/changes`, (c) => {
    const repo = store.getRepo(c.req.param("id"));
    if (!repo) return c.json({ error: "No such repo" }, 404);
    return c.json(store.afterMerge.changes(repo.id, RECENT_HISTORY));
  });
  api.post(`${REPO}/editors`, async (c) => {
    const { username } = await boundedJsonObject<{ username: unknown }>(c.req.raw, BODY_BYTES);
    return c.json(afterMerge.grantEditor(afterMergeActor(c), c.req.param("id"), username));
  });
  api.delete(`${REPO}/editors/:username`, (c) =>
    c.json(afterMerge.revokeEditor(afterMergeActor(c), c.req.param("id"), c.req.param("username"))),
  );
}

function registerProposals(api: Hono, { store, actions: { afterMerge } }: RouteDeps): void {
  api.get(PROPOSAL, (c) => {
    const proposal = store.afterMerge.get(c.req.param("id"));
    if (!proposal) return c.json({ error: "No such after-merge proposal" }, 404);
    return c.json(proposal);
  });
  api.post(`${PROPOSAL}/feedback`, async (c) => {
    const { revision, text } = await boundedJsonObject<{ revision: unknown; text: unknown }>(c.req.raw, BODY_BYTES);
    return c.json(afterMerge.sendFeedback(afterMergeActor(c), c.req.param("id"), revision, text));
  });
  api.put(`${PROPOSAL}/plan`, async (c) => {
    const { revision, steps } = await boundedJsonObject<{ revision: unknown; steps: unknown }>(c.req.raw, BODY_BYTES);
    return c.json(afterMerge.editPlan(afterMergeActor(c), c.req.param("id"), revision, steps));
  });
  api.post(`${PROPOSAL}/approve`, async (c) => {
    const { revision, enable, steps } = await boundedJsonObject<{ revision: unknown; enable?: unknown; steps?: unknown }>(c.req.raw, BODY_BYTES);
    return c.json(afterMerge.approve(afterMergeActor(c), c.req.param("id"), revision, { enable, steps }));
  });
  api.post(`${PROPOSAL}/discard`, (c) => c.json(afterMerge.discard(afterMergeActor(c), c.req.param("id"))));
}

export function registerAfterMergeRoutes(api: Hono, deps: RouteDeps): void {
  registerRepoAfterMerge(api, deps);
  registerProposals(api, deps);
  const { store, actions: { afterMerge } } = deps;
  api.get("/tasks/:id/after-merge-runs", (c) => {
    const task = store.getTask(c.req.param("id"));
    if (!task) return c.json({ error: "No such task" }, 404);
    return c.json(store.afterMerge.listForTask(task.id));
  });
  api.post(`${RUN}/rerun`, (c) => c.json(afterMerge.rerun(afterMergeActor(c), c.req.param("id"))));
  api.post(`${RUN}/cancel`, (c) => c.json(afterMerge.cancel(afterMergeActor(c), c.req.param("id"))));
}
