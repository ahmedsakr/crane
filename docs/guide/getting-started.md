# Getting started

Crane is an autonomous software factory you steer: a crew of AI agents that maintain and evolve your codebases. You give it instructions in plain words, agents work on isolated branches, and Crane never merges or pushes without your approval.

![The instruct sheet showing the repo, type and freedom Crane understood from an instruction, above Start task](../images/instruct.png)

## Do it

You need Node.js 20.19 or newer, npm, Git, and one coding agent CLI that's already signed in: [Claude Code](https://code.claude.com) or [Codex](https://github.com/openai/codex). Without one you can still [try Crane with simulated agents](#trying-crane-without-an-agent).

### 1. Install

```sh
git clone git@github.com:ahmedsakr/crane.git && cd crane
npm install
npm run build
npm link            # puts `crane` on your PATH
```

### 2. Check your setup

```sh
crane setup
```

It checks Crane's dependencies and explains anything missing, without installing or changing anything. You need only one agent CLI ready, either one. If a check fails, see [Troubleshooting setup](#troubleshooting-setup).

### 3. Connect a repo

| Step | Dashboard (once step 4 is running) | CLI |
| --- | --- | --- |
| Connect a local git repository | On **Repos**, enter its path under **Connect a repo** and choose **Connect** | `crane repos add ~/code/my-app` |
| Set what its work must pass | Choose **Checks** on the repo's row | `crane repos checks my-app --set "npm test"` |

Set the checks before you ask for changes. A repo you connect starts with none, and its work can't pass review or merge until it has some. Use your own test command, and repeat `--set` for each one. Checks are shell commands that the factory runs on this machine, so enter only commands you trust.

### 4. Start the factory

```sh
crane serve
```

This starts the agents and the dashboard at <http://localhost:4471>. It keeps running in that terminal, so use another one for the commands below.

In a source checkout like this one, you can run `crane start` instead. It builds, serves, and rebuilds and restarts whenever the checkout's HEAD changes.

Only this machine can reach the dashboard, and it needs no sign-in until you add an operator. Before opening it to anyone else, read [the security model for public hosting](../security.md).

### 5. Give a first instruction

An investigation is a safe place to start, because it never changes a file.

| Step | Dashboard | CLI |
| --- | --- | --- |
| Say what you want | Choose **Instruct** (⌘K or Ctrl+K) and type, for example, "investigate why the checkout tests are flaky in my-app" | `crane do "investigate why the checkout tests are flaky in my-app"` |
| Check what Crane understood, then start | Tap anything to change it, then choose **Start task** | Choose **Start task**, or change a setting first |
| Follow along | Open the task from **Tasks** | `crane watch <id>` |

Crane guesses the repo, the type of work and how much freedom the agent gets from your words, and says why. The freedom levels are:

| Freedom | The agent… |
| --- | --- |
| **Investigate only** | Reads, searches and reports back. Never changes a file. |
| **Change, then ask me** | Works on its own branch in a separate git worktree, then waits for your review. |
| **Change on a branch** | Works on its own branch and finishes without waiting. |

## What happens

A free crew member picks up the task. An investigation comes back with a summary and findings, and **Make this change** turns a finding into a new task.

