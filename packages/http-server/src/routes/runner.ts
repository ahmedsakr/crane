import type { Context, Hono } from "hono";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { RUNNER_LIMITS } from "@crane/contracts";
import type { OperatorActions, OutgoingBundle, StagedBundle } from "@crane/factory/actions";
import { BodyTooLarge, boundedBody, boundedJsonObject, parseJsonObject } from "../body.js";
import { MalformedMultipart, multipartBoundary, multipartParts, type MultipartPart } from "../multipart.js";
import type { RouteDeps } from "./deps.js";

function downloadBundle(c: Context, bundle: OutgoingBundle): Response {
  const headers = {
    "content-type": "application/x-git-bundle",
    "content-length": String(bundle.bytes),
    "x-crane-bundle-refs": JSON.stringify(bundle.refs),
  };
  if (c.req.method === "HEAD") {
    bundle.remove();
    return c.body(null, 200, headers);
  }
  const file = createReadStream(bundle.path);
  file.once("close", () => {
    try {
      bundle.remove();
    } catch (err) {
      console.error("Could not remove an outgoing runner bundle", err);
    }
  });
  const body = Readable.toWeb(file, {
    strategy: { highWaterMark: file.readableHighWaterMark, size: (chunk: Uint8Array) => chunk.byteLength },
  });
  return c.body(body as ReadableStream<Uint8Array>, 200, headers);
}

const WRONG_PARTS = "Send one JSON result field and one bundle file";

/** A text part's body, refused past `maxBytes` before it's all buffered. */
async function partText(body: AsyncIterable<Uint8Array>, maxBytes: number): Promise<string> {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of body) {
    bytes += chunk.byteLength;
    if (bytes > maxBytes) throw new BodyTooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

interface Upload {
  json?: string;
  bundle?: StagedBundle;
}

/** Read one part into `upload`: the result text in memory, the bundle streamed to a staging file. */
async function readPart(upload: Upload, part: MultipartPart, stage: (body: AsyncIterable<Uint8Array>) => Promise<StagedBundle>): Promise<void> {
  if (part.name === "result" && part.filename === null && upload.json === undefined) {
    upload.json = await partText(part.body, RUNNER_LIMITS.resultBytes);
  } else if (part.name === "bundle" && part.filename !== null && !upload.bundle) {
    upload.bundle = await stage(part.body);
  } else {
    throw new Error(WRONG_PARTS);
  }
}

/**
 * The result and bundle of a multipart return. The whole request stays within
 * the bundle limit; the bundle part goes to disk as it arrives, never into
 * memory. If anything fails, the staged file is removed before rethrowing.
 */
async function readUpload(request: Request, stage: (body: AsyncIterable<Uint8Array>) => Promise<StagedBundle>): Promise<{ result: object; bundle: StagedBundle }> {
  const boundary = multipartBoundary(request.headers.get("content-type") ?? "");
  if (!boundary) throw new MalformedMultipart();
  const body = boundedBody(request, RUNNER_LIMITS.bundleBytes).body;
  if (!body) throw new MalformedMultipart();
  const upload: Upload = {};
  try {
    for await (const part of multipartParts(body, boundary)) await readPart(upload, part, stage);
    if (upload.json === undefined || !upload.bundle) throw new Error(WRONG_PARTS);
    return { result: parseJsonObject(upload.json), bundle: upload.bundle };
  } catch (err) {
    upload.bundle?.remove();
    throw err;
  }
}

/** Reject inaccessible jobs before reading their bodies. The mutation checks the job again before applying them. */
function requireJob(actions: OperatorActions, c: Context, id: string) {
  const runner = c.get("runner");
  actions.requireRunnerJob(runner, id);
  return runner;
}

/** Container-only routes. The bearer gate runs before they check job ownership or consume a body. */
export function registerRunnerRoutes(api: Hono, { actions }: RouteDeps): void {
  api.post("/runner/heartbeat", async (c) => {
    const body = await boundedJsonObject(c.req.raw, RUNNER_LIMITS.controlBytes);
    return c.json(actions.runnerHeartbeat(c.get("runner"), body));
  });
  api.post("/runner/jobs/claim", async (c) => {
    await boundedJsonObject(c.req.raw, RUNNER_LIMITS.controlBytes);
    return c.json(actions.claimRunnerJob(c.get("runner")));
  });
  // Each have query parameter is a commit the container already has. A 204 means it needs no bundle.
  api.get("/runner/jobs/:id/bundle", async (c) => {
    const bundle = await actions.jobBundle(c.get("runner"), c.req.param("id"), c.req.queries("have"));
    return bundle ? downloadBundle(c, bundle) : c.body(null, 204);
  });
  api.post("/runner/jobs/:id/events", async (c) => {
    const id = c.req.param("id");
    const runner = requireJob(actions, c, id);
    const batch = await boundedJsonObject(c.req.raw, RUNNER_LIMITS.eventBatchBytes);
    return c.json(actions.appendJobEvents(runner, id, batch));
  });
  api.post("/runner/jobs/:id/session", async (c) => {
    const id = c.req.param("id");
    const runner = requireJob(actions, c, id);
    const { sessionId } = await boundedJsonObject<{ sessionId?: unknown }>(c.req.raw, RUNNER_LIMITS.controlBytes);
    actions.recordJobSession(runner, id, sessionId);
    return c.body(null, 204);
  });
  api.put("/runner/jobs/:id/screenshots/:name", async (c) => {
    const id = c.req.param("id");
    const runner = requireJob(actions, c, id);
    const bytes = new Uint8Array(await boundedBody(c.req.raw, RUNNER_LIMITS.screenshotBytes).arrayBuffer());
    return c.json(actions.storeJobScreenshot(runner, id, c.req.param("name"), bytes));
  });
  // JSON for a result alone, or multipart with a JSON text field (result) and one file (bundle).
  api.post("/runner/jobs/:id/result", async (c) => {
    const id = c.req.param("id");
    const runner = requireJob(actions, c, id);
    if (!/^multipart\/form-data(?:\s*;|$)/i.test(c.req.header("content-type") ?? "")) {
      actions.returnJob(runner, id, await boundedJsonObject(c.req.raw, RUNNER_LIMITS.resultBytes));
      return c.body(null, 204);
    }
    const { result, bundle } = await readUpload(c.req.raw, (body) => actions.stageJobBundle(runner, id, body));
    try {
      actions.returnJob(runner, id, result, bundle);
    } finally {
      bundle.remove();
    }
    return c.body(null, 204);
  });
  api.all("/runner/*", (c) => c.json({ error: "Not found" }, 404));
}
