# Household Budget hosted sync (Cloudflare Worker)

This folder is the hosted service: a small Cloudflare Worker that stores encrypted changes and files
for households that sync between computers and phones, plus the public website in `site/`.
The design and API are in `../docs/hosted.md`.

- `src/index.js`: the Worker (API under `/v1/*`).
- `schema.sql`: the database tables (Cloudflare D1).
- `site/`: the website, served as static files.
- `test/`: tests that run on your computer without a Cloudflare account.

## Run the tests

```sh
cd cloud
npm install
node --test
```

## Try it locally

```sh
cd cloud
npx wrangler d1 execute DB --local --file schema.sql
echo 'KEY_WRAP_SECRET=any-long-random-string-for-local-use-only' > .dev.vars
npx wrangler dev --local --port 8787
```

Without `EMAIL_API_KEY`, emails (verify, reset, invite) are printed in the terminal with their links.

## Deploy (one-time setup)

You need a Cloudflare account (the free plan is enough to start) and an account with an email service
(the Worker uses Resend's HTTP API).

1. Sign in from this folder: `npx wrangler login`.
2. Create the database: `npx wrangler d1 create household-budget`. Copy the `database_id` it prints into
   `wrangler.toml` (replacing the zeros).
3. Create the file storage: `npx wrangler r2 bucket create household-budget-files`.
4. Create the tables: `npx wrangler d1 execute DB --remote --file schema.sql`.
5. Set the secrets (you are asked to paste each value):
   - `npx wrangler secret put KEY_WRAP_SECRET`: a long random string, for example the output of
     `openssl rand -base64 48`. Keep a copy in your password manager. **Never change or lose it**: it
     unlocks the household keys of every Recoverable household.
   - `npx wrangler secret put EMAIL_API_KEY`: your Resend API key.
6. In `wrangler.toml`, set `EMAIL_FROM` to an address on a domain you verified with Resend, and set
   `SITE_URL` to the site's public address (used in email links).
7. Deploy: `npx wrangler deploy`.
8. Custom domain: in the Cloudflare dashboard, open Workers & Pages, then this Worker, then
   Settings, then Domains & Routes, and add your domain (it must be on Cloudflare).

To update later, run `npx wrangler deploy` again. If `schema.sql` gains tables, run step 4 again
(it is safe to repeat).

## What the free plan limits mean

Numbers are Cloudflare's free plan as of this writing; check their pricing page for current values.

- **Workers: 100,000 requests a day.** Each sync check, upload or download is one request. A household
  with a few devices uses a few hundred to a few thousand a day, so this covers many households.
- **Workers: 10 ms of CPU per request.** The Worker mostly passes bytes along, which is well under this.
  Signing in and signing up hash the password (100,000 rounds), which is the heaviest step and can come
  close to or briefly go over the limit; Cloudflare allows short bursts. If sign-ins start failing with
  CPU errors, the Workers Paid plan (5 USD a month) removes the concern.
- **D1: 5 GB storage, 5 million rows read and 100,000 rows written a day.** D1 only holds accounts and
  the list of entries (not their contents), so it stays small.
- **R2: 10 GB storage, 1 million uploads and 10 million downloads a month, no charge for traffic.**
  This is where the encrypted data lives. Each household may use up to 2 GB, so the free 10 GB fits a
  handful of heavy households or many light ones. Past 10 GB, R2 charges per GB stored.
- **Cron triggers:** the Worker runs one small cleanup job daily (finishing interrupted deletions,
  removing expired links). This fits the free plan.

Limits the service enforces itself: 5 MB per change entry, 25 MB per file, 2 GB per household, and
sign-in and password-reset attempts are limited per email address and per network address.
