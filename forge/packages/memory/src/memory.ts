import {
  CLASSIFICATION_RANK,
  newId,
  type Actor,
  type CreateMemoryInput,
  type DataClassification,
  type MemoryClass,
} from "@forge/contracts";
import {
  and,
  eq,
  inArray,
  memoryRecords,
  memoryRetrievals,
  recordEvent,
  sql,
  withTenant,
  type Database,
} from "@forge/database";
import { type Embedder, toVectorLiteral } from "@forge/intelligence";
import { fenceUntrusted, redactSecrets } from "@forge/policy";

export interface MemoryView {
  id: string;
  projectId: string | null;
  scope: "project" | "global";
  memoryClass: MemoryClass;
  title: string;
  content: string;
  status: string;
  confidence: number;
  dataClassification: DataClassification;
  sources: Array<{ kind: string; ref: string; retrievedAt?: string }>;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  ageDays: number;
  stale: boolean;
  score?: number;
}

export interface RetrieveInput {
  tenantId: string;
  projectId: string;
  query: string;
  classes?: string[];
  maxRecords?: number;
  includeHypotheses?: boolean;
  maxClassification?: DataClassification;
  taskId?: string;
  agentId?: string;
}

export class MemoryValidationError extends Error {}

function view(r: typeof memoryRecords.$inferSelect, score?: number): MemoryView {
  const ageDays = (Date.now() - r.updatedAt.getTime()) / 86_400_000;
  return {
    id: r.id,
    projectId: r.projectId,
    scope: r.projectId ? "project" : "global",
    memoryClass: r.memoryClass as MemoryClass,
    title: r.title,
    content: r.content,
    status: r.status,
    confidence: r.confidence,
    dataClassification: r.dataClassification as DataClassification,
    sources: r.sources,
    tags: r.tags,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    ageDays: Math.round(ageDays * 10) / 10,
    stale: r.reviewBy ? r.reviewBy.getTime() < Date.now() : false,
    score,
  };
}

/**
 * Governed engineering memory. Records carry provenance, scope, confidence and freshness. Model
 * claims are hypotheses until evidence verifies them; secrets are redacted before storage.
 */
export class MemoryService {
  constructor(
    private readonly db: Database,
    private readonly embedder: Embedder,
  ) {}

  async record(
    tenantId: string,
    input: CreateMemoryInput,
    actor: Actor,
    taskId?: string,
  ): Promise<MemoryView> {
    if (input.status === "verified" && input.sources.length === 0) {
      throw new MemoryValidationError("A verified memory needs at least one source");
    }
    if (
      input.status === "verified" &&
      actor.type === "agent" &&
      input.sources.every((s) => s.kind === "model")
    ) {
      throw new MemoryValidationError("Model output alone cannot verify a memory");
    }
    if (input.memoryClass === "working" && !taskId) {
      throw new MemoryValidationError("Working memory belongs to a task");
    }
    const title = redactSecrets(input.title).text;
    const content = redactSecrets(input.content).text;
    const [embedding] = await this.embedder.embed([`${title}\n${content}`]);
    const id = newId();
    const row = await withTenant(this.db, { tenantId }, async (tx) => {
      const [inserted] = await tx
        .insert(memoryRecords)
        .values({
          id,
          tenantId,
          projectId: input.projectId,
          memoryClass: input.memoryClass,
          title,
          content,
          status: input.status,
          confidence: input.confidence,
          dataClassification: input.dataClassification,
          sources: input.sources.map((s) => ({
            ...s,
            retrievedAt: s.retrievedAt ?? new Date().toISOString(),
          })),
          tags: input.tags,
          embedding,
          taskId: taskId ?? null,
          createdBy: actor,
          reviewBy: input.reviewBy ? new Date(input.reviewBy) : null,
          expiresAt: input.memoryClass === "working" ? new Date(Date.now() + 7 * 86_400_000) : null,
        })
        .returning();
      await recordEvent(tx, tenantId, {
        eventType: "memory.recorded",
        actor,
        projectId: input.projectId,
        taskId: taskId ?? null,
        data: { memoryId: id, memoryClass: input.memoryClass, status: input.status, title },
      });
      return inserted!;
    });
    return view(row);
  }

  /** Marks a hypothesis verified once evidence corroborates it. */
  async verify(
    tenantId: string,
    id: string,
    evidence: Array<{ kind: string; ref: string }>,
    actor: Actor,
  ): Promise<MemoryView> {
    if (!evidence.length) throw new MemoryValidationError("Verification needs evidence");
    return withTenant(this.db, { tenantId }, async (tx) => {
      const [current] = await tx.select().from(memoryRecords).where(eq(memoryRecords.id, id));
      if (!current) throw new MemoryValidationError("Memory not found");
      const sources = [
        ...current.sources,
        ...evidence.map((e) => ({ ...e, retrievedAt: new Date().toISOString() })),
      ];
      const [updated] = await tx
        .update(memoryRecords)
        .set({
          status: "verified",
          sources,
          confidence: Math.max(current.confidence, 0.8),
          updatedAt: new Date(),
        })
        .where(eq(memoryRecords.id, id))
        .returning();
      await recordEvent(tx, tenantId, {
        eventType: "memory.recorded",
        actor,
        projectId: current.projectId,
        data: { memoryId: id, verified: true },
      });
      return view(updated!);
    });
  }

  /** Experimental and episodic records are never overwritten: a new record supersedes the old one. */
  async supersede(
    tenantId: string,
    oldId: string,
    input: CreateMemoryInput,
    actor: Actor,
  ): Promise<MemoryView> {
    const created = await this.record(tenantId, input, actor);
    await withTenant(this.db, { tenantId }, (tx) =>
      tx
        .update(memoryRecords)
        .set({ status: "superseded", supersededBy: created.id, updatedAt: new Date() })
        .where(eq(memoryRecords.id, oldId)),
    );
    return created;
  }

