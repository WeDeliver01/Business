import type { Database } from "@forge/database";
import { ToolRegistry } from "./gateway.js";
import { applyPatch, diff, listFiles, readFile, search, writeFile } from "./builtin/repository.js";
import { run, runTestsTool } from "./builtin/development.js";
import { memoryPropose, memorySearch } from "./builtin/memory.js";
import { fetchUrl } from "./builtin/research.js";
import type { ToolDefinition } from "./types.js";

export function createDefaultRegistry(db: Database): ToolRegistry {
  return new ToolRegistry().register(
    listFiles as ToolDefinition,
    readFile as ToolDefinition,
    search as ToolDefinition,
    diff as ToolDefinition,
    writeFile as ToolDefinition,
    applyPatch as ToolDefinition,
    run as ToolDefinition,
    runTestsTool(db) as ToolDefinition,
    memorySearch as ToolDefinition,
    memoryPropose as ToolDefinition,
    fetchUrl as ToolDefinition,
  );
}
