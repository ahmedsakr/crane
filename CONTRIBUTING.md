# Contributing to Crane

1. Start the development factory with `npm run dev` after installing dependencies with `npm install`. The factory runs on port 4471 and the dashboard hot reloads on port 5173. Use `CRANE_DRIVER=simulated npm run dev` to try changes without a real agent. [Running the factory](docs/development.md#running-the-factory)
2. Run `npm run typecheck` and `npm test`. Typecheck covers every project through Nx. The test command builds the workspace packages through Nx and runs every root suite once. Crane uses both as its factory checks. [Test selection and validation](docs/testing.md)
3. Read the rules before changing the factory. [Repository rules](CLAUDE.md#rules)

## Package map

| Path | What it owns |
| --- | --- |
| `src/cli/` | The `crane` command, `serve` and `start`, TLS, and the HTTP listener |
| `web/` | The React and Vite dashboard |
| `packages/contracts/` | Shared types, labels, helpers, and rule grammar |
| `packages/backend-runtime/` | Paths, actor context, IDs, Git, and build identity helpers |
| `packages/storage/` | The SQLite store, Crane's single source of truth |
| `packages/factory/` | Orchestration, Git worktrees, operator actions, and instruction parsing |
| `packages/http-server/` | The HTTP API, sign-in, server-sent events, and the served dashboard |
| `packages/agent-protocol/` | The factory and driver interface, reports, and combined costs |
| `packages/agent-policy/` | The deny list and shared permission-rule handling |
| `packages/agent-drivers/` | Concrete drivers, prompts, CLI helpers, and provider pricing |
| `packages/diagnostics/` | Credential redaction for stored and displayed diagnostic text |
| `packages/worktree-deps/` | Lockfile-based dependency installation and verified copies |
| `packages/runner/` | The container-side runner and its job workspaces |

Processes share a SQLite database in WAL mode. The CLI can open it with the factory stopped, and live views tail the events table. [Architecture](docs/architecture.md)

## Builds and checks

- `npm run build` transpiles the backend and builds the dashboard. Run `npm run typecheck` to catch type errors. Run `npm run build:packages` before invoking source scripts directly so workspace links are checked and package outputs are ready. [Development commands](docs/development.md) · [Package builds and boundaries](docs/architecture.md#package-builds)
- npm installs dependencies and manages workspaces. Nx orchestrates builds and checks. For quick feedback, affected checks take an explicit local base and can preview what they select. [Full and affected execution](docs/testing.md#full-and-affected-execution) · [Nx graph and benchmarks](docs/nx.md)
- Give each new root suite one owner. In a restricted sandbox, follow the documented test selection and leave incompatible suites to Crane's full external checks. [Test groups](docs/test-groups.md) · [Sandbox test selection](docs/testing.md#sandbox-test-selection)
- For work on repo command access, see the modes and refusal behavior that operators use. [Repo command access](docs/guide/repos.md#choose-command-access)
