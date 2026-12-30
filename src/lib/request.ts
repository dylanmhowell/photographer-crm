import type { APIContext, AstroGlobal } from "astro";
import { eq } from "drizzle-orm";
import { createDb, getDatabaseUrl } from "../db";
import { workspaces } from "../db/schema";
import { getNeonSessionUser } from "./auth";
import { seedDemoWorkspaceData } from "./demo";
import { isDemoUserEmail, readAppBrand, readEnv, type AppEnv } from "./env";
import { isMfaSatisfiedForUser } from "./mfa";
import type { RateLimitKvLike } from "./security";
import { ensureWorkspaceForUser } from "./workspace";

type Ctx = APIContext | AstroGlobal;

type CloudflareRuntimeEnv = Partial<AppEnv> & {
  SESSION?: RateLimitKvLike;
};

let cfEnvPromise: Promise<CloudflareRuntimeEnv> | null = null;
const verifiedDemoWorkspaces = new Set<string>();

export function getCloudflareRuntimeEnv(): Promise<CloudflareRuntimeEnv> {
  // Astro 6 + Cloudflare: use cloudflare:workers env when available.
  // Local `astro dev` falls back to import.meta.env / process.env via readEnv().
  if (!cfEnvPromise) {
    cfEnvPromise = import(/* @vite-ignore */ "cloudflare:workers")
      .then((mod) => {
        const env = (mod as unknown as { env?: CloudflareRuntimeEnv }).env;
        return env && typeof env === "object" ? env : {};
      })
      .catch(() => ({}));
  }
  return cfEnvPromise;
}

export async function getAppBrand() {
  return readAppBrand(await getCloudflareRuntimeEnv());
}

export async function getAppContext(_ctx: Ctx) {
  const cfEnv = await getCloudflareRuntimeEnv();
  const env = readEnv(cfEnv);
  const db = createDb(getDatabaseUrl(env));
  const kv: RateLimitKvLike | null =
    cfEnv.SESSION &&
    typeof cfEnv.SESSION.get === "function" &&
    typeof cfEnv.SESSION.put === "function"
      ? cfEnv.SESSION
      : null;
  return { env, db, kv };
}

export async function requirePhotographer(ctx: Ctx) {
  const app = await getAppContext(ctx);
  const user = await getNeonSessionUser(ctx, app.env);

  if (!user) {
    return { ...app, user: null, workspace: null, mfaPending: false as const };
  }

  const mfa = await isMfaSatisfiedForUser(ctx, app.db, app.env, user.id);
  if (mfa.enabled && !mfa.verified) {
    return { ...app, user: null, workspace: null, mfaPending: true as const };
  }

  let workspace = await ensureWorkspaceForUser(app.db, user, app.env);
  if (!workspace) {
    return { ...app, user, workspace: null, mfaPending: false as const };
  }

  const isDemo = isDemoUserEmail(user.email, app.env);
  if (isDemo && !verifiedDemoWorkspaces.has(workspace.id)) {
    const updated = await seedDemoWorkspaceData(
      app.db,
      workspace.id,
      app.env.DEMO_STUDIO_NAME,
    );
    if (updated) {
      workspace =
        (await app.db.query.workspaces.findFirst({
          where: eq(workspaces.id, workspace.id),
        })) ?? workspace;
    }
    verifiedDemoWorkspaces.add(workspace.id);
  }

  if ("locals" in ctx && ctx.locals && typeof ctx.locals === "object") {
    (ctx.locals as { isDemoSession?: boolean }).isDemoSession = isDemo;
  }

  return {
    ...app,
    user,
    workspace,
    mfaPending: false as const,
  };
}

export async function requirePhotographerOrRedirect(astro: AstroGlobal) {
  const ctx = await requirePhotographer(astro);
  if (ctx.mfaPending) {
    return { redirected: true as const, response: astro.redirect("/login/mfa") };
  }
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
