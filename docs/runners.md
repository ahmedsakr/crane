# Crane containers

A Crane container (a *runner*) is compute an operator registers so that their
tasks' agents run on their own Claude Code and Codex sign-ins instead of the
factory's. The factory keeps everything else: review checks, operator
approval, merge checks and landing the branch.

## Running one

1. Register it. On the dashboard, open your account and add a container, or on
   the factory's host run `crane runners add <name> --operator <username>`.
   Crane shows the token once and keeps only its SHA-256 digest.
2. On the container's machine, install Crane, then sign in to the agents you
   want it to offer: run `claude` and log in, and `codex login`.
3. Start it with the command Crane printed:

   ```sh
   printf '%s\n' '<token>' | crane runner start --url https://crane.example.com --token-stdin
   ```

   or keep the token in a file only the container's user can read:

   ```sh
   crane runner start --url https://crane.example.com --token-file ~/.crane-runner-token
   ```

`crane runner start` takes the token from exactly one of `--token-file <path>`,
`--token-stdin` or the `CRANE_RUNNER_TOKEN` variable. There is no option that
takes the token itself, because arguments are visible to every process on the
machine. The variable is removed from the runner's environment before any
agent starts, so agents never inherit it, and the runner replaces the token
with `[container token]` in every event and result it sends back.

Other options:

- `--home <dir>`: where clones and worktrees live (default `~/.crane-runner`).
- `--capacity <n>`: how many jobs it runs at once, 1 to 8 (default 1). The
  container reports this with each heartbeat, so it is what the factory uses.

`crane runner` never opens a factory database; it only talks to the factory's
`/api/runner/*` endpoints with its bearer token.

## What it does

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
   `--home` as Crane's home. There is no factory CLI on a container.
4. Streams the agent's notes, tool calls, findings, errors and refusals to the
   task's activity at most once a second, and its session id as soon as it has
   one.
5. Commits what a work job left uncommitted, as the factory does, and bundles
   only the new commits. Merge jobs send one commit whose tree is the
   worktree as the agent left it. Then it uploads the report's screenshots and
   the result with the agent's final message.

The factory accepts a work job's commits only as a fast-forward of the commit
it sent, and copies a merge job's tree into its own merge workdir. It parses
the report from the final message itself and never takes validation from a
container.

When the factory stops a job (the task was cancelled, or its lease ran out),
the next heartbeat says so and the container aborts the agent. Network
failures are retried with backoff; a finished result is retried until the
factory takes it or refuses it. Interrupting `crane runner start` stops the
agents and sends their jobs back as transient failures, so the factory can
retry them; interrupt it twice to quit without waiting.

## Example Dockerfile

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

```sh
docker run -it --rm --entrypoint bash -v crane-runner-home:/home/node crane-runner   # once: claude, codex login
docker run -d -v crane-runner-home:/home/node \
  -v "$PWD/token:/run/secrets/crane-runner-token:ro" crane-runner --url https://crane.example.com
```

## Trust

- The container's agents run as the container's user. Anything that user can
  read, an agent can read too, so keep the token file outside the work
  directories and readable only by that user, or better, run agents as a
  separate user.
- What a container sends back is untrusted. The factory filters event types,
  caps sizes, verifies bundles and requires fast-forwards, but its own checks
  still run the code the container returned.
