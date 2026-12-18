// VibeBoss: the knowledge base as tools every agent can call. Answers come from the local index,
// so a search costs milliseconds and returns only the passages that match.
import { OrchestratorMcpFailure, VibeBossKnowledgeScanStatus } from "@t3tools/contracts";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ServerConfig from "../../../config.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    FileSystem.FileSystem,
    Path.Path,
    ServerConfig.ServerConfig,
  ],
};

const links = Schema.optionalKey(
  Schema.Array(
    Schema.Struct({
      relation: Schema.String,
      direction: Schema.Literals(["outgoing", "incoming"]),
      id: Schema.String,
      title: Schema.String,
      path: Schema.String,
    }),
  ),
);
const Hit = Schema.Struct({
  links,
  scope: Schema.optionalKey(Schema.String),
  path: Schema.String,
  file: Schema.String,
  location: Schema.String,
  text: Schema.String,
  cite: Schema.String,
});

const KnowledgeSearchTool = Tool.make("knowledge_search", {
  ...shared,
  description:
    "Search the user's local knowledge base for passages, knowledge points and aliases. Use the user's words as the query. If given a relative file path, pass it as path to search that file only. Follow links only by their returned path. Put each cite beside the claim it supports. Report empty results as no match found. If scanStatus is not complete, or files are pending, failed, metadataOnly or truncated, state the search limits and do not conclude the material is absent. Retry when indexing is pending. topK defaults to 8.",
  parameters: Schema.Struct({
    query: Schema.String,
    topK: Schema.optionalKey(Schema.Number),
    path: Schema.optionalKey(Schema.String),
  }),
  success: Schema.Struct({
    results: Schema.Array(Hit),
    scanStatus: VibeBossKnowledgeScanStatus,
    pending: Schema.Number,
    failed: Schema.Number,
    metadataOnly: Schema.Number,
    truncated: Schema.Number,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const KnowledgeReadTool = Tool.make("knowledge_read", {
  ...shared,
  description:
    "Read a local knowledge base file as text, including knowledge points, slides and sheets. Use the exact relative path from the user or knowledge_search when snippets fall short. Links show accessible references and backlinks. Text is cut at 40,000 characters.",
  parameters: Schema.Struct({ path: Schema.String }),
  success: Schema.Struct({
    path: Schema.String,
    file: Schema.String,
    text: Schema.String,
    truncated: Schema.Boolean,
    links,
    scope: Schema.optionalKey(Schema.String),
    cite: Schema.String,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const KnowledgeToolkit = Toolkit.make(KnowledgeSearchTool, KnowledgeReadTool);
