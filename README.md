<img src="assets/icon.svg" width="64" height="64" alt="">

# Simple CRM

Open-source photography CRM for **weddings and portraits**: proposals, e-sign contracts, PayPal, questionnaires, calendar, and simple income forecasting.

Built for **Astro + Cloudflare + Neon**.

## What it does

- Create jobs from **packages** (payment schedules baked in)
- Client portal: sign contract, pay retainer / pay-in-full / final balance
- Photographer counter-sign
- Calendar: booked vs open proposals
- Income chart: received vs expected
- Daily automations: questionnaire + final-payment reminders

### Seeded packages

| Package | Schedule |
|---------|----------|
| Wedding Photography | $1,500 retainer, balance due 30 days before |
| Portrait Session (Basic) | Payment in full on booking |
| Extended Family Session | 50% retainer, balance due 7 days before |

## Quick start (local)

1. Sign in to Neon and link this repo:

```bash
npm i -g neon@latest
neon init -y --org-id <org> --project-id <project> --branch production --services postgres,auth
neon deploy
```

2. Add app-only vars to `.env.local` (Neon pulls DB + Auth URLs for you):

```bash
# NEON_AUTH_COOKIE_SECRET, APP_URL / PUBLIC_APP_URL, CRON_SECRET
```

3. Push the app schema:

```bash
npm install
npm run db:push
```

4. Run the app:

```bash
npm run dev
```

