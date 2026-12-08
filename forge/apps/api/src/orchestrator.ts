import { Client, Connection, WorkflowNotFoundError } from "@temporalio/client";
import {
  AGENT_TASK_WORKFLOW,
  approvalDecidedSignal,
  cancelSignal,
  ENGINEERING_WORKFLOW,
  pauseSignal,
  resumeSignal,
  statusQuery,
  TASK_QUEUE,
  type AgentTaskWorkflowInput,
  type ApprovalDecision,
  type EngineeringWorkflowInput,
  type WorkflowStatusView,
} from "@forge/orchestration";

/** The API's view of the workflow engine; a seam for tests and for running without Temporal. */
export interface Orchestrator {
  readonly available: boolean;
  startEngineering(temporalWorkflowId: string, input: EngineeringWorkflowInput): Promise<{ runId: string }>;
  startAgentTask(temporalWorkflowId: string, input: AgentTaskWorkflowInput): Promise<{ runId: string }>;
  approvalDecided(temporalWorkflowId: string, decision: ApprovalDecision): Promise<void>;
  pause(temporalWorkflowId: string, by: string): Promise<void>;
  resume(temporalWorkflowId: string, by: string): Promise<void>;
  cancel(temporalWorkflowId: string, by: string, reason?: string): Promise<void>;
  status(temporalWorkflowId: string): Promise<WorkflowStatusView | null>;
  health(): Promise<{ ok: boolean; detail: string }>;
  close(): Promise<void>;
}

export class TemporalOrchestrator implements Orchestrator {
  readonly available = true;
  private constructor(
    private readonly connection: Connection,
    private readonly client: Client,
    private readonly taskQueue: string,
  ) {}

  static async connect(
    address: string,
    namespace: string,
    taskQueue = TASK_QUEUE,
  ): Promise<TemporalOrchestrator> {
    const connection = await Connection.connect({ address, connectTimeout: 5000 });
    return new TemporalOrchestrator(connection, new Client({ connection, namespace }), taskQueue);
  }

  async startEngineering(id: string, input: EngineeringWorkflowInput) {
    const h = await this.client.workflow.start(ENGINEERING_WORKFLOW, {
      taskQueue: this.taskQueue,
      workflowId: id,
      args: [input],
      workflowIdReusePolicy: "REJECT_DUPLICATE",
    });
    return { runId: h.firstExecutionRunId };
  }

  async startAgentTask(id: string, input: AgentTaskWorkflowInput) {
    const h = await this.client.workflow.start(AGENT_TASK_WORKFLOW, {
      taskQueue: this.taskQueue,
      workflowId: id,
      args: [input],
      workflowIdReusePolicy: "REJECT_DUPLICATE",
    });
    return { runId: h.firstExecutionRunId };
  }

  async approvalDecided(id: string, decision: ApprovalDecision) {
    await this.client.workflow.getHandle(id).signal(approvalDecidedSignal, decision);
  }

  async pause(id: string, by: string) {
    await this.client.workflow.getHandle(id).signal(pauseSignal, { by });
  }

  async resume(id: string, by: string) {
    await this.client.workflow.getHandle(id).signal(resumeSignal, { by });
  }

  async cancel(id: string, by: string, reason?: string) {
    await this.client.workflow.getHandle(id).signal(cancelSignal, { by, reason });
  }

  async status(id: string): Promise<WorkflowStatusView | null> {
    try {
      return await this.client.workflow.getHandle(id).query(statusQuery);
    } catch (err) {
      if (err instanceof WorkflowNotFoundError) return null;
      throw err;
    }
  }

  async health() {
    try {
      await this.connection.healthService.check({});
      return { ok: true, detail: "Temporal reachable" };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  }

  async close() {
    await this.connection.close();
  }
}

/** Used when Temporal is unreachable at start-up: reads work, starting workflows is refused. */
export class UnavailableOrchestrator implements Orchestrator {
  readonly available = false;
  constructor(private readonly reason: string) {}
  private fail(): never {
    throw new Error(`Workflow engine unavailable: ${this.reason}`);
  }
  startEngineering(): Promise<{ runId: string }> {
    this.fail();
  }
  startAgentTask(): Promise<{ runId: string }> {
    this.fail();
  }
  approvalDecided(): Promise<void> {
    this.fail();
  }
  pause(): Promise<void> {
    this.fail();
  }
  resume(): Promise<void> {
    this.fail();
  }
  cancel(): Promise<void> {
    this.fail();
  }
  async status() {
    return null;
  }
  async health() {
    return { ok: false, detail: this.reason };
  }
  async close() {}
}
