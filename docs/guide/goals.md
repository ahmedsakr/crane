# Goals

A goal describes an outcome for one connected repository.
Crane researches the work first, and you review the plan before implementation starts.

![A draft goal plan with tasks grouped by dependency and actions to approve or give feedback](../images/goal-plan.png)

![An in-progress goal with two of six tasks done and separate cards for a failed task and a task ready for review](../images/goal-progress.png)

## Do it

### Create a goal

| Step | Dashboard | CLI |
| --- | --- | --- |
| Describe the outcome | Open **Goals → New goal**, choose the repository, enter the desired outcome and choose **Research goal**. Use **Research agent** to pick an agent, model or effort. | `crane goals create --repo storefront --agent codex --effort high "Customers can save and reopen carts"` |
| Find the plan | Open the goal from **Needs you** on Home or from **Goals** when research completes. | List goals with `crane goals`, then open the plan with `crane goals show g-xxxxxx`. |

### Review and give feedback

A completed plan appears in **Needs you** on Home and in Goals. Review the approach and
repository evidence, parallel groups, briefs, acceptance criteria and assignment
rationale. Optional improvements remain suggestions unless included in a task.

| Step | Dashboard | CLI |
| --- | --- | --- |
| Ask for another draft | Choose **Give feedback** and describe what should change. | `crane goals feedback g-xxxxxx --revision 2 "Keep checkout unchanged; include accessibility coverage"` |
| Change an assignment | Choose **Change agent** on a task to pick its agent, model and effort together. | `crane goals change-agent g-xxxxxx storage --revision 4 --agent codex --effort high` |
| Edit the plan directly | Choose **Edit plan** to change tasks, dependencies, agents, models, effort or criteria. | `crane goals edit g-xxxxxx --revision 4 --file plan.json` |

**Give feedback** runs fresh research with the previous plan and feedback history.
Repeat until satisfied.

### Approve the plan

| Step | Dashboard | CLI |
| --- | --- | --- |
| Queue the tasks for individual review | Open **Approve plan**, leave **Merge goal tasks automatically** unchecked, then confirm with **Approve plan**. | `crane goals approve g-xxxxxx --revision 5` |

Use the current revision from `crane goals show` in CLI commands that take
`--revision`. The revision numbers here are examples.

### Merge goal tasks automatically

By default, completed tasks wait for individual review and merge approval.
Selecting **Merge goal tasks automatically** pre-approves every generated task,
including its visual-review waiver and conflict resolutions.

| Step | Dashboard | CLI |
| --- | --- | --- |
| Queue with automatic merging | Check **Merge goal tasks automatically** in **Approve plan**, then confirm. | `crane goals approve g-yyyyyy --revision 2 --auto-merge` |

Crane still enforces configured checks, completion evidence and acceptance criteria.
Unfinished work, failed checks, unavailable agents and failed merges need your attention.

## What happens

**Approve plan** queues the entire graph atomically. Approval targets the revision
you reviewed. An older tab cannot approve a newer plan or create duplicate tasks.
The plan freezes after approval. With two active general crew members, two
independent tasks can run at once, on different agents. Dedicated maintenance and
on-call crew retain their existing pickup rules. Every dependency waits for its
predecessor to **merge**, ensuring its changes are available in the next task's
worktree. The groups illustrate the dependency graph. Each task becomes eligible as
soon as its own dependencies land, without waiting for an unrelated group member.

Once work starts, the goal's page groups tasks under **Needs you**,
**Working now**, **Up next**, and **Done**, folded away.

A goal completes only after all its current task branches merge. A failed,
cancelled or declined task marks it **Needs attention** and holds dependent work.
Independent work can continue.

## Details

### Change, retry or cancel work

| Step | Dashboard | CLI |
| --- | --- | --- |
| Change a queued assignment | Choose **Change agent** on the task, from the goal or its own page. | `crane change-agent t-xxxxxx --agent claude-code --model opus` |
| Retry a task in the goal | Choose **Retry task** on the goal page, or choose **Change agent** there to retry with a different assignment. | `crane goals retry g-xxxxxx t-xxxxxx --revision 7 --agent claude-code --model opus` |
| Cancel the goal | Choose **Cancel goal**. | `crane goals cancel g-xxxxxx --revision 8` |

A queued task's agent, model and effort can still change after plan approval. Use
**Change agent** on the task, here or on its own page, and it applies when a crew member
picks the task up. To move a running task to another agent, cancel it and
retry it on another. Changing the agent clears the previous agent's model and
effort unless you choose new ones.

