# Crane containers

A Crane container (called a *runner* in the CLI) runs task agents on a machine
you register, using your own Claude Code or Codex sign-ins. Review checks,
visual review, approval, merge checks and landing the branch stay on the factory.

![The Containers panel in Your account with a list of containers and the Add a container button](../images/account-containers.png)

## Do it

### Before you start

- A signed-in operator account on the factory. Containers belong to an
  operator, and only their owner can send work to one.
- A factory address the container can reach, such as
  `https://crane.example.com`. A factory reachable from other machines needs
  sign-in and an https public URL (see
  [Reaching the dashboard from another machine](operators-and-access.md#reaching-the-dashboard-from-another-machine)).
- On the container's machine: Node 20, Git, a Crane build that includes
  `crane runner start`, and at least one of Claude Code or Codex. For Codex on
  Linux, `bwrap` must work there too (see [What `crane setup` checks](getting-started.md#what-crane-setup-checks)).
  The container installs each repository's dependencies itself, so it needs
  whatever network access those installs use. To take screenshots for UI tasks
  it also needs the browser the repository's screenshot tool uses.

### Set up a container

Register containers only for operators you trust to push a branch. The factory
checks a container's commits before accepting them, and review and merge checks
execute the code the container returns with the factory's permissions.

| Step | Dashboard | CLI |
| --- | --- | --- |
| Register the container | Open **Your account → Containers → Add a container**, choose a name and how many jobs it can run at once, then copy the start command. | As an operator, use `crane runners add <name> --capacity 2 --as-operator <username>`. The factory host can register one for an operator with `crane runners add <name> --operator <username>`. |

Crane shows the token once in the start command. Keep the command private. If
you lose it, choose **Rotate token** or run `crane runners rotate <id>` to revoke
the old token and disconnect the old runner. Start it with the new command.

On the container's machine, sign in as the user who will run `crane runner start`.
For Claude Code, run `claude`, log in with `/login` and quit. For Codex, run
`codex login`. Sign in to every agent you want to offer. Try
`claude -p "say hi"` and `codex exec "say hi"` to verify their sign-ins.

Run the copied start command on that machine with a Crane build that includes
`crane runner start`. Its URL must be reachable from the container's machine.

```sh
printf '%s\n' '<token>' | crane runner start --url https://crane.example.com --token-stdin
```

You can also keep the token in a file only the container's user can read.

```sh
crane runner start --url https://crane.example.com --token-file ~/.crane-runner-token
```

### Send work to the container

| Step | Dashboard | CLI |
| --- | --- | --- |
| Check it's online | Look under **Container lanes** on **Crew**. The container appears online within 15 seconds and reports which agents answer there. | `crane runners list` |
| Route a new or queued task | Choose the container under **Runs on** when creating a task or changing the agent of a queued task. | `crane do --runner <id> "…"` or `crane change-agent <task> --runner <id>`. Use `--runner none` to return a task to the factory's crew. |
| Route new tasks there by default | Open the container's row in your account and choose **Send my tasks here by default**. | This preference is set in the dashboard. |

## What happens

The container runs the task's agent using the sign-ins on its own machine.
Post-mortems, retries and follow-ups of a routed task go to the same container.
If it's gone, route them elsewhere with **Change agent**.

Crane stores no agent credentials for container tasks. Your sign-ins stay on the
container, and the factory stores only a SHA-256 digest of the container's token.
The factory [handles review and merging](#what-stays-on-the-factory).

## Details

### Start and manage containers

Use `crane runners add|list|rename|capacity|rotate|remove` to manage containers
from the CLI.

`crane runner start` takes the token from exactly one of `--token-file <path>`,
`--token-stdin` or the `CRANE_RUNNER_TOKEN` variable. There is no option that
takes the token itself, because arguments are visible to every process on the
machine. The variable is removed from the runner's environment before any
agent starts, so agents never inherit it, and the runner replaces the token
with `[container token]` in every event and result it sends back.

Other options:

- `--home <dir>`: where clones and worktrees live (default `~/.crane-runner`).
- `--capacity <n>`: how many jobs it runs at once, 1 to 8 (default 1).

`crane runner` never opens a factory database; it only talks to the factory's
`/api/runner/*` endpoints with its bearer token.

### Example Dockerfile

```dockerfile
FROM node:20-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
# The agents. Sign in once in the running container (claude, codex login); keep /home/node in a volume.
RUN npm install -g @anthropic-ai/claude-code @openai/codex
# A Crane build that includes `crane runner start`, e.g. a tarball from `npm pack` in a Crane checkout.
COPY crane-*.tgz /tmp/
RUN npm install -g /tmp/crane-*.tgz && rm /tmp/crane-*.tgz
USER node
WORKDIR /home/node
VOLUME ["/home/node"]
# Mount the token as a secret file rather than passing it on the command line.
ENTRYPOINT ["crane", "runner", "start", "--token-file", "/run/secrets/crane-runner-token", "--home", "/home/node/.crane-runner"]
CMD ["--url", "https://crane.example.com"]
```

Build it next to a Crane tarball (`npm pack` in a Crane checkout), sign in
once in a throwaway shell that shares the home volume, then start it with the
token mounted read-only:

```sh
docker build -t crane-runner .
docker run -it --rm --entrypoint bash -v crane-runner-home:/home/node crane-runner
#   inside: claude   (log in, then quit)
#           codex login
#           exit
printf '%s\n' '<token>' > token && chmod 600 token
docker run -d --name crane-runner -v crane-runner-home:/home/node \
  -v "$PWD/token:/run/secrets/crane-runner-token:ro" crane-runner --url https://crane.example.com --capacity 2
```

The sign-ins live in the `crane-runner-home` volume (`~/.claude*` and
`~/.codex`), so they survive rebuilding the image. Keep the token file outside
that volume. Codex's sandbox needs `bwrap` to create namespaces inside the
container; if Codex commands fail there, sign in only to Claude Code or give
the container what `bwrap` needs, and never turn Codex's sandbox off.

### Capacity

A container runs at most `--capacity` jobs at once, 1 to 8. It reports its
capacity with every heartbeat, and that replaces the number chosen when it was
registered or changed later in the dashboard or with
`crane runners capacity <id> <n>`. Start it with the `--capacity` you want.

The factory gives each container its own lane, one slot per job it can run.
Lane slots never take one of the factory's eight crew slots, so routed tasks
don't hold up the crew's work and the crew's work doesn't hold up yours. When
a routed task is approved, a crew slot lands it, but its conflict-resolution
and check-fix runs still go to the container and share its capacity. Extra
jobs wait queued until a slot frees up.

### Offline and stopping

A container that hasn't sent a heartbeat for 60 seconds reads as offline.

- **Before a job starts.** Its lane takes no new tasks while it's offline; the
  tasks stay queued and start when it comes back. A conflict-resolution or
  check-fix job that waits more than 60 seconds on an offline container
  expires, and the merge goes back to you with the reason.
- **While a job runs.** Each heartbeat renews the job's lease for five
  minutes. If the lease runs out, the job expires as a transient failure and
  the task is retried on the same container, resuming the agent's session when
  it has one. A container that comes back after its lease ran out is told to
  stop that job.
- **Restarting the factory** doesn't stop a container's work. The job keeps
  its lease, and the restarted factory waits for it, or applies what the
  container returned while it was down.
- **Stopping the container.** Interrupting `crane runner start` stops its
  agents and sends their jobs back as transient failures, so the factory can
  retry them. Interrupt it twice to quit without waiting.
- **Cancelling a task** tells the container at its next heartbeat, and it
  aborts the agent.
- **Removing a container** revokes its token at once. Its running tasks go
  back to the queue with a note asking for another container; choose one, or
  the crew, with **Change agent**.

### What it does with each job

Every 15 seconds the container sends a heartbeat with the agents signed in
there, its capacity and the jobs it is running, which renews their leases. In
between it claims queued jobs until it is full. For each job it:

1. Keeps one bare clone per repository under `<home>/repos/<repoId>` and
   fetches the commits the job names as a bundle (`/bundle?have=…` leaves out
   what it already has), with Git's object checks on.
2. Works in `<home>/work/<taskId>` on the task's branch at `tip ?? base`. The
   worktree is kept between runs, so a resumed session finds its earlier work.
   Conflict resolution recreates the merge (the default commit checked out,
   the task branch merged with `--no-commit`); validation and check fixes start
   from the commit they judge, in a fresh `<home>/merges/<jobId>`.
3. Installs dependencies from the lockfile and runs the real Claude Code or
   Codex driver there. Crane's command guard and Codex's sandbox apply exactly
   as on the factory, with the container's clone as the protected checkout and
   `--home` as Crane's home (see [the command guard](../command-guard.md#on-containers)).
   There is no factory CLI on a container, so agents there can't read other
   tasks' logs.
4. Streams the agent's notes, tool calls, findings, errors and refusals to the
   task's activity at most once a second, and its session id as soon as it has
   one.
5. Commits what a work job left uncommitted, as the factory does, and bundles
   only the new commits. Merge jobs send one commit whose tree is the
   worktree as the agent left it. Then it uploads the report's screenshots and
   the result with the agent's final message and usage.

Network failures are retried with backoff; a finished result is retried until
the factory takes it or refuses it.

### What travels between the factory and a container

**Sent to the container**, in each job:

- The task as the agent is briefed on it (title, instruction, autonomy,
  acceptance criteria, findings and so on), without the factory's worktree
  path.
- The repository's id, name and default branch, but not its path or remote
  URL.
- The commits to start from, as a Git bundle: everything reachable from the
  task's base and branch, minus what the container says it already has. That
  is the repository's history and contents.
- What the factory's own drivers would get for the run: agent, model, effort,
  turn limit, the session to resume, the conflict or failed-check details for
  merge jobs, the repo's command access and allowed commands, the checks Crane
  will run, sibling tasks, prerequisites, earlier refusals and command
  evidence.

**Never sent**: agent credentials (there are none on the factory for container
tasks), the factory's database, its Crane home or worktree paths, other
repositories, the factory's CLI, operator sessions or other containers'
tokens.

**Sent back**: heartbeats, the session id, filtered activity events, the
agent's final message and usage, up to 12 screenshots of at most 10 MiB each,
and the commits (work jobs) or tree (merge jobs) as a bundle of at most
256 MiB.

### What stays on the factory

- **Review checks** run on the factory, in its own worktree, after it has
  applied the container's commits.
- **Visual review**, **Approve** and **Merge** are the operator's, on the
  factory, exactly as for crew tasks. Screenshots a container's agent captured
  are attached to the task like any other.
- **Merge checks and landing** run on the factory: `landTask` builds the merge
  commit, runs the merge checks and pushes. Containers never push or merge,
  and Crane never gives them the repository's remote.
- **Reports** are parsed by the factory from the agent's final message. A
  container can't supply validation results, and the factory records its own
  check results.

### Requiring containers

An admin can require containers for every operator: tick **Require containers
for operators** under **Container lanes** on the Crew page, or run
`crane runners required on`. Then a task an operator creates, retries or
reroutes must go to one of their containers, so the factory's own Claude Code
and Codex sign-ins are never used for operators' work. Crane asks them to add
a container first if they have none. The factory's host (the local CLI) can
still queue crew tasks. The default is `off`; `crane runners required` shows
the current setting.

### Trust

- **Results are untrusted.** Everything a container sends back is checked by
  the factory's own code before it lands. Event types are filtered to notes,
  tool calls, findings, errors and refusals, and sizes are capped. Bundles must
  verify against the factory's repository, pass Git's object checks, hold
  exactly one ref, and stay under the size limit. A work job's commits land
  only as a fast-forward of the commit the factory sent, and a merge job's tree
  is copied into the factory's merge workdir without moving its HEAD. A refused
  result changes nothing.
- **The factory's checks run the container's code.** Review and merge checks
  (`npm test` and the like) execute what the container returned, on the
  factory, with the factory's permissions. A container's owner, or anything
  that controls their agents, can therefore run code on the factory through
  its checks, just as a crew agent's commits can. Only register containers for
  operators you'd let push a branch, and review routed work as you would any
  other.
- **The container's agents run as the container's user.** Anything that user
  can read, an agent can read too, so keep the token file outside the work
  directories and readable only by that user, or better, run agents as a
  separate user. Crane's guard refuses Claude Code commands that touch the
  sign-in directories (`~/.claude*`, `~/.codex`) as credentials, but it
  doesn't know about the token file, and it is best-effort
  ([its limits](../command-guard.md)).
- **The token is the container's identity.** Anyone with it can claim jobs
  routed to that container and see their repositories. Failed tokens are
  rate-limited per client. Rotate it if it leaks, and remove containers you
  no longer use.

## Related

- [Public hosting and sign-in](../security.md)
- [Getting started](getting-started.md)
