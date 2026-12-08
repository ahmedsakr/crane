# The CLI

Use `crane` on the factory host to see what needs you, what's running, and what you can do next. Everything day to day works from the terminal as well as the dashboard.

![Home, the dashboard view of what `crane` shows on its own: what needs you, blocked commands and the crew](../images/home.png)

## Do it

Run `crane` on its own for what needs you and what to do next. Add `--help` to a command or subcommand to see its options.

### Status

| Command | What it does |
| --- | --- |
| `crane` | Show decisions waiting for you, current work, and suggested next steps. |
| `crane tasks` | List open tasks. `--all` includes finished tasks. `--status <statuses>` and `--repo <repo>` filter the list. `--limit <n>` sets the maximum number of tasks (50 by default). `--json` includes each task's branch and worktree. |
| `crane queue` | List queued tasks in pickup order. Add `--json` for records in that same order. |
| `crane show <id>` | Show the task summary, check failure previews, findings, changed files, and recent activity. `--events` shows the full activity log. `--json` returns task details and events. `--check-logs` includes full stored check logs, including with `--json`. Filter activity with `--type <types>`, `--since <eventId>`, and `--tail <n>`, or use `--compact` for one line per event. |
| `crane watch [id]` | Follow one task live, or omit the ID to follow the whole factory. |
| `crane analytics [--days <n>]` | Show what Crane spent. See [Analytics](configuration.md#analytics) for the reporting window and breakdowns. |

### Instructing

| Command | What it does |
| --- | --- |
| `crane do "<instruction>"` | Give Crane an instruction in plain words. It shows what it understood before starting. `--yes` skips confirmation. |
| `crane queue <id> --before <other-id>` or `crane queue <id> --last` | Move a queued task before another queued task or to the end. Start times, prerequisites, and crew assignments still apply. |
| `crane schedule <id> <timestamp>` | Change a queued task's start time. Pass `now` to clear it; prerequisites still apply. |
| `crane waive <id>` | Waive prerequisites that haven't landed and authorize the task to start with a reduced scope. |
| `crane cancel <id>` | Stop a queued or running task. |
| `crane retry <id> [--agent <agent>]` | Run a task again from scratch. Use `--agent codex`, for example, to switch agents. |
| `crane change-agent <id>` | Change a queued task's agent, model, or effort with `--agent <agent>`, `--model <model>`, or `--effort <level>`. Use `--runner <id>` to route it to a container or `--runner none` to return it to the crew. |

### Reviewing

| Command | What it does |
| --- | --- |
| `crane approve <id>` | Approve work in review and queue it to merge and push. Use `--no-merge` to approve only and keep the branch. |
| `crane decline <id>` | Decline work in review and discard its branch. |
| `crane visual-review <id> --commit <full-sha> -m <note>` | Record that you inspected a UI change, or add `--waive` to waive it. See [visual review](visual-review.md). |
| `crane send-back <id> [-m <note>]` | Return work in review to its agent on the same branch and worktree, with your note and the failed review check output for its latest commit. A note is required when no review check failed. **Send back** on the task page does the same. |
| `crane pre-approve <id>` | Approve a queued or running task ahead of time. Crane merges after its checks and acceptance pass, and records a visual review waiver, including for conflict resolutions. Use `--undo` to withdraw pre-approval. |
| `crane merge <id>` | Merge and push a task you approved only or one that finished on its own branch. For a task still in review, this also approves it. |
| `crane diff <id>` | Show changes on a task's branch, including uncommitted work while it runs. `--files` lists changed files with lines added and removed. `--file <path>` shows one file. |
| `crane follow-up <id> <finding>` | Turn the numbered finding from `crane show` into a task. Set the agent with `--agent <agent>` and its model or effort with `--model <model>` or `--effort <level>`. Use `--after <id>` for a prerequisite, `--accept "<criterion>"` for acceptance criteria, `--accept-check "<command>"` for a required repo check, and `--look-for <what>` for what else to inspect. |

### Goals

| Command | What it does |
| --- | --- |
| `crane goals` | List goals. `crane goals show <id>` opens a goal's plan. |
| `crane goals create --repo <repo> "<outcome>"` | Start read-only research for an outcome. |
| `crane goals feedback\|edit\|change-agent\|approve\|retry\|cancel <id>` | Revise, approve, retry, or cancel a plan. Each takes `--revision <n>`. See [Goals](goals.md) for their arguments. |

### Crew and agents

| Command | What it does |
| --- | --- |
| `crane agents` | Show who's on the crew, which agents are installed, and the default for new tasks. |
| `crane agents use <agent>` | Choose the default agent for new tasks. |
| `crane agents set <agent> [--model <model>] [--effort <level>]` | Choose which model and effort Claude Code or Codex uses. Set either to `default` to use the agent's own setting. |
| `crane agents postmortem` | Show or set when and how post-mortems run. Use `--when <mode>`, `--cost-threshold <usd>`, `--agent <agent>`, `--model <model>`, `--effort <level>`, and `--crew <members>`. See [post-mortem settings](crew.md#choose-when-post-mortems-run). |
| `crane agents run <member> [--repo <repo>] [--at <timestamp>]` | Start or schedule a crew member's maintenance run. The repo defaults to Crane. |
| `crane agents configure <member>` | Assign a maintenance role with `--role <role>`, a default agent with `--agent <agent>`, or set availability with `--active` or `--on-call`. |
| `crane agents roles` | List maintenance roles and who has them. |
| `crane agents schedule add\|list\|update\|pause\|resume\|remove <member>` | Manage a member's recurring maintenance runs. See [recurring maintenance](crew.md#recurring-maintenance). |

### Repos and access

| Command | What it does |
| --- | --- |
| `crane repos` | List connected repos, their command access settings, and allowed commands. |
| `crane repos add <path>` | Connect a Git repo. Use `--name <name>` to set its display name. |
| `crane repos checks <repo>` | Show the repo's review and merge checks. Repeat `--set "<command>"` for each command in a replacement list, use `--clear` to remove them all, or use `--json` for structured output. Work in a repo with no checks can't pass review or merge. |
| `crane blocked [-r <repo>]` | List commands agents were blocked from across tasks. Use `-r` to show only one repo. |
| `crane allow "<command>" [-r <repo>]` | Allow a command or suggested rule in a repo from the agent's next run. Crane can infer the repo when the rule was blocked in exactly one repo. |
| `crane keep-blocked "<command>" [-r <repo>]` | Keep a command blocked and stop asking about it. The same repo inference applies. |
| `crane disallow "<command>" -r <repo>` | Stop allowing a command in the named repo. |
| `crane commands [listed\|most\|auto] -r <repo>` | Show or choose which commands Claude Code agents may run in a repo. See [command access](repos.md#choose-command-access). |
| `crane repos remove <repo>` | Disconnect a repo, keeping its tasks. Crane's own repo can't be removed. |
| `crane repos after-merge <repo>` | Discover, review, and manage the steps that run after a merge. `after-merge-editors`, `after-merge-runs`, and `after-merge-changes` cover access, runs, and history. See [after-merge steps](repos.md#set-after-merge-steps). |

### Containers

| Command | What it does |
| --- | --- |
| `crane runners add\|list\|rename\|capacity\|rotate\|remove` | Register and manage containers. See [Containers](containers.md). |
| `crane runners required [on\|off]` | Show or change whether operators must use containers. |
| `crane runner start --url <url>` | Run on a container's machine to take its jobs. It also needs the container's token, as [set up here](containers.md#set-up-a-container). |

### Running the factory

| Command | What it does |
| --- | --- |
| `crane setup [--json]` | Check system dependencies and show how to fix missing requirements. `--json` returns structured results. |
| `crane pause` | Stop picking up new tasks. Current work can finish. |
| `crane resume` | Start picking up tasks again. |
| `crane serve` | Run the agents, API, and dashboard. Use this for an installed package without a source checkout. |
| `crane start` | Build and run the factory from a Crane source checkout with dependencies installed. Rebuild and restart when the checkout's HEAD changes. |
| `crane retention` | Read or change the saved [storage retention policy](configuration.md#storage-retention). |

### Operators

| Command | What it does |
| --- | --- |
| `crane operators` or `crane operators list [--json]` | List operators, roles, and signed-in devices. |
| `crane operators add <username>` | Create an operator on the host. Use `--admin` for the first operator, `--name <name>` to set the display name, and `--password-stdin` or `--generate` to set the password without an interactive prompt. |
| `crane operators invite [--admin] [--name <name>]` | Create a single-use invite link that expires after seven days. |
| `crane operators invites [--json]` | List unused invite and reset links. |
| `crane operators revoke-invite <id>` | Cancel an unused invite or reset link. |
| `crane operators role <username> <role>` | Set the role to `admin` or `operator`. |
| `crane operators reset-password <username>` | Create a 24-hour reset link. Use `--password-stdin` or `--generate` to set a password directly and sign the operator out everywhere. |
| `crane operators sign-out <username>` | Sign an operator out on every device. |
| `crane operators remove <username>` | Remove an operator and sign them out everywhere. |
| `crane auth` or `crane auth status` | Show whether sign-in is set up and count operators, admins, and signed-in devices. |
| `crane auth devices [--operator <username>] [--json]` | List signed-in devices, optionally for one operator. |
| `crane auth sign-out <sessionId>` or `crane auth sign-out --all` | Sign out one device by its ID or sign out every device for every operator. |
| `crane auth off` | Turn off sign-in and remove every operator, invite, and signed-in device. A factory served on a public address then refuses API requests until you add an operator again. |

## What happens

Commands that change something go through the same operator actions as the dashboard, so either one shows the result. The CLI also works with the factory stopped, though nothing runs until you start it.

### Restart and resume

You can stop or restart `crane serve` while agents are working. Running tasks return to the queue with their worktree and agent session. When the factory starts again, each task resumes that session on the agent that started it, even if you changed the default agent. Interrupted merges restart from the beginning and are safe to repeat.

### Dashboard builds after self-merges

When Crane merges a change to itself, it builds the dashboard from that commit under `$CRANE_HOME/builds/<sha>` outside your checkout and serves it. Open pages offer to reload. A newer local `web/dist` from `npm run build -w web` takes precedence. Use `crane serve --no-build-dashboard` or pass the same flag to `crane start` to turn off automatic dashboard builds after merges.

## Details

### Factory startup options

`crane start` and `crane serve` take the same options, for example `crane start --port 4472 --driver codex --no-build-dashboard`. By default `serve` listens on `127.0.0.1:4471`, accepts the host names `localhost`, `127.0.0.1`, and `[::1]`, and refuses changes from other origins. On loopback, sign-in is optional until you add the first operator. For remote hosting requirements and sign-in rules, see [Security](../security.md#the-request-pipeline).

| Option | What it does |
| --- | --- |
| `-p, --port <port>` | Set the dashboard port. Default `4471`. |
| `--host <address>` | Set the listen address. Default `127.0.0.1`. |
| `--public-url <url>` | Set the HTTPS address operators visit. |
| `--trust-proxy` | Trust forwarded scheme and client address headers from a proxy on the same machine. |
| `--tls-cert <file>` and `--tls-key <file>` | Serve HTTPS directly with a PEM certificate chain and matching PEM private key. Both flags are required together. |
| `--allow-insecure-http` | Waive the HTTPS requirement for an exposed dashboard on a trusted network. An operator is still required. |
| `--agents <n>` | Set the initial active crew size. Saved member settings take priority. |
| `--driver <driver>` | Choose `auto`, `claude-code`, `codex`, or `simulated`. |
| `--no-build-dashboard` | Turn off dashboard builds after Crane merges changes to itself. |
| `--max-turns <n>` | Limit turns per agent run. Use `0` for no limit. |
| `--time-limit <minutes>` | Limit how long a task can hold a crew slot. Use `0` for no limit. |

For defaults and environment overrides, see [Environment variables](configuration.md#environment-variables).

### What `crane start` watches

`crane start` runs `npm run build`, then launches a separate `crane serve` process from the compiled output. It checks the source checkout's HEAD every second, even when you invoke it from another directory. A change to HEAD, including a merge that advances the checkout, stops the factory gracefully, rebuilds, and starts it again with the same options and Crane home. If HEAD moves during a successful build, Crane builds again before serving. Ctrl-C or SIGTERM stops the wrapper and its current build or factory.

The wrapper only watches local commits, not uncommitted edits. Fetch, pull, and branch changes remain up to you. Use `npm run dev` for source-file hot reload. Builds use the checkout's current files, so keep the checkout clean to run exactly the committed code.

| If this happens | What Crane does |
| --- | --- |
| The initial build fails | Exits with an error. |
| A rebuild fails after the factory has served | Leaves the factory stopped and waits for another commit. To retry the same commit, fix the build, run `npm install` if dependencies changed, and restart `crane start`. |
| `serve` exits unexpectedly | Stops the wrapper and returns the child's exit status, or a failure status if the process died without one. |

## Related

- [Giving instructions](tasks.md)
- [Review and merge](reviewing.md)
- [Crew](crew.md)
- [Configuration](configuration.md)
