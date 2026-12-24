import { AsyncLocalStorage } from "node:async_hooks";
import {
  createAuthServer,
  type CookieOptions,
  type NeonAuthServer,
  type RequestContext,
} from "@neon/auth/server";
import type { APIContext, AstroGlobal } from "astro";
import type { AppEnv } from "./env";

type AstroLike = Pick<APIContext, "request" | "cookies" | "url"> | AstroGlobal;

const authContext = new AsyncLocalStorage<RequestContext>();

function parseRequestCookies(cookieHeader: string): Map<string, string> {
  const cookies = new Map<string, string>();
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(";")) {
    const eqIndex = part.indexOf("=");
    if (eqIndex === -1) continue;
    const name = part.slice(0, eqIndex).trim();
    const value = part.slice(eqIndex + 1).trim();
    if (name) cookies.set(name, value);
  }
  return cookies;
}

function createAstroRequestContext(astro: AstroLike, appUrl: string): RequestContext {
  const trustedOrigin = new URL(appUrl).origin;
  // Track cookies mutated via setCookie during this request so subsequent calls
  // within the same withNeonAuthContext block (e.g. signIn -> getSession / signOut)
  // immediately see newly minted or cleared session cookies.
  const cookieMap = parseRequestCookies(astro.request.headers.get("cookie") ?? "");
  return {
    getCookies: () =>
      Array.from(cookieMap.entries())
        .map(([name, value]) => `${name}=${value}`)
        .join("; "),
    setCookie: (name, value, options: CookieOptions) => {
      astro.cookies.set(name, value, {
        path: options.path,
        domain: options.domain,
        expires: options.expires,
        maxAge: options.maxAge,
        httpOnly: options.httpOnly,
        secure: options.secure,
        sameSite: options.sameSite,
      });
      const isDeletion =
        value === "" ||
        options.maxAge === 0 ||
        (options.expires !== undefined && options.expires.getTime() <= Date.now());
      if (isDeletion) {
        cookieMap.delete(name);
      } else {
        cookieMap.set(name, encodeURIComponent(value));
      }
    },
    getHeader: (name) => astro.request.headers.get(name),
    getOrigin: () => {
      const origin = astro.request.headers.get("origin");
      if (origin && origin === trustedOrigin) return origin;
      const requestOrigin = new URL(astro.request.url).origin;
      return requestOrigin === trustedOrigin ? requestOrigin : trustedOrigin;
    },
    getFramework: () => "astro",
  };
}

const authServerCache = new Map<string, NeonAuthServer>();

function getOrCreateNeonAuth(env: AppEnv): NeonAuthServer {
  const key = `${env.NEON_AUTH_BASE_URL}::${env.NEON_AUTH_COOKIE_SECRET}`;
  let server = authServerCache.get(key);
  if (!server) {
    if (authServerCache.size >= 8) {
      authServerCache.clear();
    }
    server = createAuthServer({
      baseUrl: env.NEON_AUTH_BASE_URL,
      cookieSecret: env.NEON_AUTH_COOKIE_SECRET,
      sameSite: "lax",
      context: () => {
        const ctx = authContext.getStore();
        if (!ctx) {
          throw new Error("Neon Auth request context is missing");
        }
        return ctx;
      },
    });
    authServerCache.set(key, server);
  }
  return server;
}

export async function withNeonAuthContext<T>(
  astro: AstroLike,
  env: AppEnv,
  fn: (auth: NeonAuthServer) => Promise<T>,
): Promise<T> {
  const auth = getOrCreateNeonAuth(env);
  return authContext.run(createAstroRequestContext(astro, env.APP_URL), () =>
    fn(auth),
  );
}

/** Fast local check to avoid a remote Neon Auth getSession() call on anonymous requests. */
export function hasAuthSessionCookie(cookieHeader: string | null): boolean {
  if (!cookieHeader) return false;
  return /(?:^|;\s*)(?:__Secure-|__Host-)?(?:neon[-_]?auth|better-auth)[^=]*=/i.test(
    cookieHeader,
  );
}

export type AuthUser = {
  id: string;
  name: string;
  email: string;
  image?: string | null;
};

export async function getNeonSessionUser(
  astro: AstroLike,
  env: AppEnv,
): Promise<AuthUser | null> {
  if (!hasAuthSessionCookie(astro.request.headers.get("cookie"))) {
    return null;
  }
  return withNeonAuthContext(astro, env, async (auth) => {
    const result = await auth.getSession();
    const data = (result as { data?: { user?: AuthUser | null } | null })?.data;
    const user = data?.user;
    if (!user?.id) return null;
    return {
      id: user.id,
      name: user.name || user.email,
      email: user.email,
      image: user.image,
    };
  });
}
