# Crane docs

New to Crane? Start with the [front page](../README.md), then [getting started](guide/getting-started.md).

## Using Crane

| Guide | What it covers |
| --- | --- |
| [Getting started](guide/getting-started.md) | Install, run a first task and tour the dashboard |
| [Giving instructions](guide/tasks.md) | Task types, freedom levels, start times, queue order and acceptance criteria |
| [Review and merge](guide/reviewing.md) | Decide on finished work, pre-approval, follow-ups and post-mortems |
| [Visual review](guide/visual-review.md) | Inspect or waive UI changes before they merge |
| [Goals](guide/goals.md) | Plan a larger outcome as dependent tasks |
| [Crew](guide/crew.md) | Agents, models, post-mortems and recurring maintenance |
| [Repos](guide/repos.md) | Connect codebases, set checks, command access and after-merge steps |
| [Containers](guide/containers.md) | Run tasks on your own machine with your own sign-ins |
| [Operators and access](guide/operators-and-access.md) | Sign-in, invites and remote access |
| [CLI](guide/cli.md) | Command reference |
| [Configuration](guide/configuration.md) | Environment variables, storage retention and analytics |
| [Security](security.md) | The security model for public hosting |

## Working on Crane

Start with [Contributing](../CONTRIBUTING.md).

| Doc | What it covers |
| --- | --- |
| [Development](development.md) | Commands, builds, running the factory and screenshots |
| [Architecture](architecture.md) | How the packages fit together |
| [Testing](testing.md) | Typecheck, tests, affected checks and sandbox limits |
| [Test groups](test-groups.md) | Which group owns each test suite |
| [Nx](nx.md) | The task graph, caching and measured results |
| [Writing user docs](writing-docs.md) | The guide template, wording, pictures and links |

## Design notes and research

These explain why things are the way they are. You don't need them to use Crane.

| Note | What it covers |
| --- | --- |
| [Design](design.md) | Product and interface principles |
| [Command guard](command-guard.md) | How agent commands are checked, and the limits of those checks |
| [Driver compliance](driver-compliance.md) | Evaluating whether agents follow Crane's instructions |
| [Backend extraction](backend-extraction.md) | How the backend was split into packages |
| [TypeScript 7 spike](typescript-7-spike.md) | The compiler upgrade investigation |
| [Scheduled tasks visual review](scheduling-visual-review.md) | A capture recipe for scheduling views |
| [Goals visual review](goals-visual-review.md) | A capture recipe for goal views |
| [Operator onboarding captures](operator-onboarding-captures.md) | A capture recipe for the Operators and Join views |
