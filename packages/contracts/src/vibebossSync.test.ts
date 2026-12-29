import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";
import { WS_METHODS, WsRpcGroup } from "./rpc.ts";
import { isSyncMemberUnconfigured, syncPeer, SyncState } from "./vibebossSync.ts";
import { syncExamples } from "./vibebossSync.examples.ts";

const readState = Schema.decodeSync(SyncState);
const readPeerError = Schema.decodeUnknownSync(syncPeer.check.error);

it("keeps local agent configuration, conversation sources and account secrets off the wire", () => {
  const decode = Schema.decodeUnknownSync(syncPeer.content.request);
  const write = {
    action: "write",
    groupId: "group",
    sender: { environmentId: "one", joinId: "a" },
    receiver: { environmentId: "two", joinId: "b" },
    entry: {
      scopeId: "members",
      scopeJoinId: "s1",
      item: { kind: "member", memberId: "reporter" },
      version: {
        author: "one",
        authorVersion: 1,
        modifiedAt: "2026-01-02T00:00:00Z",
        counters: { one: 1 },
      },
      digest: "a".repeat(64),
      sizeBytes: 40,
    },
  };
  const member = { kind: "member", name: "Reporter", note: "Writes reports" };
  expect(
    decode({
      ...write,
      content: { ...member, model: "local", providerInstanceId: "local", effort: "max" },
    }),
  ).toEqual({ ...write, content: member });
  const common = {
    ...write,
    entry: { ...write.entry, scopeId: "globalRules", item: { kind: "commonRules" } },
    content: { kind: "text", text: "Shared rule" },
  };
  expect(
    decode({ ...common, content: { ...common.content, ruleFiles: { local: "file version" } } }),
  ).toEqual(common);
  const cleared = {
    ...common,
    entry: { ...common.entry, digest: null, sizeBytes: 0 },
    content: { kind: "deleted" },
  };
  expect(decode(cleared)).toEqual(cleared);
  expect(isSyncMemberUnconfigured({ providerInstanceId: "" })).toBe(true);
  expect(isSyncMemberUnconfigured({ providerInstanceId: "local" })).toBe(false);
  const pitfall = {
    kind: "pitfall",
    scene: "doc",
    title: "Shorten",
    avoid: "Long headings",
    want: "Short headings",
    recallWhen: "Reports",
  };
  const entry = { ...write.entry, scopeId: "pitfalls", item: { kind: "pitfall", entryId: "p1" } };
  expect(
    decode({
      ...write,
      entry,
      content: { ...pitfall, sources: [{ quote: "private" }], originThread: { title: "private" } },
    }),
  ).toEqual({ ...write, entry, content: pitfall });
  const state = syncExamples.scenario("trial");
  const devices = state.devices.map((d) =>
    d.line
      ? { ...d, line: { ...d.line, token: "private", domain: "private", email: "private" } }
      : d,
  );
  expect(readState({ ...state, devices })).toEqual(state);
  expect(() => decode({ action: "read", digest: write.entry.digest })).toThrow();
  for (const path of [
    "../current.md",
    "tasks/../current.md",
    "/current.md",
    "C:\\current.md",
    "tasks\\current.md",
  ]) {
    expect(() =>
      decode({
        ...write,
        entry: { ...write.entry, item: { kind: "projectMemory", pairId: "notes", path } },
        content: { kind: "deleted" },
      }),
    ).toThrow();
  }
});

it("requires a fresh settings revision, distinct registered projects and the previewed restore target", () => {
  const project = Schema.decodeUnknownSync(
    WsRpcGroup.requests.get(WS_METHODS.vibebossSyncSaveProject)!.payloadSchema,
  );
  const pair = { ...syncExamples.state.pairs[0]!, expectedVersion: "v1" };
  expect(project(pair)).toEqual(pair);
  expect(() => project({ ...pair, expectedVersion: undefined })).toThrow();
  expect(() => project({ ...pair, projects: [pair.projects[0], pair.projects[0]] })).toThrow();
  expect(() =>
    project({ ...pair, projects: [pair.projects[0], { environmentId: "b", path: "other" }] }),
  ).toThrow();
  const restore = Schema.decodeUnknownSync(
    WsRpcGroup.requests.get(WS_METHODS.vibebossSyncRestore)!.payloadSchema,
  );
  expect(() => restore({ recordId: "r1", expectedVersion: "v1" })).toThrow();
});

it("distinguishes a refused fourth member from a four-device group switching routes", () => {
  const full = readState(syncExamples.scenario("at_limit"));
  const changed = readState(syncExamples.scenario("device_limit"));
  expect(full.count).toBe(full.limit);
  expect(full.devices.filter((device) => device.included)).toHaveLength(3);
  const refusal = readPeerError(JSON.parse(JSON.stringify(syncExamples.joinError)));
  expect(refusal).toMatchObject({
    _tag: "SyncDeviceLimitError",
    count: 3,
    requestedCount: 4,
    limit: 3,
  });
  expect(changed.issues).toContainEqual({ reason: "device_limit", count: 4, limit: 3 });
  expect(changed.links.filter((link) => link.phase === "paused").map((link) => link.route)).toEqual(
    ["vibeboss"],
  );
  expect(readState(syncExamples.scenario("custom")).limit).toBeNull();
});
