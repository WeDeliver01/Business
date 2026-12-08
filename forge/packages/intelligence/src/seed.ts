import {
  modelCatalog,
  modelPrices,
  pricingVersions,
  routingPolicies,
  withTenant,
  type Database,
} from "@forge/database";
import { newId, type RoutingPolicyInput } from "@forge/contracts";
import { DEFAULT_PRICING, type PricingSnapshot } from "./pricing.js";

const CATALOG = [
  {
    provider: "anthropic",
    model: "claude-opus-5-5",
    displayName: "Claude Opus 5.5",
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
  },
  {
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    displayName: "Claude Sonnet 5.5",
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
  },
  {
    provider: "anthropic",
    model: "claude-haiku-5-5",
    displayName: "Claude Haiku 5.5",
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
  },
  {
    provider: "anthropic",
    model: "claude-fable-5-2",
    displayName: "Claude Fable 5.2",
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
  },
  {
    provider: "scripted",
    model: "scripted-small",
    displayName: "Scripted (demo, small)",
    contextWindow: 200_000,
    maxOutputTokens: 32_000,
  },
  {
    provider: "scripted",
    model: "scripted-medium",
    displayName: "Scripted (demo, medium)",
    contextWindow: 200_000,
    maxOutputTokens: 32_000,
  },
  {
    provider: "scripted",
    model: "scripted-large",
    displayName: "Scripted (demo, large)",
    contextWindow: 200_000,
    maxOutputTokens: 32_000,
  },
];

/** Reference data owned by the platform, written with the owner connection (forge_app cannot write it). */
export async function seedReferenceData(
  ownerDb: Database,
  pricing: PricingSnapshot = DEFAULT_PRICING,
): Promise<void> {
  for (const m of CATALOG) {
    await ownerDb
      .insert(modelCatalog)
      .values({
        id: newId(),
        ...m,
        toolUse: true,
        structuredOutput: true,
        promptCaching: m.provider !== "scripted",
        streaming: m.provider !== "scripted",
      })
      .onConflictDoNothing();
  }
  const id = newId();
  const inserted = await ownerDb
    .insert(pricingVersions)
    .values({
      id,
      version: pricing.version,
      effectiveFrom: new Date("2026-11-01T00:00:00Z"),
      source: "Published first-party API prices",
    })
    .onConflictDoNothing()
    .returning({ id: pricingVersions.id });
  if (inserted.length) {
    await ownerDb.insert(modelPrices).values(pricing.prices.map((p) => ({ ...p, pricingVersionId: id })));
  }
}

export async function seedRoutingPolicies(
  db: Database,
  tenantId: string,
  policies: RoutingPolicyInput[],
  createdBy = "system",
): Promise<void> {
  await withTenant(db, { tenantId }, async (tx) => {
    for (const p of policies) {
      await tx.insert(routingPolicies).values({
        id: newId(),
        tenantId,
        name: p.name,
        workloadClass: p.workloadClass,
        tiers: p.tiers,
        fallbacks: p.fallbacks ?? [],
        effectiveFrom: p.effectiveFrom ? new Date(p.effectiveFrom) : new Date(Date.now() - 1000),
        evaluationScore: p.evaluationScore ?? null,
        createdBy,
      });
    }
  });
}
