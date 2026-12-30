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
   - Enable session revocation on password reset in Neon Auth settings.
3. **Separate runtime & migration database roles (and isolate demos):**
   - Run `scripts/create-app-db-role.sql` to grant a restricted `crm_app` role (`SELECT, INSERT, UPDATE, DELETE` only) and use it for the Worker's `DATABASE_URL`. Keep `neondb_owner` solely for `npm run db:push`.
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
