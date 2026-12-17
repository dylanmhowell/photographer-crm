import type { APIRoute } from "astro";
import { proxyNeonAuthRequest } from "../../../lib/auth";
import { getAppContext } from "../../../lib/request";

export const ALL: APIRoute = async (context) => {
  const { env } = await getAppContext(context);
  const path = context.params.all;
  const segments = typeof path === "string" ? path.split("/") : path;
  return proxyNeonAuthRequest(context.request, segments, env);
};
