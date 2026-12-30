# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in Simple CRM, please **do not** open a public GitHub issue.

Instead, report it privately via GitHub Security Advisories (**Security → Advisories → Report a vulnerability**) or email the maintainer directly. Please include steps to reproduce and any relevant request/response details.

## Self-Hosting Hardening Checklist

Simple CRM ships with strict security headers, CSRF checks, SSRF protections, fail-closed webhooks, client portal link expiration, and built-in authenticator-app 2FA. For a production photography studio deployment, we strongly recommend completing this checklist:

1. **Enable Two-Factor Authentication (2FA):**
   - Open **Settings → Security & 2FA** inside the app and enroll an authenticator app (1Password, Apple Passwords, Google Authenticator, or Authy). Store the 8 recovery codes offline.
   - Optionally place **Cloudflare Zero Trust Access** in front of `/app*`, `/login*`, `/signup*`, and `/api/auth/*`, and set `CF_ACCESS_TEAM_DOMAIN` + `CF_ACCESS_AUD` so the Worker verifies `Cf-Access-Jwt-Assertion` even on direct origin hits.
2. **Lock down Neon Auth:**
   - Keep `ALLOW_SIGNUP=false` (default) and disable public sign-up and `localhost` origins in Neon Auth once your studio owner account is created.
   - Enable session revocation on password reset in Neon Auth settings (`neon neon-auth config email-password update --revoke-sessions-on-password-reset`). It is off by default and set per branch. The app's own reset form also tries to end every session, but only this setting guarantees it, including for resets made directly against Neon Auth.
   - Configure a custom SMTP provider in Neon Auth so password reset codes come from your own domain. Resend users can follow [Neon's Resend SMTP guide](https://neon.com/docs/guides/resend).
3. **Separate runtime & migration database roles (and isolate demos):**
   - Create a restricted `crm_app` role (`SELECT, INSERT, UPDATE, DELETE` on `public` only) with Neon CLI 8.18+ and `neon roles create --name crm_app --access read_write`, verify it with `scripts/create-app-db-role.sql`, and use it for the Worker's `DATABASE_URL`. Keep `neondb_owner` solely for `npm run db:push`.
   - Roles created in the Neon Console, API, or MCP, by an older CLI, or without `--access read_write` belong to `neon_superuser` and can read and write every schema. If you created `crm_app` that way, recreate it using the steps in `scripts/create-app-db-role.sql`.
   - Upload Worker secrets with `npm run secrets:push` so the owner credential `DATABASE_URL_UNPOOLED` stays local. If an earlier upload put it on the Worker, remove it with `npx wrangler secret delete DATABASE_URL_UNPOOLED --name <CF_WORKER_NAME>`.
   - If you run a public demo, host it in a **separate Neon project** so demo credentials never share a project or owner password with production.
   - Never set `DEMO_EMAIL` / `DEMO_PASSWORD` on your live studio Worker.
4. **Use a dedicated encryption key:**
   - Generate a 32+ byte random `TOKEN_ENCRYPTION_KEY` (`openssl rand -base64 32`) separate from `NEON_AUTH_COOKIE_SECRET` for AES-256-GCM encryption of OAuth tokens, private iCal URLs, and 2FA secrets.
5. **Enable Cloudflare Turnstile & WAF Rate Limiting:**
   - Create a free Cloudflare Turnstile widget and set `TURNSTILE_SITE_KEY` + `TURNSTILE_SECRET_KEY` to protect `/login`, `/signup`, `/book/*`, and `/api/intake/*`.
   - Add a Cloudflare WAF Rate Limiting rule on `/api/auth/*`, `/api/book/*`, `/api/intake/*`, and `/api/c/*` to complement the built-in KV + per-isolate rate limiters.
6. **Configure scheduled encrypted off-site backups:**
   - Enable automated Neon snapshots **and** configure the included `.github/workflows/db-backup.yml` workflow with `BACKUP_DATABASE_URL`, `BACKUP_ENCRYPTION_KEY`, and a dedicated Cloudflare R2 / S3 bucket with retention lock enabled.
   - To decrypt a backup later:
     ```bash
     openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_ENCRYPTION_KEY -in crm-backup.sql.gz.enc | gunzip > restore.sql
     ```

## Recovering Account Access

- **Forgotten password:** Use **Forgot password?** on the sign-in page. Neon Auth emails a one-time code. Resetting the password signs out other devices and leaves 2FA enabled.
- **Suspicious sign-in:** Open **Settings → Security & 2FA** and change your password, which signs out all other devices. You can also sign out devices individually there.
- **Lost authenticator:** Sign in with one of your backup recovery codes, then turn 2FA off and set it up again.

### Lost both the authenticator and the recovery codes

There is no in-app bypass. The operator of the deployment can remove 2FA by running this in the Neon SQL Editor as the database owner:

```sql
DELETE FROM public.user_mfa
WHERE user_id = (SELECT id::text FROM neon_auth."user" WHERE email = 'owner@example.com');

-- End any existing sessions for that account.
DELETE FROM neon_auth.session
WHERE "userId" = (SELECT id FROM neon_auth."user" WHERE email = 'owner@example.com');
```

Then sign in and enroll a new authenticator.

### Do not delete and recreate the user

Each workspace is tied to its owner's Neon Auth user ID (`workspaces.owner_user_id`). Deleting that user and signing up again creates a new ID with no access to the workspace. Reset the password on the existing user instead.
