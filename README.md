# Intesa

A small project management tool in the style of Linear, meant for one team of around eight developers who host it themselves. Workspaces contain projects, projects contain tasks (with one level of subtasks), and tasks carry a status, priority, due date, assignees, tags, blocking and related links, a status history and per-project custom fields. Sign-in is Google only (plus optional TOTP two-factor); there are no passwords.

What it deliberately does not do: no email or notifications, no comments or file attachments, no real-time updates (a second browser sees changes on its next fetch), no reordering of board cards on touch screens (drag and drop or Alt+ArrowUp/Down only), no billing, no audit log beyond task status history, and no sign-in methods other than Google. It is one service, one database, and has not been load tested beyond a few thousand tasks per workspace.

Stack: Bun, Hono, Kysely (SQLite by default, PostgreSQL supported), a TanStack Start single-page client built with Vite, Playwright for end-to-end tests.

## Quick start

Requires [Bun](https://bun.sh) 1.4 or newer.

```sh
bun install
DEV_LOGIN=true bun run dev
```

Settings can also live in files: copy `apps/api/.env.example` to `apps/api/.env` (and, only if the API is not on port 3000, `apps/web/.env.example` to `apps/web/.env`). Bun reads `apps/api/.env` automatically because the dev, start and test scripts run inside `apps/api`; variables set in the shell win over the file, and the dev script always sets `NODE_ENV=development`.

The web client is on <http://localhost:5173> and proxies `/api` to the API on port 3000. With `DEV_LOGIN=true` (and `NODE_ENV` not `production`) the login page offers an email-only sign-in that creates the account on the fly, so you do not need Google credentials to try it. The SQLite file is created at `data/intesa.db` in the repository root (git-ignored), whichever directory you start from.

To run the production build on one port:

```sh
bun run build
NODE_ENV=production PUBLIC_URL=http://localhost:3000 bun run start
```

## Configuration

All settings come from environment variables (see `apps/api/.env.example`; copy it to `apps/api/.env`, which Bun loads automatically, or set them in the shell).

| Variable                                   | Default                      | Meaning                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------ | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                                     | `3000`                       | HTTP port for the API and the built client.                                                                                                                                                                                                                                                                |
| `NODE_ENV`                                 | `production` when unset      | `development`, `production` or `test`. Anything other than `production` allows the dev login. In `development` the API does not serve the client (Vite does).                                                                                                                                              |
| `DATABASE_URL`                             | `<repo root>/data/intesa.db` | SQLite file path (the directory is created; a relative path is relative to the directory you start the process in), `:memory:`, or a `postgres://` URL.                                                                                                                                                    |
| `WEB_DIST`                                 | `apps/web/dist/client`       | Directory with the built web client.                                                                                                                                                                                                                                                                       |
| `PUBLIC_URL`                               | `http://localhost:$PORT`     | Public origin, used for the Google redirect URI. Session cookies get the `Secure` flag when `NODE_ENV=production` and this starts with `https://`. Browser requests that could be forged cross-site (form posts, uploads, body-less writes) must come from this origin, so open the app at this exact URL. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | unset                        | Both are required to enable Google sign-in.                                                                                                                                                                                                                                                                |
| `DEV_LOGIN`                                | unset                        | `true` enables `POST /api/auth/dev-login`. Ignored in production.                                                                                                                                                                                                                                          |
| `TEST_DATABASE_URL`                        | unset                        | Test only: run the API tests against this Postgres database.                                                                                                                                                                                                                                               |

## Google sign-in

1. In the [Google Cloud console](https://console.cloud.google.com/apis/credentials), create an OAuth client of type "Web application" (configure the consent screen first if asked).
2. Add the authorised redirect URI `${PUBLIC_URL}/api/auth/google/callback`, for example `https://pm.example.com/api/auth/google/callback`. It must match `PUBLIC_URL` exactly, including scheme and port.
3. Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `PUBLIC_URL` and restart.

Accounts are matched by Google account id, then by email. A workspace owner can add a member by email before that person has ever signed in; the placeholder account is linked on their first Google sign-in. Only verified Google emails are accepted.

Two-factor authentication (TOTP) is switched on per user in account settings. If someone loses their authenticator, an operator must clear it in the database:

```sql
UPDATE users SET totp_enabled = 0, totp_secret = NULL WHERE email = 'person@example.com';
```

## GitHub pull requests

Tasks can be linked to GitHub pull requests. A linked PR shows on the task, and an In progress card with one gets an "In PR" capsule. Each workspace can have one GitHub webhook, with its own URL and secret, and two things happen automatically, both recorded in the task's history as made by "GitHub":

- A PR whose title or description says `Fixes ELT-151` (also `Closes`, `Resolves`, `Links` and their other forms, followed by one or more task keys) is linked to those tasks of the workspace, and starts any of them in Backlog or Todo.
- When a linked PR closes, a task In progress moves to Review once none of its PRs is still open and at least one has been merged into the workspace's merge branch. PRs closed without merging, or merged into another branch, count neither way.

Nothing else changes a status: draft PRs and PRs closed without merging only change the PR's state, and a task someone has moved elsewhere is left there. A PR can also be linked by hand with its link or `owner/repo#482`: in the dialog when a task moves to In progress, from the task's Pull requests section, or with `intesa task start ELT-151 --pr acme/web#482`. Unlinking a PR from a task never changes its status, and the PR stays unlinked even if it still names the task; linking it by hand brings it back. Only the first 10 task keys in a PR are looked at.

Review and Complete cards with a merged PR also show where the task's code is: **In qa** (the merge branch) or **In main** (the production branch). A PR merged straight into the production branch counts at once. Any other PR counts once all its commits have reached the production branch. Rebasing gives a commit a new id, so with "Rebase and merge", or with `qa` rebased onto `main` before a release, the commits in `main` are never the ones that merged. So Intesa recognises a commit by its author, author date and message, which a rebase, a resolved conflict and a cherry-pick all keep:

- When a linked PR merges into a branch other than the production branch, Intesa asks GitHub for its commits and keeps their fingerprints. When the merge was a squash, it also keeps the commit the squash made.
- Every push to the production branch (a PR merging into it is one) lists the commits it brought in. Intesa keeps their fingerprints too, so a PR's commits may arrive over several pushes, in any order, even before the PR merged (a fix cherry-picked onto `main` first, say).
- A PR is marked In main once all its commits, or its squash commit, are there. A task shows "In main" once all its merged PRs are.

Nothing is guessed, so a mistake leaves a task "In qa", never the other way round. A PR GitHub could not list the commits of, at the merge or within its wait for a reply, is asked about again at the next push. This needs the GitHub token.

Some code cannot be recognised in `main`, and its task stays "In qa":

- commits squashed or reworded on the way to `main` (`rebase -i` on `qa`, or a `qa → main` PR merged with "Squash and merge"), or rebased with `--reset-author-date`;
- a PR with more than 250 commits, which is more than GitHub lists; the delivery reply names it;
- code that reached `main` before Intesa recognised commits this way.

For these, **Mark as in main** in the task's Pull requests section (or `intesa task edit ELT-151 --released`) marks the task's merged PRs as in the production branch, with the name of whoever did. It cannot be undone, and nothing the webhook hears later changes it. Reverts are not followed: code reverted after reaching `main` still shows "In main".

To set it up, a workspace owner:

1. Opens the workspace's Settings page and creates the webhook (or runs `intesa github create`). Intesa shows its payload URL (`<PUBLIC_URL>/api/webhooks/github/<id>`) and a secret, once. Creating it again gives it a new secret and keeps the URL.
2. In GitHub, adds a webhook to the organisation or repository with that URL, content type `application/json`, the secret, and the "Pull requests" and "Pushes" events. Deliveries with a missing or wrong signature are refused.
3. Sets the merge branch (default `qa`), the production branch (default `main`) and a GitHub token: a fine-grained token with read-only access to Pull requests and Contents, which Intesa uses to look a PR up when someone links one by hand, and to list a merged PR's commits and the commit its merge made. Without it, tasks stay "In qa". The token is never shown again.

GitHub's "Recent Deliveries" list for the webhook shows Intesa's reply to each event: the tasks it linked, unlinked and moved, keys it did not recognise, and after a merge or push into the production branch, the tasks whose code reached it (or which PRs' commits GitHub could not list, or not in time). Pushes to any other branch are ignored.

## PostgreSQL

Set `DATABASE_URL=postgres://user:password@host:5432/dbname`. Migrations run at startup. The `pg` driver is loaded only when a Postgres URL is used. Run Intesa with a role that may create tables in its schema; there is no separate migration command.

## Task artifacts

Task sheets include an Artifacts section before Subtasks and Relationships. Use
Upload artifacts or drop files onto the section. Each file can be up to 5 MiB;
supported extensions are `.html`, `.htm`, `.pdf`, `.md`, `.markdown`, `.doc`,
`.docx`, `.odt`, `.ods`, `.odp` and `.odg`. Files are stored in the database and
removed when their task is deleted. Access follows the task's workspace membership.

Markdown opens in an editable modal; Save artifact replaces the original file,
while Cancel discards edits. Other files open through a new-tab link (Word and
OpenDocument files may download when the browser has no viewer). Uploaded HTML is
sandboxed, with scripts, forms and external resource requests disabled.

## Command-line client

`intesa` is a `gh`-style command-line client for people and for AI agents: tasks, projects, members, tags, custom fields and artifacts, plus a full-screen board (`intesa board`). It talks to the same API as the web client.

**Install** (pick one):

- From npm (needs [Bun](https://bun.sh) 1.4+): `bun add -g intesa`, or `npx`/`bunx intesa` without installing. `npm install -g intesa` works too, but the board's terminal UI library may not install under npm on Node older than 26.4.
- In this repository: `bun link` inside `apps/cli` puts `intesa` on your PATH with no build step, or run it directly with `bun apps/cli/src/main.ts`.
- From a running server, which always serves the bundle that matches its version (needs Bun; Bun cannot run a URL directly, so download it first):

  ```sh
  curl -fsSL https://pm.example.com/cli/intesa.js -o intesa.js
  bun intesa.js --version
  ```

  `intesa board` also needs `@opentui/core` installed next to the file; every other command works as is.
- Standalone binaries (no Bun needed) for Windows x64, Linux x64 and arm64 and macOS arm64 are attached to the GitHub releases (tags `cli-v*`) as `.zip` / `.tar.xz`, together with `intesa.js` and `SHA256SUMS`. They are not code-signed. Windows SmartScreen warns on first run ("More info", then "Run anyway") and Defender scans the roughly 100 MB file once. On macOS, a browser download is quarantined: run `xattr -d com.apple.quarantine intesa` (downloading with `curl` avoids it). To avoid both, use the `intesa.js` channel.

**Sign in:**

```sh
intesa auth login --host https://pm.example.com     # shows a code and opens the approval page
intesa auth login --with-token < token.txt          # a token made with `intesa token create`
```

Scripts and CI can skip the login and set `INTESA_TOKEN` (and `INTESA_HOST`). Credentials go to the system keychain, or a `0600` file in the config directory when there is none. A `.intesa.json` in a directory (the nearest one upwards wins) pins defaults for that checkout, for example `{"host": "https://pm.example.com", "workspace": "acme", "project": "WEB"}`; flags and `INTESA_*` variables override it.

**For agents.** Every command takes `--json` (optionally `--fields a,b`); stdout carries only data and stderr everything else. Nothing prompts when stdin is not a terminal, or with `--yes` or `CI` set: missing input is an error that names the flag, and destructive commands need `--yes`. `--dry-run` shows what a mutation would send. Exit codes: `0` ok, `1` unexpected or network error, `2` usage, `3` cancelled, `4` not signed in, `5` not found, `6` conflict, `7` forbidden, `8` rejected input. `intesa schema` prints every command, argument, flag and output field as JSON, and `intesa mcp` serves the same commands as tools over MCP (`claude mcp add intesa -- intesa mcp`).

**Agent skill.** `skills/intesa` is an [Agent Skills](https://agentskills.io) skill that teaches coding agents (Claude Code, Cursor, Codex and others) to use the CLI. Install it into any repository with:

```sh
npx skills add ELT-Global/intesa --skill intesa
```

It is generated from the command registry (`bun run --cwd apps/cli skill`); a test fails when it is stale.

**Building it** (maintainers). In `apps/cli`, `bun run build` writes the single-file bundle to `dist/intesa.js`, and `bun run build:bin [--target windows-x64|linux-x64|linux-arm64|darwin-arm64]` compiles standalone binaries to `dist/intesa-<target>`. Building a binary for another platform needs every native OpenTUI library installed first (`bun install --os="*" --cpu="*"`); the release workflow avoids that by building each target on its own platform. To release, set the version in `apps/cli/package.json` and push a tag `cli-v<version>`. The Docker image builds the bundle into the web root, so a deployed server serves it at `/cli/intesa.js`.

## Tests

```sh
bun run test          # API and CLI tests on in-memory SQLite
bun run test:pg       # the same suites on Postgres; set TEST_DATABASE_URL first
bun run test:e2e      # Playwright against the production build
bun run typecheck
bun run lint
```

`test:pg` runs the API suite, then the CLI suite. Both drop and recreate the schema `intesa_test` in the database you point it at, for example
`TEST_DATABASE_URL=postgres://postgres:intesa@localhost:55432/intesa bun run test:pg`.

## Docker

```sh
docker build -f Dockerfile.coolify -t intesa .
docker run -d --name intesa --init -p 5580:5580 -v intesa-data:/data \
  -e PUBLIC_URL=https://pm.example.com \
  -e GOOGLE_CLIENT_ID=... -e GOOGLE_CLIENT_SECRET=... \
  intesa
```

The image runs as an unprivileged user, keeps the SQLite database in the `/data` volume (`DATABASE_URL=/data/intesa.db`) and listens on port 5580 (`PORT`) and has a health check on `/api/health`, which also checks the database connection. One container serves both the API (`/api/*`) and the built client. The API is bundled into a single file, so the image holds only the Bun runtime, that file and the built client. Terminate TLS in front of it (a reverse proxy); the app itself speaks plain HTTP.

Things to know when running the container:

- It runs in production mode, where the dev login is disabled, so Google sign-in must be configured (`PUBLIC_URL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`) or nobody can sign in. The first person to sign in has no workspace yet and creates one.
- Use `--init` so signals reach the server and it can shut down cleanly: it closes the database and exits within about 8 seconds, inside Docker's default 10-second stop timeout.
- With a bind mount instead of a named volume (`-v /srv/intesa:/data`), the directory must be writable by the image's `bun` user (uid 1000): `chown 1000:1000 /srv/intesa`, or run with `--user` set to the directory's owner.

## Deploy on Coolify

Two ways; the Docker Compose one is the simpler.

**Docker Compose build pack (uses `coolify.compose.yaml`)**

1. In Coolify: New Resource, choose the Git repository, set the build pack to Docker Compose (Base Directory `/`, compose file `/coolify.compose.yaml`).
2. Create a Google OAuth client first (see "Google sign-in") and set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in the resource's Environment Variables. Both are required (nobody can sign in without them); mark them runtime only by unticking "Available at Buildtime".
3. Optionally set a domain for the `intesa` service (Configuration, Domains). If you leave it, Coolify generates one. Set `PUBLIC_URL` in the resource's Environment Variables to that domain's full `https://` URL (for example `https://intesa.eltglobal.xyz`). If you change the domain later, update `PUBLIC_URL` and redeploy.
4. In the Google console, add the authorised redirect URI `<the service URL>/api/auth/google/callback` (for example `https://pm.example.com/api/auth/google/callback`). If you let Coolify generate the domain, deploy once, copy the domain from the Configuration page, register the URI, then try signing in.
5. Deploy. The first person to sign in creates a workspace.

To use PostgreSQL instead of SQLite, uncomment the `postgres` service, the `depends_on` block and the `intesa-pg` volume in `coolify.compose.yaml`, and replace the `DATABASE_URL` line of the `intesa` service with `DATABASE_URL=postgres://intesa:${SERVICE_PASSWORD_POSTGRES}@postgres:5432/intesa` (Coolify generates the password and uses it for both services, so no manual URL is needed).

**Dockerfile build pack**

Choose Dockerfile as the build pack, with Dockerfile location `/Dockerfile.coolify`, and set: port exposed `5580`, health check path `/api/health` (HTTP, port 5580), and a persistent storage mount at `/data`. Add the environment variables from the table above: `PUBLIC_URL` (the full `https://` URL of the domain you assign), `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and optionally `DATABASE_URL`. `NODE_ENV`, `PORT` and the default `DATABASE_URL=/data/intesa.db` are already set in the image.

**Backups.** With SQLite, everything lives in the `intesa-data` volume (`intesa.db` plus `-wal` and `-shm` files), and Coolify does not back up volumes for you. Copying the live files can capture a half-written state; make a consistent copy first, then back up that file:

```sh
docker exec <container> bun -e "new (require('bun:sqlite').Database)('/data/intesa.db').run(\"VACUUM INTO '/data/backup.db'\")"
```

(`docker volume ls` shows the volume name, which Coolify prefixes with the resource id.) With PostgreSQL, use Coolify's database backups or `pg_dump`.

## Logging

The server logs startup and shutdown, and requests only when they fail: a response with status 500 or above produces one JSON error line with method, path (no query string), status and duration. There are no access logs, and request bodies, headers and cookies are never logged.

## Deploys and shutdown

On SIGTERM (a redeploy) or Ctrl+C the server shuts down gracefully within 8 seconds: `/api/health` answers 503, chat sockets are closed as a "service restart" so browsers reconnect to the new container, in-flight requests finish, link previews still being fetched get a moment, buffered chat read positions are written, and SQLite folds its write-ahead log into `intesa.db` before the database closes. Browsers keep chat messages that could not be sent and resend them once reconnected; the server ignores a resend of a message it already has. Keep `init: true` and a stop grace period of at least 10 seconds so the signal reaches the server and it has time to finish.

## Layout

- `apps/api`: Hono API, Kysely migrations, auth, tests (`apps/api/test`).
- `apps/web`: the single-page client.
- `apps/cli`: the `intesa` command-line client.
- `skills/intesa`: the agent skill for the CLI, generated by `apps/cli/scripts/skill.ts`.
- `e2e`: Playwright tests.