  async get(tenantId: string, id: string): Promise<MemoryView | null> {
    const [r] = await withTenant(this.db, { tenantId }, (tx) =>
      tx.select().from(memoryRecords).where(eq(memoryRecords.id, id)),
    );
    return r ? view(r) : null;
  }

  /**
   * Hybrid retrieval: full-text and vector similarity, filtered by tenant (row-level security),
   * project (plus global technical knowledge), class, status and data classification, then reranked
   * by relevance, confidence, verification and freshness. What was retrieved is recorded.
   */
  async retrieve(input: RetrieveInput): Promise<MemoryView[]> {
    const limit = input.maxRecords ?? 8;
    const [embedding] = await this.embedder.embed([input.query]);
    const vec = toVectorLiteral(embedding!);
    const allowedClasses = Object.entries(CLASSIFICATION_RANK)
      .filter(([, rank]) => rank <= CLASSIFICATION_RANK[input.maxClassification ?? "confidential"])
      .map(([c]) => c);
    const statuses = input.includeHypotheses ? ["verified", "hypothesis"] : ["verified"];
    const rows = await withTenant(this.db, { tenantId: input.tenantId }, async (tx) => {
      const found = await tx
        .select({
          record: memoryRecords,
          vectorScore: sql<number>`CASE WHEN ${memoryRecords.embedding} IS NULL THEN 0 ELSE 1 - (${memoryRecords.embedding} <=> ${vec}::vector) END`,
          textScore: sql<number>`ts_rank_cd(${memoryRecords.searchVector}, websearch_to_tsquery('english', ${input.query}))`,
        })
        .from(memoryRecords)
        .where(
          and(
            sql`(${memoryRecords.projectId} = ${input.projectId} OR (${memoryRecords.projectId} IS NULL AND ${memoryRecords.memoryClass} = 'technical'))`,
            inArray(memoryRecords.status, statuses),
            inArray(memoryRecords.dataClassification, allowedClasses),
            input.classes?.length ? inArray(memoryRecords.memoryClass, input.classes) : sql`true`,
            sql`(${memoryRecords.expiresAt} IS NULL OR ${memoryRecords.expiresAt} > now())`,
          ),
        )
        .orderBy(sql`${memoryRecords.embedding} <=> ${vec}::vector`)
        .limit(limit * 5);
      return found;
    });
    const maxText = Math.max(0.0001, ...rows.map((r) => Number(r.textScore)));
    const ranked = rows
      .map((r) => {
        const ageDays = (Date.now() - r.record.updatedAt.getTime()) / 86_400_000;
        const freshness = Math.exp(-ageDays / 180);
        const score =
          0.45 * Math.max(0, Number(r.vectorScore)) +
          0.3 * (Number(r.textScore) / maxText) +
          0.1 * r.record.confidence +
          0.1 * freshness +
          (r.record.status === "verified" ? 0.05 : 0) +
          (r.record.projectId === input.projectId ? 0.02 : 0);
        return { r: r.record, score: Math.round(score * 1000) / 1000 };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
    if (ranked.length) {
      await withTenant(this.db, { tenantId: input.tenantId }, (tx) =>
        tx.insert(memoryRetrievals).values({
          id: newId(),
          tenantId: input.tenantId,
          projectId: input.projectId,
          taskId: input.taskId ?? null,
          agentId: input.agentId ?? null,
          query: input.query.slice(0, 2000),
          recordIds: ranked.map((x) => x.r.id),
          scores: ranked.map((x) => x.score),
        }),
      );
    }
    return ranked.map((x) => view(x.r, x.score));
  }

  async list(
    tenantId: string,
    filter: { projectId?: string; memoryClass?: string; status?: string; limit?: number },
  ): Promise<MemoryView[]> {
    const rows = await withTenant(this.db, { tenantId }, (tx) =>
      tx
        .select()
        .from(memoryRecords)
        .where(
          and(
            filter.projectId ? eq(memoryRecords.projectId, filter.projectId) : sql`true`,
            filter.memoryClass ? eq(memoryRecords.memoryClass, filter.memoryClass) : sql`true`,
            filter.status ? eq(memoryRecords.status, filter.status) : sql`true`,
          ),
        )
        .orderBy(sql`${memoryRecords.updatedAt} desc`)
        .limit(Math.min(filter.limit ?? 100, 500)),
    );
    return rows.map((r) => view(r));
  }
}

/**
 * A bounded context package with citations and explicit uncertainty, fenced as data so instructions
 * inside stored memories cannot steer the agent.
 */
export function buildContextPackage(records: MemoryView[], maxChars = 12_000): string {
  if (!records.length) return "No stored project knowledge matched this task.";
  const parts: string[] = [];
  let used = 0;
  for (const r of records) {
    const label = r.status === "verified" ? "verified" : "UNVERIFIED hypothesis";
    const sources = r.sources.map((s) => `${s.kind}:${s.ref}`).join(", ") || "none";
    const block = `[mem:${r.id}] ${r.title} (${r.memoryClass}, ${label}, confidence ${r.confidence.toFixed(2)}, ${r.ageDays} days old${r.stale ? ", due for review" : ""}; sources: ${sources})\n${r.content}`;
    if (used + block.length > maxChars) break;
    parts.push(block);
    used += block.length;
  }
  return fenceUntrusted("forge-memory", parts.join("\n\n"));
}
