/**
 * Regenerate the pictures the docs use: one scripts/screenshot.ts capture per
 * entry in scripts/docs-images.json, written to docs/images/<name>.png.
 * `npm run build -w web` must succeed first; captures serve web/dist.
 *
 *   npm run build -w web && npm run docs:images
 *   npm run build -w web && npm run docs:images -- home crew   # only these
 *
 * An entry is { name, path, size, steps, media?, signIn? }. `steps` is a list of
 * [step, argument] pairs, run in order, as scripts/screenshot.ts takes them.
 * `media` entries look like "prefers-color-scheme=dark"; light is the default.
 *
 * Captures use --fixture, so they repeat exactly. `signIn: true` is the one
 * exception: --fixture can't add an operator, so views that need one come from a
 * signed-in live demo, whose ids and times change on every run.
 *
 * Exits 1 when the manifest is invalid or any capture fails.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { withoutPngMetadata } from "./fixture/png.ts";

const root = resolve(dirname(new URL(import.meta.url).pathname), "..");

/** Wide, short and phone from docs/design.md, plus tall ones for pages whose subject runs past one screen. */
export const DOCS_IMAGE_SIZES = ["1280x800", "1280x600", "390x844", "1280x1100", "1280x1765", "1280x2250"];
const STEPS = ["wait-for", "click", "type", "key", "scroll", "scroll-to", "sleep", "eval"];
const KEYS = ["name", "path", "size", "steps", "media", "signIn"];

/** The throwaway admin a signed-in capture creates in its own temporary demo. */
const DEMO_OPERATOR = { username: "robin", password: "docs-demo-password" };

export interface DocsImage {
  name: string;
  path: string;
  size: string;
  steps: [string, string][];
  media?: string[];
  signIn?: boolean;
}

const isStep = (step: unknown) =>
  Array.isArray(step) && step.length === 2 && STEPS.includes(step[0]) && typeof step[1] === "string" && step[1] !== "";
const isMedia = (media: unknown) => typeof media === "string" && /^[a-z-]+=[a-z-]+$/.test(media);

/** What's wrong with one entry, or null. */
function entryProblem(entry: Record<string, unknown>): string | null {
  const { name, path, size, steps, media = [], signIn = false } = entry;
  const unknown = Object.keys(entry).find((key) => !KEYS.includes(key));
  if (unknown) return `unknown key ${unknown}`;
  // The name becomes a file name, so it can't hold a path.
  if (typeof name !== "string" || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) return "name must be lowercase words joined by hyphens";
  if (typeof path !== "string" || !path.startsWith("/")) return "path must start with /";
  if (typeof size !== "string" || !DOCS_IMAGE_SIZES.includes(size)) return `size must be one of ${DOCS_IMAGE_SIZES.join(", ")}`;
  if (!Array.isArray(steps) || !steps.every(isStep)) return `steps must be [step, argument] pairs, with a step of ${STEPS.join(", ")}`;
  if (!Array.isArray(media) || !media.every(isMedia)) return "media must be a list like prefers-color-scheme=dark";
  if (typeof signIn !== "boolean") return "signIn must be true or false";
  return null;
}

/** The manifest's entries. Throws on the first invalid one, naming it. */
export function parseDocsImages(json: string): DocsImage[] {
  const entries: unknown = JSON.parse(json);
  if (!Array.isArray(entries) || !entries.length) throw new Error("The manifest must be a non-empty list");
  const names = new Set<string>();
  entries.forEach((entry, index) => {
    if (typeof entry !== "object" || entry === null) throw new Error(`Entry ${index + 1}: not an object`);
    const label = `Entry ${index + 1} (${String(entry.name)})`;
    const problem = entryProblem(entry);
    if (problem) throw new Error(`${label}: ${problem}`);
    if (names.has(entry.name)) throw new Error(`${label}: the name is already used`);
    names.add(entry.name);
  });
  return entries as DocsImage[];
}

/** The scripts/screenshot.ts arguments that capture one entry into `out`. */
export function captureArgs({ path, size, steps, media = [], signIn }: DocsImage, out: string): string[] {
  const { username, password } = DEMO_OPERATOR;
  const factory = signIn ? ["--operator", username, "--password", password, "--sign-in"] : ["--fixture"];
  const features = [...media];
  if (!features.some((m) => m.startsWith("prefers-color-scheme="))) features.push("prefers-color-scheme=light");
  // --fixture already asks for reduced motion; the live demo needs it said.
  if (signIn && !features.some((m) => m.startsWith("prefers-reduced-motion="))) features.push("prefers-reduced-motion=reduce");
  return [
    path, ...factory, "--size", size,
    ...features.flatMap((m) => ["--media", m]),
    ...steps.flatMap(([step, arg]) => [`--${step}`, arg]),
    "--out", out,
  ];
}

/** Capture beside the target and rename over it, so a failed capture leaves the committed image alone. */
function capture(entry: DocsImage, outDir: string): boolean {
  const file = join(outDir, `${entry.name}.png`);
  const partial = join(outDir, `.${entry.name}.partial.png`);
  const args = ["--import", "tsx", "scripts/screenshot.ts", ...captureArgs(entry, partial)];
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: ["ignore", "ignore", "inherit"], timeout: 180_000 });
  if (result.status !== 0) {
    rmSync(partial, { force: true });
    console.error(`Capture failed (exit ${result.status ?? result.signal}): ${entry.name}`);
    return false;
  }
  writeFileSync(partial, withoutPngMetadata(readFileSync(partial)));
  renameSync(partial, file);
  console.log(`docs/images/${entry.name}.png (${Math.round(statSync(file).size / 1024)} KB)`);
  return true;
}

function main(only: string[]) {
  const all = parseDocsImages(readFileSync(join(root, "scripts", "docs-images.json"), "utf8"));
  const missing = only.filter((name) => !all.some((entry) => entry.name === name));
  if (missing.length) throw new Error(`Not in the manifest: ${missing.join(", ")}`);
  const entries = only.length ? all.filter((entry) => only.includes(entry.name)) : all;
  const outDir = join(root, "docs", "images");
  mkdirSync(outDir, { recursive: true });
  const failed = entries.filter((entry) => !capture(entry, outDir));
  if (failed.length) throw new Error(`${failed.length} of ${entries.length} captures failed: ${failed.map((e) => e.name).join(", ")}`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(root, "scripts/docs-images.ts")) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
