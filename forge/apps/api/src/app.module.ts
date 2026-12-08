import "reflect-metadata";
import { type DynamicModule, Module } from "@nestjs/common";
import { APP_FILTER, APP_GUARD } from "@nestjs/core";
import { AuthGuard } from "./auth/auth.js";
import { ForgeExceptionFilter } from "./common/http.js";
import { CTX, type ApiContext } from "./context.js";
import { AgentsController } from "./controllers/agents.controller.js";
import { ApprovalsController } from "./controllers/approvals.controller.js";
import { AuthController } from "./controllers/auth.controller.js";
import { EventsController } from "./controllers/events.controller.js";
import { IntelligenceController } from "./controllers/intelligence.controller.js";
import { LabsController } from "./controllers/labs.controller.js";
import { MembersController } from "./controllers/members.controller.js";
import { MemoryController } from "./controllers/memory.controller.js";
import { OperationsController } from "./controllers/operations.controller.js";
import { ProjectsController } from "./controllers/projects.controller.js";
import { TasksController } from "./controllers/tasks.controller.js";

@Module({})
export class AppModule {
  static forRoot(ctx: ApiContext): DynamicModule {
    return {
      module: AppModule,
      controllers: [
        AuthController,
        MembersController,
        ProjectsController,
        TasksController,
        ApprovalsController,
        AgentsController,
        IntelligenceController,
        MemoryController,
        LabsController,
        OperationsController,
        EventsController,
      ],
      providers: [
        { provide: CTX, useValue: ctx },
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_FILTER, useClass: ForgeExceptionFilter },
      ],
    };
  }
}
