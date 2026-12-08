import { mkdirSync } from "node:fs";
import { newId } from "@forge/contracts";
import {
  configureAppRole,
  createDb,
  eq,
  migrate,
  projectMembers,
  projects,
  routingPolicies,
  sql,
  tenants,
  users,
  withTenant,
} from "@forge/database";
import {
  DEFAULT_ROUTING,
  SCRIPTED_ROUTING,
  seedReferenceData,
  seedRoutingPolicies,
} from "@forge/intelligence";
import { seedWorkforce } from "@forge/agent-runtime";
import { hashPassword } from "../auth/password.js";
import { writeDemoRepository } from "./demo-repo.js";

export interface BootstrapOptions {
  /** Owner connection (runs migrations and writes platform reference data). */
  ownerUrl: string;
  /** forge_app connection (everything tenant-scoped goes through row-level security). */
  appUrl: string;
  /** When set, the forge_app role is given this password and allowed to log in. */
  appPassword?: string;
  tenantSlug: string;
  tenantName: string;
  ownerEmail: string;
  ownerName: string;
  ownerPassword: string;
  /** "live" seeds the Claude routing policies; "scripted" seeds the labelled demo provider. */
  providerMode: "live" | "scripted";
  /** When set, a demo project backed by a local git repository is created in this directory. */
  demoRepositoryDir?: string;
  skipMigrations?: boolean;
}

export interface BootstrapResult {
  tenantId: string;
  ownerUserId: string;
  createdOwner: boolean;
  demoProjectId: string | null;
  migrationsApplied: string[];
}

/** Idempotent: re-running it leaves existing tenants, users, agents and policies alone. */
export async function bootstrapTenant(o: BootstrapOptions): Promise<BootstrapResult> {
  const migrationsApplied = o.skipMigrations ? [] : (await migrate(o.ownerUrl)).applied;
  if (o.appPassword) await configureAppRole(o.ownerUrl, o.appPassword);

  const owner = createDb(o.ownerUrl, { max: 2, applicationName: "forge-bootstrap" });
  const app = createDb(o.appUrl, { max: 2, applicationName: "forge-bootstrap" });
  try {
    await seedReferenceData(owner.db);
    const existingTenant = await owner.db
      .select({ id: tenants.id })
      .from(tenants)
      .where(eq(tenants.slug, o.tenantSlug));
    const tenantId = existingTenant[0]?.id ?? newId();
    if (!existingTenant[0])
      await owner.db.insert(tenants).values({ id: tenantId, slug: o.tenantSlug, name: o.tenantName });

    const { ownerUserId, createdOwner, hasPolicies } = await withTenant(app.db, { tenantId }, async (tx) => {
      const found = await tx
        .select({ id: users.id })
        .from(users)
        .where(sql`lower(${users.email}) = lower(${o.ownerEmail})`);
      let id = found[0]?.id;
      if (!id) {
        id = newId();
        await tx.insert(users).values({
          id,
          tenantId,
          email: o.ownerEmail,
          name: o.ownerName,
          role: "owner",
          passwordHash: await hashPassword(o.ownerPassword),
        });
      }
      const policies = await tx.select({ id: routingPolicies.id }).from(routingPolicies).limit(1);
      return { ownerUserId: id, createdOwner: !found[0], hasPolicies: policies.length > 0 };
    });
    if (!hasPolicies)
      await seedRoutingPolicies(
        app.db,
        tenantId,
        o.providerMode === "live" ? DEFAULT_ROUTING : SCRIPTED_ROUTING,
        "bootstrap",
      );
    await seedWorkforce(app.db, tenantId);

    let demoProjectId: string | null = null;
    if (o.demoRepositoryDir) {
      mkdirSync(o.demoRepositoryDir, { recursive: true });
      const repo = writeDemoRepository(o.demoRepositoryDir);
      demoProjectId = await withTenant(app.db, { tenantId, userId: ownerUserId }, async (tx) => {
        const existing = await tx
          .select({ id: projects.id })
          .from(projects)
          .where(eq(projects.slug, "ledger-service"));
        if (existing[0]) return existing[0].id;
        const id = newId();
        await tx.insert(projects).values({
          id,
          tenantId,
          slug: "ledger-service",
          name: "Ledger service (demo)",
          description: "Demo repository with a quadratic summary function. Ask FORGE to make it linear.",
          repositoryUrl: `file://${repo.path}`,
          runtimeStack: ["node"],
          riskTier: "moderate",
          monthlyBudgetUsd: 50,
          dataClassification: "internal",
          testCommand: "node --test",
          sensitivePaths: ["src/auth/**"],
        });
        await tx
          .insert(projectMembers)
          .values({ tenantId, projectId: id, userId: ownerUserId, role: "owner" });
        return id;
      });
    }
    return { tenantId, ownerUserId, createdOwner, demoProjectId, migrationsApplied };
  } finally {
    await owner.close();
    await app.close();
  }
}
