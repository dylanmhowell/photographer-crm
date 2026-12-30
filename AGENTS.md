## Development

When starting the dev server, use background mode:

```
astro dev --background
```

Manage the background server with `astro dev stop`, `astro dev status`, and `astro dev logs`.

## Deployment

Deployment settings live in gitignored env files so this repo stays safe to fork and self-host (`cloudflare.config.ts` reads them automatically):

- **Studio (live):** `.env.local` — `CF_WORKER_NAME` (default `simple-crm`), `CF_DOMAIN` (optional custom domain), `CF_SESSION_KV_ID` (optional KV namespace ID), plus Neon `production` branch URLs and app secrets. Deploy with `npm run deploy`.
- **Public demo (optional):** `.env.demo` — `CF_DEMO_WORKER_NAME` (default `simple-crm-demo`), `CF_DEMO_DOMAIN` (optional), `CF_DEMO_SESSION_KV_ID` (optional), plus Neon `demo` branch URLs and `DEMO_*` secrets. Deploy with `npm run deploy:demo`. Never enable `DEMO_*` secrets on the studio Worker.

### Setting up a new self-hosted deployment

If `.env.local` is not configured yet:

1. Run `neon init -y --services postgres,auth` and `neon deploy` to provision Postgres + Neon Auth and pull connection strings into `.env.local`.
2. Add `CF_WORKER_NAME`, optional `CF_DOMAIN`, generated `NEON_AUTH_COOKIE_SECRET` and `CRON_SECRET`, and `APP_URL` / `PUBLIC_APP_URL` to `.env.local` (see `.env.example`).
3. Push the schema (`npm run db:push`), deploy (`npm run deploy`), upload secrets (`npm run secrets:push`, which keeps the owner credential `DATABASE_URL_UNPOOLED` off the Worker), and trust the deployed URL in Neon Auth (`neon neon-auth domain add <APP_URL>`).

### Deploying after merging a PR into `main`

Always deploy the studio Worker (and the demo Worker if `.env.demo` is present) after merging a PR into `main`, unless the user explicitly asks to skip deploying:

1. Sync local `main` with `origin/main` (`git checkout main`, then `git pull --ff-only origin main`).
2. If the PR modified `src/db/schema.ts` or `drizzle/`, apply schema changes first (`npm run db:push`, and `npm run db:push:demo` if `.env.demo` exists).
3. Build and deploy the studio (`npm run deploy`), then the demo (`npm run deploy:demo` if `.env.demo` exists). Run them one after the other; they share the build output directory.
4. Verify the deploy(s) succeed and share the deployed commit and live URL(s).

## Documentation

Full documentation: https://docs.astro.build

Consult these guides before working on related tasks:

- [Adding pages, dynamic routes, or middleware](https://docs.astro.build/en/guides/routing/)
- [Working with Astro components](https://docs.astro.build/en/basics/astro-components/)
- [Using React, Vue, Svelte, or other framework components](https://docs.astro.build/en/guides/framework-components/)
- [Adding or managing content](https://docs.astro.build/en/guides/content-collections/)
- [Adding styles or using Tailwind](https://docs.astro.build/en/guides/styling/)
- [Supporting multiple languages](https://docs.astro.build/en/guides/internationalization/)