**Retry task** creates a new attempt and reconnects queued dependents to it,
retaining the approved merge policy. **Change agent** does the same on the agent,
model and effort you choose. Retry through the goal to preserve the graph.
Existing task review, pre-approval reversal, merge and prerequisite-waiver actions
remain available for explicit operator decisions. **Cancel goal** cancels unmerged
work and preserves merged changes. Wait for a merge in progress to finish before cancelling.

### Research and plan validation

Crane runs a read-only
research task to discover the work, supporting refactoring, acceptance criteria,
dependencies, and suitable Claude Code / Codex model and effort choices. Research
uses the existing driver sandbox, crew limits, cancellation, session recovery and
cost ledger. It cannot start implementation.
The simulated research agent returns a labelled demo graph without analysing the
repository.

Invalid graphs, unknown agents, unsupported efforts
and incomplete tasks cannot be saved or approved. Models left at default follow that agent's
settings at execution.
Check that your account can use each model research proposes.

A plan task can
name repo checks in `acceptanceChecks`, which only Crane's own passing result on
that task's candidate meets. Approval rejects commands outside the repo's configured
checks.

### History and restarts

Plans, feedback, task links, approval policy and versions live in SQLite. A factory
restart reconciles recorded research results and task outcomes rather than
replanning or queuing the graph again. Prior research reports remain accessible
through the feedback history.

### JSON and revision checks

The CLI uses the same operator actions and version checks as the dashboard.
`crane goals show g-xxxxxx --json` returns `{ goal, research, tasks }`.
The edit file contains just `goal.plan`. Every mutation also supports `--json`.

<details>
<summary>Candidate visual review</summary>

Capture is deferred in Codex's restricted sandbox because local servers and
Chromium cannot run. In an approved environment, build the candidate branch and
use the existing screenshot tool. The demo seed includes a ready goal with two
parallel tasks, a goal partway through delivery with a task in each state, and a
finished goal, so these views are reproducible. The ready goal's assignments use
simulated agents, including after approval. This sequence captures Home's goal
decision, the Goals list, creation, the plan, task editing, feedback, approval,
execution progress and the task backlink. Each invocation starts fresh demo data;
the approval leaves automatic merging unchecked. Use the commands below from the
candidate checkout (the build must succeed before any capture starts):

```sh
npm run build -w web &&
for size in 1280x800 1280x600 390x844; do
  npm run screenshot -- / --size "$size" \
    --wait-for '.review-row a[href^="/goals/"]' \
    --shot ".crane/screenshots/goals-home-$size.png" \
    --click '.nav a[href="/goals"]' --wait-for '.goal-list-item' \
    --shot ".crane/screenshots/goals-list-$size.png" \
    --click '.page-head .btn' --wait-for '[role="dialog"]' \
    --shot ".crane/screenshots/goals-create-$size.png" --key Escape \
    --click '.goal-list-item' --wait-for '[data-goal-action="approve"]' \
    --shot ".crane/screenshots/goals-plan-$size.png" \
    --click '[data-goal-action="edit"]' --wait-for '.goal-editor-task' \
    --click '.goal-editor-task summary' \
    --shot ".crane/screenshots/goals-edit-$size.png" --key Escape \
    --click '[data-goal-action="feedback"]' --wait-for '[role="dialog"]' \
    --shot ".crane/screenshots/goals-feedback-$size.png" --key Escape \
    --click '[data-goal-action="approve"]' --wait-for '.goal-check' \
    --shot ".crane/screenshots/goals-approve-$size.png" \
    --click '.sheet-pane-foot button' --wait-for '.goal-task a' \
    --shot ".crane/screenshots/goals-progress-$size.png" \
    --click '.goal-task a' --wait-for '.detail-title' \
    --out ".crane/screenshots/goals-task-$size.png"
done
```

Open and inspect every image at wide (1280 × 800), short (1280 × 600), and phone
(390 × 844) sizes for clipping, overflow, readable dependency and agent settings,
sheet scrolling, pinned actions, navigation badges and task backlinks. Exercise
saving a plan, submitting feedback and receiving a new research revision, stale
approval errors, automatic-merge opt-in, and failed-task retry/cancellation in a
scratch goal. Real Claude/Codex research and a complete multi-agent delivery still
need validation with installed, authenticated CLIs outside the sandbox.

Before approval or merge, record the candidate commit, reviewed views and sizes,
and screenshot paths in the task's [visual review](visual-review.md); an approval
note doesn't count. Alternatively, the operator may record an explicit waiver
there with its reason and unreviewed scope.
An agent cannot grant that waiver or mark inspection complete. Crane retains up
to 12 images attached to a task; select representative images for attachments if
needed and keep the complete inspection record with the approval.

</details>

## Related

- [Getting started](getting-started.md)
- [Giving instructions](tasks.md)
- [Visual review before approval](visual-review.md)
