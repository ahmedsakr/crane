# Visual review before approval

Before a UI change merges, someone looks at it, or you say that nobody will. Crane holds approval and merge until you record which, unless you pre-approved the task.

![A task waiting for review, with the Visual review card above the decision bar](../images/task-review.png)

## Do it

For a task waiting on a visual decision:

| Step | Dashboard | CLI |
| --- | --- | --- |
| Find the candidate commit | **Candidate commit**, under **Record inspection or waiver** on the **Visual review** card | `crane show <id>` |
| Capture and inspect | **Visual review checklist** says what to capture; do it in an isolated checkout | Same, see the [checklist](#checklist) |
| Record that you inspected it | **Record inspection or waiver**, then **Record inspection** | `crane visual-review <id> --commit <full-sha> -m '<views, sizes and screenshot paths>'` |
| Or waive it | **Record inspection or waiver**, set **Decision** to **I waive visual review for this candidate**, then **Record waiver** | Add `--waive`, with the reason and unreviewed scope in the message |
| Then decide on the work | **Approve and merge** or **Approve only** | `crane approve <id>` |

**Pre-approving a task waives visual review**, including conflict resolutions, so nobody has to look before it merges. See [pre-approval](reviewing.md#skip-the-wait-with-pre-approval).

## What happens

Unless the task is pre-approved, before **Approve and merge**, **Approve only**, or a later **Merge**, the operator records candidate inspection or an explicit waiver, using the task page's **Visual review** form or `crane visual-review`.

- An ordinary approval note is never a visual waiver.
- A waiver does not claim that inspection occurred.
- Recording a visual decision does not itself approve or queue a merge.
- Passing typecheck, tests, or review and merge checks does not complete visual validation.

Pre-approval authorizes Crane to record the waiver automatically, including conflict resolutions, with the candidate, timestamp, unreviewed scope and original pre-approval timestamp in the event feed. This applies to tasks that were already pre-approved too.

## Details

### Checklist

For whoever runs the review: you, or the runner you hand it to.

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

Keep screenshot files available at the recorded paths; the visual-review record does not upload or retain operator-created images automatically.

### Hand off browser interaction checks

When a task calls for browser interaction results, plan the review before you queue it:

1. Name the operator or approved runner in the task brief, and confirm they can run the review.
2. Keep the task unqueued until someone accepts the handoff and confirms access to a disposable candidate checkout with installed dependencies, Chromium, and a loopback server.
3. List the routes, states, interactions, and viewport sizes in the brief, so the runner knows what to exercise when Crane has a candidate.

Then the runner:

1. Takes the full candidate SHA from **Visual review** or `crane show <id>`.
2. Builds the packages and web bundle in that checkout, and runs the browser checks after both builds succeed.
3. Keeps the exact commands and their process exit statuses, the interaction outcomes at each viewport, and the screenshots and inspection results together with that SHA.
4. Records where the evidence is retained in the task review. If the runner or environment falls through, records which checks were deferred and who will pick them up.

For a worked example, see [task activity browser review](../testing.md#task-activity-browser-review).

### What agents report

Reports classify UI work with `visualReview: { "required": true, "reason": "changed views and remaining review" }`, even for pre-approved tasks. Without pre-approval, only work with an explicit `required: false` classification and no recognizable UI files or screenshots can skip the visual decision; a missing classification holds automatic merge.

If capture or inspection is outstanding, the agent records the changed routes, UI states, exact screenshot commands, and required sizes in the report's `visualReview.captureInstructions`. The task page labels these instructions using the latest stored decision, including any pre-approval given while the agent was running. In Codex's sandbox, local servers and browsers are known to be unavailable, so agents there defer capture directly.

Agents disclose missing inspection in every handoff. The checklist is required before approval or merge only when an operator visual decision remains outstanding without pre-approval. When pre-approval authorizes Crane to record an automatic candidate waiver, including conflict resolutions, or Crane confirms a covering decision, remaining capture instructions are optional. Agents cannot grant waivers or decide that an old decision covers new edits; Crane verifies candidate coverage.

### When a decision still counts

The structured task status records the candidate commit and tree, operator decision, timestamp, and evidence or waiver note; agent-supplied decisions are ignored. The factory rechecks the decision before any push or default-branch update, and records a new waiver automatically when pre-approval covers a changed candidate.

Otherwise, a decision covers the task's own work, so you make it once:

| What changed | Do you decide again? |
| --- | --- |
| A clean merge onto a newer default branch | No, the decision carries across |
| Conflict resolutions that don't touch UI | No, the decision carries across |
| New commits on the task's branch | Yes |
| An agent changed UI files while resolving conflicts | Yes |

In the last case, Crane hands back that merge as the candidate. Once you decide, it lands that exact merge if it's still up to date with the default branch, without resolving the conflicts again. If the default branch has moved past it, an agent resolves them again, which asks for one more decision if UI files change.

Older tasks without structured status also require a decision before approval or merge, unless pre-approved.

### Tasks that ran on a container

A task that ran on a [container](containers.md) is reviewed the same way: the candidate SHA is the factory's commit after it accepted the container's work, and the visual decision, approval and merge stay on the factory. Screenshots the container's agent attached are evidence like any agent's, not an operator inspection.

## Related

- [Review and merge](reviewing.md): decide what happens to the work.
- [Screenshots in reports](reviewing.md#screenshots-in-reports): what agents attach.
- [Screenshot tool](../development.md#screenshots): capture a built UI.
