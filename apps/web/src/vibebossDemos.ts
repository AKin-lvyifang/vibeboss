/**
 * VibeBoss Demo panel: agents hand in up to three design demos through the `demo_open`,
 * `demo_progress` and `demo_submit` tools, which keep each thread's demos in its own folder:
 *
 *   .vibeboss/demo/<threadId>/<1|2|3>/index.html
 *   .vibeboss/demo/<threadId>/<1|2|3>/status.json  {"agent":"claude","progress":100,"title":"…"}
 */
const VIBEBOSS_DEMO_DIR = ".vibeboss/demo";
export const VIBEBOSS_DEMO_SLOTS = [1, 2, 3] as const;
export type DemoSlot = (typeof VIBEBOSS_DEMO_SLOTS)[number];

export type DemoAgentKind = "claude" | "codex" | "antigravity" | "other";

export interface DemoStatus {
  readonly agent: string;
  readonly agentKind: DemoAgentKind;
  readonly progress: number;
  readonly waiting: boolean;
  /** Set by the server when the member a slot was opened for ended without a page. */
  readonly failed: boolean;
  /** The submitted page's `<title>`. */
  readonly title: string | null;
  /** Changes whenever the agent rewrites the status, so a regenerated demo reloads. */
  readonly version: string;
}

/** Thread ids hold `:`, which Windows forbids in file names. Must match the server's. */
const demoFolderName = (threadId: string) => threadId.replace(/[^A-Za-z0-9_-]/g, "_");

export const demoStatusPath = (threadId: string, slot: DemoSlot) =>
  `${VIBEBOSS_DEMO_DIR}/${demoFolderName(threadId)}/${slot}/status.json`;
export const demoPagePath = (threadId: string, slot: DemoSlot) =>
  `${VIBEBOSS_DEMO_DIR}/${demoFolderName(threadId)}/${slot}/index.html`;

const AGENT_KINDS = new Map<string, DemoAgentKind>([
  ["claude", "claude"],
  ["claudeagent", "claude"],
  ["codex", "codex"],
  ["antigravity", "antigravity"],
  ["agy", "antigravity"],
]);

/** Exact names only: other agents sign with their display name, which may contain these words. */
export const demoAgentKind = (agent: string): DemoAgentKind =>
  AGENT_KINDS.get(agent.trim().toLowerCase()) ?? "other";

export function parseDemoStatus(contents: string): DemoStatus | null {
  let value: unknown;
  try {
    value = JSON.parse(contents);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const agent = typeof record.agent === "string" ? record.agent.trim() : "";
  const rawProgress = typeof record.progress === "number" ? record.progress : 0;
  return {
    agent,
    agentKind: demoAgentKind(agent),
    progress: Number.isFinite(rawProgress)
      ? Math.min(100, Math.max(0, Math.round(rawProgress)))
      : 0,
    waiting: record.waiting === true,
    failed: record.failed === true,
    title:
      typeof record.title === "string" && record.title.trim() !== "" ? record.title.trim() : null,
    version: contents.trim(),
  };
}

/** Sent by the desktop app when Escape goes unhandled in a browser page. */
export const VIBEBOSS_DEMO_BACK_ACTION = "vibeboss.demo.back";

/** Browser tab each demo was last opened in, keyed `<threadKey>:<slot>`. */
export const openedDemoTabs = new Map<
  string,
  { readonly tabId: string; readonly version: string }
>();

export const isOpenedDemoTab = (tabId: string) =>
  [...openedDemoTabs.values()].some((entry) => entry.tabId === tabId);

export const isDemoReady = (status: DemoStatus) =>
  !status.waiting && !status.failed && status.progress >= 100;

const isDemoSettled = (status: DemoStatus) => status.failed || isDemoReady(status);

/** Polls fast while a demo is still being written, slowly once every demo is ready. */
export const demoPollInterval = (statuses: ReadonlyArray<DemoStatus>) =>
  statuses.length > 0 && statuses.every(isDemoSettled) ? 5000 : 1500;

/** An agent's `demo_open` call: the app opens the Demo panel when a new one finishes. */
export interface DemoPanelOpenCall {
  readonly id: string;
  readonly toolName: string | null;
  readonly status: string;
  readonly completedAtMs: number | null;
}

/** Calls older than this are history from before the thread was opened, not a request now. */
const DEMO_PANEL_OPEN_FRESH_MS = 2 * 60 * 1000;

export function latestDemoPanelOpenCall(
  calls: ReadonlyArray<DemoPanelOpenCall>,
  isDemoPanelOpenTool: (toolName: string | null) => boolean,
): DemoPanelOpenCall | null {
  for (let index = calls.length - 1; index >= 0; index -= 1) {
    const call = calls[index];
    if (call && call.status === "completed" && isDemoPanelOpenTool(call.toolName)) return call;
  }
  return null;
}

export const isFreshDemoPanelOpenCall = (call: DemoPanelOpenCall, nowMs: number) =>
  call.completedAtMs !== null && nowMs - call.completedAtMs <= DEMO_PANEL_OPEN_FRESH_MS;
