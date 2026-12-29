import { expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "./auth.ts";
import { clientRpcRequiredScopes } from "./clientRpcPermissions.ts";
import { VibeBossSaveConfigInput } from "./vibeboss.ts";
import {
  TASTE_SCENES,
  TasteFields,
  TasteRuns,
  TasteUpdate,
  WorkflowGraph,
} from "./vibebossTaste.ts";
import { WS_METHODS } from "./rpc.ts";

it("requires owner settings grants for global memory and a run grant to launch the guide", () => {
  for (const method of [
    WS_METHODS.vibebossTasteCreate,
    WS_METHODS.vibebossTasteSetRelation,
    WS_METHODS.vibebossTasteRestore,
    WS_METHODS.vibebossTasteRemove,
    WS_METHODS.vibebossSaveConfig,
    WS_METHODS.vibebossSyncRules,
    WS_METHODS.vibebossRulesOrganize,
    WS_METHODS.vibebossRulesApplyOrganization,
    WS_METHODS.vibebossRulesUndoOrganization,
    WS_METHODS.vibebossRulesOverwriteFile,
    WS_METHODS.vibebossRulesRestore,
    WS_METHODS.vibebossPersonalMemoryRestore,
    WS_METHODS.vibebossPersonalMemoryResolvePreview,
    WS_METHODS.vibebossPersonalMemoryRun,
  ])
    expect(clientRpcRequiredScopes(method, {})).toEqual([AuthSettingsWriteScope]);
  for (const method of [
    WS_METHODS.vibebossTasteDetail,
    WS_METHODS.vibebossTasteList,
    WS_METHODS.vibebossTasteTurnInjections,
    WS_METHODS.vibebossRulesHistory,
    WS_METHODS.vibebossRulesWorkflow,
  ])
    expect(clientRpcRequiredScopes(method, {})).toEqual([]);
  expect(clientRpcRequiredScopes(WS_METHODS.vibebossRulesStartGuide, {})).toEqual([
    AuthSettingsWriteScope,
    AuthOrchestrationOperateScope,
  ]);
});
const fields = {
  scene: "doc",
  title: "先说结论",
  avoid: "重复",
  want: "简洁",
  recallWhen: "写总结",
};
const readFields = Schema.decodeUnknownOption(TasteFields);
const readUpdate = Schema.decodeUnknownOption(TasteUpdate);
const readRuns = Schema.decodeUnknownOption(TasteRuns);
it("bounds editable fields and batch reads and requires a version to edit", () => {
  expect(readFields({ ...fields, title: "字".repeat(61) })._tag).toBe("None");
  expect(readFields({ ...fields, exception: "字".repeat(401) })._tag).toBe("None");
  expect(readFields({ ...fields, exception: "  原样引用  " })).toMatchObject({
    value: { exception: "原样引用" },
  });
  expect(
    readUpdate({ id: "a", expectedVersion: 1, fields: { ...fields, exception: "" } })._tag,
  ).toBe("Some");
  expect(readUpdate({ id: "a", fields })._tag).toBe("None");
  expect(readRuns({ threadId: "t", runIds: Array(201).fill("r") })._tag).toBe("None");
});

const decodePatch = Schema.decodeUnknownSync(VibeBossSaveConfigInput);
it("preserves individual agent updates and deletions in the transmitted patch", () => {
  const request = {
    expectedVersion: "base",
    patch: { commonRules: null, perAgent: { codex: "", claude: null } },
  };
  expect(decodePatch(request)).toEqual(request);
});

const decodeGraph = Schema.decodeUnknownOption(WorkflowGraph);
const save = Schema.decodeUnknownOption(VibeBossSaveConfigInput);
it("requires a read version for settings patches and preserves localized workflow markers", () => {
  expect(save({ config: {} })._tag).toBe("None");
  expect(save({ patch: { sharedRules: "short" } })._tag).toBe("None");
  expect(save({ expectedVersion: "a", patch: { memoryApi: null } })._tag).toBe("Some");
  const graph = {
    lanes: [],
    nodes: [
      { id: "m", kind: "memory" },
      { id: "l", kind: "lead", title: "Lead" },
    ],
    edges: [{ from: "m", to: "l", kind: "memory" }],
  };
  expect(decodeGraph(graph)).toMatchObject({ _tag: "Some", value: graph });
  expect(decodeGraph({ ...graph, nodes: [{ id: "l", kind: "lead" }] })._tag).toBe("None");
});

it("accepts each fixed output type for writes and rejects free text, missing and null scenes", () => {
  for (const scene of TASTE_SCENES) {
    expect(readUpdate({ id: "id", expectedVersion: 1, fields: { ...fields, scene } })._tag).toBe(
      "Some",
    );
  }
  for (const scene of ["报告", null, undefined]) {
    expect(readFields({ ...fields, scene })._tag).toBe("None");
    expect(readUpdate({ id: "id", expectedVersion: 1, fields: { ...fields, scene } })._tag).toBe(
      "None",
    );
  }
});
