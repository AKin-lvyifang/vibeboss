import { expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "./auth.ts";
import { clientRpcRequiredScopes } from "./clientRpcPermissions.ts";
import { TasteFields, TasteRuns, TasteUpdate } from "./vibebossTaste.ts";
import { WS_METHODS } from "./rpc.ts";

it("requires owner settings grants for global memory and a run grant to launch the guide", () => {
  for (const method of [
    WS_METHODS.vibebossTasteCreate,
    WS_METHODS.vibebossTasteRemove,
    WS_METHODS.vibebossRulesRestore,
  ])
    expect(clientRpcRequiredScopes(method, {})).toEqual([AuthSettingsWriteScope]);
  for (const method of [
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
  scene: "报告",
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
  expect(readUpdate({ id: "a", fields })._tag).toBe("None");
  expect(readRuns({ threadId: "t", runIds: Array(201).fill("r") })._tag).toBe("None");
});
