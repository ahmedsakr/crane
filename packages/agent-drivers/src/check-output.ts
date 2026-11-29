import { closeSync, createReadStream, fstatSync, openSync, readSync } from "node:fs";
import { createInterface } from "node:readline";
import { stripVTControlCharacters } from "node:util";

// Leave one line for the outcome and log path.
const MAX_DIGEST_LINES = 59;
const MAX_BLOCK_LINES = 12;
const MAX_LINE_CHARS = 400;

export function logTail(path: string, lines: number): string {
  try {
    const fd = openSync(path, "r");
    try {
      const size = fstatSync(fd).size;
      const length = Math.min(size, 8192);
      const buffer = Buffer.alloc(length);
      const bytes = readSync(fd, buffer, 0, length, size - length);
      return buffer.toString("utf8", 0, bytes).trimEnd().split(/\r?\n/).slice(-lines).join("\n");
    } finally {
      closeSync(fd);
    }
  } catch {
    return "";
  }
}

async function* logLines(path: string): AsyncGenerator<string> {
  const input = createReadStream(path);
  const lines = createInterface({ input, crlfDelay: Infinity });
  try {
    for await (const line of lines) yield stripVTControlCharacters(line);
  } finally {
    input.destroy();
    lines.close();
  }
}

/** Counts from the last node:test TAP or spec summary. */
export async function testCounts(path: string): Promise<string> {
  const counts = new Map<string, string>();
  try {
    for await (const line of logLines(path)) {
      const match = /^(?:#|ℹ) (tests|suites|pass|fail|cancelled|skipped|todo) (\d+)$/.exec(line);
      if (!match) continue;
      const [, label, count] = match;
      if (label === "tests" || counts.has(label!)) counts.clear();
      counts.set(label!, count!);
    }
  } catch {
    return "";
  }
  return [...counts].map(([label, count]) => `${label} ${count}`).join(", ");
}

function clipLine(line: string): string {
  return line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS - 1)}…` : line;
}

async function namedFailures(path: string): Promise<string[]> {
  const digest: string[] = [];
  let diagnosticsLeft = 0;
  let blockIndent = 0;
  let specFailures = false;
  for await (const line of logLines(path)) {
    const body = line.trimStart();
    const indent = line.length - body.length;
    // The spec reporter repeats failed titles in this section with their diagnostics.
    if (body === "✖ failing tests:") specFailures = true;
    if (/^not ok \d+\b/.test(body) || (specFailures && /^✖ (?!failing tests:)/.test(body))) {
      digest.push(clipLine(line));
      diagnosticsLeft = MAX_BLOCK_LINES;
      blockIndent = indent;
    } else if (diagnosticsLeft && indent > blockIndent) {
      digest.push(clipLine(line));
      diagnosticsLeft = body === "..." ? 0 : diagnosticsLeft - 1;
    } else {
      diagnosticsLeft = 0;
      if (/\berror TS\d+:|\b\w*Error:/.test(line)) digest.push(clipLine(line));
    }
    if (digest.length >= MAX_DIGEST_LINES) break;
  }
  return digest;
}

export async function failureDigest(path: string): Promise<string> {
  try {
    const digest = await namedFailures(path);
    if (digest.length) return digest.join("\n");
  } catch {
    // The outcome remains available even if the log cannot be read.
  }
  return logTail(path, 20).split("\n").map(clipLine).join("\n");
}
