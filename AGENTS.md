## Development

When starting the dev server, use background mode:

```
astro dev --background
```

Manage the background server with `astro dev stop`, `astro dev status`, and `astro dev logs`.

## Deployment

Always deploy production (`simple-crm` on Cloudflare Workers) after merging a PR into `main` (unless the user explicitly asks to skip deploying):

1. Sync local `main` with `origin/main` (`git checkout main`, then `git pull --ff-only origin main`).
2. If the PR modified `src/db/schema.ts` or `drizzle/`, apply schema changes to Neon first (`npm run db:push`).
3. Build and deploy the Worker (`npm run build`, then `npx cf deploy --prebuilt`).
4. Verify the deploy succeeds and share the deployed commit and live URL (`https://simple-crm.dylan-c0a.workers.dev`).

## Documentation

Full documentation: https://docs.astro.build

Consult these guides before working on related tasks:

- [Adding pages, dynamic routes, or middleware](https://docs.astro.build/en/guides/routing/)
- [Working with Astro components](https://docs.astro.build/en/basics/astro-components/)
- [Using React, Vue, Svelte, or other framework components](https://docs.astro.build/en/guides/framework-components/)
- [Adding or managing content](https://docs.astro.build/en/guides/content-collections/)
- [Adding styles or using Tailwind](https://docs.astro.build/en/guides/styling/)
- [Supporting multiple languages](https://docs.astro.build/en/guides/internationalization/)
