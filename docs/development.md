# Development commands

The detail behind the commands in [CLAUDE.md](../CLAUDE.md). For test selection, validation order and sandbox limits see [testing](testing.md); for the Nx graph see [nx](nx.md).

## Typecheck and tests

`npm run typecheck` checks backend, tests, scripts, and web. `tsc` is TypeScript 7's native binary: `import "typescript"` has no compiler API, so tooling that parses source uses `@babel/parser` (`test/support/imports.ts`). Don't add `@typescript/typescript6` or an alias of an older `typescript`: their `tsc` bin can replace 7's in `node_modules/.bin` without any error, and `test/build.test.ts` fails if the lockfile has one. See [the evaluation](typescript-7-spike.md).

`npm test` runs the node:test suites in `test/`. It checks workspace links, builds the eleven packages through Nx, then runs every root suite once with `scripts/run-test-groups.ts`'s runner. The [test groups](test-groups.md) separate CLI, HTTP, factory, storage, runtime, and pure web suites, with explicit owners for cross-layer behavior. A new suite needs an owner in `scripts/test-groups.ts`; when a suite or compiler import changes partition ownership or inputs, regenerate the configs with `node --import tsx scripts/check-partitions.ts --write`. The [extraction baseline](backend-extraction.md) records pre-split timing and suite counts. Rerun `node --import tsx scripts/benchmark-tasks.ts` on a clean checkout to compare equivalent workloads.

## Affected checks

