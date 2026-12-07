import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const repository = join(dirname(fileURLToPath(import.meta.url)), "..");
const TOP_LEVEL_DOCS = ["README.md", "CLAUDE.md", "AGENTS.md", "CONTRIBUTING.md"];

interface Link { line: number; target: string }

/** Replaces text with spaces, so later matches keep their line numbers. */
const blank = (text: string) => text.replace(/[^\n]/g, " ");

/** Markdown without fenced code blocks, line for line. An unclosed fence runs to the end. */
function withoutFences(markdown: string): string {
  let fence = "";
  return markdown.split(/\r?\n/).map((line) => {
    const mark = /^[ \t]*(?:>[ \t]*)*(?:(?:[-*+]|\d+\.)[ \t]+)?(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (mark && mark[1]!.startsWith(fence) && !mark[2]!.trim()) fence = "";
      return "";
    }
    if (!mark || (mark[1]!.startsWith("`") && mark[2]!.includes("`"))) return line;
    fence = mark[1]!;
    return "";
  }).join("\n");
}

/** What GitHub renders as prose: no fenced blocks, inline code or comments. */
function prose(markdown: string): string {
  // A code span can wrap lines but never leaves its paragraph, list item, heading or table row.
  const blocks = withoutFences(markdown).split(/(?=\n(?:[ \t]*\n|[ \t]*(?:[-*+]|\d+\.|#{1,6}|\|)[ \t]))/);
  return blocks.map((block) => block.replace(/(?<![`\\])(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, blank)).join("")
    .replace(/<!--[\s\S]*?-->/g, blank);
}

/** The text a heading renders as: link labels stay, images and HTML tags go, code stays literal. */
function headingText(source: string): string {
  const linked = source.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
  return linked.split(/(`[^`]*`)/).map((part, i) => (i % 2 ? part : part.replace(/<\/?[a-z][^>]*>/gi, ""))).join("").trim();
}

/** GitHub's heading anchors: lowercased, punctuation dropped, spaces to hyphens, repeats numbered. */
function anchors(markdown: string): Set<string> {
  const repeats = new Map<string, number>();
  for (const [, text] of withoutFences(markdown).matchAll(/^ {0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/gm)) {
    const base = headingText(text!).toLowerCase().replace(/[^\p{L}\p{M}\p{N} _-]/gu, "").replace(/ /g, "-");
    let slug = base;
    while (repeats.has(slug)) {
      repeats.set(base, repeats.get(base)! + 1);
      slug = `${base}-${repeats.get(base)}`;
    }
    repeats.set(slug, 0);
  }
  const explicit = [...prose(markdown).matchAll(/<a\s[^>]*?\b(?:name|id)=["']([^"']+)["']/gi)].map((match) => match[1]!);
  return new Set([...repeats.keys(), ...explicit]);
}

const lineAt = (text: string, index: number) => text.slice(0, index).split("\n").length;

/** Inline links and images, reference definitions, and the HTML tags a README uses for pictures. */
function markdownLinks(markdown: string): Link[] {
  const text = prose(markdown);
  const links: Link[] = [];
  const add = (index: number, target: string) => links.push({ line: lineAt(text, index), target: target.replace(/^<|>$/g, "") });
  const inline = /\]\(\s*(<[^>\n]*>|(?:[^\s()]|\([^\s()]*\))+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
  for (const match of text.matchAll(inline)) add(match.index, match[1]!);
  for (const match of text.matchAll(/^ {0,3}\[[^\]^\n]+\]:[ \t]*(<[^>\n]*>|\S+)/gm)) add(match.index, match[1]!);
  for (const tag of text.matchAll(/<(?:a|img|source)\s[^>]*>/gi)) {
    for (const [, name, double, single] of tag[0].matchAll(/\s(href|src|srcset)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
      const value = double ?? single ?? "";
      const targets = name!.toLowerCase() === "srcset" ? value.split(",") : [value];
      for (const target of targets) add(tag.index, target.trim().split(/\s+/)[0]!);
    }
  }
  return links;
}

/** The repository's own GitHub URLs in dashboard source, as paths from the repository root. */
function dashboardLinks(source: string): (Link & { url: string })[] {
  const urls = /https?:\/\/(?:www\.)?github\.com\/ahmedsakr\/crane(?![\w-])(?:\.git)?([^\s"'`<>)]*)/g;
  return [...source.matchAll(urls)].flatMap((match) => {
    const [page = "", anchor] = match[1]!.replace(/[.,;:]+$/, "").split("#");
    const path = page.replace(/\?.*$/, "").replace(/\/$/, "");
    const file = path === "" ? "README.md" : /^\/(?:blob|tree)\/main\/(.+)$/.exec(path)?.[1];
    if (!file) return []; // Issues, releases and other GitHub pages aren't files here.
    const target = anchor ? `/${file}#${anchor}` : `/${file}`;
    return [{ line: lineAt(source, match.index), target, url: match[0] }];
  });
}

const decode = (text: string) => {
  try { return decodeURIComponent(text); } catch { return text; }
};

/** Where a relative link lands; a leading slash means the repository root, as on GitHub. */
function destination(root: string, from: string, target: string): { path: string; anchor: string } {
  const [page = "", anchor = ""] = target.split("#");
  const path = decode(page.replace(/\?.*$/, ""));
  if (!path) return { path: join(root, from), anchor: decode(anchor) };
  const base = path.startsWith("/") ? root : join(root, dirname(from));
  return { path: join(base, path), anchor: decode(anchor) };
}

/** Why a link doesn't resolve, or nothing when it does. */
function fault(root: string, { path, anchor }: { path: string; anchor: string }): string | undefined {
  const name = relative(root, path);
  if (name.startsWith("..") || !existsSync(path)) return `no file ${name}`;
  if (!anchor) return;
  const page = statSync(path).isDirectory() ? join(path, "README.md") : path;
  if (page.endsWith(".md")) {
    if (existsSync(page) && anchors(readFileSync(page, "utf8")).has(anchor)) return;
    return `no heading #${anchor} in ${relative(root, page)}`;
  }
  if (!/^L\d+(?:C\d+)?(?:-L\d+(?:C\d+)?)?$/.test(anchor)) return `no anchor #${anchor} in ${name}`;
}

function filesUnder(root: string, directory: string): string[] {
  if (!existsSync(join(root, directory))) return [];
  return readdirSync(join(root, directory), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))
    .sort();
}

/** Every broken doc or dashboard link and every unused picture under a repository root. */
function checkDocs(root: string): string[] {
  const problems: string[] = [];
  const referenced = new Set<string>();
  const docs = [
    ...TOP_LEVEL_DOCS.filter((file) => existsSync(join(root, file))),
    ...filesUnder(root, "docs").filter((file) => file.endsWith(".md")),
  ];
  for (const file of docs) {
    for (const { line, target } of markdownLinks(readFileSync(join(root, file), "utf8"))) {
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(target)) continue;
      const to = destination(root, file, target);
      referenced.add(relative(root, to.path));
      const why = fault(root, to);
      if (why) problems.push(`${file}:${line}: ${target} (${why})`);
    }
  }
  for (const file of filesUnder(root, "web/src").filter((name) => /\.tsx?$/.test(name))) {
    for (const { line, target, url } of dashboardLinks(readFileSync(join(root, file), "utf8"))) {
      const why = fault(root, destination(root, file, target));
      if (why) problems.push(`${file}:${line}: ${url} (${why})`);
    }
  }
  const pictures = filesUnder(root, "docs/images").filter((file) => !/\.md$|\/\./.test(file));
  const unused = pictures.filter((file) => !referenced.has(file));
  return [...problems, ...unused.map((file) => `${file}:1: not referenced by any doc`)];
}

function fixture(t: TestContext, files: Record<string, string[]>): string {
  const root = mkdtempSync(join(tmpdir(), "crane-docs-links-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [file, lines] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), lines.join("\n"));
  }
  return root;
}

test("docs links: every doc link, picture and dashboard docs link resolves", () => {
  const problems = checkDocs(repository);
  assert.deepEqual(problems, [], `broken docs links:\n${problems.join("\n")}`);
});

test("docs links: broken files, headings, dashboard links and unused pictures are reported with file and line", (t) => {
  const root = fixture(t, {
    "README.md": ["# Crane", "[gone](docs/gone.md)", "[bad](docs/guide/a.md#nope) [good](docs/guide/a.md#set-up)"],
    "CONTRIBUTING.md": ["[up](../outside.md)", "[code](docs/guide/a.md#L3)"],
    "docs/guide/a.md": [
      "## Set up", "![ok](../images/used.png) [self](#set-up) [home](/README.md#crane) [web](https://example.com/x)",
      '<img src="../images/html.png">', "![gone](../images/gone.png)", "[ref]: missing.md",
    ],
    "docs/images/used.png": [], "docs/images/html.png": [], "docs/images/orphan.png": [],
    "web/src/Link.tsx": [
      '<a href="https://github.com/ahmedsakr/crane#crane" />',
      '<a href="https://github.com/ahmedsakr/crane#containers" />',
      '<a href="https://github.com/ahmedsakr/crane/blob/main/docs/guide/a.md#set-up" />',
      '<a href="https://github.com/ahmedsakr/crane/blob/main/docs/b.md" />',
      '<a href="https://github.com/ahmedsakr/crane/issues" />',
    ],
  });
  assert.deepEqual(checkDocs(root), [
    "README.md:2: docs/gone.md (no file docs/gone.md)",
    "README.md:3: docs/guide/a.md#nope (no heading #nope in docs/guide/a.md)",
    "CONTRIBUTING.md:1: ../outside.md (no file ../outside.md)",
    "CONTRIBUTING.md:2: docs/guide/a.md#L3 (no heading #L3 in docs/guide/a.md)",
    "docs/guide/a.md:4: ../images/gone.png (no file docs/images/gone.png)",
    "docs/guide/a.md:5: missing.md (no file docs/guide/missing.md)",
    "web/src/Link.tsx:2: https://github.com/ahmedsakr/crane#containers (no heading #containers in README.md)",
    "web/src/Link.tsx:4: https://github.com/ahmedsakr/crane/blob/main/docs/b.md (no file docs/b.md)",
    "docs/images/orphan.png:1: not referenced by any doc",
  ]);
});

test("docs links: links in fenced code, inline code and comments are ignored", (t) => {
  const root = fixture(t, {
    "README.md": [
      "```md", "[a](a.md)", "```", "- item", "  ````", "  ```", "  [b](b.md)", "  ````",
      "`[c](c.md)` and ``a ` [d](d.md)`` and `wrapped", "[e](e.md)`", "<!-- [f](f.md) -->",
      "A stray ` backtick", "", "[g](g.md) `x`",
    ],
  });
  assert.deepEqual(checkDocs(root), ["README.md:14: g.md (no file g.md)"]);
});

test("docs links: GitHub anchors drop punctuation and number repeated headings", () => {
  const markdown = [
    "# Typecheck and tests", "## 14. Inline `autoMode`, and CLAUDE.md", "## Same", "## Same", "## Same-1",
    "## [Linked](x.md) <sub>tag</sub> `<id>` ##", "## C# and snake_case", "```", "# not a heading", "```",
  ].join("\n");
  assert.deepEqual([...anchors(markdown)], [
    "typecheck-and-tests", "14-inline-automode-and-claudemd", "same", "same-1", "same-1-1",
    "linked-tag-id", "c-and-snake_case",
  ]);
});

test("CLAUDE.md stays small and AGENTS.md points to it", () => {
  const size = readFileSync(join(repository, "CLAUDE.md")).byteLength;
  assert.ok(size <= 12 * 1024, `CLAUDE.md is ${size} bytes; move detail to docs/`);
  assert.match(readFileSync(join(repository, "AGENTS.md"), "utf8"), /`CLAUDE\.md`/);
});
