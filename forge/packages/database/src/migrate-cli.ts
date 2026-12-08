import { configureAppRole, migrate } from "./migrate.js";

const url = process.env.MIGRATE_DATABASE_URL;
if (!url) {
  console.error("MIGRATE_DATABASE_URL is required (an owner connection, not the forge_app role)");
  process.exit(2);
}
const result = await migrate(url);
console.error(
  `migrations applied: ${result.applied.join(", ") || "none"}; already applied: ${result.skipped.length}`,
);
if (process.env.FORGE_APP_DB_PASSWORD) {
  await configureAppRole(url, process.env.FORGE_APP_DB_PASSWORD);
  console.error("forge_app role can log in");
}
