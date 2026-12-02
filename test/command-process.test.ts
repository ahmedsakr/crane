import { test } from "node:test";
import assert from "node:assert/strict";
import { runCommand } from "../packages/factory/src/command-process.js";

test("command environment overrides are merged with the inherited environment", async (t) => {
  const original = process.env.CRANE_COMMAND_PROCESS_TEST;
  t.after(() => {
    if (original === undefined) delete process.env.CRANE_COMMAND_PROCESS_TEST;
    else process.env.CRANE_COMMAND_PROCESS_TEST = original;
  });
  process.env.CRANE_COMMAND_PROCESS_TEST = "inherited";

  const result = await runCommand('printf "%s:%s" "$CRANE_COMMAND_PROCESS_TEST" "$PATH"', process.cwd(), {
    timeoutMs: 5000,
    env: { PATH: "/command-process-test" },
  });
  assert.equal(result.code, 0);
  assert.equal(result.logs, "inherited:/command-process-test");
});

test("maxLogChars keeps the requested tail and counts the omitted characters", async () => {
  for (const [maxLogChars, expected] of [[4, "[6 earlier characters omitted]\n7890"],
    [0, "[10 earlier characters omitted]\n"]] as const) {
    const result = await runCommand("printf '1234567890'", process.cwd(), { timeoutMs: 5000, maxLogChars });
    assert.equal(result.code, 0);
    assert.equal(result.logs, expected);
  }
});
