import type { Hono } from "hono";
import { requestActor } from "../auth.js";
import { boundedJson } from "../body.js";
import type { RouteDeps } from "./deps.js";

/**
 * Factory-wide settings: agents and their defaults, post-mortems, retention, and pausing. Changing a setting is for
 * admins and the host; any operator may read them, and pause or resume.
 */
export function registerFactoryRoutes(api: Hono, { actions, factoryState }: RouteDeps): void {
  /** The agents tasks can run on (Claude Code, Codex, …) and which one is the default. */
  api.get("/drivers", async (c) => c.json(await actions.drivers()));
  /** The model and effort one agent runs with. */
  api.post("/drivers/:name", async (c) =>
    c.json(await actions.configureDriver(requestActor(c), c.req.param("name"), await boundedJson(c.req.raw))),
  );
  api.post("/factory/driver", async (c) => {
    const { driver } = await boundedJson<{ driver: string }>(c.req.raw);
    return c.json(await actions.setDefaultDriver(requestActor(c), driver));
  });
  api.get("/factory/postmortem", (c) => c.json(actions.postmortemSettings()));
  api.post("/factory/postmortem", async (c) => c.json(actions.configurePostmortem(requestActor(c), await boundedJson(c.req.raw))));
  api.get("/factory/retention", (c) => c.json(actions.retentionSettings()));
  api.post("/factory/retention", async (c) => c.json(actions.configureRetention(requestActor(c), await boundedJson(c.req.raw))));

  api.post("/factory/pause", (c) => {
    actions.pause();
    return c.json(factoryState());
  });
  api.post("/factory/resume", (c) => {
    actions.resume();
    return c.json(factoryState());
  });
}
