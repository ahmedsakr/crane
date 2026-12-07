import type { Hono } from "hono";
import type { RoleRunOptions } from "@crane/contracts";
import { requestActor } from "../auth.js";
import { boundedJson, optionalJsonObject } from "../body.js";
import type { RouteDeps } from "./deps.js";
import { taskPayloads } from "./task-payloads.js";

/** Crew members, their maintenance runs, and their recurring schedules. Only admins and the host change a member. */
export function registerCrewRoutes(api: Hono, { store, actions }: RouteDeps): void {
  api.post("/agents/:id", async (c) =>
    c.json(await actions.configureCrew(requestActor(c), c.req.param("id"), await boundedJson(c.req.raw))),
  );
  /** Start a crew member's maintenance run, assigned to them. */
  api.post("/agents/:id/run", async (c) => {
    const task = await actions.runRole(c.req.param("id"), await optionalJsonObject<RoleRunOptions>(c.req.raw));
    return c.json(taskPayloads(actions)(task), 201);
  });
  api.get("/agents", (c) => c.json(store.listAgents()));
  api.get("/crew/schedules", (c) => c.json(actions.listCrewSchedules()));
  api.get("/agents/:id/schedules", (c) => c.json(actions.listCrewSchedules(c.req.param("id"))));
  api.post("/agents/:id/schedules", async (c) =>
    c.json(actions.saveCrewSchedule(c.req.param("id"), await boundedJson(c.req.raw)), 201),
  );
  api.post("/agents/:id/schedules/:scheduleId", async (c) =>
    c.json(actions.saveCrewSchedule(c.req.param("id"), await boundedJson(c.req.raw), c.req.param("scheduleId"))),
  );
  api.delete("/agents/:id/schedules/:scheduleId", (c) => {
    actions.removeCrewSchedule(c.req.param("id"), c.req.param("scheduleId"));
    return c.json({ ok: true });
  });
}
