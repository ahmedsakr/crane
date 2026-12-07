# Writing user docs

User docs are for people running Crane. They follow the same [design principles](design.md#principles) as the product: lead with what the reader needs to do or decide, and keep the rest one step further down. This page is about feature guides in `docs/guide/`, not contributor or research notes.

## The guide template

One guide covers one feature, in this order:

```markdown
# Review and merge

One or two sentences: what the feature is and why you'd use it.

![A task waiting for review, with Approve in the decision bar](../images/task-review.png)

## Do it

## What happens

## Details

## Related
```

| Part | What goes in it |
| --- | --- |
| What and why | One or two sentences, before any heading or picture. No history, no internals. |
| Picture | A screenshot from `docs/images/` showing where the reader will be, with alt text that says what it shows. |
| Do it | The steps for the common case, with the dashboard and CLI side by side. |
| What happens | What Crane does next, what changes, and when it needs you again. |
| Details | Edge cases, limits and failure recovery. Long or rare ones can fold into `<details>` blocks. |
| Related | Links to the guides a reader is likely to want next. |

In **Do it**, put each step's dashboard action next to its CLI command, so neither reader has to hunt through the other's instructions:

| Step | Dashboard | CLI |
| --- | --- | --- |
| Merge the work | Open the task and choose **Approve** | `crane approve <id>` |

If an action exists in only one of the two, say so in that cell.

## Progressive disclosure

- Decision first: the first screenful answers "what is this, and what do I do?"
- Summary before detail. Don't open with options, exceptions or configuration.
- Explain what Crane guesses and how to change it.
- Give the safe default, then the ways to loosen it.
- A warning about losing work or exposing the factory belongs next to the step that causes it, never folded away.
- When a section grows past what the common case needs, move it to **Details** or to its own guide. Move facts; don't drop them.

## Words

- Sentence case for headings, labels and links.
- Plain verbs and short sentences. Write to "you".
- Use the UI's exact action names, in bold: **Approve**, **Investigate only**, **Pick a time**. An action keeps its name everywhere ("Approve" → "Approved").
- Name things by what the operator controls, not by the code behind them.

## Reference material

Tables of every command, flag or setting belong in `docs/guide/cli.md` and `docs/guide/configuration.md`. A guide shows only what its steps need and links to the reference for the rest.

## Pictures and links

- Keep pictures in `docs/images/`. Regenerate them with `npm run docs:images` instead of editing or capturing by hand.
- Every picture there must be used by at least one doc.
- Use relative links, and link to a heading when you mean one section.
- Renaming or moving a heading breaks links to it. `node --import tsx test/docs-links.test.ts` checks links, anchors, pictures and the dashboard's docs links, and names the file and line of each problem.
- Security behavior lives in [security.md](security.md): link to it rather than repeating it.

### Pictures waiting for a guide

These pictures were captured ahead of the guides that will show them. When a guide shows one, remove it from this list, and remove the section once the list is empty.

- Home: [wide](images/home.png), [phone](images/home-phone.png)
- Instructions and tasks: [instruct](images/instruct.png), [queue](images/tasks-queue.png)
- Review: [task waiting for review](images/task-review.png), [follow-up on a finding](images/task-follow-up.png)
- Goals: [plan](images/goal-plan.png), [progress](images/goal-progress.png)
- Crew: [list](images/crew.png), [member](images/crew-member.png)
- Repos: [list](images/repos.png), [checks](images/repo-checks.png), [after merge](images/repo-after-merge.png)
- Account and spend: [analytics](images/analytics.png), [operators](images/operators.png), [containers](images/account-containers.png)
