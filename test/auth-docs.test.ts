import "../src/application.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { CommanderError, type Command } from "commander";
import { existsSync, readFileSync } from "node:fs";
import { SESSION_LIFETIME_MS } from "@crane/factory/actions";
import { PUBLIC_ROUTES } from "../packages/http-server/src/auth.js";
import { FIRST_WAIT_MS, LIMIT_WINDOW_MS, MAX_WAIT_MS } from "../packages/http-server/src/sign-in-limit.js";
import { buildProgram } from "../src/cli/program.js";
import { createCliContext, hostActor } from "../src/cli/context.js";
import { Store } from "@crane/storage";
import { dbPath } from "@crane/backend-runtime";
import { OperatorActions } from "@crane/factory/actions";
import { checkExposure } from "@crane/http-server";
import { onFixtureCleanup, testHome } from "./support/fixtures.js";
import { PASSWORD, PUBLIC_URL, assertSecretFree, hostCommand } from "./support/auth-e2e.js";

test("auth runbook: serve, start, operators and auth help cover every documented command and flag", async () => {
  const store = new Store(":memory:");
  const help = async (...args: string[]) => {
    const out: string[] = [];
    const program = buildProgram(createCliContext(store));
    const configure = (command: Command) => {
      command.exitOverride().configureOutput({ writeOut: (line) => out.push(line) });
      for (const child of command.commands) configure(child);
    };
    configure(program);
    await assert.rejects(program.parseAsync(["node", "crane", ...args, "--help"]),
      (err: unknown) => err instanceof CommanderError && err.code === "commander.helpDisplayed" && err.exitCode === 0);
    return out.join("");
  };
  try {
    const guide = readFileSync(new URL("../docs/guide/operators-and-access.md", import.meta.url), "utf8");
    for (const heading of ["## Operators and sign-in\n", "## Reaching the dashboard from another machine\n", "## Related\n"]) {
      assert.ok(guide.includes(heading), `the guide keeps ${heading.trim()}`);
    }
    assert.match(guide, /\]\(\.\.\/security\.md\)/);
    const sections = guide.split("## Related\n")[0]!;
    const serve = await help("serve");
    const start = await help("start");
    for (const flag of ["--host", "--public-url", "--trust-proxy", "--allow-insecure-http", "--tls-cert", "--tls-key"]) {
      assert.ok(sections.includes(flag), flag);
      for (const output of [serve, start]) assert.ok(output.includes(flag), flag);
    }
    const commands = {
      operators: ["add", "invite", "invites", "revoke-invite", "reset-password", "role", "sign-out", "remove"],
      auth: ["status", "devices", "sign-out", "off"],
    };
    for (const [group, names] of Object.entries(commands)) {
      const output = await help(group);
      for (const name of names) {
        assert.ok(sections.includes(`crane ${group} ${name}`), `${group} ${name} is documented`);
        assert.match(output, new RegExp(`^\\s+${name}(?:\\s|\\[|\\()`, "m"));
      }
    }
    const flags: [string, string, string[]][] = [
      ["operators", "add", ["--admin", "--name", "--password-stdin", "--generate"]],
      ["operators", "invite", ["--admin", "--name"]],
      ["operators", "reset-password", ["--password-stdin", "--generate"]],
      ["auth", "devices", ["--operator"]], ["auth", "sign-out", ["--all"]],
    ];
    for (const [group, command, options] of flags) {
      const output = await help(group, command);
      for (const option of options) assert.ok(output.includes(option), `${group} ${command} ${option}`);
    }
    assert.match(await help("operators", "invite"), /7 days/);
    assert.match(await help("operators", "reset-password"), /24-hour/);
    assert.match(await help("auth", "off"), /remove every operator, invite and signed-in device/);
    assert.equal(checkExposure({ host: "127.0.0.1", publicUrl: PUBLIC_URL, operators: 1 }).error, undefined);
    assert.match(checkExposure({ host: "0.0.0.0", operators: 0, allowInsecureHttp: true }).error ?? "", /Nobody can sign in/);
    assert.ok(checkExposure({ host: "0.0.0.0", operators: 1, allowInsecureHttp: true }).warning);
  } finally { store.close(); }
});

test("auth persistence: CLI bootstrap and access actions leave no plaintext secrets in any home file or output", async (t) => {
  testHome(t);
  const log: string[] = [];
  await hostCommand(log, ["operators", "add", "robin", "--admin", "--password-stdin"], PASSWORD);
  const store = new Store(dbPath());
  const close = onFixtureCleanup(t, () => store.close());
  const actions = new OperatorActions(store);
  const signed = await actions.signIn("robin", PASSWORD);
  const invited = actions.inviteOperator(hostActor(), { role: "operator", name: "Kai" });
  const reset = actions.createPasswordReset(hostActor(), signed.operator.id);
  const secrets = [PASSWORD, signed.token, invited.token, reset.token];
  assertSecretFree(log, secrets);
  await hostCommand(log, ["auth", "sign-out", "--all"]);
  assert.equal(actions.authenticate(signed.token), null);
  assertSecretFree(log, secrets);
  await close(); // Also scan the checkpointed crane.db after the last connection closes.
  assertSecretFree(log, secrets);
});

test("security docs: cite files that exist, list every public route, match the limits and are linked", () => {
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const security = read("docs/security.md");
  const cited = [...security.matchAll(/`((?:packages|src|test)\/[^`\s]+\.ts)`/g)].map((match) => match[1]!);
  assert.ok(cited.length >= 15, `docs/security.md cites ${cited.length} source files`);
  for (const path of cited) assert.ok(existsSync(new URL(`../${path}`, import.meta.url)), `${path} exists`);
  for (const route of PUBLIC_ROUTES) assert.ok(security.includes(`\`${route}\``), `${route} is described`);
  for (const name of ["secureResponses", "refuseUntrusted", "requireSignIn", "requireRunner"]) assert.ok(security.includes(name), name);
  assert.equal(SESSION_LIFETIME_MS, 30 * 24 * 3600_000);
  assert.match(security, /at most 30 days and end after 7 days without use/);
  assert.deepEqual([LIMIT_WINDOW_MS, FIRST_WAIT_MS, MAX_WAIT_MS], [15 * 60_000, 30_000, 15 * 60_000]);
  assert.match(security, /15-minute window/);
  assert.match(security, /30-second wait that doubles with each further failure, up to 15 minutes/);
  assert.match(read("README.md"), /\]\(docs\/security\.md\)/);
  assert.match(read("docs/architecture.md"), /\]\(security\.md\)/);
});
