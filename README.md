# crane

**An autonomous software factory you steer.**

Crane runs a crew of AI agents that maintain and evolve your codebases. You give it instructions in plain words. Agents investigate, research, and make changes on isolated branches. Anything that would change code waits for you.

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

## What it does

You, the operator, issue **tasks**. There are three kinds:

| Kind | For |
| --- | --- |
| **Maintenance** | Keeping a codebase healthy: flaky tests, bugs, dependency upgrades, security advisories, cleanup. |
| **Repo feature** | Researching or building a new capability into a repo the factory works on. |
| **Factory feature** | Researching or building a new capability into Crane itself. The factory can evolve itself. |

Each task also has an **autonomy level**, which sets how far an agent may go on its own:

| Level | The agent… |
| --- | --- |
| **Investigate only** (`observe`) | Reads, searches, and reports back. Never changes a file. |
| **Change, then ask me** (`propose`) | Works on its own branch in an isolated git worktree, then waits for your review. |
| **Change on a branch** (`act`) | Works on its own branch and finishes without waiting. |

Crane never merges into your default branch or pushes without operator approval. For UI changes, complete the [visual review checklist](#visual-review-before-approval) before approval or merge, or waive it by pre-approving the task. When you **approve** a task that changed code, Crane merges its branch into the default branch for you and pushes it:

- It fetches the default branch first. A temporary network failure, such as a DNS or connection error, gets up to three more tries over about a minute, each recorded on the task. Authentication, permission, and policy failures aren't retried, and Crane never merges without a fetch that succeeded.
- It builds one `Merge branch 'crane/…'` commit on top of the latest default branch, in Crane's own worktree.
- If that conflicts, an agent resolves the conflicts. Crane checks that no conflict markers are left before it commits.
- It runs the repository checks on the merge commit. If some fail on a merge that git built without conflicts (often because something that landed on the default branch no longer fits the task's change), an agent gets one try to fix them in Crane's worktree, with the failed checks' logs. Crane folds its edits into the merge commit and runs every check again. If the agent changes nothing, or a check still fails, the task comes back to you.
- It pushes as a plain fast-forward and never force-pushes. If someone else pushed in the meantime, Crane starts over from the new tip.
- Your checkout of the default branch is fast-forwarded only when it has no local changes. Otherwise Crane leaves it alone and tells you to pull.
- If anything goes wrong, the task comes back to you with the reason, and nothing is pushed.

Choose **Approve only** (`crane approve <id> --no-merge`) to keep the branch and merge it yourself.

To skip the wait, **Pre-approve** a task from its page while it's queued or running (`crane pre-approve <id> [--message <note>]`). When its run finishes and the repository checks pass, it goes straight to the merge queue instead of to review, and merges exactly as above, provided its completion and acceptance gates pass. Pre-approval also waives visual review for the task, including UI conflict resolutions; Crane records the waiver against the candidate automatically. This applies to existing pre-approved tasks too. A failed run still fails the task, a review check that doesn't pass holds it for your review with the check named, a merge that can't land still comes back to you, and a task with no branch waits for review. **Undo pre-approval** (`crane pre-approve <id> --undo`) works until the run hands the task over and withdraws the visual waiver authorization too. Investigate-only tasks can't be pre-approved, and **Run again** doesn't carry a pre-approval over to the new task.

Implementation reports include `completion: { "status": "completed", "reason": "What was delivered", "evidence": "Specific implementation evidence" }`. Other outcomes are `blocked`, `incomplete`, and `already_satisfied`; already-satisfied work must cite existing delivery evidence. These outcomes, missing or malformed completion classifications (including legacy reports), and branches with no Git contribution wait for operator review before review checks or automatic merge, even with empty findings and acceptance lists. Crane records the completion hold separately in the status event and preserves the report's reason and evidence. Agent-supplied `hasContribution` claims are ignored; Crane computes this from Git. To accept evidenced existing work or reduced scope, review the report and explicitly **Approve only** or **Approve and merge**; pre-approval alone never accepts it. Investigate-only work keeps its existing review behavior.

### Schedule tasks

To start a task later, open **Start time** on the instruct sheet and choose a preset like **Tonight** or **Tomorrow**, or **Pick a time** for a date and time in your browser's timezone. In the CLI, use `crane do "…" --at 2030-06-15T09:00:00-04:00` (an ISO timestamp with `Z` or an explicit timezone offset). Tasks stay queued until that time, then become eligible for the next free agent; prerequisites, crew assignment, and factory pause still apply. Keep the factory running for timely pickup. If it was off at the scheduled time, the task becomes eligible when it starts again. Schedules survive restarts.

You can also pre-approve at creation: open **Merge when it passes** next to **Start time** and turn on **Pre-approve this task**, or add `--pre-approve` to `crane do`. This works for immediate and scheduled tasks that change code, is off by default, and leaves prerequisites and acceptance criteria in force. The CLI confirmation menu also lets you choose whether it merges when it passes.

The task page shows the start time and lets you change it or **Start now**. CLI equivalents are `crane schedule <id> <timestamp>` and `crane schedule <id> now`. Clearing a start time does not waive prerequisites. You can cancel scheduled work like any queued task. **Run again** creates a fresh task eligible immediately, without carrying over the original start time.

On **Tasks**, the **Queue** section shows pickup order. Drag a task's numbered handle with a mouse or finger to move it; with a keyboard, focus the handle and use ↑ / ↓ (Home / End move to the first / last position). Escape cancels a drag. The **Queue** filter shows just waiting work. The order survives restarts, and new tasks join the end. Agents take the first task they can work: start times, prerequisites, crew assignment and factory pause still apply. Running tasks keep running. From the CLI, `crane queue [--json]` lists pickup order, `crane queue <id> --before <other-id>` moves a task before another, and `crane queue <id> --last` moves it to the end.

### Prerequisites and acceptance criteria

When work depends on another task, or only counts as done when something observable holds, say so as gates rather than in the brief. Open **Prerequisites and acceptance criteria** on the instruct sheet or under **Make this change**, or pass `--after <id>`, `--accept "<criterion>"` and `--accept-check "<command>"` (each repeatable) to `crane do` and `crane follow-up`.

- **Prerequisites** are task ids in the same repo. Crane holds the task in the queue until each one has landed: merged, or finished with no branch left to merge. An approved task whose branch was kept hasn't landed. The task page and `crane show` list what it's waiting for. To start it anyway, **Waive prerequisites** (`crane waive <id> -m "<why>"`). That approves a reduced scope: the agent is told the prerequisites' changes may be missing, and to report what still depends on them as unfinished.
- **Acceptance criteria** are given to the agent as conditions to check, and it reports each one as met or not, with evidence. A pre-approved task merges on its own only when its report shows every criterion met. Otherwise it comes to you for review even though its checks passed, and approving it accepts the reduced scope. A run of any freedom level that leaves a criterion unmet waits for your review.
- **Acceptance checks** are for when a repo check must pass, such as `npm test`. Give the exact command of one of the repo's checks. Crane runs it after the agent finishes, and it counts as met only when Crane's own latest result on that exact candidate passed, so an agent that can't run it locally doesn't hold the task. Otherwise it holds the task the same way an unmet criterion does. Crane never treats the text of an acceptance criterion as a check: a criterion that says "the tests pass" still needs the agent to report it met.

**Run again** keeps these gates but not a waiver.

### Also look for

To have an agent keep an eye out for more than its task, turn on **Also look for** on the instruct sheet or under **Make this change**: **Refactoring**, **Improvements** (latent bugs, error handling, performance), and **Test gaps**. In the CLI, pass `--look-for refactoring,improvements,test_gaps` (repeatable) to `crane do` and `crane follow-up`, or choose **Change what else it looks for** at the confirmation step. These don't widen the task. The agent finishes the brief first and reports what it spots as findings you can turn into follow-ups. It fixes one inside the task only when the fix is small, low-risk, and in code the task already touches, such as a missing test for behaviour it changed. The task page and `crane show` list what the task also looks for, and **Run again** keeps it.

A task's worktree is removed once nothing needs it: after it merges, when you approve only or decline it, and when it fails or is cancelled. If a failed or cancelled task left changes uncommitted, Crane commits them to the task's branch first, so the branch keeps the work. Worktrees left behind by a crash are found and removed too.

By default, Crane queues a read-only **Post-mortem** after a successful merge when the task encountered friction. Blocked commands, errors, failed or blocked review or merge checks, multiple work runs, conflict resolution, merge fixes, turn or time limits, landed-retry verification, and any single run costing more than $5 USD count as friction. A skipped post-mortem leaves a note on the merged task explaining why.

A post-mortem runs in the same repository and reviews the original brief, final report, and recorded activity to recommend ways to reduce friction. Crane reads the history from the merged task when the review starts, so the post-mortem's own brief is one line. Large histories are bounded and omissions are marked. Findings appear in the usual task report and review flow in the CLI and dashboard. The review uses a fresh session, consumes agent usage, and can be cancelled like any other task. Any active member can run it unless you name who can. Post-mortems never change code or permissions automatically and are queued only after a successful merge.

Reports come back as a summary plus **findings**. **Make this change** opens scheduling choices for a finding: choose the agent, model, and model effort, then queue the follow-up. When the finding comes from a task whose branch hasn't landed yet, the follow-up lists that task as a prerequisite by default, since it may build on those changes; clear it under **Prerequisites and acceptance criteria** to start from the default branch now. `crane follow-up` doesn't add it for you, and says so: pass `--after <id>` to wait. The CLI mirrors it: `crane follow-up <id> <n> --agent codex --model <model> --effort high`. Model and effort overrides apply only to that task; blank fields use the agent's saved settings. Without options, the follow-up keeps the original task's agent and any task overrides. Once queued, the finding shows its follow-up and that task's live status, one tap from opening it; `crane show` lists it under the finding. If the follow-up fails, is cancelled, or is declined, **Make this change** comes back so you can try again.

Tasks that build or change UI are instructed to capture and inspect screenshots, then attach them to their report. The task page shows previews you can open at full size; `crane show <id>` lists captions and local image paths. Crane retains the images separately from the branch, so they survive worktree cleanup. Agents report worktree-relative PNG, JPEG, or WebP paths in `screenshots: [{ "path": ".crane/screenshots/view.png", "caption": "Updated view at 1280 × 800" }]` (up to 12 images, 10 MiB each). If browser tools are unavailable or blocked, including in Codex's sandbox, the agent must explain the missing screenshots and remaining visual validation in its summary. Crane does not bypass those restrictions to capture them. On a [container](#containers), the agent captures with the container's own browser, and the container uploads the report's screenshots with its result under the same limits; a container without a browser reports missing captures the same way.

### Storage retention

Crane keeps all task history and screenshots by default. To opt into permanent
cleanup, open **Crew → Storage retention**, enable automatic cleanup, and choose
how many days a task must have been finished. CLI equivalents:

```bash
crane retention             # Show the saved policy
crane retention --days 30   # Authorize permanent cleanup after 30 finished days
crane retention --disable   # Stop cleanup; deleted history cannot be restored
```

Back up your Crane home before enabling cleanup. The running factory checks at
startup, when the policy changes, and hourly thereafter, even when paused. Each
sweep removes up to 5,000 old tool events and explicitly marked routine narration
events from finished tasks (approved, merged, rejected, done, failed, cancelled).
Both the task's finish time and the event must be older than the selected period.
Queued, running, merging and review tasks, undated tasks, tasks with an active
run, and tasks whose post-mortem is queued or running keep their history.
Unclassified older notes stay: Crane cannot safely tell
old narration from diagnostic or merge records. New Claude Code and Codex
narration carries an explicit routine marker.

Tasks, reports, runs, status, operator decisions, blocked calls, errors, findings,
merge outcomes and diagnostic notes stay. A retained note records each task's
trimmed event count and cutoff. Run-based cost and token analytics are unchanged.
Enabling cleanup also removes generated screenshot files no longer referenced by
their task's current report once the files are over 24 hours old, regardless of
the history period. Queued/active tasks and in-flight copies are protected;
referenced images stay. Cleanup skips symlinks and unexpected filenames.

New databases use SQLite incremental auto-vacuum. The first enabled sweep on an
older database performs one full `VACUUM` to switch modes: it may briefly block
factory work and needs temporary disk space for the rewrite. Later hourly sweeps
use bounded `incremental_vacuum(1000)` reclamation. Ordinary CLI/store opens never
trim history or rewrite an existing database. Cleanup errors are logged and retried
an hour later. The API exposes the same policy with `GET /api/factory/retention`
and `POST /api/factory/retention` (`{"finishedTaskDays":30}` or
`{"finishedTaskDays":null}` to disable).

### Visual review before approval

When a task calls for browser interaction results, name the operator or approved runner in the task brief and confirm they can run the review before you queue the task. Keep the task unqueued until someone accepts the handoff and confirms access to a disposable candidate checkout with installed dependencies, Chromium, and a loopback server. List the routes, states, interactions, and viewport sizes in the brief so the runner knows what to exercise when Crane has a candidate.

The runner takes the full candidate SHA from **Visual review** or `crane show <id>`, builds the packages and web bundle in that checkout, and runs the browser checks after both builds succeed. Keep the exact commands and their process exit statuses, the interaction outcomes at each viewport, and the screenshots and inspection results together with that SHA. Record where the evidence is retained in the task review. If the runner or environment falls through, record which checks were deferred and who will pick them up. For a worked example, see [Task activity browser review](docs/testing.md#task-activity-browser-review).

A task that ran on a [container](#containers) is reviewed the same way: the candidate SHA is the factory's commit after it accepted the container's work, and the visual decision, approval and merge stay on the factory. Screenshots the container's agent attached are evidence like any agent's, not an operator inspection.

Passing typecheck, tests, or review and merge checks does not complete visual validation. If capture or inspection is outstanding, the agent records the changed routes, UI states, exact screenshot commands, and required sizes in the report's `visualReview.captureInstructions`. The task page labels these instructions using the latest stored decision, including any pre-approval given while the agent was running. In Codex's sandbox, local servers and browsers are known to be unavailable. Defer capture directly.

Unless the task is pre-approved, before **Approve and merge**, **Approve only**, or a later **Merge**, the operator records candidate inspection or an explicit waiver using the task page's **Visual review** form or `crane visual-review <id> --commit <full-sha> -m 'reviewed views, sizes and screenshot paths'`. To waive, add `--waive` and supply the reason and unreviewed scope in the message. An ordinary approval note is never a visual waiver. Pre-approval authorizes Crane to record the waiver automatically, including conflict resolutions, with the candidate, timestamp, unreviewed scope and original pre-approval timestamp in the event feed. A waiver does not claim that inspection occurred. Recording a separate visual decision does not itself approve or queue a merge.

Reports classify UI work with `visualReview: { "required": true, "reason": "changed views and remaining review" }`, even for pre-approved tasks. Without pre-approval, only work with an explicit `required: false` classification and no recognizable UI files or screenshots can skip this decision; missing classification holds automatic merge. The structured task status records the candidate commit and tree, operator decision, timestamp and evidence or waiver note; agent-supplied decisions are ignored. The factory rechecks the decision before any push or default-branch update and records a new waiver automatically when pre-approval covers a changed candidate. Otherwise, a decision covers the task's own work, so you make it once: it carries across a clean merge onto a newer default branch, and across conflict resolutions that don't touch UI. New commits on the task's branch, or an agent changing UI files while resolving conflicts, require a fresh decision. In the second case Crane hands back that merge as the candidate. Once you decide, it lands that exact merge if it's still up to date with the default branch, without resolving the conflicts again. If the default branch has moved past it, an agent resolves them again, which asks for one more decision if UI files change. Older tasks without structured status also require a decision before approval or merge unless pre-approved.

- [ ] In an approved environment, use an isolated checkout of the candidate commit shown in **Visual review** or `crane show <id>` (which can be a merge candidate rather than the branch tip). Build that candidate's UI (`npm run build -w web` for Crane), then run the repository's existing screenshot tool against every changed view and relevant state. Crane's tool boots a demo serving that checkout's `web/dist`; if using `--url` instead, verify the server serves the candidate build and has the needed review data.
- [ ] Capture and open the images at wide **1280x800**, short **1280x600**, and phone **390x844** sizes (plus any sizes required by the task). Inspect clipping, overflow, layout, and the changed behavior; taking a screenshot alone is not inspection.
- [ ] Use the task page's **Visual review** form or `crane visual-review` to record the candidate commit, reviewed routes and states, sizes, screenshot paths, and inspection result in the structured visual-review record. If inspection is waived, use the form's waiver option or the command's `--waive` flag to record the operator's waiver, reason, and unreviewed views and sizes. Recheck affected views and record a fresh decision if Crane asks for one.

For example, run these commands in the candidate checkout in the approved environment, replacing `/tasks` and adding interaction steps for the changed states:

```bash
npm run build -w web &&
npm run screenshot -- /tasks --size 1280x800 --out .crane/screenshots/tasks-wide.png &&
npm run screenshot -- /tasks --size 1280x600 --out .crane/screenshots/tasks-short.png &&
npm run screenshot -- /tasks --size 390x844 --out .crane/screenshots/tasks-phone.png
```

For a task waiting for review, record inspection of the full candidate commit shown in **Visual review** or `crane show <id>`, then approve:

```bash
crane visual-review <id> --commit <full-sha> -m "/tasks; 1280x800, 1280x600, 390x844; images <paths>; no clipping or overflow" &&
crane approve <id>
```

Alternatively, explicitly waive inspection for that candidate, then approve:

```bash
crane visual-review <id> --commit <full-sha> --waive -m "<reason>; unreviewed: <views and sizes>" &&
crane approve <id>
```

Keep screenshot files available at the recorded paths; the visual-review record does not upload or retain operator-created images automatically. Agents disclose missing inspection in every handoff. The checklist is required before approval or merge only when an operator visual decision remains outstanding without pre-approval. When pre-approval authorizes Crane to record an automatic candidate waiver, including conflict resolutions, or Crane confirms a covering decision, remaining capture instructions are optional. Agents cannot grant waivers or decide that an old decision covers new edits; Crane verifies candidate coverage.

## Quick start

```bash
git clone git@github.com:ahmedsakr/crane.git && cd crane
npm install
npm run build
npm link            # puts `crane` on your PATH

crane setup         # checks dependencies and explains anything missing
crane repos add ~/code/my-app
crane serve         # starts the agents and the dashboard at http://localhost:4471
# Or: crane start   # builds, serves, and rebuilds/restarts when checkout HEAD changes
crane do "investigate why the checkout tests are flaky in my-app"
```

`crane setup` checks the running Node.js version (20.19 or newer), npm, Git,
Crane's native SQLite binding, and the Claude Code and Codex executables. Only
one ready real agent CLI is required; a missing alternative or a broken Codex
sandbox does not fail setup when Claude Code is available. On Linux, when Codex
is installed, setup also probes `bwrap` with a read-only root and new user and
network namespaces to verify its network-off sandbox can start. Ubuntu 24.04+
may need the AppArmor profile below; setup reports the symptom and fix.
It respects `CRANE_CLAUDE_BIN` and `CRANE_CODEX_BIN`. Checks are local, run each
CLI with `--version`, give each command (including the sandbox probe) a ten-second
limit, and do not install tools, run sudo, log in,
open Crane's persistent database, or change settings. A failed requirement
exits with status 1; successful checks exit with status 0. Use
`crane setup --json` for structured results (`ready`, `checks`, and `unchecked`).
Agent login/API access, Git remote access, repository-specific tools (including
pnpm or Yarn), and optional screenshot browsers still need separate verification.
In a source checkout, `npm run crane -- setup` works after `npm install`;
its normal workspace preflight runs first.

Agents run through a coding agent CLI you already have, using its existing login. By default that's the factory's own login, shared by every operator; to run your tasks on your own sign-ins instead, use a [container](#containers):

- [Claude Code](https://code.claude.com), headless (`claude -p`).
- [Codex](https://github.com/openai/codex), non-interactive (`codex exec`). Investigate-only tasks run in Codex's read-only sandbox. Everything else runs in its workspace sandbox with the network off, confined to the task's worktree, so Codex can't commit, push, or touch your checkout. Crane commits what it leaves. On Linux, `bwrap` must be installed and able to create user and network namespaces. On Ubuntu 24.04+ with `kernel.apparmor_restrict_unprivileged_userns=1`, AppArmor can prevent loopback configuration, failing every command with `bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted`. Apply the host profile below and rerun `crane setup`; keep Codex's sandbox enabled. Codex reports tokens but not cost, so its runs count as $0 in analytics.

For that Ubuntu AppArmor restriction, ask the host administrator to create and
load this profile granting user namespaces to `/usr/bin/bwrap`:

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

These commands change the host's AppArmor policy; `crane setup` only probes and
prints guidance, and never applies the fix itself.

The Crew page keeps eight members available, split into active and on-call, and flags queued work when no one is free to take it. Use **Activate** on an on-call member's row to bring them into the pool. Tap a member's row to open their sheet, where **Put on-call** lets them finish current work and stop taking assignments. Each member can have a default agent, also in their sheet; task choices and resumed sessions take priority. These preferences survive restarts. From the CLI, use `crane agents configure Hoist --active --agent codex`, `crane agents configure Hoist --on-call`, or `crane agents configure Hoist --agent default` to follow the factory default.

Pick the default on the Crew page or with `crane agents use codex`. Pick another for one task from the instruct sheet's **Agent** chip (it shows once two agents are installed) or with `crane do --agent codex "…"`. A failed task can be run again on another agent.

Each agent can run on a model and effort level you choose: tap its row in **Runs on** on the Crew page, or `crane agents set claude-code --model opus --effort high`. Claude Code takes `--effort` low, medium, high, xhigh, or max; Codex takes `model_reasoning_effort` minimal, low, medium, high, or xhigh. Use `default` (or clear the field) to go back to the agent's own. Changes apply from each agent's next run, including resumed ones, without a restart. The model a run actually used shows in its activity feed and in analytics.

Under **Post-mortems** on the Crew page, choose **When there was friction**, **After every merge**, or **Off**. The CLI accepts `crane agents postmortem --when friction|always|off` (choose one value). Set the run cost threshold there or with `crane agents postmortem --cost-threshold 5`. A run must cost more than the threshold to count. Changes apply to future merges. Run `crane agents postmortem` to see the saved settings.

Set the agent defaults in the same section or with `crane agents postmortem --agent claude-code --model sonnet --effort low`. Each post-mortem keeps the agent, model, and effort chosen when it was queued. Clear model or effort (or use `default`) to follow that agent's settings. `--agent default` clears the overrides and restores the merged task's agent. Changing agents clears the previous model and effort unless you supply replacements.

Choose who runs post-mortems under **Who can run them** in the same section, or with `crane agents postmortem --crew hoist,boom`. Once you name anyone, only they run post-mortems. A named on-call member comes in for post-mortems while staying on-call for everything else, so each one adds to the work running at once. A named member with a maintenance role takes them as well as their own runs. This applies right away, including to post-mortems already waiting, and `--crew default` (or ticking no one) goes back to any active member.

If no agent is installed, Crane falls back to **simulated** agents. They walk through believable steps without calling a model, which is handy for trying the UI. It's always labelled as simulated.

### Maintenance roles

A crew member can be dedicated to one kind of upkeep on a connected repo: **Code quality**, **Duplication**, **Packaging** (module boundaries, and parts that could be shared as packages), **Best practices**, **Security review**, or **Tests**. Pick it from **Maintenance role** in the member's sheet on the Crew page, then start a run from the button on their row, or with `crane agents configure Hoist --role security` (`--role none` makes them a general member again; `crane agents roles` lists them all). A member with a role stops taking queued tasks and works only the runs you start for them, though they still help land approved merges.

Start a run with the button on their row (**Review security**, **Reduce duplication**, …), choose a repository and start time, then select **Start run** or **Schedule run**. Crane's own repo is the default. In the CLI, use `crane agents run hoist`, or `crane agents run hoist --repo my-app --at 2030-06-15T09:00:00-04:00` to schedule a run on another connected repo (name or id). It queues a maintenance task that only that member picks up, with a brief for their role. Packaging and security reviews investigate only, so turn the findings you want into follow-ups; the others make a change on a branch and wait for your review. A member has one queued or running run per repo at a time, including future runs, and must be active to start one. Runs in different repos wait for that member to be free.

### Containers

Use a container to run tasks with your own Claude Code or Codex sign-in. In the dashboard, open **Your account → Containers → Add a container**, choose a name and how many jobs it can run at once, then copy the start command. Crane shows the token once. Keep the command private.

On the computer that will run the jobs, sign in to Claude Code or Codex and run the copied command with a Crane build that includes `crane runner start`. The URL in the command must be reachable from that computer. The container appears online on the Crew page after it connects. See [Crane containers](docs/guide/containers.md) for its options, what it does with each job, and an example Dockerfile.

Choose it under **Runs on** when creating a task or changing the agent of a queued task. To use it for new tasks by default, open its row in your account and choose **Send my tasks here by default**. From the CLI, use `crane do --runner <id> "…"` or `crane change-agent <task> --runner <id>` (`--runner none` returns it to the crew), and manage containers with `crane runners add|list|rename|capacity|rotate|remove`. Retries, follow-ups and post-mortems of a routed task go to the same container.

Crane stores no agent credentials for container tasks: your Claude Code and Codex sign-ins stay on the container, and the factory keeps only a digest of the container's token. Only the agent runs there. Review checks, visual review, approval, merge checks and merging stay on the factory, and the factory accepts a container's commits only after checking them. Those checks still run the code the container returned, so register containers only for operators you trust to push a branch. An admin can require containers for every operator with **Require containers for operators** on the Crew page or `crane runners required on`, so the factory's own sign-ins are never used for operators' work.

## After-merge steps

Each repo can save one ordered set of commands to run after every successful merge while the steps are enabled. In the dashboard, open **Repos** and choose **After merge** for the repo. Describe the outcome you want, such as “build and deploy with the AWS CLI,” and choose **Discover**. A read-only research task proposes commands with their purposes, requirements, and risks. Review the proposal and send feedback to request another round of research. An editor can edit the commands and approve the proposal to save them. Approval turns the steps on by default, and an editor can also save them with execution off or enter commands directly.

Anyone with access to Crane can suggest steps. The person who started a proposal can give feedback on it or discard it, and editors can do either on any proposal for that repo. The host, admins, and operators granted after-merge editor access for that repo can approve, edit, save, clear, or turn steps on or off. They can also rerun a finished run or cancel a queued one. Admins and the host can grant or revoke editor access. The repo's change log records configuration changes, grants and revocations, discards, reruns, and cancellations with who made them. Discovery and feedback are attributed on the research task. When the loopback dashboard allows access without sign-in because there are no operators, after-merge actions count as host actions.

Crane checks out the merged commit in a scratch detached worktree under `$CRANE_HOME/after-merge`, installs dependencies, and runs the steps in the factory's environment with its credentials. Your checkout stays untouched. Steps run in order and stop at the first failure. Only one run per repo runs at a time. A newly queued run, including a manual rerun, supersedes older queued runs for that repo, which are skipped. Crane marks runs interrupted by a restart and leaves retries to an editor. A manual rerun uses the original commit and commands. See the **After merge** card on the merged task for results and capped, redacted step logs.

| What you want to do | Dashboard | CLI |
| --- | --- | --- |
| Discover and review steps | **Repos** → **After merge** | `crane repos after-merge <repo> --discover "<prompt>"`, then `crane repos after-merge <repo>` |
| Give feedback, edit, approve, or discard | Proposal in **After merge**, with **Edit proposed steps**, **Save and turn on**, or **Save with steps off** | `crane repos after-merge <repo>` with `--feedback "<text>"`, `--edit-step "1=<command>"`, `--approve` (optionally with `--no-enable`), or `--discard` |
| Manage saved steps | Saved steps in **After merge** | `crane repos after-merge <repo>` with repeatable `--set "<command>"`, `--on`, `--off`, or `--clear` |
| Manage editors or see changes | **After-merge editors** and **Recent changes** in the repo's **After merge** sheet | `crane repos after-merge-editors <repo>` with optional `--grant <username>` or `--revoke <username>`, and `crane repos after-merge-changes <repo>` |
| Inspect or manage runs | **Recent runs** in the repo's **After merge** sheet opens the merged task's **After merge** card. Expand **Previous runs** for earlier results and actions. | `crane show <task>` (add `--events` for step logs), or `crane repos after-merge-runs <repo>` with optional `rerun <runId>` or `cancel <runId>` |

## The CLI

`crane` with no arguments shows the one screen you need: what needs you, what's in flight, and what to do next. Everything else is one command away.

| Command | What it does |
| --- | --- |
| `crane` | Status: what needs you, what's running, suggested next steps |
| `crane setup` | Check system dependencies and show how to fix missing requirements (`--json` for structured results) |
| `crane do "…"` | Give the factory an instruction. It shows what it understood before starting. |
| `crane tasks` | Open tasks (`--all` for everything, `--json` for full records including each task's branch and worktree) |
| `crane queue [<id> --before <other-id> \| --last]` | List pickup order, or move a queued task (`--json` for records in queue order) |
| `crane show <id>` | Summary, check failure previews, findings, changed files, and recent activity. Add `--check-logs` for full stored check logs, including with `--json`. |
| `crane watch [id]` | Follow a task, or the whole factory, live |
| `crane approve <id>` / `crane decline <id>` | Decide on work that's waiting for you. Approving merges and pushes it (`--no-merge` to approve only). |
| `crane send-back <id> [-m note]` | Send a task in review back to its agent on the same branch and worktree, with your note and the output of review checks that failed on its latest commit. **Send back** on the task page does the same. A note is needed when no review check failed. |
| `crane pre-approve <id>` | Approve a queued or running task ahead of time, so it merges once its checks pass (`--undo` to take it back) |
| `crane merge <id>` | Merge and push a task you approved only, or one that finished on its own branch |
| `crane diff <id>` | See what a task changed on its branch, or its changes so far, uncommitted work included, while it runs. `--files` lists the files with lines added and removed; `--file <path>` shows one file |
| `crane follow-up <id> <n> [--agent <agent>] [--model <model>] [--effort <level>] [--after <id>] [--accept "<criterion>"] [--accept-check "<command>"] [--look-for <what>]` | Turn finding *n* into a task with optional agent, model, and effort choices, prerequisites, acceptance criteria and checks, and what else to look out for |
| `crane waive <id>` | Start a queued task without the prerequisites that haven't landed, approving a reduced scope |
| `crane cancel <id>` / `crane retry <id>` | Stop work, or run it again (`--agent codex` to switch agents) |
| `crane change-agent <id>` | Change a queued task's agent, model or effort (`--agent`, `--model`, `--effort`) |
| `crane blocked` | Commands agents were blocked from, added up across tasks |
| `crane allow "<command>" -r <repo>` / `crane keep-blocked …` | Let agents in that repo run it from now on, or keep it blocked and stop asking. `crane disallow` takes an allowed command back. |
| `crane commands [listed\|most\|auto] -r <repo>` | Show or choose which commands Claude Code agents may run in a repo (see [Configuration](#configuration)) |
| `crane repos` / `crane repos add <path>` | The codebases the factory works on, which commands agents may run in each, and the ones allowed there |
| `crane repos checks <repo> [--set "<command>"] [--clear]` | Show or replace the commands a repo's work must pass before review and merge (repeat `--set` for each command; `--json` for machine-readable output) |
| `crane agents` / `crane agents use <agent>` | Who's on the crew, which agents are installed, and which one new tasks run on |
| `crane agents set <agent> --model <model> --effort <level>` | Choose the model and effort an agent runs with (`default` for its own) |
| `crane agents postmortem [--when <mode>] [--cost-threshold <usd>] [--agent <agent>] [--model <model>] [--effort <level>] [--crew <members>]` | Show or set when and how post-mortems run |
| `crane agents run <member> [--repo <repo>] [--at <timestamp>]` | Start or schedule a member's maintenance run; repo defaults to Crane (`crane agents configure <member> --role <role>` to give them one) |
| `crane analytics` | What the factory spent, by day, repo, type, and task (`--days 7`). `crane show <id> --events` lists a task's runs and their costs. |
| `crane pause` / `crane resume` | Stop or restart picking up new tasks |
| `crane serve` | Run the factory: agents, API, and dashboard |
| `crane start` | Build and run the factory, rebuilding and restarting on new checkout commits |
| `crane operators` | Who can sign in to the dashboard: `add`, `invite`, `invites`, `revoke-invite`, `role`, `reset-password`, `sign-out`, `remove` |
| `crane auth` | Whether sign-in is set up, signed-in `devices`, `sign-out`, and `off` |

You can stop or restart `crane serve` at any time, even while agents are working. Running tasks go back in the queue with their worktree and their agent's session, and when the factory starts again each task resumes its session on the agent that started it, even if you've changed the default since. Merges that were under way run again from the start, which is safe to repeat.

In a Crane source checkout with dependencies installed, `crane start` runs `npm run build`, then starts a separate `crane serve` process from the compiled output. It accepts the same options as `serve` (for example, `crane start --port 4472 --driver codex --no-build-dashboard`) and watches that checkout's HEAD every second, even when invoked from another directory. When HEAD changes, it gracefully stops the factory, rebuilds, and starts it again with the same options and Crane home; running tasks resume as above. Commits arriving during a build trigger another build before serving. Ctrl-C or SIGTERM stops the wrapper and its current build or factory.

`start` watches local commits, including merges that advance this checkout; it does not fetch, pull, switch branches, or watch uncommitted edits. Use `npm run dev` for source-file hot reload. Builds use the checkout's current files, so keep it clean to run precisely the committed code. An initial build failure exits with an error. A failed update leaves the factory stopped and waits for the next commit; fix the build (run `npm install` yourself if dependencies changed), then stop and rerun `crane start` to retry the same commit. An unexpected `serve` exit stops the wrapper with its exit status rather than repeatedly restarting a broken configuration. Installed packages without source should use `crane serve`.

For Codex commands, Crane persists correlated start and completion records in task events, including the session, command, status, and received exit code. Commands without a received completion become interrupted or unknown; this does not prove they failed or stopped. Resumed and replacement sessions receive up to 40 recent command records within a 32,000-character prompt budget. Each command is limited to 8,192 characters with a truncation flag; stdout and stderr are not retained. Common credential arguments, environment assignments, authentication headers, URL credentials and query strings are redacted before storage, but arbitrary secrets embedded in scripts or unnamed positional arguments cannot be reliably recognized: avoid putting credentials in command text. These records are agent evidence and do not replace Crane's external review or merge checks. Older events that recorded only starts cannot establish a command's outcome.

By default `crane serve` listens on `127.0.0.1` only, answers only to `localhost`, `127.0.0.1` and `[::1]`, and refuses changes sent from any other origin. Until you add an operator, the dashboard on this machine needs no sign-in; once one exists, every API call needs a signed-in operator (see [Operators and sign-in](#operators-and-sign-in)). To use it from another machine, see [Reaching the dashboard from another machine](#reaching-the-dashboard-from-another-machine).

When a change to Crane itself is merged, Crane builds the dashboard from that commit in its own directory (`$CRANE_HOME/builds/<sha>`, never your checkout) and serves it, so UI fixes show up without you running `npm run build`. Open pages offer to reload. If you run `npm run build -w web` yourself, your newer `web/dist` is served instead. `crane serve --no-build-dashboard` turns this off.

### Operators and sign-in

Operators are the people who can sign in to the dashboard. Each has a username, a display name shown on their decisions, a password Crane keeps only as a scrypt hash, and a role: **admins** manage operators, invites, roles, reset links and other operators' devices, and change the settings that decide what runs on the host; **operators** do the factory's day-to-day work and manage their own account.

Those settings are admin-only because each one makes the host run something: connecting and disconnecting repos, a repo's checks, which commands agents may run (allowing, stopping allowing, and choosing command access), agent models and effort, the default agent, crew members' roles, agents and on-call status, post-mortem settings, and storage retention. Operators who aren't admins can still see all of them, and still start and schedule tasks, goals and maintenance runs, approve, send back and merge work, keep a blocked command blocked, and pause or resume the factory. The API answers 403 when they try to change an admin-only setting, and the dashboard hides or turns off those controls with a note such as "Only admins can change checks". Anyone running `crane` on the host counts as an admin, and so does the dashboard on this machine before the first operator exists.

Until the first operator exists, the dashboard on this machine needs no sign-in. Once one does, every API call needs a signed-in operator, from this machine too, except session status, sign-in, and checking and accepting an invite or reset link. The dashboard's pages and assets stay public so operators can reach sign-in and join.

Anyone running `crane` on the host acts as an admin, so the CLI is how you set sign-in up and recover it:

```sh
crane operators add sam --name "Sam Lee" --admin   # the first admin; asks for the password twice
crane operators add ci --admin --password-stdin < pw.txt   # or one line of standard input
crane operators add riley --generate               # or a random 24-character password, printed once
```

To onboard someone else, make an invite link and send it to them. It works once and expires in 7 days; they choose their own username and password. When the factory was last served with `--public-url`, Crane prints the whole link, such as `https://crane.example.com/join#<token>`; otherwise it prints only the path, `/join#<token>`, to open at your dashboard's address. The token is in the URL fragment, which browsers never send to a server, and Crane keeps only its SHA-256 digest.

```sh
crane operators invite [--admin] [--name "Jo"]   # a single-use join link
crane operators invites                           # links not used yet
crane operators revoke-invite <id>
```

When someone forgets their password, `crane operators reset-password <username>` prints a reset link that works once within 24 hours; using it sets a new password and signs them out of their other devices. On the host you can also set it directly with `--password-stdin` or `--generate`, which signs them out everywhere. `crane operators role <username> admin|operator` changes a role, `crane operators sign-out <username>` signs someone out on every device, and `crane operators remove <username>` removes them with their devices and links. Crane always keeps at least one admin: the last one can't be demoted or removed.

`crane auth status` says whether sign-in is set up, how many operators and admins there are, and how many devices are signed in. `crane auth devices [--operator <username>]` lists signed-in devices, and `crane auth sign-out <id>` or `--all` signs them out. `crane auth off` removes every operator, invite and device, turning sign-in off; a factory served on a public address then refuses every API call until you add an operator again.

The dashboard can do everything here except three things, which only the host can do:

- **Add an operator with a password.** On the dashboard, operators join through invite links. A first-run setup page could be claimed by whoever reached it first.
- **Set another operator's password directly.** On the dashboard, admins make a reset link instead.
- **Turn sign-in off** (`crane auth off`). Doing it from a browser would leave the dashboard open to whoever can reach it.

### Reaching the dashboard from another machine

Crane listens on loopback unless you tell it otherwise. There are three safe ways to use it from somewhere else. Before putting it on a public URL, read [the security model for public hosting](docs/security.md): what each request goes through, who to make an operator, and a hardening checklist.

**Option 1: an SSH tunnel.** Nothing on the host changes. From your own machine:

```sh
ssh -L 4471:127.0.0.1:4471 you@your-host
```

Then open `http://localhost:4471`. If the host has operators, sign in as one; if it has none, the dashboard needs no sign-in, as on the host itself.

**Option 2: an EC2 instance behind HTTPS.** Crane stays on `127.0.0.1` and a reverse proxy on the same instance terminates TLS for your domain.

1. On the instance, add the first admin: `crane operators add <username> --admin`.
2. Start Crane for your domain:

   ```sh
   crane start --host 127.0.0.1 --public-url https://crane.example.com --trust-proxy
   ```

   `crane serve` takes the same options in an installed package. `--public-url` is the address operators browse to: Crane answers only to that host and loopback, accepts changes only from that origin and loopback, and prints full invite links for it. `--trust-proxy` honours `X-Forwarded-Proto` and `X-Forwarded-For`, but only from a peer on this machine, so session cookies are marked Secure and sign-in limits count each real client rather than the proxy.
3. Put a reverse proxy in front that keeps the browser's `Host` and sets `X-Forwarded-Proto`. A minimal Caddyfile, which also gets the certificate for you:

   ```
   crane.example.com {
     reverse_proxy 127.0.0.1:4471
   }
   ```

   Or with nginx:

   ```nginx
   server {
     listen 443 ssl;
     server_name crane.example.com;
     ssl_certificate     /etc/letsencrypt/live/crane.example.com/fullchain.pem;
     ssl_certificate_key /etc/letsencrypt/live/crane.example.com/privkey.pem;
     location / {
       proxy_pass http://127.0.0.1:4471;
       proxy_set_header Host $host;
       proxy_set_header X-Forwarded-Proto $scheme;
       proxy_set_header X-Forwarded-For $remote_addr;
       proxy_buffering off;      # live task events stream through
       proxy_read_timeout 1h;
     }
   }
   ```

4. In the instance's security group, open only 443, and 80 if your proxy uses it to get certificates. Never open 4471.
5. Invite teammates from the Operators page or with `crane operators invite`, and send them the link it prints.

**Option 3: serve HTTPS directly.** Crane can terminate TLS itself, without a reverse proxy.

1. Point your domain at the host's public address, and add the first admin: `crane operators add <username> --admin`.
2. Get a certificate using Certbot's DNS challenge, for example `sudo certbot certonly --manual --preferred-challenges dns -d crane.example.com`. Follow Certbot's instructions to publish the DNS TXT record. For automatic renewal, use your DNS provider's Certbot plugin instead of the manual challenge.
3. Give the account running Crane read access to the certificate chain and private key, keeping the key private. Start Crane with both files:

   ```sh
   crane start --host 0.0.0.0 --port 4471 --public-url https://crane.example.com \
     --tls-cert /etc/letsencrypt/live/crane.example.com/fullchain.pem \
     --tls-key /etc/letsencrypt/live/crane.example.com/privkey.pem
   ```

   `crane serve` takes the same flags. Both files must be readable PEM files with a matching key. Crane validates them before starting work. Direct HTTPS sets Secure session cookies and HSTS without `--trust-proxy`.
4. Forward router TCP port 443 to port 4471 on the Crane host, and allow that traffic through its firewall. On a cloud host, use equivalent port forwarding and security-group rules so operators reach `https://crane.example.com` on 443.
5. Restart Crane after **each certificate renewal**: certificates are read only at startup, with no live reloading. Arrange a restart after successful automated renewals too. Manual DNS challenges need manual renewal unless you switch to an automated DNS plugin.

`crane serve` and `crane start` refuse to start exposed (a `--host` other than loopback, or any `--public-url`) when no operator exists yet, and when there's no https `--public-url`, since passwords and session cookies would otherwise cross the network unencrypted. Use direct TLS or the HTTPS proxy above with that URL. `--allow-insecure-http` waives only the HTTPS requirement, with a warning, for a network you trust; an exposed factory still needs an operator. Every response tells browsers to run only the dashboard's own scripts and styles (a strict `Content-Security-Policy`), not to frame the dashboard or send its address to other sites, to keep it apart from other sites' windows and pages, and to turn off the camera, microphone, location and similar features. API responses are never cached. Over HTTPS, browsers also keep using HTTPS for a year (`Strict-Transport-Security`).

## Configuration

| Variable | Default | |
| --- | --- | --- |
| `CRANE_HOME` | `~/.crane` | Where state (SQLite) and worktrees live |
| `CRANE_DRIVER` | `auto` | Default agent at startup: `claude-code`, `codex`, `simulated`, or `auto` (keeps the one you chose with `crane agents use`, else the first installed) |
| `CRANE_AGENTS` | `2` | Initially active crew members (1–8); saved per-member activation takes priority on later starts |
| `CRANE_MODEL` | Claude Code's default | Model passed to `claude --model` when none is set with `crane agents set` |
| `CRANE_ALLOWED_TOOLS` | | Extra Claude Code tool rules for every repo, comma-separated; the guard honors these for outward-facing commands, but hard guard refusals and the deny list still win. Prefer per-repo `crane allow`. Codex is unaffected. |
| `CRANE_MAX_TURNS` | `200` | Most turns one agent run may take (`crane serve --max-turns`). `0` for no limit. |
| `CRANE_TIME_LIMIT_MIN` | `90` | Most minutes a task may hold a crew slot (`crane serve --time-limit`). `0` for no limit. |
| `CRANE_RETRY_DELAY_SEC` | `60` | Pause before retrying a run that hit an overloaded or rate-limited API. Crane retries once. |
| `CRANE_CLAUDE_BIN` / `CRANE_CODEX_BIN` | `claude` / `codex` | Where to find each agent's CLI |
| `CRANE_CODEX_MODEL` | Codex's default | Model passed to `codex exec --model` when none is set with `crane agents set` |

When an agent is blocked from a command, the task records the refusal, including the reason and category supplied by Crane's command guard. When an overridable command is blocked in a second task, Home asks whether to allow its suggested rule for that repo; `crane blocked` lists those rules and `crane allow "<suggested rule>" -r <repo>` allows one for the next run. Publishing, deploying, global installs and remote shells need an operator rule in most and auto access. In auto access, blocks from Claude Code's auto-mode classifier are recorded the same way, with the classifier's reason and a suggested rule; allowing a narrow rule lets the next run skip the classifier for that command. Hard guard categories (shared Git state, writes outside the worktree and permitted temporary directories, operator actions such as `crane approve`, privilege escalation, credentials, agent configuration and concealed remote code) have no Allow prompt. Crane's deny list (pushing, merging, checking out the default branch, `rm -rf`) and hard guard refusals always win. The guard is best-effort protection against mistakes and prompt injection, not a hard boundary; [command guard](docs/command-guard.md) describes its limits. Codex's sandbox and refusal guidance are unaffected.

`crane commands <listed|most|auto> -r <repo>` (or `PUT /api/repos/:id/tools/commands` with `{ "commands": "most" }`) chooses which commands Claude Code agents in a repo may run, from their next run; `crane commands -r <repo>` shows the current choice, and `crane repos` lists it for every repo. **Only allowed commands** (`listed`) is the default: Crane's defaults plus the commands you allowed, with hard guard checks first. **Most commands** (`most`) lets agents run almost anything in their worktree, with the guard refusing dangerous calls and outward-facing commands without operator rules. **Most commands, with auto mode** (`auto`) runs Claude Code with `--permission-mode auto`: Crane's deny list, then the guard, then the allowed commands decide first, and Claude Code's model-based classifier reviews every call they leave undecided. Each reviewed call adds about 2–5 seconds, and the classifier's tokens are billed to your Claude account but don't appear in Crane's costs. Auto mode needs a supported model and an account or admin settings that allow it; when it doesn't start, the task gets a note and the run continues with only allowed commands and the guard. When it pauses after repeated blocks, the task gets a note, the paused call is refused rather than prompted for, and the run continues with the allowlist and the guard still in force. See [auto mode](docs/command-guard.md#auto-mode). Investigate-only runs keep their read-only allowlist and never use auto mode. In most and auto repos, a strict [inspection profile](docs/command-guard.md#investigate-only-runs) also permits read-only commands such as `find src -name '*.ts'`, `sed -n 1,40p x`, and `git log --oneline | head`, including safe pipelines; write forms and unknown commands receive no additional permission. Listed-mode investigation is unchanged. Switching keeps the commands you allowed or kept blocked. Codex ignores this setting and always runs in its sandbox.

## How it's built

```
src/
  cli/       the `crane` command, `crane serve`/`start`, TLS and the HTTP listener
web/         the dashboard (React + Vite)
packages/
  contracts/       shared types, labels, helpers, and rule grammar
  backend-runtime/ paths, actor context, ids, git and build identity
  storage/         the SQLite store (the single source of truth)
  factory/         orchestrator, git worktrees, operator actions, instruction parsing
  http-server/     HTTP API, sign-in, server-sent events and the served dashboard
  agent-protocol/  factory/driver interface, reports, and combined costs
  agent-policy/    deny list and shared permission-rule handling
  agent-drivers/   concrete drivers, prompts, CLI helpers, and provider pricing
  diagnostics/     credential redaction for stored and displayed diagnostic text
  worktree-deps/   lockfile-based dependency installation and verified copies
```

Every process opens the same SQLite database in WAL mode. That's why the CLI works whether or not the factory is running, and why live views just tail the events table.

## Development

```bash
npm run dev        # factory on :4471 with simulated or real agents, UI with hot reload on :5173
npm run typecheck
npm test
```

npm remains the installer and workspace manager; Nx is an npm-installed task
orchestrator, not a replacement package manager. Full `npm run typecheck`
checks every project through Nx; `npm test` builds all eight packages through Nx
and runs every root suite once. These remain Crane's factory gates.

For development feedback, choose a known-good local commit explicitly:

```sh
# Committed candidate: HEAD must be checked out and the worktree clean.
npm run affected:typecheck -- --base main --head HEAD --list
npm run affected:typecheck -- --base main --head HEAD
# Include staged, unstaged, deleted and non-ignored untracked files.
npm run affected:test -- --base main --working-tree
```

There is no default base, implicit `HEAD~1`, fetch, or merge-base calculation.
These compare trees, so choose `main` only if its local tip is the intended
boundary. Missing history, self-comparison, no changes or uncertain ownership
falls back to full work with a reason. Root config/lockfile changes are global;
test helpers and docs select all test groups. `--list` previews selection only.
A local affected pass is not full factory validation and must not replace
operator-configured checks. See [affected execution, cache troubleshooting and
benchmarks](docs/testing.md#full-and-affected-execution). Measured, Nx makes
repeated and most changed-project typechecks faster but leaves test time
unchanged except for test-only edits; see [Measured results](docs/nx.md#measured-results).

`npm run build` transpiles `src/` to `dist/` with esbuild and doesn't check
backend types, so run `npm run typecheck` to catch type errors. `prepack` runs it
before packing. `scripts/build.mjs` runs the `build:packages`, `build:backend`,
and web `build` scripts without starting npm for each one. These use TypeScript
7's native `tsc`, which has no compiler API, so the import checks in
`test/support/imports.ts` parse with `@babel/parser` instead.

The private workspaces compile to ESM and declarations before build, typecheck,
tests, dev, and the source CLI. `npm run build:packages` checks workspace links,
then runs `tsc -b tsconfig.packages.json` to build packages in dependency order;
run it before invoking source scripts directly. Each package is composite and
references its workspace dependencies. Keep the solution's references in sync
with `packages/*`; package boundary tests check both lists. Build caches live
inside each package's `dist/`; Nx additionally stores restorable package outputs
in the worktree-local `.nx/` cache. Removing `dist/` alone does not clear Nx's
cache. See [cache controls](docs/testing.md#cache-controls).
`npm run dev` uses one `tsc -b` watcher for the package graph. Import policy helpers from
`@crane/agent-policy`; its only runtime dependency is `@crane/contracts/rules`,
and its command splitter stays internal. Import concrete drivers from
`@crane/agent-drivers`; prompts, CLI helpers, command-evidence tracking, and
provider pricing stay private. Only `src/factory/drivers.ts` loads the drivers
in production. Import `sanitizeDiagnosticText` from `@crane/diagnostics`, the
one place for credential redaction rules; it is best-effort and has no
dependencies. The root npm tarball bundles all private workspace
packages for installed CLI use without separate registry releases. Changes to
package inputs mark the running factory as outdated; rebuild and
restart it to load them.

For Codex's restricted agent sandbox, use the documented
[sandbox test selection](docs/testing.md#sandbox-test-selection) and leave known
incompatible suites to Crane's full external review and merge checks.

## License

MIT
# Repository validation

Use **Repos → Checks** or `crane repos checks <repo> --set "<command>"` to
configure shell commands for each repository. These are trusted operator commands executed by the factory in its
isolated worktree, not commands supplied by an agent. Crane defaults to
`npm run typecheck` and `npm test` for its own repository. Other repositories
start unconfigured and cannot pass review or merge gates until checks are set.
The local API also supports `GET /api/repos/:id/checks` and
`PUT /api/repos/:id/checks` (a JSON array of command strings).

After committing agent changes, Crane runs checks before marking work ready.
After explicit operator merge approval, it checks the actual merge commit
before pushing or updating the local default branch. Conflict resolutions,
merge-check fixes, and remote-moved retries each receive fresh checks. No previous passing result is
reused for a different commit.

Task reports retain factory-owned evidence for every check: phase, command,
commit SHA, exit code, logs, and duration. The task view exposes this evidence.
Nonzero exits are **failed**; execution errors, cancellation, timeouts, and
output limits are **blocked**; missing commands are **unconfigured**. All stop
the gate. A review check that doesn't pass holds the task for your review, with
each such check named, so you can send it back or approve it knowingly; it never
goes to the merge queue on its own, even when pre-approved. Each command has a ten-minute limit and a 16 MiB captured-output
limit. Checks must leave the commit and tracked files unchanged.

## Goal planning

Crane can research an outcome, revise a dependency-ordered plan with operator
feedback, and run approved work across Claude Code and Codex crew slots. Open
**Goals** in the dashboard or use `crane goals create --repo <repo> "desired outcome"`.
See [Goals](docs/guide/goals.md) for approval, automatic merging, retries and CLI commands.

