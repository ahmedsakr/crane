/** The most lines kept from one failing test's details. */
const FAILURE_LINES = 60;
const TAP_FAILURE = /^\s*not ok(?:\s|$)/;
const TAP_BOUNDARY = /^\s*(?:ok(?:\s|$)|# (?:Subtest:|tests\b|suites\b|pass\b|fail\b)|\d+\.\.\d+\b)/;

/** Pull failing TAP results and their diagnostics out of the passing output. */
export function tapFailures(logs: string, limit: number): string {
  let output = "";
  let remaining = 0;
  for (const line of logs.split("\n")) {
    if (TAP_FAILURE.test(line)) remaining = FAILURE_LINES;
    else if (TAP_BOUNDARY.test(line)) remaining = 0;
    if (!remaining) continue;
    output += `${output ? "\n" : ""}${line}`;
    if (output.length > limit) return `${output.slice(0, limit - 1)}…`;
    remaining = line.trim() === "..." ? 0 : remaining - 1;
  }
  return output.trimEnd();
}

/** Keep the failure diagnostics, or the end of a check that didn't report TAP. */
export function checkLogPreview(logs: string): string {
  const limit = 4_000;
  const failures = tapFailures(logs, limit);
  if (failures) return failures;
  return logs.length > limit ? `…\n${logs.slice(-(limit - 2)).trimEnd()}` : logs.trimEnd();
}

/** Give the fixer short logs intact, or lead with failing tests and keep the verdict at the end. */
export function failureExcerpt(logs: string, limit = 24_000): string {
  if (logs.length <= limit) return logs;
  const failing = tapFailures(logs, Math.floor(limit / 2));
  const tail = logs.slice(-(limit - failing.length));
  const parts = [`[${logs.length - tail.length} characters of output omitted; run the check to see all of it]`];
  if (failing) parts.push(`Failing tests:\n${failing}`, "End of the output:");
  return [...parts, tail].join("\n\n");
}
