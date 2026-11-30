import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Markdown outside fenced code blocks, so commands in examples aren't read as links. */
function prose(markdown: string): string {
  return markdown.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, "");
}

/** GitHub's heading anchors: lowercased, punctuation dropped, spaces to hyphens, repeats numbered. */
function anchors(markdown: string): Set<string> {
  const seen = new Map<string, number>();
  const out = new Set<string>();
  for (const [, text] of prose(markdown).matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const base = text!.toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, "").replace(/ /g, "-");
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    out.add(count ? `${base}-${count}` : base);
  }
  return out;
}

function brokenLinks(file: string): string[] {
  const source = readFileSync(join(root, file), "utf8");
  const problems: string[] = [];
  for (const [, target] of prose(source).matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^[a-z]+:/i.test(target!)) continue;
    const [path, anchor] = target!.split("#");
    const resolved = path ? join(root, dirname(file), path) : join(root, file);
    if (!existsSync(resolved)) {
      problems.push(`${file}: ${target} (no file ${relative(root, resolved)})`);
      continue;
    }
    if (anchor && !anchors(readFileSync(resolved, "utf8")).has(anchor)) {
      problems.push(`${file}: ${target} (no heading #${anchor})`);
    }
  }
  return problems;
}

test("docs links: every relative link in CLAUDE.md, AGENTS.md and docs/ resolves to a file and heading", () => {
  const docs = readdirSync(join(root, "docs")).filter((name) => name.endsWith(".md")).map((name) => `docs/${name}`);
  const problems = ["CLAUDE.md", "AGENTS.md", ...docs].flatMap(brokenLinks);
  assert.deepEqual(problems, []);
});

test("docs links: GitHub anchors drop punctuation and number repeated headings", () => {
  assert.deepEqual([...anchors("# Typecheck and tests\n## 14. Inline `autoMode`, and CLAUDE.md\n## Same\n## Same\n```\n# not a heading\n```\n")],
    ["typecheck-and-tests", "14-inline-automode-and-claudemd", "same", "same-1"]);
});

test("CLAUDE.md stays small and AGENTS.md points to it", () => {
  const size = readFileSync(join(root, "CLAUDE.md")).byteLength;
  assert.ok(size <= 12 * 1024, `CLAUDE.md is ${size} bytes; move detail to docs/`);
  assert.match(readFileSync(join(root, "AGENTS.md"), "utf8"), /`CLAUDE\.md`/);
});
