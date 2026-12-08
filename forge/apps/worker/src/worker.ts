import { fileURLToPath } from "node:url";
import { NativeConnection, Worker } from "@temporalio/worker";
import { TASK_QUEUE } from "@forge/orchestration";
import { createActivities, type ActivityDeps } from "./activities.js";

/** Default location of the workflow bundle entry: the compiled orchestration package. */
export function defaultWorkflowsPath(): string {
  return fileURLToPath(import.meta.resolve("@forge/orchestration/workflows"));
}

export async function createForgeWorker(opts: {
  deps: ActivityDeps;
  address: string;
  namespace: string;
  taskQueue?: string;
  workflowsPath?: string;
  maxConcurrentActivityTaskExecutions?: number;
}): Promise<{ worker: Worker; connection: NativeConnection }> {
  const connection = await NativeConnection.connect({ address: opts.address });
  const worker = await Worker.create({
    connection,
    namespace: opts.namespace,
    taskQueue: opts.taskQueue ?? TASK_QUEUE,
    workflowsPath: opts.workflowsPath ?? defaultWorkflowsPath(),
    activities: createActivities(opts.deps),
    maxConcurrentActivityTaskExecutions: opts.maxConcurrentActivityTaskExecutions ?? 8,
    bundlerOptions: {
      // Sources use NodeNext ".js" specifiers for ".ts" files.
      webpackConfigHook: (config) => ({
        ...config,
        resolve: { ...config.resolve, extensionAlias: { ".js": [".ts", ".js"] } },
      }),
    },
  });
  return { worker, connection };
}
