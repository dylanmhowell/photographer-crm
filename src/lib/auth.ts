import { AsyncLocalStorage } from "node:async_hooks";
import {
  createAuthServer,
  handleAuthProxyRequest,
  type CookieOptions,
  type NeonAuthServer,
  type RequestContext,
} from "@neon/auth/server";
import type { APIContext, AstroGlobal } from "astro";
import type { AppEnv } from "./env";

type AstroLike = Pick<APIContext, "request" | "cookies" | "url"> | AstroGlobal;

const authContext = new AsyncLocalStorage<RequestContext>();

function createAstroRequestContext(astro: AstroLike, appUrl: string): RequestContext {
  const trustedOrigin = new URL(appUrl).origin;
  return {
    getCookies: () => astro.request.headers.get("cookie") ?? "",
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

export function createNeonAuth(env: AppEnv): NeonAuthServer {
  return createAuthServer({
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
}

export async function withNeonAuthContext<T>(
  astro: AstroLike,
  env: AppEnv,
  fn: (auth: NeonAuthServer) => Promise<T>,
): Promise<T> {
  const auth = createNeonAuth(env);
  return authContext.run(createAstroRequestContext(astro, env.APP_URL), () =>
    fn(auth),
  );
}

export function proxyNeonAuthRequest(
  request: Request,
  pathSegments: string[] | undefined,
  env: AppEnv,
): Promise<Response> {
  const path = (pathSegments ?? []).join("/");
  return handleAuthProxyRequest({
    request,
    path,
    baseUrl: env.NEON_AUTH_BASE_URL,
    cookieSecret: env.NEON_AUTH_COOKIE_SECRET,
    sameSite: "lax",
  });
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