A task that changes code works away from your checkout. With **Change, then ask me**, it then waits under **Needs you**. Read it with `crane show <id>` or on its page. **Approve and merge** (`crane approve <id>`) merges the branch into your default branch and pushes it. A change to the UI also needs a [visual review](../../README.md#visual-review-before-approval) recorded or waived first.

## Tour of the dashboard

These pictures show demo data.

### Home

Home shows what needs your decision, which blocked commands you could allow, and what the factory has been doing, on a wide screen or a phone (`crane` gives you the short version in a terminal).

![Home, with shipped work, the Needs you list, blocked commands and the crew](../images/home.png)

![Home on a phone, with shipped work above the Needs you list](../images/home-phone.png)

### Tasks

Tasks lists open work and the queue in pickup order, which you can drag to change (`crane tasks` and `crane queue`).

![Tasks, with three open tasks above a numbered queue](../images/tasks-queue.png)

### A task in review

A task in review puts your decision above the agent's report, including what wasn't met, what was blocked and what else it found (`crane show <id>`).

![A task waiting for review, with its visual review, decision buttons, acceptance criteria, blocked commands and findings](../images/task-review.png)

### Goals

Goals turn a larger outcome into a plan of dependent tasks that you review before any of them start (`crane goals`).

![A goal's plan in steps, with Approve plan and Give feedback](../images/goal-plan.png)

### Crew

Crew shows who is working, free or on-call, and which agent they run on (`crane agents`).

![Crew, with active members, an on-call member and the Runs on list](../images/crew.png)

### Repos

Repos lists your codebases, each with its checks, allowed commands and after-merge steps (`crane repos`).

![Repos, with the Connect a repo field and three connected repos](../images/repos.png)

### Analytics

Analytics shows what the factory spent, over time and by agent, repo and type of work (`crane analytics`).

![Analytics, with 30 days of spend by day and by agent, repo and type](../images/analytics.png)

## Details

### What `crane setup` checks

- The running Node.js version (20.19 or newer), npm, Git and Crane's native SQLite binding.
- The Claude Code and Codex executables, honoring `CRANE_CLAUDE_BIN` and `CRANE_CODEX_BIN`. Only one ready real agent CLI is required: a missing alternative doesn't fail setup, and neither does a broken Codex sandbox when Claude Code is available.
- On Linux with Codex installed, whether Codex's network-off sandbox can start. Setup probes `bwrap` with a read-only root and new user and network namespaces. Ubuntu 24.04+ may need an [AppArmor profile](#codex-sandbox-on-ubuntu-apparmor); setup reports the symptom and the fix.

The checks are local. Each CLI is run with `--version`, and every command, the sandbox probe included, has a ten-second limit. Setup doesn't install tools, run `sudo`, log in, open Crane's persistent database or change settings.

A failed requirement exits with status 1, and successful checks exit with status 0. `crane setup --json` prints structured results (`ready`, `checks` and `unchecked`).

Verify these yourself, because setup doesn't:

- Agent login and API access
- Git remote access
- Repository-specific tools, including pnpm or Yarn
- Optional screenshot browsers

In a source checkout, `npm run crane -- setup` works after `npm install`, before you build or link. Its normal workspace preflight runs first.

### How agents run

Agents run through a coding agent CLI you already have, using its existing login. By default that's the factory's own login, shared by every operator. To run your tasks on your own sign-ins instead, use a [container](../../README.md#containers).

- **Claude Code** runs headless (`claude -p`).
- **Codex** runs non-interactively (`codex exec`). Investigate-only tasks run in Codex's read-only sandbox. Everything else runs in its workspace sandbox with the network off, confined to the task's worktree, so Codex can't commit, push or touch your checkout. Crane commits what it leaves. On Linux, `bwrap` must be installed and able to create user and network namespaces. Codex reports tokens but not cost, so its runs count as $0 in analytics.

### Trying Crane without an agent

If no agent is installed, Crane falls back to **simulated** agents. They walk through believable steps without calling a model, which is handy for trying the UI. It's always labelled as simulated. `crane setup` still reports that it needs a real agent.

### `crane serve` and `crane start`

| | `crane serve` | `crane start` |
| --- | --- | --- |
| Use it for | Any install, including an installed package without source | A source checkout with dependencies installed |
| What it does | Runs the agents, API and dashboard | Runs `npm run build`, then `crane serve` from the compiled output |
| New commits in Crane's checkout | Keeps running the code it started with | Stops gracefully, rebuilds and starts again |

You can stop or restart the factory at any time, even while agents are working: running tasks pick up where they left off. `crane start` takes the same options as `serve` and watches only local commits. The [CLI section](../../README.md#the-cli) covers what it watches, failed builds and restarts.

### Who can reach the dashboard

By default `crane serve` listens on `127.0.0.1` only, answers only to `localhost`, `127.0.0.1` and `[::1]`, and refuses changes sent from any other origin. Until you add an operator, the dashboard on this machine needs no sign-in. Once one exists, every API call needs a signed-in operator: see [operators and sign-in](../../README.md#operators-and-sign-in).

To use it from another machine, follow [reaching the dashboard from another machine](../../README.md#reaching-the-dashboard-from-another-machine), and read [the security model](../security.md) first.

### Troubleshooting setup

Run `crane setup` again after each fix. It prints what to do next to each failed check.

#### Codex sandbox on Ubuntu (AppArmor)

On Ubuntu 24.04+ with `kernel.apparmor_restrict_unprivileged_userns=1`, AppArmor can prevent the sandbox from configuring its loopback network. Every Codex command then fails with:

```
bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted
```

Ask the host administrator to create and load this profile, which grants user namespaces to `/usr/bin/bwrap`:

```sh
sudo tee /etc/apparmor.d/bwrap >/dev/null <<'EOF'
abi <abi/4.0>,
include <tunables/global>

profile bwrap /usr/bin/bwrap flags=(unconfined) {
  userns,
  include if exists <local/bwrap>
}
EOF
sudo apparmor_parser -r /etc/apparmor.d/bwrap
```

These commands change the host's AppArmor policy. `crane setup` only probes and prints guidance, and never applies the fix itself. Rerun it afterward, and keep Codex's sandbox enabled.

## Next steps

| To… | Read |
| --- | --- |
| Give instructions, schedule them and set conditions | [What it does](../../README.md#what-it-does) |
| Review and merge work | [Visual review before approval](../../README.md#visual-review-before-approval) |
| Shape your crew and its maintenance roles | [Maintenance roles](../../README.md#maintenance-roles) |
| Configure a repo's checks | [Repository validation](../../README.md#repository-validation) |
| Add teammates or reach Crane remotely | [Operators and sign-in](../../README.md#operators-and-sign-in) |
| Plan a larger outcome | [Goal planning](../../README.md#goal-planning) |
| Run tasks on your own sign-ins | [Containers](../../README.md#containers) |
| Find a command | [The CLI](../../README.md#the-cli) |
| Change defaults and limits | [Configuration](../../README.md#configuration) |
