# Crane

Crane is an autonomous software factory steered by a human operator. Agents run Claude Code headless (`claude -p`) against git repos. This file is read by humans and by Crane's own agents when they work on Crane ("factory feature" tasks). It keeps what agents need on every run; the detail lives in [docs/development.md](docs/development.md), [docs/architecture.md](docs/architecture.md) and [docs/testing.md](docs/testing.md).

## Commands

- `npm run typecheck`: backend, tests, scripts, and web, after building the packages. `tsc` is TypeScript 7: don't add `@typescript/typescript6` or an older `typescript` alias ([why](docs/development.md#typecheck-and-tests)).
- `npm test`: builds the packages through Nx, then runs every root suite in `test/` once. A new suite needs an owner in `scripts/test-groups.ts` ([test groups](docs/test-groups.md)); after changing suite or compiler-partition imports, run `node --import tsx scripts/check-partitions.ts --write`.
- `npm run affected:typecheck -- --base main --working-tree` (or `--head HEAD`, `--list` to preview) and `npm run affected:test -- ...` run only what a change affects, for quick feedback. Crane's configured checks stay the full commands ([affected checks](docs/development.md#affected-checks)).
- `npm run build`: esbuild for `src/` plus `web/dist/`; it doesn't check types. `npm run build:packages` checks workspace links and compiles the shared packages; if it names missing links, run `npm install` in your checkout. Don't use `npm ci --dry-run` as a read-only check ([builds](docs/development.md#builds-and-the-workspace-preflight)).
- `npm run dev`: factory on :4471 + UI with hot reload on :5173. `crane start` builds and supervises `crane serve`, restarting on new commits ([running the factory](docs/development.md#running-the-factory)).
- Reading factory state: agents use the running factory's CLI, `node <root>/bin/crane.js tasks --all --json` and `node <root>/bin/crane.js show <id> --events|--json`, which Crane briefs them on. `show` filters with `--type blocked,error`, `--since <eventId>`, `--tail <n>` and `--compact`. Don't use `npm run crane` or open the database. Humans in a checkout may use `npm run crane -- <cmd>` ([inspecting live state](docs/development.md#inspecting-live-factory-state)).
- `npm run build -w web && npm run screenshot -- <path> [steps] --out <file.png>` captures the built UI against a throwaway demo; `npm run screenshot:matrix` compares fixed captures pixel for pixel ([screenshots](docs/development.md#screenshots)).
- Operator settings agents may meet in tasks: `crane agents postmortem --when friction|always|off` chooses when post-mortems run (default: after a merge with friction), and `crane analytics` breaks spend down by day, purpose, agent, repo, type and task ([CLI reference](docs/guide/cli.md)).

## Shape

Full map: [docs/architecture.md](docs/architecture.md).

- Storage: `packages/storage/src/store.ts` is the single source of truth (SQLite). Domain queries live in `packages/storage/src/store/`; add a method there and a one-line delegate to `Store`. Only storage touches `store.db` ([storage](docs/architecture.md#storage)).
- Operator actions: `packages/factory/src/actions.ts` (`OperatorActions`) is the single entry; the CLI (`src/cli/commands/`) and API (`packages/http-server/src/routes/`) read from `Store` and change state only through it ([actions](docs/architecture.md#operator-actions-cli-and-http-api)). Some `Store` read methods also persist reconciliation, so only the reads listed in `test/boundaries.test.ts` are allowed: when you touch routes, CLI commands or `OperatorActions`, run `node --import tsx test/boundaries.test.ts` before handing off.
- HTTP: `packages/http-server/` runs security headers, Host/Origin refusal and the sign-in gate before every route ([HTTP security](docs/architecture.md#http-security-and-sign-in)).
- Orchestrator: `packages/factory/src/orchestrator.ts` with `work-run.ts`, `merge-run.ts`, `merge.ts` and the container lane ([orchestrator](docs/architecture.md#orchestrator-and-containers)).
- After-merge steps live in `store.afterMerge`, `actions.afterMerge` (with `after-merge-access.ts`), `after-merge-run.ts` and `after-merge-research.ts`.
- Agents: `@crane/agent-protocol` (driver contract and report parsing), `@crane/agent-policy` (deny list and rules), `@crane/agent-drivers` (drivers, prompts, guard hook, check handle) ([agent packages](docs/architecture.md#agent-packages)).
- Worktrees, merges, conflict checkpoints, merge fixes and review checkpoints: [docs/architecture.md](docs/architecture.md#worktrees-merging-and-checkpoints).
- Web: `web/` is React + Vite with no UI library, sharing types through `@crane/contracts`. Only `App.tsx` imports a page; pages don't import each other's pieces ([web](docs/architecture.md#web-and-contracts)).
- Package boundaries are enforced by `test/boundaries.test.ts`, `test/contracts.test.ts` and `test/nx-graph.test.ts`.

## Rules

- Safety first: nothing an agent does may touch the operator's checkout or default branch. Agents never push or merge.
- Keep `ALWAYS_DENIED` in `packages/agent-policy/src/denied.ts` intact.
- Codex has no deny list, so its guard is the sandbox in `codexArgs` (`packages/agent-drivers/src/codex.ts`): read-only for investigate-only, workspace-write with no network and no extra writable roots otherwise. Never loosen it. Every new driver needs an equivalent guard.
- The one place Crane moves a default branch is `landTask` in `packages/factory/src/merge.ts`, after the operator approves: never force-push, and never touch a checkout that has local changes.
- Container output is untrusted and lands only through `packages/factory/src/remote/`; don't add another path for it ([why](docs/architecture.md#container-output-is-untrusted)).
- Keep the CLI and web UI at feature parity for operator actions; a few host-only and admin-only actions are deliberate ([parity](docs/architecture.md#parity-and-host-only-actions)).
- Code shape rules are absolute, enforced by `test/code-shape.test.ts` over `.ts`, `.tsx`, and `.mjs` files in `src`, `web/src`, `packages/*/src`, `scripts`, and `test`: functions have at most 60 lines of code and 5 parameters; blocks nest at most 4 deep; no nested ternaries in one function; files have at most 500 lines. `test/*.test.ts` files follow only the ternary rule. No exemptions: split the code, or raise the rule with the operator.
- UI work must follow [docs/design.md](docs/design.md): progressive disclosure, decision first, details one tap away. Look at UI changes in screenshots before calling them done (wide 1280x800, short 1280x600, phone 390x844), and follow [visual review before approval](docs/guide/visual-review.md#visual-review-before-approval).
- Copy is sentence case, plain verbs, and names things by what the operator controls. An action keeps its name everywhere ("Approve" → "Approved").
- Before finishing, run `npm run typecheck` and `npm test`. Where a sandbox prevents that, follow [sandbox test selection](docs/testing.md#sandbox-test-selection) and [checks delegated to Crane](docs/testing.md#checks-delegated-to-crane). Never reshape tests, scripts, configured checks or sandbox settings to get around a restriction or reduce check coverage.
- If a fixed UI bug still shows, or backend changes seem missing, check which build is running ([which build is running](docs/development.md#which-build-is-running)).