Open [http://localhost:4321](http://localhost:4321), create an account, and you’ll get a workspace with the three default packages.

## Deploy (Cloudflare + Neon)

1. **Create your Neon database & auth branch:**
   ```bash
   npm i -g neon@latest
   neon init -y --services postgres,auth
   neon deploy
   npm run db:push
   ```
2. **Configure Cloudflare deployment vars in `.env.local`** (gitignored — see `.env.example`):
   - `CF_WORKER_NAME` — your Cloudflare Worker name (default: `simple-crm`)
   - `CF_DOMAIN` — optional custom domain on Cloudflare DNS (e.g. `book.yourstudio.com`); leave blank to deploy to `*.workers.dev`
   - `CF_SESSION_KV_ID` — optional existing KV namespace ID for Astro sessions (leave blank to auto-provision)
   - App secrets: `NEON_AUTH_COOKIE_SECRET`, `APP_URL`, `PUBLIC_APP_URL`, `CRON_SECRET`, plus optional PayPal, Resend, SignWell, Twilio, and Google Calendar keys.
3. **Build, deploy, and upload secrets:**
   ```bash
   npm run deploy
   npm run secrets:push
   ```
   `npm run secrets:push` uploads `.env.local` to your Worker but keeps the owner migration credential `DATABASE_URL_UNPOOLED` local. For production, switch `DATABASE_URL` to a restricted `crm_app` role first (see `scripts/create-app-db-role.sql`).
4. **Trust your deployed URL in Neon Auth:**
   ```bash
   neon neon-auth domain add https://book.yourstudio.com
   ```
5. **Schedule a daily HTTP cron** (Cloudflare Cron Trigger or external) to:

```http
POST /api/cron/daily
Authorization: Bearer <CRON_SECRET>
```

(`GET /api/cron/daily` with the same `Authorization` header is also supported for backwards compatibility.)

### Set up with an AI coding agent

If you're using an AI coding assistant (Cursor, Claude Code, Codex, etc.), clone the repo and paste this prompt:

> Set up this Simple CRM repo for my own photography studio on Neon + Cloudflare Workers.
> My studio domain is `book.yourstudio.com` (or use `*.workers.dev` if I don't have one yet).
> Walk me through signing into Neon and Cloudflare if needed, create `.env.local` from `.env.example` with `CF_WORKER_NAME`, `CF_DOMAIN`, and generated `NEON_AUTH_COOKIE_SECRET` / `CRON_SECRET`, push the schema (`npm run db:push`), deploy the Worker (`npm run deploy`), upload secrets (`npm run secrets:push`), and add the domain to Neon Auth trusted domains.

## Custom domain

Each self-hosted deployment can run on your own studio subdomain (for example `book.yourstudio.com` or `portal.yourstudio.com`) with no code changes:

1. **Attach the Custom Domain in Cloudflare** (your domain’s DNS must be on Cloudflare):
   - Set `CF_DOMAIN=book.yourstudio.com` in `.env.local` and deploy with `npm run deploy` — or add it in the Cloudflare dashboard under **Workers & Pages → your Worker → Settings → Domains & Routes → Add → Custom Domain**.
   - Cloudflare automatically creates the DNS record and provisions SSL.
2. **Update Worker environment variables:**
   - Set `APP_URL` and `PUBLIC_APP_URL` to `https://book.yourstudio.com` in your Cloudflare Worker settings (or via `npx cf workers secrets bulk-edit`).
3. **Add the domain to Neon Auth:**
   - Run `neon neon-auth domain add https://book.yourstudio.com` (or add it under **Neon Console → Auth → Trusted Domains**) so login and session cookies work on the custom domain.
4. **Update external callbacks (if enabled):**
   - **Google Calendar OAuth:** add `https://book.yourstudio.com/api/google/callback` as an authorized redirect URI.
   - **Webhooks (SignWell / Resend / Gallery):** update webhook URLs to `https://book.yourstudio.com/api/webhooks/...`.

### Running a public demo alongside your studio

To share a demo without exposing your real studio, deploy a second Worker from the same code with its own Neon branch:

1. Create a long-lived branch (`neon branches create --name demo --parent production`) and exempt it from the auto-expiry in `neon.ts`.
2. Pull its connection strings into a gitignored `.env.demo` (`neon env pull --branch demo --file .env.demo -s postgres,auth`), then add `NEON_AUTH_COOKIE_SECRET`, `APP_URL`, `PUBLIC_APP_URL`, and the `DEMO_*` vars. Leave Resend, Twilio, and live PayPal keys out; keep `PAYPAL_MODE=sandbox` and `SIGNWELL_TEST_MODE=true`.
3. `cloudflare.config.ts` switches Worker name and domain on `--mode demo`. Deploy with `npm run deploy:demo`, upload secrets with `npm run secrets:push:demo`, and trust the demo domain on the branch (`neon neon-auth domain add https://crm-demo.yourstudio.com --branch demo`).
4. Keep `DEMO_*` unset on your studio Worker so the demo card never appears on your real login page.

## Security & Multi-Studio Accounts

### Single-owner mode (default)

By default, Simple CRM runs in **single-owner mode**:

- When the database has no workspace yet, `/signup` is open so you can create your studio owner account.
- As soon as the first studio workspace exists, `/signup`, `/api/auth/sign-up`, and Neon Auth's `/api/auth/sign-up/*` proxy endpoints are automatically closed, and the "Create an account" link is hidden on `/login`.
- Any extra Neon Auth user without an existing workspace is also blocked from provisioning a second workspace.

### Enabling multi-studio accounts

If you intentionally want to allow multiple photographer studios to register on the same deployment, disable single-owner mode by setting:

```env
ALLOW_SIGNUP=true
```

in `.env.local` (for local development) or in your Cloudflare Workers environment variables, then redeploy.

> **Important before enabling `ALLOW_SIGNUP=true`:** Integrations (`RESEND_API_KEY`, `TWILIO_*`, `PAYPAL_*`, `SIGNWELL_API_KEY`) are currently configured via global environment variables and shared across workspaces. Only enable multi-studio sign-up for trusted studios, or wait until per-workspace encrypted credentials are implemented.

### Sharing a live demo workspace (one-click demo login)

If you want friends or evaluators to try a pre-populated dashboard without opening public sign-ups (and without exposing your real studio workspace), set a dedicated demo login in `.env.local` or Cloudflare Workers environment variables:

```env
DEMO_EMAIL=demo@example.com
DEMO_PASSWORD=choose-a-strong-password-8-plus-chars
# Optional studio name override (defaults to "Cedar & Light Photography")
DEMO_STUDIO_NAME="Cedar & Light Photography"
```

- `/login` displays a **"Try the live demo"** card with a one-click **Open demo dashboard** button (`POST /api/auth/demo-login`). The demo password stays strictly server-side and is never exposed in HTML.
- On the first click, the server automatically bootstraps the dedicated demo account, provisions its own isolated workspace (while keeping public `/signup` closed), and seeds sample clients, booked weddings/portraits, an interactive wedding proposal, income history, and a delivered gallery.
- To disable demo access later without removing the secrets, set `DEMO_LOGIN_ENABLED=false` (or remove `DEMO_EMAIL` / `DEMO_PASSWORD`).
- **Always use a dedicated demo email**, never your real studio owner email. Keep `PAYPAL_MODE=sandbox` and `SIGNWELL_TEST_MODE=true` while demo login is enabled.

### Built-in security protections & deployment recommendations

- **Two-Factor Authentication (TOTP 2FA) & Security Dashboard** — Enable authenticator-app 2FA (1Password, Apple Passwords, Google Authenticator, Authy) under **Settings → Security & 2FA**. QR codes are generated locally on the server (no third-party QR APIs), 8 single-use recovery codes are provided, TOTP codes enforce replay protection, and sign-ins from unrecognized IPs/browsers automatically email a security alert when Resend is configured.
- **Password & Session Management** — Change your password and sign out other devices under **Settings → Security & 2FA**, or use **Forgot password?** on `/login` to reset it with an emailed code. Changing or resetting a password signs out other devices and emails a confirmation when Resend is configured. These controls are disabled for the shared demo account. See [SECURITY.md](./SECURITY.md#recovering-account-access) for recovery steps.
- **Cloudflare Zero Trust Access (optional)** — You can also place Cloudflare Access in front of `/app*` and `/login*` and set `CF_ACCESS_TEAM_DOMAIN` + `CF_ACCESS_AUD` so the Worker verifies `Cf-Access-Jwt-Assertion` JWTs directly.
- **Security headers & CSRF** — `src/middleware.ts` enforces same-origin checks (`Origin`, `Sec-Fetch-Site`, and `Referer`) on state-changing requests and sets `Content-Security-Policy` (with `upgrade-insecure-requests`), `Cross-Origin-Opener-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, HSTS on HTTPS, and `Cache-Control: no-store` + `X-Robots-Tag: noindex, nofollow` on `/app/*`, `/login*`, `/c/*`, `/book/*`, and `/api/*`.
- **Encryption at rest** — Set a dedicated 32+ char `TOKEN_ENCRYPTION_KEY` (independent of `NEON_AUTH_COOKIE_SECRET`) to encrypt Google OAuth refresh tokens, private iCal feed URLs, and 2FA TOTP secrets with domain-separated AES-256-GCM keys.
- **Bot protection & distributed edge rate limiting** — Set `TURNSTILE_SITE_KEY` + `TURNSTILE_SECRET_KEY` to protect `/login`, `/signup`, `/book/*`, and `/api/intake/*` with Cloudflare Turnstile (with optional `INTAKE_WEBHOOK_SECRET` for Zapier/Make JSON webhooks). High-risk routes combine per-isolate limits with Cloudflare KV (`SESSION`) distributed rate limiting; pair with a Cloudflare WAF Rate Limiting rule on `/api/auth/*`, `/api/book/*`, `/api/intake/*`, and `/api/c/*`.
- **Client portal link expiration & contract copies** — Client portal links automatically expire 90 days after job completion (configurable per job, or immediately revocable via **Regenerate link** / **Expire now**). Clients automatically receive an emailed HTML copy of their signed contract when they sign and again when counter-signed.
- **Least-privilege DB role & encrypted backups** — Create a non-owner `crm_app` Postgres role for production with `neon roles create --name crm_app --access read_write` and verify it with `scripts/create-app-db-role.sql`, host any public demo in a separate Neon project, and configure `.github/workflows/db-backup.yml` for daily AES-256 encrypted backups to Cloudflare R2 / S3. See [SECURITY.md](./SECURITY.md) for the full self-hosting checklist.
- **PayPal & Webhook verification** — PayPal capture strictly verifies job ownership, `providerOrderId`, `COMPLETED` status, `USD` currency, and exact amount. `/api/webhooks/signwell`, `/api/webhooks/resend`, `/api/webhooks/gallery`, and `/api/cron/daily` all **fail closed** when their secrets are unset.

## PayPal

Set `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, and `PAYPAL_MODE=sandbox|live`. Until then, photographers can **Mark paid** on a job for offline/invoice payments.

## SignWell (e-sign)

Optional. When unset, clients still sign by typing their name.

1. Create a free [SignWell](https://www.signwell.com) account → **Settings → API** → copy the API key into `SIGNWELL_API_KEY`.
2. Keep `SIGNWELL_TEST_MODE=true` while testing (docs aren’t billable or legally binding).
3. In SignWell, add a webhook pointing at `https://YOUR_APP_URL/api/webhooks/signwell`, then set `SIGNWELL_WEBHOOK_ID` to that webhook’s id (HMAC verification).
4. Set **Contact email** under Settings — that’s the photographer counter-signer on dual-party contracts.

The client portal shows **Sign with SignWell**; after the client signs, the job page offers your counter-signature. Typed-name signing remains as a fallback.

## Email & SMS

- **Resend** — set `RESEND_API_KEY` (and `EMAIL_FROM`, e.g. `Your Studio <booking@mail.yourdomain.com>`) for proposal emails (**Email proposal** on any job page) plus questionnaire, final-payment, and gallery-delivery emails. Client emails automatically set `reply_to` to your studio's **Contact email** from Settings (or `EMAIL_REPLY_TO` as a fallback), and studio notifications set `reply_to` to the client's email.
  - **Open & click tracking (optional):** In Resend → **Domains** → enable **Open Tracking** and **Click Tracking** on your verified domain, then add a webhook under **Webhooks** pointing at `https://YOUR_APP_URL/api/webhooks/resend` (subscribe to `email.delivered`, `email.opened`, `email.clicked`, `email.bounced`) and copy its signing secret (`whsec_...`) into `RESEND_WEBHOOK_SECRET`.
- **Proposal tracking** — client visits and interactions on `/c/<token>` (page views, scrolling to the contract, clicking SignWell / PayPal / typed-name fallback, signing, paying, and submitting questionnaires) are tracked automatically and shown under **Proposal activity** on each job page. Studio owner previews and link-preview bots are excluded.
- **Twilio** — set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_FROM_NUMBER` (E.164). When configured, automations and gallery delivery also text clients who have a phone on the job. Without Twilio, SMS is skipped (no error).

## Final image galleries (Pic-Time & other providers)

Each job has a **Final image gallery** section that works with any HTTPS gallery provider (**Pic-Time**, **Pixieset**, **ShootProof**, **CloudSpot**, **SmugMug**, **Pass Gallery**, **Google Drive**, **Dropbox**, or custom studio domains):

- Paste any gallery URL (auto-detects provider and optionally fetches the `og:image` cover photo), plus optional access password, download PIN, expiration date, and personal note.
- Optionally **require full payment** before unlocking the link and credentials on the client portal.
- Track when the client clicks through from the portal, and customize the delivery email/SMS copy under **Settings → Message templates**.
- **Pic-Time / Zapier automation (optional):** Pic-Time does not offer a public REST API, so you can connect Pic-Time's Zapier integration (or Make / custom scripts for any provider) to `POST /api/webhooks/gallery` using `Authorization: Bearer <GALLERY_WEBHOOK_SECRET>`. See **Settings → Gallery delivery** for the payload example.

## Contributing

This is a collaborative project for photographers (many of us are still learning to code).  

**Start here → [CONTRIBUTING.md](./CONTRIBUTING.md)**  

It covers how to report bugs, suggest features, fork the repo, open a pull request, and our [Code of Conduct](./CODE_OF_CONDUCT.md).  

Default branch is **`main`**. Changes land via pull request so we can review and roll back safely.

## License

MIT — free for photographers to self-host and adapt.
