# Review and merge

When a task needs you, read its report and decide what happens to the work. Crane never merges into your default branch or pushes without operator approval.

![A task waiting for review, with Decline, Send back, Approve only and Approve and merge in the decision bar](../images/task-review.png)

## Do it

```mermaid
flowchart TD
    review["Needs review"] --> decide{"Your decision"}
    decide -->|Approve and merge| merge["Crane merges and pushes the branch"]
    decide -->|Approve only| keep["Branch is kept for you to merge"]
    decide -->|Send back| again["The agent keeps working on the same branch"]
    decide -->|Decline| gone["The work is thrown away"]
    merge -->|"Merge can't land"| review
    again --> review
```

Open the task and read the report: a summary, then **findings**. Then decide.

| Step | Dashboard | CLI |
| --- | --- | --- |
| Read the report | Open the task | `crane show <id>` |
| See the changes | **Show changes** under **Changed files** | `crane diff <id>` |
| Merge the work | **Approve and merge** | `crane approve <id>` |
| Keep the branch and merge it yourself | **Approve only** | `crane approve <id> --no-merge` |
| Merge it later after all | **Merge** | `crane merge <id>` |
| Ask for changes | **Send back** | `crane send-back <id> [-m <note>]` |
| Throw the work away | **Decline** | `crane decline <id>` |

**Decline deletes the task's branch**, so the work on it is gone. To keep the work without merging it, use **Approve only**.

**UI changes need one more decision first.** Before **Approve and merge**, **Approve only** or a later **Merge**, record that you inspected the change or waive it, unless the task is pre-approved. See [Visual review](visual-review.md).

A report with no branch, such as an investigation, has nothing to merge: act on its findings, then choose **Mark as reviewed**, which Home labels **Done** (`crane approve <id>`).

### Send it back

**Send back** returns a task that's waiting for review to its agent. The agent keeps the work on the same branch and worktree, picks it up in a fresh session, and gets your note and the output of the review checks that failed on the branch's latest commit. The task comes back for review when it finishes. A note is needed when no review check failed. Investigate-only tasks and tasks with no branch can't be sent back.

### Skip the wait with pre-approval

**Pre-approve** a task from its page while it's queued or running, so it merges without waiting for you.

| Step | Dashboard | CLI |
| --- | --- | --- |
| Pre-approve | **Pre-approve** on the task page | `crane pre-approve <id> [--message <note>]` |
| Take it back | **Undo pre-approval** | `crane pre-approve <id> --undo` |

**Pre-approval also waives visual review** for the task, including UI conflict resolutions. Nobody has to look at the UI before it merges.

