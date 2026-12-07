# crane

**An autonomous software factory you steer.**

Crane runs a crew of AI agents that maintain and evolve your codebases. You give it instructions in plain words. Agents investigate, research and make changes on isolated branches, and what needs your decision waits for you.

![Home, with shipped work, the Needs you list, blocked commands and the crew](docs/images/home.png)

## What Crane does

- **Takes tasks in plain words.** Ask for maintenance, a new feature in one of your repos, or a new capability in Crane itself. Start it now or schedule it.
- **Gives agents the freedom you choose.** **Investigate only** never changes a file. **Change, then ask me** works on its own branch and waits for your review. **Change on a branch** finishes without waiting.
- **Merges safely.** Approve a change and Crane merges its branch onto the latest default branch, runs the repo's checks on the result, then pushes. It never force-pushes.
- **Plans goals and keeps a crew.** Turn a larger outcome into a plan of dependent tasks that you review first, and give crew members recurring maintenance such as security reviews or tests.

## How a task flows

```mermaid
flowchart LR
    instruct["Instruct"] --> work["Agent works on a branch"]
    work --> needs["Needs you"]
    needs --> approve["Approve"]
    approve --> checks["Merge checks"]
    checks --> pushed["Pushed"]
    needs -->|Send back| work
    checks -->|"Can't land"| needs
```

Crane never merges into your default branch or pushes without your approval. Agents that change code work in their own git worktrees, away from your checkout. You can give approval ahead of time by pre-approving a task, which also waives visual review of UI changes. [Review and merge](docs/guide/reviewing.md) covers each decision and what happens after it.

## Quick start

You need Node.js 20.19 or newer, npm, Git, and [Claude Code](https://code.claude.com) or [Codex](https://github.com/openai/codex), already signed in.

```sh
git clone git@github.com:ahmedsakr/crane.git && cd crane &&
  npm install && npm run build && npm link   # installs and puts `crane` on your PATH
crane setup                                  # checks dependencies and explains anything missing
crane repos add ~/code/my-app                # connects a repo
crane serve                                  # agents and dashboard at http://localhost:4471
crane do "investigate why the checkout tests are flaky in my-app"   # from a second terminal
```

Before you ask for changes, [set the repo's checks](docs/guide/repos.md#set-checks): a repo you connect starts with none, and its work can't pass review or merge until it has some. [Getting started](docs/guide/getting-started.md) walks through each step, tours the dashboard and shows how to try Crane without an agent.

Only this machine can reach the dashboard. Before putting it on a public URL, read [the security model](docs/security.md).

Everything also works from the terminal. `crane` on its own shows what needs you and what to do next:

```
▟ crane   ◉ Factory is running  on claude-code

  12 shipped this week  +4 vs last week
  ▁▁▂▃▅▃▂▁▁▂▄▆█▆▄▂▁▁▁▂▃▂▁▁  activity, last 24h

Needs you  2
  ● t-7k3q9x  Flaky checkout tests: retries have no backoff     api · 4m ago
  ● t-p2d8wn  Upgrade the payments SDK to v5                     api · 1h ago

  › crane show t-7k3q9x         review the top item
  › crane do "…"                give the factory an instruction
```

## Explore by feature

| Guide | What you'll find |
| --- | --- |
| [Getting started](docs/guide/getting-started.md) | Install, run a first task and tour the dashboard |
| [Giving instructions](docs/guide/tasks.md) | Task types, freedom levels, start times, queue order and acceptance criteria |
| [Review and merge](docs/guide/reviewing.md) | Approve, send back or decline work, pre-approval and follow-ups |
| [Visual review](docs/guide/visual-review.md) | Inspect or waive UI changes before they merge |
| [Goals](docs/guide/goals.md) | Plan a larger outcome as dependent tasks |
| [Crew](docs/guide/crew.md) | Agents, models, post-mortems and recurring maintenance |
| [Repos](docs/guide/repos.md) | Connect codebases, set checks, command access and after-merge steps |
| [Containers](docs/guide/containers.md) | Run tasks on your own machine with your own sign-ins |
| [Operators and access](docs/guide/operators-and-access.md) | Invite teammates and reach the dashboard from elsewhere |
| [CLI](docs/guide/cli.md) | Every command, and how `serve` and `start` behave |
| [Configuration](docs/guide/configuration.md) | Environment variables, storage retention and analytics |
| [Security](docs/security.md) | What protects a factory on a public URL, and who to trust |

The [docs index](docs/README.md) also lists contributor docs and design notes.

## Working on Crane

Crane can work on itself, and people can too. [Contributing](CONTRIBUTING.md) covers the development setup, checks, package map and rules.

## License

MIT
