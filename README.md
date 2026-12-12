# agentS

agentS runs about 50 Vietnamese news Facebook Pages from one local machine. It collects news from configured
sources, drafts posts with Claude, and publishes through the official Meta Graph API. There is no per-post
approval step; each page is controlled by its own profile in `config/pages/`.

Status: requirement 01 (project foundation) is being built. See the roadmap below.

## Requirements

- Node.js 22 or newer
- npm
- Docker (for the local Postgres 16 database)

## Quick start

```sh
cp .env.example .env              # then fill in the secrets you need
docker compose up -d db           # local Postgres on ${POSTGRES_PORT:-5432}
npm ci
set -a; . ./.env; set +a          # db:migrate reads DATABASE_URL from the shell, not from .env
npm run db:migrate                # first run lists the applied migrations
npm run cli -- doctor             # checks config, database and migrations
```

`npm run cli -- doctor` loads `.env` itself. `npm run db:migrate` does not, which is why the quick start
sources `.env` first. A second `npm run db:migrate` prints `no pending migrations`.

## Meta Graph API

agentS talks to Facebook Pages through the Meta Graph API. The owner's Meta setup (Business Portfolio, System User,
token) and the `meta:*` commands are described in [docs/meta-graph.md](docs/meta-graph.md). The first check, once
`META_SYSTEM_USER_TOKEN` and `META_APP_SECRET` are in `.env`, is `npm run cli -- meta:pages`.

## Scripts

| Script               | What it does                                             |
| -------------------- | -------------------------------------------------------- |
| `npm run check`      | typecheck, lint and tests, in that order                 |
| `npm run typecheck`  | `tsc --noEmit`                                           |
| `npm run lint`       | `eslint .` (includes the module import boundaries)       |
| `npm run test`       | `vitest run`                                             |
| `npm run db:migrate` | apply pending SQL migrations to `DATABASE_URL`           |
| `npm run cli -- ...` | run the CLI: `doctor`, `meta:pages`, `meta:status`, `meta:insights`, `meta:post-test`, `help` |

## Documentation

Setup, configuration, database, logging, the LLM gateway, module rules and secrets are described in
[docs/foundation.md](docs/foundation.md).

## Roadmap

- 02: Meta Graph API client - list pages, schedule photo posts, read insights and comments.
- 03: news ingestion - per-page sources, extraction, dedupe and triage.
- 04: content pipeline - plan, write, render image, guard, review and schedule.
- 05: analytics feedback loop - metrics, experiments and a per-page playbook.
- 06: watchdog and daily digest - circuit breakers, spam moderation and audit sampling.
- 07: daily runner - one command for the whole day, safe to re-run and to catch up.