`npm run affected:typecheck -- --base <rev> (--head <rev> | --working-tree)` and `npm run affected:test -- ...` run only what a change affects, printing the changed files, projects or groups, and why. There is no default base and never `HEAD~1`; missing history, a self-comparison, a head that isn't checked out, an empty change set, or any root/global or unowned input runs everything instead. `--list` prints the selection without running. These are developer and agent tools: Crane's configured checks stay the full `npm run typecheck` and `npm test`. See [Commands](nx.md#commands).

Choose a known-good local base explicitly: use `npm run affected:typecheck -- --base main --head HEAD --list` to preview a clean committed candidate, or `--base main --working-tree` to include staged, unstaged, deleted and non-ignored untracked files. Comparisons use trees, not merge bases, and never fetch. `--head` with dirty files runs full work instead. Test helpers, docs and unknown inputs conservatively select all test groups; typecheck selection has different rules (outside-project Markdown is ignored when other typecheck inputs exist). A local affected pass is not full factory validation: leave operator-configured review and merge checks unchanged. Use the [cache controls and benchmark protocol](testing.md#cache-controls) for resets and uncached comparisons, without bypassing dependency preparation or sandbox deferrals. Do not claim speedups without equivalent timed workloads.

## Builds and the workspace preflight

`npm run build` transpiles `src/` to `dist/` with esbuild, without bundling (application identity stays in `src/application.ts`), and builds `web/dist/`. It doesn't check backend types, so a passing build doesn't mean the types are right: run `npm run typecheck`, which `prepack` and the configured checks do. `scripts/build.mjs` runs `build:packages`, `build:backend`, and web's `build` without starting npm for each one, so edit those scripts rather than adding steps through nested `npm run`. Web's `prebuild` compiles contracts only for `npm run build -w web` on its own, which is what dashboard builds run.

`npm run build:packages` first checks every workspace's `node_modules/<name>` symlink, then compiles the shared packages. Build, typecheck, test, dev, and `npm run crane -- <cmd>` all run this preflight. If it names missing or incorrect links (often after pulling a new workspace), run `npm install` in your checkout and retry. Crane never runs this repair in the operator's checkout; merges that change a `package.json` or `package-lock.json` leave a task note reminding you to install. See [Package builds](architecture.md#package-builds).

Nx (`nx.json`, one `project.json` per project) models the eleven packages, `@crane/web`, `backend` (`src/`), the uncached `checks` test runner and the compiler partitions under `test/typecheck/`. There is no root project. The cache stays local, the daemon stays off, and the backend and web bundles never cache. Public scripts reach Nx through `scripts/tasks.ts`, which checks workspace links and audits the compiler partitions before Nx can replay a result. No Nx target starts npm or Nx. Nx orchestrates tasks; npm still installs dependencies and maintains links. Keep project names, edges and targets in step with [the design](nx.md).

Do not treat `npm ci --dry-run` as a read-only lockfile check. [The TypeScript spike](typescript-7-spike.md#landing-it) and finding event 19970 report that on npm 9.2.0 it emptied the isolated worktree's `node_modules`, requiring a real `npm ci` to restore it; the underlying command/result events are omitted, so causality is documented but not independently verified. When install validation is needed, use a normal install only in an authorized disposable worktree, within existing command permissions and sandbox restrictions.

## Running the factory

`npm run dev` runs the factory on port 4471 and the UI with hot reload on port 5173. Set `CRANE_DRIVER=simulated` for a simulated agent, or set `CRANE_DRIVER` to `claude-code` or `codex` to use a real agent.

`npm run crane -- <cmd>` runs the CLI from source, including the workspace preflight and package builds. Direct `npx tsx src/cli/index.ts <cmd>` calls need `npm run build:packages` first.

`crane start`, in a source checkout, runs `npm run build` and supervises compiled `crane serve` with the same options. It polls checkout HEAD every second; a new commit gracefully stops the factory, rebuilds, and restarts it. No fetch, pull, dependency install, or source-file watching. Initial build failures exit; failed updates wait stopped for another commit or an operator rerun.

Demo data: `CRANE_HOME=/tmp/crane-demo npx tsx scripts/seed-demo.ts`, then `serve --driver simulated`.

### Which build is running

The dashboard on :4471 serves whichever build is newest: Crane's own build of the latest merge to its repo (`$CRANE_HOME/builds/<sha>`, made by `packages/factory/src/dashboard.ts` after each factory-repo merge and on `crane serve`), or the checkout's `web/dist`. If the operator reports that a fixed UI bug is still there, check which build is served (`uiCommit` in `/api/overview`), whether that build failed (a note on the merged task), and whether their tab needs a reload.

Backend changes need a separate rebuild and restart when `bin/crane.js` runs `dist/`. `/api/overview` reports `factory.factoryOutdated`, and the dashboard shows a notice when the running build is older than its checkout's backend or workspace package inputs. The notice stays until restart even if someone rebuilds on disk. Dashboard builds and page reloads do not update the running backend. See [package build inputs](architecture.md#package-builds).

## Inspecting live factory state

Agents use the running factory's own read-only CLI, `node <root>/bin/crane.js tasks|show`, which Crane briefs them on and allows ([Reading task logs](command-guard.md#reading-task-logs)). It always matches the live database's schema and never rebuilds a checkout. `tasks --all --json` gives every task with its status, `branch`, and `worktree` (add `-n 500` for more than 50); `show <id> --events` or `--json` reads a task's activity log, filtered with `--type`, `--since`, `--tail` and `--compact`.

Humans in a checkout may use `npm run --silent crane -- tasks --all --json` and the other commands the same way. That CLI opens the store read-write and runs its migrations, so if your branch changes the schema in `packages/storage/src/store.ts`, or you need a table the CLI doesn't show, open `$CRANE_HOME/crane.db` with `better-sqlite3` and `{ readonly: true }` instead. There is no `sqlite3` binary, and Node 20 has no `node:sqlite`. Use Glob/Read for paths under `$CRANE_HOME`, not shell `ls`.

## Screenshots

`npm run screenshot -- <path> [steps] --out <file.png>` boots a throwaway demo factory and screenshots the built UI in headless Chromium. Steps run in order: `--click <sel>`, `--type <text>`, `--key Escape`, `--wait-for <sel>`, `--eval <js>`, `--shot <file>`. Whole-run options: `--size 390x844` (default `1280x800`) and `--media prefers-color-scheme=dark` (or `prefers-reduced-motion=reduce`). `--size` applies to every capture, regardless of its position; repeating it uses only the last value. Use one invocation per viewport. Run `npm run build -w web` first. Example: `npm run screenshot -- "/?instruct=Fix the tests" --click ".choice-btn" --out .crane/menu.png`

Sign-in: without operators the demo needs no sign-in. `--operator <username> --password <pw>` (whole-run, at least 12 characters) runs `crane operators add <username> --admin --password-stdin` in the throwaway home before serve, so every page opens on the sign-in screen. Add `--sign-in` to sign that operator in through `POST /api/auth/sign-in` before opening the path, so steps start signed in. `--fixture` refuses `--operator`; with `--url`, `--operator` and `--password` only name who `--sign-in` signs in as. Readiness waits for the public `GET /api/auth/session`, so it works with and without sign-in. Example: `npm run screenshot -- / --operator robin --password 'demo-password-123' --sign-in --click '.account-button' --out .crane/account.png`

Task pages: wait for a loaded task link before navigating, then for task content before capturing. These commands open the first task in each throwaway demo's list; for a specific task or state, choose its link and wait for a selector that identifies the required content. Page load alone does not mean task data has loaded; `--wait-for` waits for a matching element to exist.

```sh
npm run build -w web &&
npm run screenshot -- /tasks --size 1280x800 --wait-for '.rows a.row' --click '.rows a.row' --wait-for '.detail-title' --out .crane/screenshots/task-wide.png &&
npm run screenshot -- /tasks --size 1280x600 --wait-for '.rows a.row' --click '.rows a.row' --wait-for '.detail-title' --out .crane/screenshots/task-short.png &&
npm run screenshot -- /tasks --size 390x844 --wait-for '.rows a.row' --click '.rows a.row' --wait-for '.detail-title' --out .crane/screenshots/task-phone.png
```

Captures serve `web/dist`: wait for the UI build to finish successfully before starting any dependent capture. Viewport captures may run in parallel only after that successful build. Rebuild after further UI changes.

`npm run screenshot:matrix -- <matrix.json> --out-dir <dir> [--baseline <dir>]` compares captures pixel for pixel. Plain `npm run screenshot` boots a live demo whose data, ids and factory state change on every run, so don't diff its images. A matrix (`scripts/matrices/`) fixes one target, readiness condition and scroll position; each cell is captured twice from a fresh `--fixture` and only compared with the baseline if the two match. See [Screenshot comparisons](testing.md#screenshot-comparisons).

**Docs images.** `npm run build -w web && npm run docs:images` regenerates the pictures in `docs/images/`, one capture per entry in `scripts/docs-images.json`; add names (`npm run docs:images -- home crew`) to redo only those. An entry is `{ name, path, size, steps, media?, signIn? }`, with `steps` as `[step, argument]` pairs (`[["click", ".account-button"]]`) and light mode unless `media` says otherwise; `scripts/docs-images.ts` lists the allowed sizes and steps. Captures use `--fixture`, so an image changes only when its pixels do. The exception is `signIn: true`, used for the two views that need an operator (`operators` and `account-containers`): `--fixture` can't add one, so they come from a signed-in live demo and differ on every run. Commit those two only when their UI changed. Look at every regenerated image before committing it.
