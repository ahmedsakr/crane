# Goals visual review

A capture recipe for reviewing changes to the goals views. For how operators use them, see [Goals](guide/goals.md).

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
and screenshot paths in the task's [visual review](guide/visual-review.md); an approval
note doesn't count. Alternatively, the operator may record an explicit waiver
there with its reason and unreviewed scope.
An agent cannot grant that waiver or mark inspection complete. Crane retains up
to 12 images attached to a task; select representative images for attachments if
needed and keep the complete inspection record with the approval.
