import type { APIContext, AstroGlobal } from "astro";
import { createDb, getDatabaseUrl } from "../db";
import { getNeonSessionUser } from "./auth";
import { isDemoUserEmail, readEnv, type AppEnv } from "./env";
import { ensureWorkspaceForUser } from "./workspace";

type Ctx = APIContext | AstroGlobal;

async function runtimeEnv(): Promise<Partial<AppEnv>> {
  // Astro 6 + Cloudflare: use cloudflare:workers env when available.
  // Local `astro dev` falls back to import.meta.env / process.env via readEnv().
  try {
    const mod = await import(/* @vite-ignore */ "cloudflare:workers");
    const env = (mod as unknown as { env?: Record<string, string | undefined> }).env;
    if (env && typeof env === "object") {
      return env as Partial<AppEnv>;
    }
  } catch {
    // Not running inside a Workers runtime.
  }
  return {};
}

export async function getAppContext(ctx: Ctx) {
  const env = readEnv(await runtimeEnv());
  const db = createDb(getDatabaseUrl(env));
  return { env, db };
}

export async function requirePhotographer(ctx: Ctx) {
  const app = await getAppContext(ctx);
  const user = await getNeonSessionUser(ctx, app.env);

  if (!user) {
    return { ...app, user: null, workspace: null, session: null } as const;
  }

  const workspace = await ensureWorkspaceForUser(app.db, user, app.env);
  if (!workspace) {
    return { ...app, user, workspace: null, session: { user } } as const;
  }

  if ("locals" in ctx && ctx.locals && typeof ctx.locals === "object") {
    (ctx.locals as { isDemoSession?: boolean }).isDemoSession = isDemoUserEmail(
      user.email,
      app.env,
    );
  }

  return {
    ...app,
    user,
    workspace,
    session: { user },
  } as const;
}

export async function requirePhotographerOrRedirect(astro: AstroGlobal) {
  const ctx = await requirePhotographer(astro);
  if (!ctx.user) {
    return { redirected: true as const, response: astro.redirect("/login") };
  }
  if (!ctx.workspace) {
    return {
      redirected: true as const,
      response: astro.redirect("/login?error=unauthorized_workspace"),
    };
  }
  return { redirected: false as const, ...ctx };
}
