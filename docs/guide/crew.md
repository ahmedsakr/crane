# Crew

The crew are the members who take your queued tasks. You choose who is working, which agent and model they run on, and who looks after upkeep such as security reviews or tests.

![The Crew page, with members split into Active and On-call](../images/crew.png)

## Do it

Open **Crew** in the dashboard, or run `crane agents` to see who's on the crew, which agents are installed and what each runs on.

### Decide who's working

| Step | Dashboard | CLI |
| --- | --- | --- |
| Bring an on-call member into the pool | Choose **Activate** on their row | `crane agents configure Hoist --active` |
| Stop giving a member new work | Tap their row, then choose **Put on-call** | `crane agents configure Hoist --on-call` |

### Choose agents and models

![Hoist's sheet, with Maintenance role, Runs and Default agent](../images/crew-member.png)

| Step | Dashboard | CLI |
| --- | --- | --- |
| Set the factory's default agent | **Make default** under **Runs on** | `crane agents use codex` |
| Give one member their own default agent | Tap their row, then pick **Default agent** | `crane agents configure Hoist --agent codex` |
| Have a member follow the factory default again | Pick **Factory default** | `crane agents configure Hoist --agent default` |
| Pick another agent for one task | The instruct sheet's **Agent** chip (it shows once two agents are installed) | `crane do --agent codex "…"` |
| Run a failed task again on another agent | Open the task and choose **Run again on** that agent | `crane retry <id> --agent codex` |
| Set an agent's model and effort | Tap its row under **Runs on** | `crane agents set claude-code --model opus --effort high` |

Claude Code takes an effort of `low`, `medium`, `high`, `xhigh` or `max`. Codex takes a `model_reasoning_effort` of `minimal`, `low`, `medium`, `high` or `xhigh`. Use `default` (or clear the field) to go back to the agent's own.

### Choose when post-mortems run

A post-mortem is a read-only review of a merged task that looks for friction. By default Crane queues one only when there was friction.

In the dashboard, tap the row under **Post-mortems**, change the settings and choose **Save**. In the CLI, run `crane agents postmortem` on its own to see the saved settings.

| Step | Dashboard | CLI |
| --- | --- | --- |
| Choose when they run | **When to run**: **When there was friction**, **After every merge** or **Off** | `crane agents postmortem --when friction\|always\|off` (one value) |
| Set the cost that counts as friction | **Run cost threshold (USD)** | `crane agents postmortem --cost-threshold 5` |
| Choose who runs them | Tick members under **Who can run them** | `crane agents postmortem --crew hoist,boom` |
| Leave them to any active member | Tick no one | `crane agents postmortem --crew default` |
| Give them their own agent, model and effort | **Agent**, **Model** and **Effort** | `crane agents postmortem --agent claude-code --model sonnet --effort low` |

### Run maintenance

Give a member a maintenance role to dedicate them to one kind of upkeep on a connected repo. From then on they stop taking queued tasks and work only the runs you start or schedule for them, though they still help land approved merges.

| Role | Name in the CLI | Run button | What a run does |
| --- | --- | --- | --- |
| **Code quality** | `code_quality` | **Improve code quality** | Makes a change on a branch |
| **Duplication** | `duplication` | **Reduce duplication** | Makes a change on a branch |
| **Packaging** (module boundaries, and parts that could be shared as packages) | `packaging` | **Review packaging** | Investigates only |
| **Best practices** | `best_practices` | **Apply best practices** | Makes a change on a branch |
| **Security review** | `security` | **Review security** | Investigates only |
| **Tests** | `tests` | **Strengthen tests** | Makes a change on a branch |

| Step | Dashboard | CLI |
| --- | --- | --- |
| Give a member a role | Tap their row, then pick **Maintenance role** | `crane agents configure Hoist --role security` |
| Make them a general member again | Pick **None: takes any queued task** | `crane agents configure Hoist --role none` |
| See all the roles and who has them | The **Maintenance role** list | `crane agents roles` |
| Start a run | Choose the run button on their row, pick a repository, then **Start run** | `crane agents run hoist` |
| Schedule one run for later | Pick a repository and start time, then **Schedule run** | `crane agents run hoist --repo my-app --at 2030-06-15T09:00:00-04:00` |

Crane's own repo is the default. `--repo` takes a connected repo's name or id.

### Recurring maintenance

Open a member who has a maintenance role and choose **Add schedule**. It starts ready to save: weekday mornings in your timezone, on a repo they don't already cover. Change the repository, days or time as needed, check the **Next run** line, then choose **Save schedule**.

> **Pre-approve each run** lets runs that can change code enter the merge queue after their checks pass, without waiting for your review. It also waives visual review for each run, including conflict resolutions. Investigate-only roles can't be pre-approved.

| Step | Dashboard | CLI |
| --- | --- | --- |
| Add a schedule | **Add schedule**, then **Save schedule** | `crane agents schedule add jib --repo crane --days 1,2,3,4,5 --time 09:00 --timezone America/Toronto` (add `--pre-approve` to pre-approve) |
| See a member's schedules | Tap their row and look under **Runs** | `crane agents schedule list jib` (`--json` for records) |
| Change one | **Edit**, then **Save schedule** | `crane agents schedule update jib <schedule-id> --time 10:00` |
| Stop pre-approving it | **Edit**, then untick **Pre-approve each run** | `crane agents schedule update jib <schedule-id> --no-pre-approve` |
| Pause or resume it | **Pause** or **Resume** | `crane agents schedule pause jib <schedule-id>` or `resume` |
| Remove it | **Edit**, then **Remove** | `crane agents schedule remove jib <schedule-id>` |

In the CLI, days are numbered Sunday (`0`) through Saturday (`6`), and `--timezone` takes an IANA name. Give the member their role first, for example `crane agents configure jib --role tests`.

Editing or removing a schedule affects future runs only. To take back an existing run's pre-approval, use its task page or `crane pre-approve <id> --undo`.

## What happens

**Assignments.** A general member picks up queued tasks when free. If queued work has no one free to take it, the Crew page says so and offers to activate an on-call member; `crane agents` suggests the same command. A member you put on-call finishes their current work first.

**Agents and models.** A task's own agent choice and a resumed session take priority over a member's default agent, which takes priority over the factory default. Model and effort changes apply from each agent's next run, including resumed ones, without a restart. The model a run actually used shows in its activity feed and in **Analytics**.

**Post-mortems.** Changes apply to future merges. Who runs them applies right away, including to post-mortems already waiting.

**Maintenance runs.** A run queues a maintenance task that only that member picks up, with a brief for their role. For a role that investigates only, turn the findings you want into follow-ups. Otherwise the member makes a change on a branch and waits for your review, unless you pre-approved the run.

## Details

### Crew size and status

Crane keeps eight members, split into active and on-call. Activation, default agents and roles survive restarts.

If no agent is installed, Crane falls back to **simulated** agents. They walk through believable steps without calling a model, which is handy for trying the dashboard. Their work is always labelled as simulated.

### Who can change crew settings

Only [admins](../security.md#roles-and-who-to-trust) can change the default agent, models and effort, members' agents, roles and on-call status, and post-mortem settings. Other operators can see them, and can still start and schedule maintenance runs.

### What counts as friction

A merged task had friction if any of these happened:

- A review or merge check failed or was blocked.
- A command was blocked, or the task recorded an error.
- A run hit its turn or time limit.
- It needed more than one work run, a conflict resolution or a check fix.
- Landing it had to be retried.
- A single run cost more than the threshold. A run that costs exactly the threshold doesn't count.

### Post-mortem agents and crew

- Each post-mortem keeps the agent, model and effort chosen when it was queued.
- Clear model or effort (or use `default`) to follow that agent's settings.
- `--agent default` (**Merged task's agent**) clears the overrides and uses the merged task's agent. Changing agents clears the previous model and effort unless you supply replacements.
- Once you name anyone to run post-mortems, only they run them.
- A named on-call member comes in for post-mortems while staying on-call for everything else, so each one adds to the work running at once.
- A named member with a maintenance role takes post-mortems as well as their own runs.

### Limits on maintenance runs

- A member must be active to start a run.
- Run by hand, a member has one queued or running run per repo at a time, including future runs. Runs in different repos wait for that member to be free.
- Recurring schedules are stricter: an open run on any repo, including one waiting for your review or merging, skips the slot.

### When a schedule skips or catches up

- After downtime, the factory catches up once, then computes the next future slot.
- A slot is skipped while the member is on-call or paused, the factory is paused, or they have a queued, running, review-waiting or merging run. The schedule records the reason.
- A schedule doesn't run while its member has no maintenance role. A pre-approved schedule is also skipped if the member's role now only investigates.
- Changing or resuming a schedule starts from its next future slot.
- When clocks spring forward, a time that doesn't exist skips that day. When clocks fall back, a repeated time runs once, at the earlier instant.

<details>
<summary>How Crane avoids double or lost runs</summary>

Each firing advances the slot with a conditional update inside a database write transaction. Creating the task, pre-approving it and recording the outcome share that transaction, so another process can't fire the same slot, and a crash can't leave the slot advanced without its task or skip reason.

A task keeps its schedule's id and its original description even after you remove the schedule. Schedules belonging to retired crew members are removed when startup prunes those members; the tasks they started keep that record.

</details>

### What Crane records about Codex commands

For Codex commands, Crane persists correlated start and completion records in task events, including the session, command, status, and received exit code. Commands without a received completion become interrupted or unknown; this does not prove they failed or stopped.

Resumed and replacement sessions receive up to 40 recent command records within a 32,000-character prompt budget. Each command is limited to 8,192 characters with a truncation flag; stdout and stderr are not retained.

Common credential arguments, environment assignments, authentication headers, URL credentials and query strings are redacted before storage, but arbitrary secrets embedded in scripts or unnamed positional arguments cannot be reliably recognized: **avoid putting credentials in command text.**

These records are agent evidence and do not replace Crane's external review or merge checks. Older events that recorded only starts cannot establish a command's outcome.

## Related

- [Security model](../security.md): what admins and operators can do.
- [Repos](repos.md): connect the codebases your crew works on.
- [Containers](containers.md): run tasks on your own machine instead of the crew.
- [Storage retention](configuration.md#storage-retention): also set on the Crew page.
- [CLI](cli.md#crew-and-agents): every crew command.
