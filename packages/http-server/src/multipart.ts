/**
 * A streaming `multipart/form-data` reader. Each part's body is handed over
 * chunk by chunk as it arrives, so a large file part never sits in memory:
 * at most one network chunk plus a boundary's worth of bytes is buffered. It
 * reads only what Crane's containers send (RFC 7578 form data, CRLF line
 * endings) and refuses anything else as malformed.
 */

const CRLF = Buffer.from("\r\n");
const HEADER_END = Buffer.from("\r\n\r\n");
const CLOSE = Buffer.from("--");
/** Most bytes one part's header block may take. */
const MAX_HEADER_BYTES = 16 * 1024;

export class MalformedMultipart extends Error {
  constructor() {
    super("Expected a multipart result and bundle");
  }
}

export interface MultipartPart {
  name: string;
  /** Null for a text field; the file's name (possibly empty) for a file. */
  filename: string | null;
  /** Read it before asking for the next part; whatever is left is skipped. */
  body: AsyncIterable<Uint8Array>;
}

/** The boundary a `multipart/form-data` content type names, or null if it names none. */
export function multipartBoundary(contentType: string): string | null {
  if (!/^multipart\/form-data\s*;/i.test(contentType)) return null;
  const match = /;\s*boundary=(?:"([^"\r\n]{1,70})"|([^\s;"]{1,70}))\s*(?:;|$)/i.exec(contentType);
  return match ? (match[1] ?? match[2] ?? null) : null;
}

/** The body read so far and not yet consumed. */
class Input {
  private buffer = Buffer.from(CRLF);

  constructor(private readonly reader: ReadableStreamDefaultReader<Uint8Array>) {}

  get length(): number {
    return this.buffer.length;
  }

  /** Read the next chunk. False at the end of the body. */
  async more(): Promise<boolean> {
    const { done, value } = await this.reader.read();
    if (done) return false;
    this.buffer = Buffer.concat([this.buffer, value]);
    return true;
  }

  /** At least `n` bytes buffered, or a malformed body. */
  async need(n: number): Promise<void> {
    while (this.buffer.length < n) if (!(await this.more())) throw new MalformedMultipart();
  }

  indexOf(needle: Buffer): number {
    return this.buffer.indexOf(needle);
  }

  startsWith(prefix: Buffer): boolean {
    return this.buffer.subarray(0, prefix.length).equals(prefix);
  }

  take(n: number): Buffer {
    const out = this.buffer.subarray(0, n);
    this.buffer = this.buffer.subarray(n);
    return out;
  }
}

/**
 * Yield bytes up to the next delimiter, then consume it. Keeps back the last
 * few bytes of each read in case the delimiter straddles two chunks.
 */
async function* section(input: Input, delimiter: Buffer, end: { reached: boolean }): AsyncGenerator<Uint8Array> {
  for (;;) {
    const at = input.indexOf(delimiter);
    if (at >= 0) {
      if (at > 0) yield input.take(at);
      input.take(delimiter.length);
      end.reached = true;
      return;
    }
    const keep = delimiter.length - 1;
    if (input.length > keep) yield input.take(input.length - keep);
    if (!(await input.more())) throw new MalformedMultipart();
  }
}

/** Read to the end of `body`'s section, discarding it, however much the caller already read. */
async function skip(input: Input, delimiter: Buffer, end: { reached: boolean }): Promise<void> {
  if (end.reached) return;
  for await (const _ of section(input, delimiter, end)) { /* discarded */ }
}

/** After a delimiter: false for the closing one, true when a part follows. Leaves the part's CRLF in place. */
async function partFollows(input: Input): Promise<boolean> {
  await input.need(2);
  if (input.startsWith(CLOSE)) return false;
  if (!input.startsWith(CRLF)) throw new MalformedMultipart();
  return true;
}

function dispositionParam(disposition: string, key: string): string | null {
  const match = new RegExp(`;\\s*${key}=(?:"([^"]*)"|([^;\\s]+))`, "i").exec(disposition);
  return match ? (match[1] ?? match[2] ?? null) : null;
}

/** The part's name and file name, from its header block (CRLF, header lines, blank line). */
async function partHeaders(input: Input): Promise<Pick<MultipartPart, "name" | "filename">> {
  let at = input.indexOf(HEADER_END);
  while (at < 0) {
    if (input.length > MAX_HEADER_BYTES || !(await input.more())) throw new MalformedMultipart();
    at = input.indexOf(HEADER_END);
  }
  if (at > MAX_HEADER_BYTES) throw new MalformedMultipart();
  const lines = input.take(at + HEADER_END.length).toString("utf8").split("\r\n");
  const disposition = lines.find((line) => /^content-disposition\s*:/i.test(line))?.replace(/^[^:]*:\s*/, "") ?? "";
  if (!/^form-data\s*(?:;|$)/i.test(disposition)) throw new MalformedMultipart();
  const name = dispositionParam(disposition, "name");
  if (name === null) throw new MalformedMultipart();
  return { name, filename: dispositionParam(disposition, "filename") };
}

/**
 * The parts of a multipart body, one at a time. Errors from `body` (such as
 * a byte limit) pass through unchanged. Stops reading at the closing
 * delimiter, and releases the body when the caller stops early.
 */
export async function* multipartParts(body: ReadableStream<Uint8Array>, boundary: string): AsyncGenerator<MultipartPart> {
  const reader = body.getReader();
  const input = new Input(reader);
  const delimiter = Buffer.from(`\r\n--${boundary}`);
  try {
    await skip(input, delimiter, { reached: false });
    while (await partFollows(input)) {
      const headers = await partHeaders(input);
      const end = { reached: false };
      yield { ...headers, body: section(input, delimiter, end) };
      await skip(input, delimiter, end);
    }
  } finally {
    reader.cancel().catch(() => undefined);
  }
}
