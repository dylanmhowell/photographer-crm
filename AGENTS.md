## Development

When starting the dev server, use background mode:

```
astro dev --background
```

Manage the background server with `astro dev stop`, `astro dev status`, and `astro dev logs`.

## Deployment

There are two Cloudflare Workers built from the same code, each with its own Neon branch and secrets:

| Worker | URL | Neon branch | Deploy |
|---|---|---|---|
| `simple-crm` (studio, live) | `https://book.dylanmhowell.com` | `production` | `npm run deploy` |
| `simple-crm-demo` (public demo, fake data) | `https://crm-demo.dylanmhowell.com` | `demo` | `npm run deploy:demo` |

Always deploy both Workers after merging a PR into `main` (unless the user explicitly asks to skip deploying):

1. Sync local `main` with `origin/main` (`git checkout main`, then `git pull --ff-only origin main`).
2. If the PR modified `src/db/schema.ts` or `drizzle/`, apply schema changes to both Neon branches first (`npm run db:push`, then `npm run db:push:demo`).
3. Build and deploy the studio (`npm run deploy`), then the demo (`npm run deploy:demo`). Run them one after the other; they share the build output directory.
4. Verify both deploys succeed and share the deployed commit and live URLs.

`npm run deploy:demo` and `npm run db:push:demo` read the gitignored `.env.demo` (demo branch connection strings and demo Worker secrets). Never enable `DEMO_*` secrets on the studio Worker.

## Documentation

Full documentation: https://docs.astro.build

Consult these guides before working on related tasks:

- [Adding pages, dynamic routes, or middleware](https://docs.astro.build/en/guides/routing/)
- [Working with Astro components](https://docs.astro.build/en/basics/astro-components/)
- [Using React, Vue, Svelte, or other framework components](https://docs.astro.build/en/guides/framework-components/)
- [Adding or managing content](https://docs.astro.build/en/guides/content-collections/)
- [Adding styles or using Tailwind](https://docs.astro.build/en/guides/styling/)
- [Supporting multiple languages](https://docs.astro.build/en/guides/internationalization/)
