import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "@astrojs/cloudflare/entrypoints/server" with { type: "cf-worker" };

// `--mode demo` deploys the public demo (Neon `demo` branch); anything else is the studio.
export default defineConfig(({ mode }) => {
	const isDemo = mode === "demo";
	return {
		worker: {
			name: isDemo ? "simple-crm-demo" : "simple-crm",
			domains: [isDemo ? "crm-demo.dylanmhowell.com" : "book.dylanmhowell.com"],
			compatibilityDate: "2026-12-10",
			compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
			entrypoint,
			env: {
				ASSETS: bindings.assets(),
				// Existing namespace created for Astro sessions
				SESSION: bindings.kv({ id: "37af97173dc04b52986df4430e22364b" }),
				IMAGES: bindings.images(),
			},
			observability: {
				enabled: true,
			},
		},
	};
});
