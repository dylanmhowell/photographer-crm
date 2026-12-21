import { config } from "dotenv";
import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "@astrojs/cloudflare/entrypoints/server" with { type: "cf-worker" };

// `--mode demo` deploys the public demo (Neon `demo` branch); anything else is the studio.
export default defineConfig(({ mode }) => {
	const isDemo = mode === "demo";
	if (isDemo) {
		config({ path: ".env.demo" });
	}
	config({ path: ".env.local" });
	config();

	const workerName = isDemo
		? process.env.CF_DEMO_WORKER_NAME || "simple-crm-demo"
		: process.env.CF_WORKER_NAME || "simple-crm";
	const domain = isDemo
		? process.env.CF_DEMO_DOMAIN || ""
		: process.env.CF_DOMAIN || "";
	const sessionKvId = isDemo
		? process.env.CF_DEMO_SESSION_KV_ID || process.env.CF_SESSION_KV_ID
		: process.env.CF_SESSION_KV_ID;

	return {
		worker: {
			name: workerName,
			...(domain ? { domains: [domain] } : {}),
			compatibilityDate: "2026-12-10",
			compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
			entrypoint,
			env: {
				ASSETS: bindings.assets(),
				SESSION: sessionKvId ? bindings.kv({ id: sessionKvId }) : bindings.kv(),
				IMAGES: bindings.images(),
			},
			observability: {
				enabled: true,
			},
		},
	};
});
