# Security model for public hosting

This page is for anyone putting Crane on a public URL. It says what every request goes through, what an unauthenticated visitor can learn, who can do what once signed in, and how to run the host. For the setup steps themselves, see [Reaching the dashboard from another machine](guide/operators-and-access.md#reaching-the-dashboard-from-another-machine). For how the code fits together, see [HTTP security and sign-in](architecture.md#http-security-and-sign-in).

The short version: anyone you make an operator can, through Crane, run code on the host. Treat an operator account like a shell account on that machine.

## The request pipeline

`createApp` in `packages/http-server/src/app.ts` registers four checks before any route. Each request passes through them in this order.

1. **`secureResponses`** (`packages/http-server/src/security.ts`) runs on every response, refusals included. It works out whether the browser is on HTTPS (`requestIsHttps`) and adds the security headers: a strict `Content-Security-Policy` (`DEFAULT_CSP`: the dashboard's own scripts, styles and API only, no framing), `X-Frame-Options`, `Referrer-Policy`, `X-Content-Type-Options: nosniff`, a `Permissions-Policy` that turns off camera, microphone and location, `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy: same-origin`, and `Strict-Transport-Security` over HTTPS. API responses get `Cache-Control: no-store`. It refuses nothing itself.
2. **`refuseUntrusted`** (`packages/http-server/src/security.ts`) answers 403 to:
   - a `Host` that isn't loopback, or, with `--public-url`, isn't that URL's host. This stops DNS rebinding and requests that reach the port under another name.
   - a request that changes something (any method other than `GET`, `HEAD` or `OPTIONS`) whose `Sec-Fetch-Site` or `Origin` says it came from another site. This stops other pages in an operator's browser from forging decisions.
3. **`requireSignIn`** (`packages/http-server/src/auth.ts`) runs on every `/api` route. Once any operator exists, or always when the factory is exposed, it answers 401 without a valid `crane_session` cookie, except on the four public routes below and the container API. An exposed factory with no operators refuses every call. Signed-in requests then run as their operator (`withActor`), so every decision records who made it. It's decided per request, and open event streams check again every 30 seconds, so signing someone out takes effect without a restart.
4. **`requireRunner`** (`packages/http-server/src/runner-auth.ts`) guards the container API, `/api/runner/*`. It accepts only `Authorization: Bearer <token>`, never a cookie, checks the token's digest (`authenticateRunner`), rate-limits failures per client, and limits each call to that container's own jobs. Container output is untrusted and lands only through `packages/factory/src/remote/`; see [Trust](guide/containers.md#trust).

Every JSON route also caps the request body before parsing it and answers 413 when it's too big (`packages/http-server/src/body.ts`). The public routes allow 16 KiB, so a stranger can't make the factory read a large body before the rate limiter or sign-in sees it.

`crane serve` and `crane start` refuse to start exposed (a non-loopback `--host`, or any `--public-url`) with no operators, or without an https public URL unless you pass `--allow-insecure-http` (`checkExposure` in `packages/http-server/src/security.ts`).

`test/api-auth.test.ts` checks that every route outside `PUBLIC_ROUTES` answers 401 without a session.

## What a visitor can see without signing in

The built dashboard (HTML, scripts, styles) is public so people can reach sign-in and join (`packages/http-server/src/static.ts`). It holds no factory data. Four API routes skip sign-in (`PUBLIC_ROUTES` in `packages/http-server/src/auth.ts`):

| Route | What it reveals |
| --- | --- |
| `GET /api/auth/session` | Whether sign-in is required and set up, and, for a valid session cookie, that session's operator and device. Nothing about other operators (`authStatus` in `packages/factory/src/actions/access-sessions.ts`). |
| `POST /api/auth/sign-in` | Whether the username and password match. A wrong username and a wrong password get the same answer after the same scrypt work, so it doesn't reveal which usernames exist (`signIn` in `packages/factory/src/actions/access-sessions.ts`). |
| `POST /api/auth/invites/check` | For a valid, unused join or reset token only: its kind, role, name, the username it resets, who made it and when it expires (`checkInvite` in `packages/factory/src/actions/access-invites.ts`). Anything else gets an error. |
| `POST /api/auth/invites/accept` | Uses a valid token once to create an account or set a new password, and signs that device in (`packages/http-server/src/routes/operators.ts`). |

Tokens are 32 random bytes, so they can't be guessed, and the link routes are rate-limited too.

## Roles and who to trust

There are three kinds of actor (`packages/factory/src/actions/access-rules.ts`):

- **The host.** Anyone running `crane` on the machine counts as an admin, and so does the dashboard on loopback before the first operator exists (`requestActor` in `packages/http-server/src/auth.ts`). A few actions are host-only (`requireHost`): adding an operator with a password, setting another operator's password directly, turning sign-in off, and adding a container for another operator.
- **Admins** manage operators, invites, roles, reset links and other operators' devices, and change every setting that makes the host run something: repos, checks, which commands agents may run, agent settings, the default agent, crew configuration, post-mortem settings and retention (`requireAdmin` and `asAdmin`, with the shared copy in `ADMIN_ONLY` in `packages/contracts/src/access.ts`).
- **Operators** do the day-to-day work: create and schedule tasks and goals, approve, send back and merge work, keep a blocked command blocked, and pause or resume the factory. The API answers 403 when they try an admin-only setting.

The admin-only list keeps operators from changing what the host runs directly, but it isn't a sandbox. **Approving work is running code.** When Crane works on its own repo and an operator approves a merge, `landTask` (`packages/factory/src/merge.ts`) moves the checkout's default branch, and `crane start` (`src/cli/start.ts`) sees the new commit, rebuilds and restarts the factory from it. The merged code then runs on the host with the factory's permissions. Merging into any other repo can do the same through that repo's checks and after-merge steps. Give operator and admin roles only to people you'd trust with a shell on the host.

## Sessions and passwords

- Passwords are stored only as scrypt hashes with a random salt (`packages/factory/src/auth-crypto.ts`).
- Sessions last at most 30 days and end after 7 days without use (`SESSION_LIFETIME_MS` and `SESSION_IDLE_MS` in `packages/factory/src/actions/access-rules.ts`).
- The session cookie is `HttpOnly`, so scripts can't read it, and `SameSite=Strict`, so other sites' requests never carry it. It's `Secure` whenever the browser is on HTTPS: with direct TLS, behind a trusted proxy, or at an https `--public-url` (`sessionCookieOptions` in `packages/http-server/src/auth.ts`).
- Session, invite, reset and container tokens are kept only as SHA-256 digests (`tokenDigest` in `packages/factory/src/auth-crypto.ts`), so a copy of the database doesn't hold a usable token.
- Join links expire in 7 days and reset links in 24 hours; both work once. Using a reset link signs that operator out of their other devices.

## Rate limits

`packages/http-server/src/sign-in-limit.ts` counts failed attempts over a 15-minute window:

| Limit | Allows | Counts |
| --- | --- | --- |
| Per client | 5 failures | One IPv4 address, or one IPv6 /64 (`clientAddressKey`) |
| Per username | 10 failures | That username, from anywhere |
| Overall | 30 failures | Every sign-in attempt together |

Reaching a limit starts a 30-second wait that doubles with each further failure, up to 15 minutes. Refused attempts answer 429 with `Retry-After`. A successful sign-in clears the client and username counts but not the overall one. The overall limit doesn't hold back a username with no recent failures, which gets one attempt at a time, so guessing at many accounts can't lock everyone out. Each overall wait is logged.

The same limiter, with its own keys, covers invite checks and accepts (per client and overall, in `packages/http-server/src/routes/operators.ts`), wrong current passwords when changing a password (`packages/http-server/src/routes/auth.ts`), and container tokens (per client, in `packages/http-server/src/runner-auth.ts`).

The factory's output logs each sign-in and each failed sign-in, link or password change with the username and client address, never the password or token. Attempts refused while waiting aren't logged, so a flood can't fill the log.

## Running behind a proxy

- Keep Crane on `127.0.0.1` (the default) and let the proxy on the same machine terminate TLS. Pass `--public-url https://your.domain` so Crane answers only to that host and loopback.
- Open only 443 to the internet, and 80 if your proxy uses it to get certificates. Never open Crane's own port (4471 by default).
- The proxy must keep the browser's `Host` and set `X-Forwarded-Proto` and `X-Forwarded-For`. [Operators and access](guide/operators-and-access.md#option-2-an-ec2-instance-behind-https) has Caddy and nginx examples.
- `--trust-proxy` makes Crane believe `X-Forwarded-Proto` and the last `X-Forwarded-For` hop, but only from a loopback peer (`forwardedValue` in `packages/http-server/src/security.ts`). That means **any process on the host** can claim any client address or scheme, and so dodge the per-client sign-in limit. Don't use `--trust-proxy` on a host shared with people or services you don't trust. Without it, Crane works out HTTPS from the public URL instead, but every client counts as the proxy's address, so one client's failures hold back everyone.

## TLS certificates

With `--tls-cert` and `--tls-key`, Crane reads and checks both files once, at startup (`loadTls` in `src/cli/tls.ts`). It doesn't notice renewed certificates. Restart Crane after every renewal, and have your renewal hook do it, or browsers will see the expired certificate. A reverse proxy such as Caddy reloads its own certificates, which is one reason to prefer it.

## Hardening checklist

- **Run Crane as an unprivileged user** with no `sudo` and no access to other users' files. Agents and merged code run with that user's permissions.
- **Protect and back up the database.** Everything Crane knows is in `$CRANE_HOME/crane.db` (`~/.crane/crane.db` by default; `packages/backend-runtime/src/paths.ts`), including password hashes, token digests, repo settings and task history. Crane creates it with your umask's default permissions, so set `chmod 700 ~/.crane` yourself. Back it up while Crane is stopped, or with SQLite's backup command, and keep backups as private as the original.
- **Sign out devices after staff changes.** `crane operators remove <username>` removes someone with their devices and links. `crane operators sign-out <username>` or `crane auth sign-out --all` ends sessions, and `crane auth devices` lists what's signed in. Revoke unused links with `crane operators invites` and `crane operators revoke-invite <id>`.
- **Review the sign-in log.** Watch the factory's output for `Sign-in failed`, `Link check failed` and overall-limit lines, and for sign-ins from addresses you don't recognize.
- **Require containers for operators** where you can: `crane runners required on`, or **Require containers for operators** on the Crew page. Operators' tasks then run in their own containers rather than on the host with the factory's agent sign-ins ([Requiring containers](guide/containers.md#requiring-containers)). Merged code and checks still run on the host.
- **Keep admins few.** Make most people operators, and keep at least one admin you can reach.
- **Keep `--trust-proxy` and `--allow-insecure-http` off** unless you need them, for the reasons above.
