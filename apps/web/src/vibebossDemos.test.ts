import { expect, it } from "vite-plus/test";

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  demoAgentKind,
  demoPagePath,
  EnvironmentId,
  isDemoReady,
  parseDemoStatus,
  ThreadId,
} from "@t3tools/contracts";
import {
  demoTabForSlot,
  isOpenedDemoTab,
  rememberDemoTab,
} from "./components/vibeboss/VibeBossDemoTabs";
import {
  applyPreviewServerSnapshot,
  beginPreviewSessionClose,
  clearThreadPreviewState,
} from "./previewStateStore";
import {
  demoPollInterval,
  isFreshDemoPanelOpenCall,
  latestDemoPanelOpenCall,
} from "./vibebossDemos";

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

it("opens the panel only for a recent, finished demo_open call", () => {
  const isTool = (name: string | null) => name === "mcp__t3-code__demo_open";
  const now = 1_000_000;
  const call = (id: string, toolName: string, status: string, completedAtMs: number | null) => ({
    id,
    toolName,
    status,
    completedAtMs,
  });
  const latest = latestDemoPanelOpenCall(
    [
      call("a", "mcp__t3-code__demo_open", "completed", now - 5_000),
      call("b", "Bash", "completed", now - 1_000),
    ],
    isTool,
  );
  expect(latest?.id).toBe("a");
  expect(latest && isFreshDemoPanelOpenCall(latest, now)).toBe(true);
  expect(
    latestDemoPanelOpenCall([call("a", "mcp__t3-code__demo_open", "running", null)], isTool),
  ).toBeNull();
  expect(
    isFreshDemoPanelOpenCall(
      call("a", "mcp__t3-code__demo_open", "completed", now - 10 * 60_000),
      now,
    ),
  ).toBe(false);
});

it("keeps a thread's demo folder name valid on Windows", () => {
  expect(demoPagePath("thread:project:abc-1:def_2", 1)).toBe(
    ".vibeboss/demo/thread_project_abc-1_def_2/1/index.html",
  );
});

it("forgets closed demo tabs and tracks a reopened slot independently", () => {
  using stack = new DisposableStack();
  const environment = EnvironmentId.make("demo-test");
  const thread = scopeThreadRef(environment, ThreadId.make("demo-tabs"));
  stack.defer(() => clearThreadPreviewState(thread));
  const open = (tabId: string, version: string) => {
    applyPreviewServerSnapshot(thread, {
      threadId: thread.threadId,
      tabId,
      navStatus: { _tag: "Idle" },
      canGoBack: false,
      canGoForward: false,
      updatedAt: "2026-12-12T00:00:00.000Z",
    });
    rememberDemoTab(thread, thread, 1, { tabId, version, workspaceRoot: "/test/demo" });
  };
  open("demo-first", "v1");
  expect(demoTabForSlot(thread, 1)?.tabId).toBe("demo-first");
  beginPreviewSessionClose(thread, "demo-first");
  expect(demoTabForSlot(thread, 1)).toBeUndefined();
  expect(isOpenedDemoTab(thread, "demo-first")).toBe(false);
  open("demo-new", "v2");
  expect(demoTabForSlot(thread, 1)?.version).toBe("v2");
  expect(isOpenedDemoTab(thread, "demo-new")).toBe(true);
});
