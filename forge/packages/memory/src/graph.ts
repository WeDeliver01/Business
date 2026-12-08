import { newId } from "@forge/contracts";
import {
  and,
  eq,
  inArray,
  knowledgeEdges,
  knowledgeNodes,
  sql,
  withTenant,
  type Database,
} from "@forge/database";

export type NodeType =
  | "Project"
  | "Repository"
  | "Package"
  | "Service"
  | "Endpoint"
  | "Table"
  | "Migration"
  | "Test"
  | "Defect"
  | "Decision"
  | "PullRequest"
  | "Agent"
  | "Task"
  | "Document"
  | "File";

export type EdgeType =
  | "depends_on"
  | "calls"
  | "reads"
  | "writes"
  | "tested_by"
  | "introduced_by"
  | "fixed_by"
  | "owned_by"
  | "supersedes"
  | "contains";

export interface GraphNode {
  id: string;
  nodeType: string;
  key: string;
  label: string;
  properties: Record<string, unknown>;
}

/** The knowledge graph in relational tables: nodes and typed edges, scoped to a project. */
export class KnowledgeGraph {
  constructor(private readonly db: Database) {}

  async upsertNode(
    tenantId: string,
    projectId: string,
    nodeType: NodeType,
    key: string,
    label: string,
    properties: Record<string, unknown> = {},
  ): Promise<string> {
    return withTenant(this.db, { tenantId }, async (tx) => {
      const [row] = await tx
        .insert(knowledgeNodes)
        .values({ id: newId(), tenantId, projectId, nodeType, key, label, properties })
        .onConflictDoUpdate({
          target: [
            knowledgeNodes.tenantId,
            knowledgeNodes.projectId,
            knowledgeNodes.nodeType,
            knowledgeNodes.key,
          ],
          set: { label, properties, updatedAt: new Date() },
        })
        .returning({ id: knowledgeNodes.id });
      return row!.id;
    });
  }

  async link(
    tenantId: string,
    projectId: string,
    fromId: string,
    toId: string,
    edgeType: EdgeType,
    properties: Record<string, unknown> = {},
  ): Promise<void> {
    await withTenant(this.db, { tenantId }, (tx) =>
      tx
        .insert(knowledgeEdges)
        .values({ id: newId(), tenantId, projectId, fromId, toId, edgeType, properties })
        .onConflictDoNothing(),
    );
  }

  async findNode(
    tenantId: string,
    projectId: string,
    nodeType: NodeType,
    key: string,
  ): Promise<GraphNode | null> {
    const [n] = await withTenant(this.db, { tenantId }, (tx) =>
      tx
        .select()
        .from(knowledgeNodes)
        .where(
          and(
            eq(knowledgeNodes.projectId, projectId),
            eq(knowledgeNodes.nodeType, nodeType),
            eq(knowledgeNodes.key, key),
          ),
        ),
    );
    return n
      ? { id: n.id, nodeType: n.nodeType, key: n.key, label: n.label, properties: n.properties }
      : null;
  }

  /**
   * Impact analysis: everything that depends on, calls, reads, is tested by or is owned through the
   * given node, up to `depth` hops, walking edges in both directions where the relation implies it.
   */
  async impact(
    tenantId: string,
    nodeId: string,
    depth = 3,
  ): Promise<Array<GraphNode & { distance: number; via: string }>> {
    const rows = await withTenant(this.db, { tenantId }, (tx) =>
      tx.execute<{
        id: string;
        node_type: string;
        key: string;
        label: string;
        properties: Record<string, unknown>;
        distance: number;
        via: string;
      }>(sql`
        WITH RECURSIVE walk(id, distance, via, path) AS (
          SELECT ${nodeId}::text, 0, ''::text, ARRAY[${nodeId}::text]
          UNION ALL
          SELECT nxt.id, w.distance + 1, nxt.via, w.path || nxt.id
          FROM walk w
          JOIN LATERAL (
            SELECT e.from_id AS id, e.edge_type AS via FROM knowledge_edges e
              WHERE e.to_id = w.id AND e.edge_type IN ('depends_on', 'calls', 'reads', 'writes', 'contains')
            UNION ALL
            SELECT e.to_id AS id, e.edge_type AS via FROM knowledge_edges e
              WHERE e.from_id = w.id AND e.edge_type IN ('tested_by', 'owned_by', 'writes')
          ) nxt ON true
          WHERE w.distance < ${depth} AND NOT nxt.id = ANY(w.path)
        )
        SELECT DISTINCT ON (n.id) n.id, n.node_type, n.key, n.label, n.properties, w.distance, w.via
        FROM walk w JOIN knowledge_nodes n ON n.id = w.id
        WHERE w.distance > 0
        ORDER BY n.id, w.distance`),
    );
    return rows.rows
      .map((r) => ({
        id: r.id,
        nodeType: r.node_type,
        key: r.key,
        label: r.label,
        properties: r.properties,
        distance: Number(r.distance),
        via: r.via,
      }))
      .sort((a, b) => a.distance - b.distance || a.key.localeCompare(b.key));
  }

  async neighbourhood(
    tenantId: string,
    projectId: string,
    limit = 400,
  ): Promise<{ nodes: GraphNode[]; edges: Array<{ from: string; to: string; type: string }> }> {
    return withTenant(this.db, { tenantId }, async (tx) => {
      const nodes = await tx
        .select()
        .from(knowledgeNodes)
        .where(eq(knowledgeNodes.projectId, projectId))
        .limit(limit);
      const ids = nodes.map((n) => n.id);
      const edges = ids.length
        ? await tx
            .select()
            .from(knowledgeEdges)
            .where(and(eq(knowledgeEdges.projectId, projectId), inArray(knowledgeEdges.fromId, ids)))
        : [];
      return {
        nodes: nodes.map((n) => ({
          id: n.id,
          nodeType: n.nodeType,
          key: n.key,
          label: n.label,
          properties: n.properties,
        })),
        edges: edges.map((e) => ({ from: e.fromId, to: e.toId, type: e.edgeType })),
      };
    });
  }
}
