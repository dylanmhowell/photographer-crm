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

1. `neon deploy` for Postgres + Neon Auth on your branch.
2. Cloudflare Pages/Workers: deploy this Astro app (`npm run build`).
3. Set secrets / vars from `.env.local` (including `NEON_AUTH_COOKIE_SECRET`, `APP_URL`), optional PayPal + Resend, `CRON_SECRET`.
4. Schedule a daily HTTP cron (e.g. Cloudflare Cron Job or external) to:

```http
GET /api/cron/daily
Authorization: Bearer <CRON_SECRET>
```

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

- **Resend** — set `RESEND_API_KEY` for questionnaire + final-payment emails (daily cron).
- **Twilio** — set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_FROM_NUMBER` (E.164). When configured, the same cron also texts clients who have a phone on the job. Without Twilio, SMS is skipped (no error).

## Contributing

This is a collaborative project for photographers (many of us are still learning to code).  

**Start here → [CONTRIBUTING.md](./CONTRIBUTING.md)**  

It covers how to report bugs, suggest features, fork the repo, open a pull request, and our [Code of Conduct](./CODE_OF_CONDUCT.md).  

Default branch is **`main`**. Changes land via pull request so we can review and roll back safely.

## License

MIT — free for photographers to self-host and adapt.
