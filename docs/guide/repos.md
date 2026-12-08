# Repos

Connect the local Git repositories you want Crane to work on. For each repo, you choose which checks work must pass, which commands Claude Code agents can run, and which steps Crane runs after a merge.

![Repos showing the Connect a repo field and each repo's Checks, Commands and After merge buttons](../images/repos.png)

## Do it

### Connect a repo

Give Crane the path to a Git repository on the factory's machine.

| Step | Dashboard | CLI |
| --- | --- | --- |
| Connect a local repo | On **Repos**, enter its path under **Connect a repo** and choose **Connect** | `crane repos add ~/code/my-app` |
| See what's connected | Open **Repos** | `crane repos` |

### Set checks

Set a repo's checks before asking for changes. Crane's own repo defaults to `npm run typecheck` and `npm test`. Other repos start unconfigured and can't pass the review or merge gate until you set checks.

![Checks for payments-api with npm run typecheck and npm test entered on separate lines](../images/repo-checks.png)

| Step | Dashboard | CLI |
| --- | --- | --- |
| Set what work must pass | On **Repos**, choose **Checks** for the repo, enter one shell command per line, and choose **Save** | `crane repos checks <repo> --set "npm test"` (repeat `--set` for each command in the replacement list) |
| See the saved checks | Reopen **Checks** | `crane repos checks <repo>` (add `--json` for machine-readable output) |

Enter only shell commands you trust. The factory runs the commands you set in its isolated worktree, and never takes check commands from an agent.

### Choose command access

Keep **Only allowed commands** for the default set plus any rules you've allowed. If Claude Code agents need more room to work, choose a broader mode for this repo.

![Home showing blocked commands that an operator can allow or keep blocked](../images/home.png)

| Mode | What Claude Code agents can run |
| --- | --- |
| **Only allowed commands** (`listed`) | Crane's defaults plus commands you've allowed. Hard guard checks come first. |
| **Most commands** (`most`) | Most commands in the worktree. The guard still refuses dangerous calls and requires a rule for outward-facing commands. |
| **Most commands, with auto mode** (`auto`) | Claude Code's classifier reviews commands left undecided by Crane's checks and rules. |

| Step | Dashboard | CLI |
| --- | --- | --- |
| See the current mode | On **Repos**, choose **Commands** for the repo | `crane commands -r <repo>` or `crane repos` for every repo |
| Set the mode | Choose a mode in **Commands**, then choose **Save** | `crane commands <listed\|most\|auto> -r <repo>` |
| Allow a suggested rule for the repo | On Home, choose **Allow** on the blocked command | `crane blocked` lists refusals across tasks. Run `crane allow "<suggested rule>" -r <repo>` to allow one. |
| Keep a rule blocked and stop seeing prompts for it | Choose **Keep blocked** on the blocked command | `crane keep-blocked "<suggested rule>" -r <repo>` |

### Set after-merge steps

Save one ordered set of commands per repo to run after every successful merge while the steps are enabled. Open **After merge** on **Repos**, describe the outcome you want, such as “build and deploy with the AWS CLI,” and choose **Discover**. A read-only research task proposes commands with their purposes, requirements and risks. Review the proposal and give feedback if you want another round of research.

![After merge for storefront showing saved steps](../images/repo-after-merge.png)

Review the commands and the code they invoke before saving and turning on the steps. They run in the factory's environment with its credentials.

| What you want to do | Dashboard | CLI |
| --- | --- | --- |
| Discover and review steps | **Repos** → **After merge** → **Discover**, or **Discover again** once there are steps or a proposal | `crane repos after-merge <repo> --discover "<prompt>"`, then `crane repos after-merge <repo>` |
| Give feedback, edit, approve, or discard | On the proposal: **Send feedback**, **Edit proposed steps**, **Save and turn on**, **Save with steps off**, or **Discard** | `crane repos after-merge <repo>` with `--feedback "<text>"`, `--edit-step "1=<command>"`, `--approve` (optionally with `--no-enable`), or `--discard` |
| Manage saved steps | Under **Saved steps**: the on/off switch and **Edit saved steps**, which also holds **Clear saved steps**. With none saved, **Enter steps manually** | `crane repos after-merge <repo>` with repeatable `--set "<command>"`, `--on`, `--off`, or `--clear` |
| Manage editors or see changes | **Who can change these** in the repo's **After merge** sheet: **Grant access**, **Revoke**, and **Recent changes** | `crane repos after-merge-editors <repo>` with optional `--grant <username>` or `--revoke <username>`, and `crane repos after-merge-changes <repo>` |
| Inspect or manage runs | **Recent runs** in the repo's **After merge** sheet opens the merged task's **After merge** card. Expand **Previous runs** for earlier results and actions. | `crane show <task>` (add `--events` for step logs), or `crane repos after-merge-runs <repo>` with optional `rerun <runId>` or `cancel <runId>` |

## What happens

### Review and merge checks

Crane runs your checks after committing the agent's changes and before marking work ready. After you explicitly approve the merge, Crane checks the actual merge commit before pushing or updating the local default branch. Conflict resolutions, merge-check fixes and retries after the remote branch moves each get fresh checks. A passing result applies only to the commit that was checked.

The task view shows the factory's evidence for each check from the task report, including its phase, command, commit SHA, exit code, logs and duration. A nonzero exit is **failed**. An execution error, cancellation, timeout or output limit is **blocked**. Missing commands are **unconfigured**. Each stops the gate.

If a review check doesn't pass, Crane names each check that stopped the gate and holds the task for your review, even with pre-approval. You can send it back or approve it knowingly. Only your explicit approval sends it to the merge queue in this case.

### Command decisions

Mode changes and allowed rules apply from the agent's next run. Switching modes keeps rules you've allowed or kept blocked. Codex ignores this setting: it always runs in its own sandbox, with its own refusal guidance.

Crane records a blocked command on the task along with the refusal reason and category from its guard. When an overridable command is blocked in a second task, Home asks whether to allow the suggested rule for that repo. You can take back an allowed rule with `crane disallow "<rule>" -r <repo>`.

### After a merge

An editor can edit and approve the proposal to save its steps. Approval turns on execution by default. An editor can also save with execution off or enter commands directly.

Crane checks out the merged commit in a scratch detached worktree under `$CRANE_HOME/after-merge`, installs dependencies and runs the saved commands in order. Your checkout stays untouched. The run stops at the first failed step. See the merged task's **After merge** card for results and capped, redacted step logs.

## Details

### Check limits and API

Crane uses commands set by an operator for the review and merge gates. Each command has a ten-minute limit and a 16 MiB captured-output limit. Checks must leave the commit and tracked files unchanged.

The local API supports `GET /api/repos/:id/checks` to read the checks and `PUT /api/repos/:id/checks` with a JSON array of command strings to replace them. To remove all checks in the CLI, use `crane repos checks <repo> --clear`. This leaves the repo unconfigured.

### What the command guard enforces

In `most` and `auto`, publishing, deploying, global installs and remote shells require an operator rule. Hard refusals have no **Allow** prompt. They cover shared Git state, writes outside the worktree and permitted temporary directories, operator actions such as `crane approve`, privilege escalation, credentials, agent configuration and concealed remote code. Crane's deny list always applies, including pushing, merging, checking out the default branch and `rm -rf`. Hard guard refusals also always apply. The guard offers best-effort protection against mistakes and prompt injection. See its limits and behavior in the [command guard](../command-guard.md).

The API also lets you choose the mode with `PUT /api/repos/:id/tools/commands`. For example, send `{ "commands": "most" }`.

### Auto mode and investigate-only runs

In `auto`, Crane starts Claude Code with `--permission-mode auto`. Crane's deny list, then the guard, then the allowlist decide first. Claude Code's model-based classifier reviews each call they leave undecided. Each classifier review adds about 2–5 seconds. Its tokens are billed to your Claude account and omitted from Crane's costs. The task records classifier blocks along with the classifier's reason and a suggested rule. Allowing a narrow rule lets the next run skip the classifier for that command.

Auto mode needs a supported model and account or admin settings that permit it. If it fails to start, Crane adds a task note and continues with the allowlist and guard. If repeated blocks pause auto mode, Crane adds a task note, refuses the paused call without a prompt, and continues with the allowlist and guard. See [auto mode](../command-guard.md#auto-mode).

Investigate-only runs keep their read-only allowlist and never use auto mode. In `most` and `auto` repos, a strict inspection profile also permits read-only commands such as `find src -name '*.ts'`, `sed -n 1,40p x` and `git log --oneline | head`, including safe pipelines. Write forms and unknown commands gain no additional permission. Listed-mode investigation keeps its usual permissions. See [investigate-only runs](../command-guard.md#investigate-only-runs).

### After-merge editors and history

Anyone with access to Crane can suggest steps. The person who starts a proposal can give feedback on it or discard it. Editors can give feedback on or discard any proposal for their repo.

The host, admins and operators granted after-merge editor access for the repo can approve, edit, save, clear, turn steps on or off, rerun finished runs and cancel queued ones. Admins and the host can grant or revoke editor access. If the loopback dashboard allows access without sign-in because no operators exist, Crane records after-merge actions as host actions.

The repo's change log records configuration changes, grants and revocations, discards, reruns and cancellations, including who made them. Crane attributes discovery and feedback on the research task.

Only one run per repo can execute at a time. A newly queued run, including a manual rerun, supersedes older queued runs for that repo, and Crane skips those older runs. Crane marks runs interrupted by a restart and leaves retries to an editor. A manual rerun uses the original commit and commands.

## Related

- [Getting started](getting-started.md): install Crane and run a first task.
- [Review and merge](reviewing.md): what happens to work that passes your checks.
- [Security](../security.md): the security model for public hosting.
