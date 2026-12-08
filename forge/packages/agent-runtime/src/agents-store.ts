import { createHash } from "node:crypto";
import { AgentDefinitionInput, newId, type AgentDefinition, type UserRole } from "@forge/contracts";
import {
  agents,
  agentVersions,
  and,
  desc,
  eq,
  recordEvent,
  withTenant,
  type Database,
  type TenantTx,
} from "@forge/database";
import { assertPermissionChangeAllowed } from "@forge/policy";
import { DEFAULT_WORKFORCE } from "./catalog.js";

function toDefinition(
  row: typeof agents.$inferSelect,
  version: typeof agentVersions.$inferSelect,
): AgentDefinition {
  const def = AgentDefinitionInput.parse(version.definition);
  return {
    ...def,
    id: row.id,
    tenantId: row.tenantId,
    version: version.version,
    status: row.status as AgentDefinition["status"],
    createdAt: version.createdAt.toISOString(),
  };
}

export async function loadAgent(
  tx: TenantTx,
  slugOrId: string,
  version?: number,
): Promise<AgentDefinition | null> {
  const [row] = await tx
    .select()
    .from(agents)
    .where(slugOrId.match(/^[0-9A-Z]{26}$/) ? eq(agents.id, slugOrId) : eq(agents.slug, slugOrId))
    .limit(1);
  if (!row) return null;
  const [v] = await tx
    .select()
    .from(agentVersions)
    .where(and(eq(agentVersions.agentId, row.id), eq(agentVersions.version, version ?? row.currentVersion)))
    .limit(1);
  return v ? toDefinition(row, v) : null;
}

export async function listAgents(tx: TenantTx): Promise<AgentDefinition[]> {
  const rows = await tx.select().from(agents).orderBy(agents.department, agents.slug);
  const out: AgentDefinition[] = [];
  for (const r of rows) {
    const [v] = await tx
      .select()
      .from(agentVersions)
      .where(and(eq(agentVersions.agentId, r.id), eq(agentVersions.version, r.currentVersion)))
      .limit(1);
    if (v) out.push(toDefinition(r, v));
  }
  return out;
}

export async function agentVersionHistory(tx: TenantTx, agentId: string) {
  return tx
    .select()
    .from(agentVersions)
    .where(eq(agentVersions.agentId, agentId))
    .orderBy(desc(agentVersions.version));
}

/**
 * Creates an agent or a new immutable version of one. Raising an agent's permission level is a
 * protected action: an agent can never do it for itself, and a human must make the change.
 */
export async function saveAgentVersion(
  tx: TenantTx,
  tenantId: string,
  input: AgentDefinitionInput,
  actor: { type: "user" | "agent" | "system"; id: string; name?: string; role?: UserRole },
): Promise<AgentDefinition> {
  const def = AgentDefinitionInput.parse(input);
  const promptHash = createHash("sha256").update(def.systemInstructions).digest("hex");
  const [existing] = await tx.select().from(agents).where(eq(agents.slug, def.slug)).limit(1);
  if (!existing) {
    const id = newId();
    await tx.insert(agents).values({
      id,
      tenantId,
      slug: def.slug,
      name: def.name,
      role: def.role,
      department: def.department,
      currentVersion: 1,
      permissionLevel: def.permissionLevel,
    });
    await tx.insert(agentVersions).values({
      id: newId(),
      tenantId,
      agentId: id,
      version: 1,
      definition: def as unknown as Record<string, unknown>,
      promptHash,
      createdBy: actor.id,
    });
    return (await loadAgent(tx, id))!;
  }
  const current = await loadAgent(tx, existing.id);
  const widened =
    current &&
    (current.permissionLevel !== def.permissionLevel ||
      def.allowedTools.some((t) => !current.allowedTools.includes(t)) ||
      current.deniedTools.some((t) => !def.deniedTools.includes(t)) ||
      current.maxDataClassification !== def.maxDataClassification);
  if (widened) {
    assertPermissionChangeAllowed({
      actorType: actor.type,
      actorRole: actor.role,
      from: current.permissionLevel,
      to: def.permissionLevel,
    });
  }
  const version = existing.currentVersion + 1;
  await tx.insert(agentVersions).values({
    id: newId(),
    tenantId,
    agentId: existing.id,
    version,
    definition: def as unknown as Record<string, unknown>,
    promptHash,
    createdBy: actor.id,
  });
  await tx
    .update(agents)
    .set({
      currentVersion: version,
      name: def.name,
      role: def.role,
      department: def.department,
      permissionLevel: def.permissionLevel,
      rowVersion: existing.rowVersion + 1,
      updatedAt: new Date(),
    })
    .where(eq(agents.id, existing.id));
  await recordEvent(tx, tenantId, {
    eventType: "project.updated",
    actor: { type: actor.type, id: actor.id, name: actor.name },
    data: { agent: def.slug, version, change: "agent.version" },
  });
  return (await loadAgent(tx, existing.id))!;
}

/** Installs the default workforce for a tenant; existing agents are left as they are. */
export async function seedWorkforce(db: Database, tenantId: string): Promise<AgentDefinition[]> {
  return withTenant(db, { tenantId }, async (tx) => {
    const out: AgentDefinition[] = [];
    for (const def of DEFAULT_WORKFORCE) {
      const existing = await loadAgent(tx, def.slug);
      out.push(existing ?? (await saveAgentVersion(tx, tenantId, def, { type: "system", id: "seed" })));
    }
    return out;
  });
}
