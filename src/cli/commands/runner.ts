import type { Command } from "commander";

export interface RunnerStartOptions {
  url: string;
  tokenFile?: string;
  tokenStdin?: boolean;
  home?: string;
  capacity?: string;
}

/**
 * `crane runner start` turns this machine into a Crane container. It needs no
 * factory database, so `cli/index.ts` registers only this command for it, and
 * the runner itself loads only when the command runs. The token is read from a
 * file, standard input or `CRANE_RUNNER_TOKEN`, never from an argument, where
 * any process on the machine could read it.
 */
export function registerRunner(program: Command): void {
  const runner = program.command("runner").description("Run this machine as a Crane container, using its own agent sign-ins");
  runner.command("start").description("Connect to a factory and run the jobs routed to this container")
    .requiredOption("--url <factory>", "the factory's address, such as https://crane.example.com")
    .option("--token-file <path>", "read the container's token from this file (or set CRANE_RUNNER_TOKEN)")
    .option("--token-stdin", "read the container's token from the first line of standard input")
    .option("--home <dir>", "where the container keeps clones and worktrees (default: ~/.crane-runner)")
    .option("--capacity <n>", "how many jobs to run at once, 1 to 8 (default: 1)")
    .action(async (opts: RunnerStartOptions) => {
      const { startRunner } = await import("../runner.js");
      await startRunner(opts);
    });
}
