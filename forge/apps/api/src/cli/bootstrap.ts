import { loadConfig, providerMode } from "@forge/platform";
import { bootstrapTenant } from "./bootstrap-lib.js";

function required(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`${name} is required`);
    process.exit(2);
  }
  return v;
}

const config = loadConfig();
const password = required("FORGE_OWNER_PASSWORD");
if (password.length < 12) {
  console.error("FORGE_OWNER_PASSWORD must be at least 12 characters");
  process.exit(2);
}
const result = await bootstrapTenant({
  ownerUrl: required("MIGRATE_DATABASE_URL"),
  appUrl: config.DATABASE_URL,
  appPassword: process.env.FORGE_APP_DB_PASSWORD,
  tenantSlug: process.env.FORGE_TENANT_SLUG ?? "default",
  tenantName: process.env.FORGE_TENANT_NAME ?? "FORGE",
  ownerEmail: required("FORGE_OWNER_EMAIL"),
  ownerName: process.env.FORGE_OWNER_NAME ?? "Owner",
  ownerPassword: password,
  providerMode: providerMode(config),
  demoRepositoryDir: process.env.FORGE_DEMO_REPO_DIR || undefined,
});
console.error(
  [
    `migrations applied: ${result.migrationsApplied.join(", ") || "none"}`,
    `tenant: ${result.tenantId}`,
    `owner: ${result.createdOwner ? "created" : "already existed"}`,
    `demo project: ${result.demoProjectId ?? "not requested"}`,
  ].join("\n"),
);
