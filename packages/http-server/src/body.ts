/** Account details, credentials and invite tokens. */
export const ACCOUNT_JSON_BYTES = 16 * 1024;
/** Operator payloads that can include briefs, plans, prompts and other free-form text. */
export const OPERATOR_JSON_BYTES = 1024 * 1024;

/** Empty bodies use action defaults; malformed or non-object JSON must never trigger a decision. */
export function optionalJsonObject<T extends object>(request: Request, maxBytes = OPERATOR_JSON_BYTES): Promise<T> {
  return boundedJsonObject<T>(request, maxBytes);
}

export function parseJsonObject<T extends object>(text: string): T {
  let body: unknown;
  try {
    body = text === "" ? {} : JSON.parse(text);
  } catch {
    throw new Error("Expected a JSON object");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Expected a JSON object");
  return body as T;
}

export class BodyTooLarge extends Error {
  constructor() {
    super("Request body is too large");
  }
}

/** Cap the declared size and count actual bytes before passing each chunk to a body parser. */
export function boundedBody(request: Request, maxBytes: number): Response {
  const declared = request.headers.get("content-length");
  if (declared !== null && Number(declared) > maxBytes) throw new BodyTooLarge();
  let bytes = 0;
  const stream = request.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > maxBytes) throw new BodyTooLarge();
      controller.enqueue(chunk);
    },
  }));
  const contentType = request.headers.get("content-type");
  return new Response(stream, { headers: contentType ? { "content-type": contentType } : undefined });
}

export async function boundedJsonObject<T extends object>(request: Request, maxBytes: number): Promise<T> {
  return parseJsonObject<T>(await boundedBody(request, maxBytes).text());
}

/** For routes whose existing JSON contract requires a body or accepts values such as arrays. */
export async function boundedJson<T = unknown>(request: Request, maxBytes = OPERATOR_JSON_BYTES): Promise<T> {
  return (await boundedBody(request, maxBytes).json()) as T;
}
