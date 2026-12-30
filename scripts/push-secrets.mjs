import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "dotenv";

// Local-only migration credential (database owner). The Worker never reads it.
const LOCAL_ONLY_KEYS = ["DATABASE_URL_UNPOOLED"];

/**
 * Builds the `wrangler secret bulk` input for an env file, leaving out local-only keys.
 * The remaining lines are passed through unchanged so Wrangler parses them as before.
 */
export function buildSecretsUpload(envText, { demo = false, env = process.env } = {}) {
  const vars = parse(envText);
  const workerName = demo
    ? env.CF_DEMO_WORKER_NAME || vars.CF_DEMO_WORKER_NAME || "simple-crm-demo"
    : env.CF_WORKER_NAME || vars.CF_WORKER_NAME || "simple-crm";

  const localOnly = new RegExp(
    `^[ \\t]*(?:export[ \\t]+)?(?:${LOCAL_ONLY_KEYS.join("|")})[ \\t]*[=:].*(?:\\r?\\n|$)`,
    "gm",
  );
  const input = envText.replace(localOnly, "");

  const remaining = Object.keys(parse(input));
  const leaked = remaining.filter((key) => LOCAL_ONLY_KEYS.includes(key));
  if (leaked.length > 0) throw new Error(`Could not strip ${leaked.join(", ")} from the env file`);
  if (remaining.length === 0) throw new Error("No secrets found in the env file");

  return { workerName, input };
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const demo = process.argv.includes("--demo");
  const file = demo ? ".env.demo" : ".env.local";
  try {
    const { workerName, input } = buildSecretsUpload(fs.readFileSync(file, "utf8"), { demo });
    console.log(`Uploading ${file} to ${workerName} without ${LOCAL_ONLY_KEYS.join(", ")}`);
    const wranglerPkg = createRequire(import.meta.url).resolve("wrangler/package.json");
    const wrangler = path.join(path.dirname(wranglerPkg), "bin", "wrangler.js");
    const result = spawnSync(process.execPath, [wrangler, "secret", "bulk", "--name", workerName], {
      input,
      stdio: ["pipe", "inherit", "inherit"],
    });
    if (result.error) throw result.error;
    process.exit(result.status ?? 1);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
