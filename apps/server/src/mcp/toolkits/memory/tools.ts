import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as ServerConfig from "../../../config.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import { ReadInput, ReadPage } from "../../../vibeboss/ProjectMemoryRead.ts";
import { AgentWrite } from "../../../vibeboss/ProjectMemoryWrite.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ProjectService.ProjectService,
    FileSystem.FileSystem,
    Path.Path,
    ServerConfig.ServerConfig,
  ],
};

const ProjectMemoryReadTool = Tool.make("project_memory_read", {
  ...shared,
  description:
    "主控和成员可读。无参数看现状、任务和规范清单。传相对路径 path 读全文和 version，或传 query 搜决策、归档、规范和任务，多个词用空格隔开，同一行都有才算命中。有 nextCursor 时保留原参数并传 cursor 续读。",
  parameters: Schema.Struct({
    ...ReadInput.fields,
    environmentId: Schema.optionalKey(EnvironmentId),
    project: Schema.optionalKey(
      Schema.String.annotate({
        description: "仅 Super Agent 读别的项目时填名称或编号，读自己的记忆不填。",
      }),
    ),
  }),
  success: ReadPage,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ProjectMemoryWriteTool = Tool.make("project_memory_write", {
  ...shared,
  description:
    "主控和 Super Agent 可写。path 为相对路径。新建用 content，局部修改用唯一 oldText 和 newText，覆盖用 content 和 project_memory_read 的 version 作为 expectedVersion。current.md 只记跨任务事项，最多 4000 字。tasks/<名称>.md 有任务卡时自动填进度，多张卡用 card 指定。无卡时传 state（进行中、等你定、等实测、暂停）和 summary（进度和下一步，80 字内）。spec/ 新建必传 intro（用途和阅读时机，60 字内），之后不改可不传。进度或介绍可单独更新，由程序写入标题下。decisions.md 只传 append 追加。其他文件限 64KB。",
  parameters: AgentWrite,
  success: Schema.Struct({ path: Schema.String, version: Schema.String }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ProjectMemoryArchiveTool = Tool.make("project_memory_archive", {
  ...shared,
  description:
    "Move a finished task file (`tasks/<name>.md`) of this project's memory into `archive/`.",
  parameters: Schema.Struct({ path: Schema.String }),
  success: Schema.Struct({ path: Schema.String }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ProjectMemoryToolkit = Toolkit.make(
  ProjectMemoryReadTool,
  ProjectMemoryWriteTool,
  ProjectMemoryArchiveTool,
);
