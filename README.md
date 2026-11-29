# owlmate-data

The OwlMate data layer. **This is the only service with database credentials.**
Every other service reads and writes data through its internal API. Part of the
OwlMate platform. See [divyajain987/owlmate](https://github.com/divyajain987/owlmate)
for the overall architecture.

- Node 22, Express 5, `pg` connection pool
- Stateless: scale horizontally by adding replicas. Size `PG_POOL_MAX × replicas` to
  stay under the database's connection limit (use Supabase's pooler on port 6543 in production).
- Never exposed to the internet: only reachable on the private network.

## Internal API (`/internal/v1`)

Every request needs a service token (see [Security](#security)).

| Method & path | Scope | Allowed callers | Notes |
|---|---|---|---|
| `GET /questions?grade&subject&chapter&limit` | `questions:read` | gateway | No answers or rubrics |
| `GET /questions/:id/full` | `questions:read_answers` | gateway | Includes answer + rubric, for grading |
| `PUT /questions` | `questions:write` | qbank | Bulk upsert, max 500 per call |
| `POST /attempts` | `attempts:write` | gateway | Student only. Updates mastery in the same transaction |
| `GET /students/:id/mastery` | `progress:read` | gateway | Self, parent of student, or admin |
| `GET /students/:id/attempts` | `progress:read` | gateway | Same access rule |
| `PUT /profiles/me` | `profiles:write` | gateway | Role always comes from the token |

`GET /healthz` (liveness) and `GET /readyz` (checks the database) need no token.

## Security

- Callers send `Authorization: Bearer <service JWT>`, signed ES256 with their own private key, valid 60 seconds.
- This service holds only the callers' **public** keys (`TRUSTED_SERVICE_KEYS`) and checks
  signature, `aud = data`, expiry and the issuer's allowlist in [`src/auth.ts`](src/auth.ts).
- End-user identity (`sub`, `role`) arrives inside the gateway's signed token, so it can't be
  forged by anyone without the gateway's private key. Row-level access rules use it.

## Run locally

```bash
npm install
cp .env.example .env   # fill in TRUSTED_SERVICE_KEYS (owlmate/scripts/gen-service-keys.mjs)
node --env-file=.env --import tsx src/index.ts
npm test
```

The schema comes from [owlmate-db](https://github.com/divyajain987/owlmate-db). Run its migrations first.

## Deploy

CI tests every PR and pushes `ghcr.io/divyajain987/owlmate-data:<sha>` on `main`.
Deploy the image (or this repo via `railway.json`) on the private network with the variables from `.env.example`.
