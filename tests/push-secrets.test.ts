import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildSecretsUpload } from "../scripts/push-secrets.mjs";

describe("buildSecretsUpload", () => {
  it("leaves out DATABASE_URL_UNPOOLED and keeps other lines unchanged", () => {
    const { workerName, input } = buildSecretsUpload(
      [
        "DATABASE_URL=postgres://crm_app@example/neondb",
        "DATABASE_URL_UNPOOLED=postgres://owner@example/neondb",
        'APP_NAME="My Studio"',
        "CF_WORKER_NAME=my-crm",
      ].join("\r\n"),
      { env: {} },
    );
    assert.equal(workerName, "my-crm");
    assert.equal(
      input,
      ["DATABASE_URL=postgres://crm_app@example/neondb", 'APP_NAME="My Studio"', "CF_WORKER_NAME=my-crm"].join("\r\n"),
    );
  });

  it("strips exported and trailing assignments", () => {
    const { input } = buildSecretsUpload("A=1\n  export DATABASE_URL_UNPOOLED = postgres://owner", { env: {} });
    assert.equal(input, "A=1\n");
  });

  it("uses the same default Worker names as cloudflare.config.ts", () => {
    assert.equal(buildSecretsUpload("A=1", { env: {} }).workerName, "simple-crm");
    assert.equal(
      buildSecretsUpload("CF_WORKER_NAME=studio", { demo: true, env: {} }).workerName,
      "simple-crm-demo",
    );
    assert.equal(
      buildSecretsUpload("CF_DEMO_WORKER_NAME=demo", { demo: true, env: {} }).workerName,
      "demo",
    );
  });

  it("rejects a file with nothing to upload", () => {
    assert.throws(() => buildSecretsUpload("DATABASE_URL_UNPOOLED=x\n", { env: {} }), /No secrets/);
  });
});
