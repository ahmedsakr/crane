import type { Hono } from "hono";
import { boundedJson, optionalJsonObject } from "../body.js";
import type { RouteDeps } from "./deps.js";
import { positiveQueryInt } from "./query.js";

const MAX_BLOCKED_MIN_TASKS = 10_000;

/** Connected repositories, their checks, and the command permissions their tasks run with. */
export function registerRepoRoutes(api: Hono, { store, actions }: RouteDeps): void {
  api.get("/repos", (c) => c.json(store.listRepos()));
  api.get("/repos/:id/checks", (c) => {
    const repo = store.getRepo(c.req.param("id"));
    if (!repo) return c.json({ error: "No such repo" }, 404);
    return c.json(store.repoChecks(repo.id));
  });
  api.put("/repos/:id/checks", async (c) => {
    const commands = await boundedJson(c.req.raw);
    if (!store.getRepo(c.req.param("id"))) return c.json({ error: "No such repo" }, 404);
    return c.json(actions.configureChecks(c.req.param("id"), commands));
  });
  api.post("/repos", async (c) => {
    const { path, name } = await boundedJson<{ path: string; name?: string }>(c.req.raw);
    return c.json(await actions.connectRepo(path, name), 201);
  });
  api.delete("/repos/:id", (c) => {
    actions.removeRepo(c.req.param("id"));
    return c.json({ ok: true });
  });

  api.get("/blocked", (c) =>
    c.json(store.blockedTools({
      repoId: c.req.query("repo") || undefined, minTasks: positiveQueryInt(c.req.query("min"), 1, MAX_BLOCKED_MIN_TASKS),
    })),
  );
  api.post("/repos/:id/tools/allow", async (c) => {
    const { rule, taskId } = await boundedJson<{ rule: string; taskId?: string }>(c.req.raw);
    return c.json(actions.allowTool(c.req.param("id"), rule, taskId));
  });
  api.post("/repos/:id/tools/keep-blocked", async (c) => {
    const { rule, taskId } = await boundedJson<{ rule: string; taskId?: string }>(c.req.raw);
    return c.json(actions.keepBlocked(c.req.param("id"), rule, taskId));
  });
  api.post("/repos/:id/tools/disallow", async (c) => {
    const { rule } = await boundedJson<{ rule: string }>(c.req.raw);
    return c.json(actions.disallowTool(c.req.param("id"), rule));
  });
  api.put("/repos/:id/tools/commands", async (c) => {
    const { commands, taskId } = await optionalJsonObject<{ commands?: unknown; taskId?: unknown }>(c.req.raw);
    if (!store.getRepo(c.req.param("id"))) return c.json({ error: "No such repo" }, 404);
    return c.json(actions.setCommandAccess(c.req.param("id"), commands, typeof taskId === "string" ? taskId : undefined));
  });
}
