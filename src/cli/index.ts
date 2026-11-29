import "../application.js";

// Setup must work before opening/migrating the persistent store, even with a broken native binding.
// A container (`crane runner`) has no factory database at all, so it never opens one.
if (process.argv[2] === "setup") {
  const { Command } = await import("commander");
  const { setupCommand } = await import("./setup.js");
  await new Command("crane").addCommand(setupCommand()).parseAsync(process.argv);
} else if (process.argv[2] === "runner") {
  const { Command } = await import("commander");
  const { registerRunner } = await import("./commands/runner.js");
  const program = new Command("crane");
  registerRunner(program);
  await program.parseAsync(process.argv);
} else {
  const { Store } = await import("@crane/storage");
  const { runCli } = await import("./program.js");
  await runCli(process.argv, new Store());
}
