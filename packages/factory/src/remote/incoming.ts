import { renameSync, rmSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { incomingBundlePath, stagedBundlePath } from "./paths.js";

/**
 * A container's returned bundle, written in full to its own temporary file
 * but not yet where the factory looks for it. `returnJob` moves it into place;
 * whoever staged it calls `remove` afterwards, which is a no-op once it moved.
 */
export class StagedBundle {
  constructor(readonly path: string, readonly bytes: number) {}

  /** Move it to the job's incoming bundle path. Call only once the job is finishing. */
  moveInto(jobId: string): void {
    renameSync(this.path, incomingBundlePath(jobId));
  }

  remove(): void {
    rmSync(this.path, { force: true });
  }
}

/** A stream went past its byte limit. Nothing it sent is kept. */
export class StagedBundleTooLarge extends Error {
  constructor(readonly bytes: number) {
    super("The bundle is too large");
  }
}

/** Bytes already in memory, written to a staging file. */
export function stageBundleBytes(jobId: string, bytes: Uint8Array): StagedBundle {
  const path = stagedBundlePath(jobId);
  try {
    writeFileSync(path, bytes, { flag: "wx" });
  } catch (err) {
    rmSync(path, { force: true });
    throw err;
  }
  return new StagedBundle(path, bytes.byteLength);
}

/**
 * Write `chunks` to a staging file as they arrive, at most `maxBytes` of them.
 * Waits for each write, so a slow disk slows the upload rather than buffering
 * it. Any failure, including the limit, removes the file before rethrowing.
 */
export async function stageBundleStream(jobId: string, chunks: AsyncIterable<Uint8Array>, maxBytes: number): Promise<StagedBundle> {
  const path = stagedBundlePath(jobId);
  const file = await open(path, "wx");
  let bytes = 0;
  try {
    for await (const chunk of chunks) {
      bytes += chunk.byteLength;
      if (bytes > maxBytes) throw new StagedBundleTooLarge(bytes);
      await file.write(chunk);
    }
    await file.close();
  } catch (err) {
    await file.close().catch(() => undefined);
    rmSync(path, { force: true });
    throw err;
  }
  return new StagedBundle(path, bytes);
}
