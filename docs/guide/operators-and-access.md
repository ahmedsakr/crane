# Operators and access

Operators are the people who can sign in to the dashboard. Crane starts reachable only from the machine it runs on; add operators and pick one of three safe ways when you want to use it from somewhere else.

![The Operators page, listing one admin and a pending invite link, with Invite operator at the top](../images/operators.png)

## Which option do I need?

| You want to use the dashboard | Do this |
| --- | --- |
| On the machine running Crane | Nothing. Open `http://localhost:4471`. No sign-in until you add an operator. |
| From your own machine, and you can SSH to the host | [Option 1: an SSH tunnel](#option-1-an-ssh-tunnel). Nothing on the host changes. |
| From a public domain, with a reverse proxy in front | [Option 2: an EC2 instance behind HTTPS](#option-2-an-ec2-instance-behind-https). Crane stays on `127.0.0.1`. |
| From a public domain, without a proxy | [Option 3: serve HTTPS directly](#option-3-serve-https-directly). Crane terminates TLS itself. |

Options 2 and 3 put Crane on the network. Add the first admin before you start, and read [the security model for public hosting](../security.md) first: what each request goes through, who to make an operator, and a hardening checklist.

## Operators and sign-in

Each operator has a username, a display name shown on their decisions, a password Crane keeps only as a scrypt hash, and a role:

- **Admins** manage operators, invites, roles, reset links and other operators' devices, and change the settings that decide what runs on the host.
- **Operators** do the factory's day-to-day work and manage their own account.

Until the first operator exists, the dashboard on this machine needs no sign-in. Once one does, every API call needs a signed-in operator, from this machine too.

Anyone running `crane` on the host acts as an admin, so the CLI is how you set sign-in up and recover it. After that, admins can do most of it in the dashboard: open your account menu (top right) and choose **Operators**.

| Step | Dashboard | CLI |
| --- | --- | --- |
| Add the first admin | Host only | `crane operators add <username> --admin` |
| Invite someone | **Invite operator**, then **Create invite** and copy the link | `crane operators invite [--admin] [--name "Jo"]` |
| See links not used yet | **Pending links** | `crane operators invites` |
| Cancel a link | **Revoke** | `crane operators revoke-invite <id>` |
| Help someone who forgot their password | Open them, then **Reset password** | `crane operators reset-password <username>` |
| Change a role | Open them, then **Make admin** or **Make operator** | `crane operators role <username> admin\|operator` |
| Sign someone out on every device | Open them, then **Sign out everywhere** | `crane operators sign-out <username>` |
| Remove someone | Open them, then **Remove** | `crane operators remove <username>` |
| See who is signed in where | **Your account**, then **Signed-in devices** | `crane auth devices [--operator <username>]` |
| Turn sign-in off | Host only | `crane auth off` |

Add operators on the host:

```sh
crane operators add sam --name "Sam Lee" --admin   # the first admin; asks for the password twice
crane operators add ci --admin --password-stdin < pw.txt   # or one line of standard input
crane operators add riley --generate               # or a random 24-character password, printed once
```

To onboard someone else, make an invite link and send it to them. It works once and expires in 7 days; they choose their own username and password.

```sh
crane operators invite [--admin] [--name "Jo"]   # a single-use join link
crane operators invites                           # links not used yet
crane operators revoke-invite <id>
```

When the factory was last served with `--public-url`, Crane prints the whole link, such as `https://crane.example.com/join#<token>`; otherwise it prints only the path, `/join#<token>`, to open at your dashboard's address.

## Reaching the dashboard from another machine

By default `crane serve` listens on `127.0.0.1` only, answers only to `localhost`, `127.0.0.1` and `[::1]`, and refuses changes sent from any other origin. Crane listens on loopback unless you tell it otherwise. There are three safe ways to use it from somewhere else. Before putting it on a public URL, read [the security model for public hosting](../security.md).

**Crane refuses to start exposed without sign-in and HTTPS.** `crane serve` and `crane start` refuse to start exposed (a `--host` other than loopback, or any `--public-url`) when no operator exists yet, and when there's no https `--public-url`, since passwords and session cookies would otherwise cross the network unencrypted. Use direct TLS or the HTTPS proxy below with that URL. `--allow-insecure-http` waives only the HTTPS requirement, with a warning, for a network you trust; an exposed factory still needs an operator.

### Option 1: an SSH tunnel

Nothing on the host changes. From your own machine:

```sh
ssh -L 4471:127.0.0.1:4471 you@your-host
```

Then open `http://localhost:4471`. If the host has operators, sign in as one; if it has none, the dashboard needs no sign-in, as on the host itself.

### Option 2: an EC2 instance behind HTTPS

Crane stays on `127.0.0.1` and a reverse proxy on the same instance terminates TLS for your domain.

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

4. In the instance's security group, open only 443, and 80 if your proxy uses it to get certificates. **Never open 4471.**
5. Invite teammates from the Operators page or with `crane operators invite`, and send them the link it prints.

### Option 3: serve HTTPS directly

Crane can terminate TLS itself, without a reverse proxy.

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
5. **Restart Crane after each certificate renewal**: certificates are read only at startup, with no live reloading. Arrange a restart after successful automated renewals too. Manual DNS challenges need manual renewal unless you switch to an automated DNS plugin.

## What happens

- Once the first operator exists, every API call needs a signed-in operator, from this machine too, except session status, sign-in, and checking and accepting an invite or reset link. The dashboard's pages and assets stay public so operators can reach sign-in and join.
- An invite link's token is in the URL fragment, which browsers never send to a server, and Crane keeps only its SHA-256 digest.
- A reset link works once within 24 hours; using it sets a new password and signs the operator out of their other devices.
- Every response tells browsers to run only the dashboard's own scripts and styles (a strict `Content-Security-Policy`), not to frame the dashboard or send its address to other sites, to keep it apart from other sites' windows and pages, and to turn off the camera, microphone, location and similar features. API responses are never cached. Over HTTPS, browsers also keep using HTTPS for a year (`Strict-Transport-Security`).

## Details

### What only admins can change

These settings are admin-only because each one makes the host run something: connecting and disconnecting repos, a repo's checks, which commands agents may run (allowing, stopping allowing, and choosing command access), agent models and effort, the default agent, crew members' roles, agents and on-call status, post-mortem settings, and storage retention.

Operators who aren't admins can still see all of them, and still start and schedule tasks, goals and maintenance runs, approve, send back and merge work, keep a blocked command blocked, and pause or resume the factory. The API answers 403 when they try to change an admin-only setting, and the dashboard hides or turns off those controls with a note such as "Only admins can change checks". Anyone running `crane` on the host counts as an admin, and so does the dashboard on this machine before the first operator exists.

### Passwords, roles and removal

When someone forgets their password, `crane operators reset-password <username>` prints a reset link that works once within 24 hours; using it sets a new password and signs them out of their other devices. On the host you can also set it directly with `--password-stdin` or `--generate`, which signs them out everywhere.

`crane operators role <username> admin|operator` changes a role, `crane operators sign-out <username>` signs someone out on every device, and `crane operators remove <username>` removes them with their devices and links. Crane always keeps at least one admin: the last one can't be demoted or removed.

### Sign-in status, devices and turning sign-in off

`crane auth status` says whether sign-in is set up, how many operators and admins there are, and how many devices are signed in. `crane auth devices [--operator <username>]` lists signed-in devices, and `crane auth sign-out <id>` or `--all` signs them out.

`crane auth off` removes every operator, invite and device, turning sign-in off. **A factory served on a public address then refuses every API call until you add an operator again.**

### What only the host can do

The dashboard can do everything here except three things, which only the host can do:

- **Add an operator with a password.** On the dashboard, operators join through invite links. A first-run setup page could be claimed by whoever reached it first.
- **Set another operator's password directly.** On the dashboard, admins make a reset link instead.
- **Turn sign-in off** (`crane auth off`). Doing it from a browser would leave the dashboard open to whoever can reach it.

## Related

- [Security model for public hosting](../security.md): the request pipeline, sessions, rate limits, proxies, certificates and a hardening checklist.
- [Getting started](getting-started.md): install Crane and run your first task.
- [Review and merge](reviewing.md): what operators do with finished work.
