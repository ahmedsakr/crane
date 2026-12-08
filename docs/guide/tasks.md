# Tell Crane what to do

A task is an instruction in plain words that an agent works on for you. Use one to have something investigated, fixed or built, and set how far the agent may go on its own.

![The instruct sheet, showing the repo, type, freedom and agent Crane understood, with optional controls below](../images/instruct.png)

## Do it

| Step | Dashboard | CLI |
| --- | --- | --- |
| Describe the work | Choose **Instruct** (⌘K) and write it as you'd tell a teammate | `crane do "Fix the flaky checkout tests in api"` |
| Check what Crane understood | Tap **Repo**, **Type**, **Freedom** or **Agent** to change it | Read the summary and pick a change from the menu, or pass `--repo`, `--kind`, `--autonomy`, `--agent` |
| Start it | **Start task** | **Start task** in the menu, or pass `--yes` to skip the confirmation |

Crane guesses the repo, type and freedom from your words and says why. Nothing runs until you start it.

### Choose the type

| Type | For | CLI |
| --- | --- | --- |
| **Maintenance** | Keeping a codebase healthy: flaky tests, bugs, dependency upgrades, security advisories, cleanup. | `--kind maintenance` |
| **Repo feature** | Researching or building a new capability into a repo the factory works on. | `--kind repo_feature` |
| **Factory feature** | Researching or building a new capability into Crane itself. The factory can evolve itself. | `--kind factory_feature` |

In the dashboard, pick one under **Type**.

### Choose how much freedom the agent has

| Freedom | The agent… | CLI |
| --- | --- | --- |
| **Investigate only** | Reads, searches and reports back. Never changes a file. | `--autonomy observe` |
| **Change, then ask me** | Works on its own branch in an isolated git worktree, then waits for your review. | `--autonomy propose` |
| **Change on a branch** | Works on its own branch and finishes without waiting. | `--autonomy act` |

In the dashboard, pick one under **Freedom**. Crane never merges into your default branch or pushes without your approval.

Everything below is optional.

### Start it later

| Step | Dashboard | CLI |
| --- | --- | --- |
| Set a start time | Open **Start time** and choose a preset like **Tonight** or **Tomorrow**, or **Pick a time** for a date and time in your browser's timezone. Then **Schedule task** | `crane do "…" --at 2030-06-15T09:00:00-04:00` (an ISO timestamp with `Z` or a timezone offset) |
| Change it | On the task page, open **Change start time**, then **Save start time** | `crane schedule <id> <timestamp>` |
| Start it now | **Start now** on the task page | `crane schedule <id> now` |

The task stays queued until that time, then goes to the next free agent. Keep the factory running so it's picked up on time.

### Merge when it passes

You can pre-approve a task that changes code as you create it, so it doesn't wait for your review.

| Step | Dashboard | CLI |
| --- | --- | --- |
| Pre-approve it | Open **Merge when it passes** and turn on **Pre-approve this task** | `crane do "…" --pre-approve`, or **Change whether it merges when it passes** in the menu |

> **Warning:** a pre-approved task merges into your default branch once its run, acceptance criteria and checks pass, without you looking at it. Pre-approval also waives visual review, including conflict resolutions.

It's off by default, works for immediate and scheduled tasks, and leaves prerequisites and acceptance criteria in force.

### Change the queue order

![The Tasks page, with queued tasks numbered in pickup order under Queue](../images/tasks-queue.png)

| Step | Dashboard | CLI |
| --- | --- | --- |
| See pickup order | Open **Tasks** and find the **Queue** section. The **Queue** filter shows only waiting work | `crane queue` (add `--json` for scripts) |
| Move a task earlier or later | Drag its numbered handle with a mouse or finger. With a keyboard, focus the handle and use ↑ / ↓ | `crane queue <id> --before <other-id>` |
| Move it to the front or the end | Focus the handle and press Home or End | `crane queue <id> --before <first-id>`, or `crane queue <id> --last` |

Press Escape to cancel a drag. The order survives restarts, and new tasks join the end. Agents take the first task they can work, so start times, prerequisites, crew assignment and a paused factory still apply. Running tasks keep running.

### Add prerequisites and acceptance criteria

When work depends on another task, or only counts as done when something observable holds, set that as a gate instead of writing it into the brief. In the dashboard, open **Prerequisites and acceptance criteria** on the instruct sheet.

