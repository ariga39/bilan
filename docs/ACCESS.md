# Cloudflare Access and hostname split for `bilan`

`bilan-web` is the only browser-facing surface. It must be reachable only
through a custom HTTPS hostname protected by Cloudflare Access (Zero Trust).

`bilan-ingest` accepts shipper uploads and signed GitHub App webhooks on
its own HTTPS hostname (for example `ingest.example.com`). It has zero
read/UI routes and must never share the dashboard hostname.

## Shipped configuration

`workers/web/wrangler.toml` sets:

```toml
workers_dev = false
preview_urls = false
```

It declares only the shared D1 database and Workers Assets. It has no upstream
API key bindings and no write routes. Do not add `OPENROUTER_API_KEY`,
`DEEPSEEK_API_KEY`, or `INGEST_PRODUCERS_JSON` to this Worker.

`workers/ingest/wrangler.toml` sets `workers_dev = false`,
`preview_urls = false`, Cron triggers, and the D1 binding. It accepts two POST routes.
All other methods and paths return 404.

## Hostname and route split

- **Dashboard/read hostname** (for example `bilan.example.com`):
  route it exclusively to `bilan-web`. Protect the whole hostname, including
  `/api/v1/*`, with a Cloudflare Access self-hosted application.
- **Ingest hostname** (for example `ingest.example.com`): route it exclusively
  to `bilan-ingest`. Allow only the HTTPS endpoints described below. Keep the
  dashboard Access application and all read routes on the dashboard hostname.
- Never attach the dashboard hostname to `bilan-ingest`, and never attach the
  ingest hostname to `bilan-web`. Do not create a hostname that serves both.

## Access application before the dashboard custom domain

Create the Access policy **before** attaching the dashboard custom domain to
`bilan-web`. Attaching the hostname first can briefly expose the dashboard
without an Access application.

1. In Cloudflare Zero Trust, create a self-hosted Access application for the
   exact dashboard hostname (for example `bilan.example.com`), covering all
   paths including `/api/*`.
2. Add a restricted Allow policy scoped to the operator's email address, email
   domain, or Access group. Do not create a Bypass policy for the dashboard or
   its API routes.
3. Set a short session duration appropriate for a personal dashboard and leave
   one-time PIN or the chosen identity provider as the only login path.
4. Only after the Access application and policy exist, attach that exact
   hostname as a custom domain for `bilan-web`.
5. Keep DNS proxied through Cloudflare so Access intercepts the hostname.

If the dashboard hostname is already attached without Access, remove the custom
domain or disable the route until the Access application is in place.

Access is not a substitute for application authorization: every `bilan-web`
API route is still read-only, and the Worker still has no write route or
upstream/ingest secret.

## Ingest hostname setup

1. Attach a separate custom HTTPS hostname to `bilan-ingest`; do not reuse the
   dashboard hostname.
2. Permit `POST /api/v1/ingest` for shippers. The scoped Bearer token maps to
   one logical `producer_id` and explicit `(source, kind)` scopes. Store only
   SHA-256 token hashes in `INGEST_PRODUCERS_JSON`.
3. When GitHub sync is enabled, also permit `POST /api/v1/webhooks/github`.
   Configure this HTTPS URL in the GitHub App. The Worker verifies
   `X-Hub-Signature-256` using HMAC-SHA256 over the raw request body with
   `GITHUB_WEBHOOK_SECRET` and enforces the owner and installation allowlist.
4. Keep both endpoints outside the Access login flow. Store all shipper
   and GitHub credentials only on `bilan-ingest`.
5. Do not attach any dashboard/read route or UI asset to this hostname.

## Verification

Immediately after attaching the dashboard custom domain, verify from an
unauthenticated client that Access is already enforcing the policy:

```sh
curl -sS -D - -o /dev/null https://bilan.example.com/
curl -sS -D - -o /dev/null https://bilan.example.com/api/v1/overview
```

Both requests must redirect to the Access login flow (typically a `302` with a
`location` on `*.cloudflareaccess.com`). They must not return the dashboard
HTML, a `200`, or balance JSON. If any request succeeds anonymously, remove the
custom domain until the Access application and policy are corrected.

After authenticating, `/api/v1/overview` should return JSON and `/` should
return the dashboard.

Also verify the split boundaries:

- `https://bilan.example.com/api/v1/ingest` returns 404, including `POST`.
- `https://ingest.example.com/` returns 404.
- `https://ingest.example.com/api/v1/overview` returns 404.
- `POST https://ingest.example.com/api/v1/ingest` without a Bearer token returns
  401; with a valid scoped token the same route accepts a valid envelope.
- An unsigned `POST https://ingest.example.com/api/v1/webhooks/github` returns
  401. A correctly signed GitHub App ping returns 200.
- No `workers.dev` or preview hostname bypasses Access or exposes ingest.
- `bilan-ingest` has no custom route for the dashboard hostname.
- Secrets exist only on `bilan-ingest` (`wrangler secret list` for each
  Worker).

## Credential handling in pull adapters

Both credentialed upstream requests send `Authorization: Bearer <key>` and
set `redirect: "manual"`. The Worker never follows a redirect, and every non-2xx
status (including 3xx) is treated as a pull failure, so a Bearer header cannot
be forwarded to another host. Pull errors are recorded as bounded summaries
such as `OpenRouter request failed (HTTP 502)`; raw response bodies and keys are
not written to D1.
