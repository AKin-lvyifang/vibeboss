import { expect, it } from "vite-plus/test";

import {
  demoAgentKind,
  demoPagePath,
  isDemoReady,
  parseDemoStatus,
} from "@t3tools/contracts/vibebossDemo";
import { demoPollInterval, hasUnseenDemoVersion, observeDemoActivity } from "./vibebossDemos";

it("reads an agent's status file", () => {
  const status = parseDemoStatus('{"agent":"Claude","progress":42.6}');
  expect(status).toMatchObject({
    agent: "Claude",
    agentKind: "claude",
    progress: 43,
    waiting: false,
  });
});

it("clamps progress and keeps a demo without progress loading", () => {
  expect(parseDemoStatus('{"agent":"codex","progress":140}')?.progress).toBe(100);
  expect(parseDemoStatus('{"agent":"codex"}')?.progress).toBe(0);
  expect(parseDemoStatus("not json")).toBeNull();
  expect(parseDemoStatus("[1]")).toMatchObject({ agentKind: "other", progress: 0 });
});

it("reads the submitted page's title", () => {
  expect(parseDemoStatus('{"agent":"claude","progress":100,"title":" 定稿 v2 "}')?.title).toBe(
    "定稿 v2",
  );
  expect(parseDemoStatus('{"agent":"claude","progress":100}')?.title).toBeNull();
});

it("names the agents VibeBoss runs", () => {
  expect(demoAgentKind("claudeAgent")).toBe("claude");
  expect(demoAgentKind("agy")).toBe("antigravity");
  expect(demoAgentKind("Gemini CLI")).toBe("other");
  expect(demoAgentKind("GPT Review")).toBe("other");
  expect(demoAgentKind("constructor")).toBe("other");
});

it("is ready only once finished and not waiting", () => {
  const done = parseDemoStatus('{"agent":"claude","progress":100}');
  const waiting = parseDemoStatus('{"agent":"claude","progress":100,"waiting":true}');
  if (!done || !waiting) throw new Error("status did not parse");
  expect(isDemoReady(done)).toBe(true);
  expect(isDemoReady(waiting)).toBe(false);
  expect(demoPollInterval([done])).toBe(5000);
  expect(demoPollInterval([done, waiting])).toBe(1500);
  expect(demoPollInterval([])).toBe(1500);
});

it("settles a slot whose member ended without a page", () => {
  const done = parseDemoStatus('{"agent":"claude","progress":100}');
  const failed = parseDemoStatus('{"agent":"codex","progress":0,"failed":true}');
  if (!done || !failed) throw new Error("status did not parse");
  expect(failed.failed).toBe(true);
  expect(isDemoReady(failed)).toBe(false);
  expect(demoPollInterval([done, failed])).toBe(5000);
});

it("opens once per reserved draft and submission, ignoring progress and manual layout changes", () => {
  const draft = (id: string, progress: number, waiting = false) => ({
    slot: 1 as const,
    versionId: null,
    status: parseDemoStatus(
      JSON.stringify({ agent: "codex", progress, waiting }),
      `${id}:${progress}:${waiting}`,
    )!,
  });
  const empty = { libraryRevision: 0, slots: [] };
  const baseline = observeDemoActivity(null, empty)!;
  expect(baseline.open).toBe(false);
  const reserved = observeDemoActivity(baseline.seen, {
    ...empty,
    slots: [draft("task:one", 0, true)],
  })!;
  expect(reserved.open).toBe(true);
  expect(
    observeDemoActivity(reserved.seen, { ...empty, slots: [draft("task:one", 45)] }),
  ).toBeNull();
  expect(
    observeDemoActivity(reserved.seen, { ...empty, slots: [draft("task:two", 0)] })?.open,
  ).toBe(true);
  expect(
    observeDemoActivity(reserved.seen, {
      ...empty,
      extraSlots: [{ ...draft("task:four", 0), slot: 4 }],
    })?.open,
  ).toBe(true);

  const version = { versionId: A, status: parseDemoStatus('{"agent":"codex","progress":100}', A)! };
  const submitted = observeDemoActivity(reserved.seen, {
    libraryRevision: 1,
    slots: [{ ...version, slot: 1 }],
  })!;
  expect(submitted.open).toBe(true);
  expect(
    observeDemoActivity(submitted.seen, {
      libraryRevision: 1,
      layoutRevision: 2,
      slots: [{ ...version, slot: 3 }],
    }),
  ).toBeNull();
  expect(observeDemoActivity(submitted.seen, { libraryRevision: 1, slots: [] })).toBeNull();
  expect(observeDemoActivity(submitted.seen, { libraryRevision: 2, slots: [] })?.open).toBe(true);
});

it("ignores incomplete snapshots and treats pre-existing and replaced libraries as history", () => {
  const old = observeDemoActivity(null, { libraryRevision: 5, slots: [] })!;
  expect(old.open).toBe(false);
  expect(observeDemoActivity(old.seen, { slots: [] })).toBeNull();
  const reset = observeDemoActivity(old.seen, { libraryRevision: 1, slots: [] })!;
  expect(reset.open).toBe(false);
  expect(observeDemoActivity(reset.seen, { libraryRevision: 2, slots: [] })?.open).toBe(true);
});

it("keeps a thread's demo folder name valid on Windows", () => {
  expect(demoPagePath("thread:project:abc-1:def_2", 1)).toBe(
    ".vibeboss/demo/thread_project_abc-1_def_2/1/index.html",
  );
});

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const C = "00000000-0000-4000-8000-00000000000c";

it("flags only new versions that no slot shows", () => {
  const versions = [{ id: C }, { id: B }, { id: A }];
  expect(hasUnseenDemoVersion(versions, 3, 2, [C, null, null])).toBe(false);
  expect(hasUnseenDemoVersion(versions, 3, 2, [A, B, null])).toBe(true);
  expect(hasUnseenDemoVersion(versions, 3, 3, [null, null, null])).toBe(false);
  expect(hasUnseenDemoVersion(versions, 3, 0, [C, B, null])).toBe(true);
});
