import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, isAbsolute, relative, resolve } from "node:path";
import { RUNNER_LIMITS, errorMessage, type Screenshot } from "@crane/contracts";
import type { FactoryClient } from "./client.js";

/** The names the factory stores screenshots under. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(png|jpe?g|webp)$/i;

/** The report's image as a file inside the worktree, or null when it isn't one the factory would take. */
function imageFile(cwd: string, image: Screenshot): string | null {
  if (!image.path || !NAME.test(basename(image.path))) return null;
  try {
    const root = realpathSync(cwd);
    const file = realpathSync(resolve(root, image.path));
    const rel = relative(root, file);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
    const stat = lstatSync(file);
    return stat.isFile() && stat.size > 0 && stat.size <= RUNNER_LIMITS.screenshotBytes ? file : null;
  } catch {
    return null;
  }
}

/**
 * Upload the screenshots the report names, before the result that refers to
 * them. The factory matches them back to the report by file name, so only the
 * first image of each name is sent. One that fails is noted and skipped.
 */
export async function uploadScreenshots(
  client: FactoryClient, jobId: string, cwd: string, images: Screenshot[] | undefined, note: (message: string) => void,
): Promise<void> {
  const sent = new Set<string>();
  for (const image of images ?? []) {
    if (sent.size >= RUNNER_LIMITS.screenshotCount) break;
    const file = imageFile(cwd, image);
    const name = basename(image.path ?? "");
    if (!file || sent.has(name)) continue;
    try {
      await client.request("PUT", `jobs/${jobId}/screenshots/${encodeURIComponent(name)}`, { body: readFileSync(file), retry: "few" });
      sent.add(name);
    } catch (err) {
      note(`Couldn't upload the screenshot ${name}: ${errorMessage(err)}`);
    }
  }
}