| Gate | Dashboard | CLI (each repeatable) |
| --- | --- | --- |
| Wait for another task to land | **Prerequisites**: task ids from the same repo | `--after <id>` |
| State what must be true | **Acceptance criteria**: one per line | `--accept "<criterion>"` |
| Require a repo check to pass | **Acceptance checks**: one exact command per line, such as `npm test` | `--accept-check "<command>"` |

For example:

```bash
crane do "Add rate limiting to the api" --after t-8cd9a5 \
  --accept "Requests over the limit get a 429" --accept-check "npm test"
```

The same gates are on **Make this change**, which turns a report's finding into a task, and on `crane follow-up`.

To start a waiting task without its prerequisites:

| Step | Dashboard | CLI |
| --- | --- | --- |
| Waive them | **Waive prerequisites** on the task page | `crane waive <id> -m "<why>"` |

> **Warning:** waiving approves a reduced scope. The agent is told the prerequisites' changes may be missing, and to report whatever still depends on them as unfinished.

### Ask it to look for more

Have the agent keep an eye out for more than its task.

| Also look for | Dashboard | CLI |
| --- | --- | --- |
| Tangled, duplicated or unclear code | Turn on **Refactoring** under **Also look for** | `--look-for refactoring` |
| Latent bugs, error handling, performance | Turn on **Improvements** | `--look-for improvements` |
| Missing tests | Turn on **Test gaps** | `--look-for test_gaps` |

Combine them with commas or repeat the flag: `--look-for refactoring,test_gaps`. This works on `crane do`, `crane follow-up` and **Make this change**. At the `crane do` confirmation, you can also choose **Change what else it looks for**.

These don't widen the task. The agent finishes the brief first and reports what it spots as findings you can turn into follow-ups. It fixes one inside the task only when the fix is small, low-risk and in code the task already touches, such as a missing test for behaviour it changed.

## What happens

1. The task joins the queue. An agent picks it up once it's free, the start time has passed and the prerequisites have landed.
2. The agent works at the freedom you chose, then reports back with a summary and findings.
3. What comes next depends on that choice: with **Change, then ask me** the work waits for your review, with **Change on a branch** it finishes without waiting, and a pre-approved task goes on to merge if it passes its gates. An unfinished or blocked report, or an unmet gate, brings the task to you.

The task page and `crane show <id>` list its start time, what it's waiting for and what else it looks for. Follow a run live with `crane watch <id>`.

| Step | Dashboard | CLI |
| --- | --- | --- |
| Stop a queued or running task, scheduled ones included | **Cancel task** | `crane cancel <id>` |
| Run a finished, failed or cancelled task again | **Run again** | `crane retry <id>` |

## Details

### Scheduled tasks while the factory is off

Start times survive restarts. If the factory was off at the scheduled time, the task becomes eligible when it starts again. A paused factory picks nothing up until you resume it. Clearing a start time doesn't waive prerequisites, and waiving prerequisites doesn't clear a start time.

### When a prerequisite counts as landed

Crane holds the task in the queue until each prerequisite is merged, or finished with no branch left to merge. An approved task whose branch you kept hasn't landed.

### How acceptance is judged

- **Acceptance criteria** are given to the agent as conditions to check, and it reports each one as met or not, with evidence. A pre-approved task merges on its own only when its report shows every criterion met. Otherwise it comes to you for review even though its checks passed, and approving it accepts the reduced scope. A run at any freedom level that leaves a criterion unmet waits for your review.
- **Acceptance checks** must match the command of one of the repo's checks exactly. Crane runs each after the agent finishes, and it counts as met only when Crane's own latest result on that exact candidate passed, so an agent that can't run it locally doesn't hold the task. Otherwise it holds the task the same way an unmet criterion does.
- Crane never treats the text of a criterion as a check: a criterion that says "the tests pass" still needs the agent to report it met.

### Investigate-only tasks

An investigate-only task changes nothing, so it can't be pre-approved and can't have acceptance checks. Acceptance criteria still apply.

### What Run again keeps

**Run again** creates a new task that's eligible immediately.

| Kept | Not kept |
| --- | --- |
| Prerequisites, acceptance criteria and acceptance checks | The start time |
| What it also looks for | A prerequisite waiver |
| | Pre-approval |

A task that belongs to a goal is retried from the goal instead, which keeps the goal's dependencies in order.

## Related

- [Review and merge](reviewing.md): what to do once the agent finishes.
- [Goals](goals.md): plan an outcome that takes several tasks.
- [Crew](crew.md#choose-agents-and-models): which agent and model runs your tasks.
- [Containers](containers.md#send-work-to-the-container): run a task on your own sign-ins.
- [Security](../security.md): what agents can and can't do while they work.
