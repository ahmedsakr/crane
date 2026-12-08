# Configuration

Crane works without any configuration. Use this page to check what it spends, decide how long it keeps history, and change its defaults and limits.

![Analytics, with 30 days of spend by day and by agent, repo and type](../images/analytics.png)

## Do it

### Analytics

| Step | Dashboard | CLI |
| --- | --- | --- |
| See factory-wide spend by day, purpose, agent, repo, type of work and task | Open **Analytics** | `crane analytics` or `crane spend` |
| Change the window | Choose **7 days**, **30 days** or **90 days** | `crane analytics --days <n>` (`-d` for short) |
| Inspect one task's runs and their costs | Open the task | `crane show <id> --events` |

The default window is 30 days, including today.

### Storage retention

Crane keeps all task history and screenshots by default. **Back up your Crane home before enabling cleanup.** Cleanup permanently deletes eligible records and files. Only admins can change the policy.

| Step | Dashboard | CLI | API |
| --- | --- | --- | --- |
| Read the saved policy | The **Storage retention** section on **Crew** | `crane retention` | `GET /api/factory/retention` |
| Enable cleanup | Open the policy, tick **Enable automatic cleanup**, set **Days after a task finishes**, then **Enable cleanup** | `crane retention --days 30` | `POST /api/factory/retention` with `{"finishedTaskDays":30}` |
| Stop future cleanup | Open the policy, untick **Enable automatic cleanup**, then **Save** | `crane retention --disable` | `POST /api/factory/retention` with `{"finishedTaskDays":null}` |

## What happens

**Spend.** Costs use agent reports or model-specific estimates at standard API token prices. Crane excludes unknown costs from spend totals.

**Cleanup.** The factory sweeps at startup, when the policy changes, and hourly thereafter while cleanup is enabled, even when paused. Errors are logged and retried an hour later. Disabling cleanup keeps files and records still present, but deletions are permanent. Run-based cost totals stay intact.

## Details

### What a cleanup sweep removes

The period is a whole number of days from 1 to 36,500.

| Data | What an enabled sweep does |
| --- | --- |
| Routine task history | Removes up to 5,000 tool events and explicitly marked routine narration events per sweep. Both the event and the task finish time must be older than the selected period. Eligible task statuses are `approved`, `merged`, `rejected`, `done`, `failed`, and `cancelled`. |
| Protected task history | Keeps history for queued, running, merging, and review tasks, tasks without a finish date, tasks with an active run, and tasks with a queued or running post-mortem. New Claude Code and Codex narration carries an explicit routine marker. Unclassified older notes stay because they may contain diagnostics or merge records. |
| Task and run records | Keeps tasks, reports, runs, status, operator decisions, blocked calls, errors, findings, merge outcomes, and diagnostic notes. A retained note records each trimmed task's removed event count and cutoff. Run-based cost and token analytics stay intact. |
| After-merge step logs | Clears stored step output for up to 100 after-merge runs per sweep when their finish time is older than the cutoff. Run and step results are retained. |
| Screenshots | Removes generated screenshot files older than 24 hours that the task's current report no longer references, regardless of the history period. Referenced images, queued or active tasks, and in-flight copies are protected. Cleanup skips symlinks and unexpected filenames. |

New databases use SQLite incremental auto-vacuum. On an older database, the first enabled sweep performs a full `VACUUM` to switch modes. The rewrite can briefly block factory work and needs temporary disk space. Later sweeps reclaim space in bounded batches with `incremental_vacuum(1000)`. Only the running factory performs this maintenance. Ordinary CLI and store opens leave history and existing database files alone for retention purposes.

### Environment variables

Startup flags are listed under [factory startup options](cli.md#factory-startup-options).

| Variable | Default | What it controls |
| --- | --- | --- |
| `CRANE_HOME` | `~/.crane` | Directory for Crane's SQLite state and worktrees. |
| `CRANE_DRIVER` | `auto` | Startup agent. Choose `claude-code`, `codex`, `simulated`, or `auto`. `auto` keeps the agent chosen with `crane agents use` if available, otherwise it uses the first installed agent. Override with `--driver`. |
| `CRANE_AGENTS` | `2` | Initial number of active crew members (1–8). Saved per-member activation takes priority on later starts. Override the initial size with `--agents`. |
| `CRANE_MODEL` | Claude Code's default | Model passed to `claude --model` when no model is set with `crane agents set`. |
| `CRANE_ALLOWED_TOOLS` | None | Comma-separated extra Claude Code tool rules for every repo. The guard honors them for outward-facing commands, subject to hard refusals and the deny list. Use `crane allow` for a rule that applies to one repo. Codex is unaffected. |
| `CRANE_MAX_TURNS` | `200` | Maximum turns per agent run. Use `0` for unlimited or override with `crane serve --max-turns <n>`. |
| `CRANE_TIME_LIMIT_MIN` | `90` | Maximum minutes a task can hold a crew slot. Use `0` for unlimited or override with `crane serve --time-limit <minutes>`. |
| `CRANE_RETRY_DELAY_SEC` | `60` | Base delay in seconds before retrying a run that hit an overloaded or rate-limited API. Crane retries once. |
| `CRANE_CLAUDE_BIN` | `claude` | Claude Code executable. |
| `CRANE_CODEX_BIN` | `codex` | Codex executable. |
| `CRANE_CODEX_MODEL` | Codex's default | Model passed to `codex exec --model` when no model is set with `crane agents set`. |

## Related

- [The CLI](cli.md#the-cli): every command and startup option.
- [Crew](crew.md): agents, models and post-mortems.
- [Command access](repos.md#choose-command-access): which commands agents may run in a repo.
