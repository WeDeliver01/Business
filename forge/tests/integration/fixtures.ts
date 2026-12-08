import { newId } from "@forge/contracts";
import { projects, tasks, tenants, withTenant, workflows, type Database } from "@forge/database";
import { SCRIPTED_ROUTING, seedReferenceData, seedRoutingPolicies } from "@forge/intelligence";
import type { TestDatabase } from "./harness.js";

export async function seedTenant(
  t: TestDatabase,
  opts: { tenantId?: string; monthlyBudgetUsd?: number } = {},
): Promise<string> {
  const tenantId = opts.tenantId ?? `t_${newId().toLowerCase()}`;
  await t.owner.db
    .insert(tenants)
    .values({ id: tenantId, slug: tenantId, name: tenantId, monthlyBudgetUsd: opts.monthlyBudgetUsd ?? 500 });
  await seedReferenceData(t.owner.db);
  await seedRoutingPolicies(t.app.db, tenantId, SCRIPTED_ROUTING);
  return tenantId;
}

export async function seedProject(
  db: Database,
  tenantId: string,
  opts: {
    slug?: string;
    monthlyBudgetUsd?: number;
    dataClassification?: string;
    sensitivePaths?: string[];
  } = {},
): Promise<string> {
  const id = newId();
  await withTenant(db, { tenantId }, (tx) =>
    tx.insert(projects).values({
      id,
      tenantId,
      slug: opts.slug ?? `p-${id.toLowerCase().slice(-8)}`,
      name: "Test project",
      monthlyBudgetUsd: opts.monthlyBudgetUsd ?? 100,
      dataClassification: opts.dataClassification ?? "internal",
      sensitivePaths: opts.sensitivePaths ?? [],
    }),
  );
  return id;
}

export async function seedTask(
  db: Database,
  tenantId: string,
  projectId: string,
  maxUsd = 5,
  workflowBudget?: number,
): Promise<{ taskId: string; workflowId: string | null }> {
  const taskId = newId();
  let workflowId: string | null = null;
  await withTenant(db, { tenantId }, async (tx) => {
    if (workflowBudget !== undefined) {
      workflowId = newId();
      await tx.insert(workflows).values({
        id: workflowId,
        tenantId,
        projectId,
        kind: "engineering",
        status: "running",
        temporalWorkflowId: `wf-${workflowId}`,
        budgetUsd: workflowBudget,
        createdBy: "test",
      });
    }
    await tx.insert(tasks).values({
      id: taskId,
      tenantId,
      projectId,
      workflowId,
      title: "Task",
      objective: "Do the thing",
      kind: "engineering",
      acceptanceCriteria: ["works"],
      riskLevel: "moderate",
      status: "running",
      budget: { maxUsd, maxInputTokens: 1_000_000, maxOutputTokens: 100_000 },
      createdBy: "test",
    });
  });
  return { taskId, workflowId };
}