When the run finishes and the repository checks pass, the task goes straight to the merge queue instead of to review, and [merges as usual](#what-happens-when-you-approve), provided its completion and acceptance gates pass.

- A failed run still fails the task.
- A review check that doesn't pass holds it for your review, with the check named.
- A merge that can't land still comes back to you.
- A task with no branch waits for review.
- [Completion holds](#completion-statuses-and-holds) and unmet [acceptance criteria](tasks.md#how-acceptance-is-judged) still wait for you.

**Undo pre-approval** works until the run hands the task over, and withdraws the visual waiver authorization too. Investigate-only tasks can't be pre-approved, and **Run again** doesn't carry a pre-approval over to the new task.

### Act on a finding

**Make this change** on a finding opens scheduling choices: choose the agent, model and model effort, then queue the follow-up.

![A finding with Make this change open, showing the agent choice, Also look for and prerequisites](../images/task-follow-up.png)

| Step | Dashboard | CLI |
| --- | --- | --- |
| Queue a follow-up | **Make this change** | `crane follow-up <id> <n>`, where `<n>` is the finding's number in `crane show` |
| Choose who runs it | Agent, model and model effort fields | `--agent codex --model <model> --effort high` |
| Wait for the original task to land | On by default under **Prerequisites and acceptance criteria** | Not added for you: pass `--after <id>` |

- **Prerequisite.** When the finding comes from a task whose branch hasn't landed yet, the follow-up lists that task as a prerequisite by default, since it may build on those changes. Clear it under **Prerequisites and acceptance criteria** to start from the default branch now. `crane follow-up` doesn't add it for you, and says so: pass `--after <id>` to wait.
- **Agent and model.** Model and effort overrides apply only to that task, and blank fields use the agent's saved settings. Without options, the follow-up keeps the original task's agent and any task overrides.
- **Afterwards.** Once queued, the finding shows its follow-up and that task's live status, one tap from opening it. `crane show` lists it under the finding. If the follow-up fails, is cancelled or is declined, **Make this change** comes back so you can try again.

## What happens

### What happens when you approve

When you approve a task that changed code, Crane merges its branch into the default branch for you and pushes it:

- It fetches the default branch first. A temporary network failure, such as a DNS or connection error, gets up to three more tries over about a minute, each recorded on the task. Authentication, permission, and policy failures aren't retried, and Crane never merges without a fetch that succeeded.
- It builds one `Merge branch 'crane/…'` commit on top of the latest default branch, in Crane's own worktree.
- If that conflicts, an agent resolves the conflicts. Crane checks that no conflict markers are left before it commits.
- It runs the repository checks on the merge commit. If some fail on a merge that git built without conflicts (often because something that landed on the default branch no longer fits the task's change), an agent gets one try to fix them in Crane's worktree, with the failed checks' logs. Crane folds its edits into the merge commit and runs every check again. If the agent changes nothing, or a check still fails, the task comes back to you.
- It pushes as a plain fast-forward and never force-pushes. If someone else pushed in the meantime, Crane starts over from the new tip.
- Your checkout of the default branch is fast-forwarded only when it has no local changes. Otherwise Crane leaves it alone and tells you to pull.
- If anything goes wrong, the task comes back to you with the reason, and nothing is pushed.

**Approve only** keeps the branch instead, for you to merge yourself or with **Merge** later.

### Worktree cleanup

A task's worktree is removed once nothing needs it: after it merges, when you approve only or decline it, and when it fails or is cancelled. If a failed or cancelled task left changes uncommitted, Crane commits them to the task's branch first, so the branch keeps the work. Worktrees left behind by a crash are found and removed too.

### Post-mortems

A **Post-mortem** is a read-only task that looks back at a merged one and recommends ways to reduce friction. By default, Crane queues one after a successful merge when the task encountered friction. These count as friction:

- blocked commands or errors
- failed or blocked review or merge checks
- multiple work runs
- conflict resolution or merge fixes
- turn or time limits
- landed-retry verification
- any single run costing more than the cost threshold, $5 USD unless you change it

A skipped post-mortem leaves a note on the merged task explaining why.

It runs in the same repository and reviews the original brief, final report and recorded activity. Crane reads the history from the merged task when the review starts, so the post-mortem's own brief is one line. Large histories are bounded and omissions are marked. Findings appear in the usual task report and review flow in the CLI and dashboard. The review uses a fresh session, consumes agent usage, and can be cancelled like any other task. Any active member can run it unless you name who can. Post-mortems never change code or permissions automatically, and are queued only after a successful merge.

Change when they run, what they cost and who runs them in [Crew](crew.md#choose-when-post-mortems-run).

## Details

### Completion statuses and holds

Every implementation report says how complete the work is:

| Status | Meaning |
| --- | --- |
| `completed` | The requested work was delivered. |
| `blocked` | The agent couldn't proceed. |
| `incomplete` | Part of the scope is unfinished. |
| `already_satisfied` | Existing work already does this. The report must cite that delivery evidence. |

In the report it looks like this:

```
completion: { "status": "completed", "reason": "What was delivered", "evidence": "Specific implementation evidence" }
```

These wait for your review before review checks or automatic merge, even with empty findings and acceptance lists:

- `blocked`, `incomplete` and `already_satisfied`
- a missing or malformed completion classification, including legacy reports
- a branch with no Git contribution

Crane records the completion hold separately in the status event and preserves the report's reason and evidence. Crane works out from Git whether a branch contributed anything, and ignores an agent's own `hasContribution` claim.

**To accept evidenced existing work or reduced scope**, review the report and explicitly choose **Approve only** or **Approve and merge**. Pre-approval alone never accepts it. Investigate-only work keeps its existing review behavior.

### Screenshots in reports

Tasks that build or change UI are instructed to capture and inspect screenshots, then attach them to their report. The task page shows previews you can open at full size, and `crane show <id>` lists captions and local image paths. Crane keeps the images separately from the branch, so they survive worktree cleanup. Screenshots are the agent's evidence, not your [visual review](visual-review.md).

<details>
<summary>Report format, limits and missing screenshots</summary>

Agents report worktree-relative PNG, JPEG or WebP paths, up to 12 images of 10 MiB each:

```
screenshots: [{ "path": ".crane/screenshots/view.png", "caption": "Updated view at 1280 × 800" }]
```

If browser tools are unavailable or blocked, including in Codex's sandbox, the agent must explain the missing screenshots and remaining visual validation in its summary. Crane does not bypass those restrictions to capture them.

On a [container](containers.md), the agent captures with the container's own browser, and the container uploads the report's screenshots with its result under the same limits. A container without a browser reports missing captures the same way.

</details>

## Related

- [Visual review](visual-review.md): inspect or waive UI changes before they merge.
- [Prerequisites and acceptance criteria](tasks.md#add-prerequisites-and-acceptance-criteria): gates that hold a task before it starts or merges.
- [Security](../security.md): who can approve and merge.
- [CLI commands](cli.md#reviewing)
