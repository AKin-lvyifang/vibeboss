import { EnvironmentId, ProjectId } from "./baseSchemas.ts";
import {
  SYNC_DEVICE_LIMIT,
  SYNC_SKILL_MAX_BYTES,
  SyncDeviceLimitError,
  type SyncCatalog,
  type SyncDiff,
  type SyncHistory,
  type SyncIssue,
  type SyncState,
} from "./vibebossSync.ts";

const local = EnvironmentId.make("example-local");
const peer = EnvironmentId.make("example-peer");
const third = EnvironmentId.make("example-third");
const fourth = EnvironmentId.make("example-fourth");
const projects = [
  { environmentId: local, projectId: ProjectId.make("notes-a") },
  { environmentId: peer, projectId: ProjectId.make("notes-b") },
];
const at = "2026-12-30T01:00:00Z";
const oversized = SYNC_SKILL_MAX_BYTES + 2 * 1024 * 1024;
const state: SyncState = {
  environmentId: local,
  version: "v1",
  catalogVersion: "c1",
  historyVersion: "h1",
  enabled: true,
  phase: "synced",
  issues: [],
  count: 2,
  limit: null,
  devices: [
    {
      environmentId: local,
      label: "Desktop",
      included: true,
      online: true,
      phase: "synced",
      issues: [],
    },
    {
      environmentId: peer,
      label: "Laptop",
      included: true,
      online: true,
      phase: "synced",
      issues: [],
    },
  ],
  links: [{ from: local, to: peer, route: "direct", phase: "synced", issues: [] }],
  selection: {
    personalMemory: true,
    pitfallMemory: true,
    leadRules: true,
    globalRules: true,
    members: true,
    skills: true,
    excludedSkillIds: [],
  },
  pairs: [{ pairId: "notes", title: "Notes", enabled: true, projects }],
  lastMerge: { mergeId: "m1", finishedAt: at, added: 5, replaced: 1, skipped: 0, conflicts: 1 },
  progress: null,
};
const catalog: SyncCatalog = {
  version: state.catalogVersion,
  projects: [
    { ...projects[0]!, title: "Notes", displayPath: "~/Notes" },
    { ...projects[1]!, title: "Notebook", displayPath: "~/Work/Notebook" },
    {
      environmentId: local,
      projectId: ProjectId.make("blog"),
      title: "Blog",
      displayPath: "~/Blog",
    },
    {
      environmentId: peer,
      projectId: ProjectId.make("site"),
      title: "Site",
      displayPath: "~/Site",
    },
  ],
  skills: [
    {
      skillId: "outline",
      agent: "codex",
      name: "outline",
      description: "Draft an outline",
      environmentIds: [local, peer],
      sizeBytes: 4096,
      overLimit: false,
    },
    {
      skillId: "assets",
      agent: "codex",
      name: "assets",
      description: "Prepare assets",
      environmentIds: [peer],
      sizeBytes: oversized,
      overLimit: true,
    },
  ],
};
const history: SyncHistory = {
  entries: [
    {
      recordId: "r1",
      mergeId: "m1",
      at,
      action: "conflict",
      source: peer,
      item: { kind: "projectMemory", pairId: "notes", path: "current.md" },
      title: "Notes",
      restorable: true,
    },
  ],
  nextCursor: null,
};
const diff: SyncDiff = {
  recordId: "r1",
  currentVersion: "item2",
  current: { source: peer, modifiedAt: at, content: { kind: "text", text: "# Release\nFriday" } },
  saved: {
    source: local,
    modifiedAt: "2026-12-29T03:00:00Z",
    content: { kind: "text", text: "# Release\nThursday" },
  },
};

// Only for component stories and tests. These fixtures never enter the server response path.
function scenario(
  mode: SyncState["phase"] | SyncIssue["reason"] | "custom" | "trial" | "at_limit",
): SyncState {
  const laptop = state.devices[1]!;
  const link = state.links[0]!;
  const desktop = state.devices[0]!;
  switch (mode) {
    case "at_limit":
      return {
        ...state,
        count: SYNC_DEVICE_LIMIT,
        limit: SYNC_DEVICE_LIMIT,
        devices: [
          ...state.devices,
          { ...desktop, environmentId: third, label: "Studio" },
          {
            ...desktop,
            environmentId: fourth,
            label: "Mini",
            included: false,
            phase: "disconnected",
          },
        ],
        links: [
          { ...link, route: "vibeboss" },
          { ...link, to: third },
          { ...link, to: fourth, phase: "disconnected" },
        ],
      };
    case "device_limit": {
      const issue = { reason: mode, limit: SYNC_DEVICE_LIMIT, count: 4 } as const;
      return {
        ...state,
        count: 4,
        limit: SYNC_DEVICE_LIMIT,
        issues: [issue],
        devices: [
          ...state.devices,
          { ...desktop, environmentId: third, label: "Studio" },
          { ...desktop, environmentId: fourth, label: "Mini" },
        ],
        links: [
          { ...link, route: "vibeboss", phase: "paused", issues: [issue] },
          { ...link, to: third },
          { ...link, to: fourth },
        ],
      };
    }
    case "pitfall_limit":
      return {
        ...state,
        issues: [{ reason: mode, environmentId: local, limit: 200, overflow: 2 }],
      };
    case "member_unconfigured":
      return {
        ...state,
        issues: [{ reason: mode, environmentId: local, memberId: "new", name: "editor" }],
      };
    case "skill_too_large":
      return {
        ...state,
        issues: [
          {
            reason: mode,
            environmentId: peer,
            skillId: "assets",
            sizeBytes: oversized,
            limitBytes: SYNC_SKILL_MAX_BYTES,
          },
        ],
      };
    case "custom":
      return { ...state, links: [{ ...link, route: "custom" }] };
    case "initial_merge":
    case "rejoining":
    case "backing_up":
    case "catching_up":
    case "syncing":
    case "checking":
    case "off":
    case "disconnected":
    case "paused":
    case "synced":
      return {
        ...state,
        phase: mode,
        enabled: mode !== "off",
        devices: state.devices.map((device) => ({
          ...device,
          phase: mode,
          included: mode !== "disconnected" || device === desktop,
        })),
        count: mode === "disconnected" ? 1 : 2,
        links: [{ ...link, phase: mode }],
        progress: ["initial_merge", "rejoining", "backing_up", "catching_up", "syncing"].includes(
          mode,
        )
          ? { completed: 3, total: 7 }
          : null,
        lastMerge: mode === "off" || mode === "initial_merge" ? null : state.lastMerge,
      };
    default: {
      const issues: SyncIssue[] =
        mode === "trial"
          ? []
          : [
              {
                reason: mode,
                environmentId: peer,
                ...(["folder_missing", "read_failed"].includes(mode) ? { pairId: "notes" } : {}),
              },
            ];
      const managed = [
        "trial",
        "login_required",
        "subscription_required",
        "subscription_expired",
        "device_mismatch",
      ].includes(mode);
      const phase = mode === "trial" ? "synced" : "paused";
      return {
        ...state,
        issues,
        phase,
        limit: managed ? SYNC_DEVICE_LIMIT : null,
        enabled: mode !== "login_required" && mode !== "subscription_required",
        devices: [
          desktop,
          {
            ...laptop,
            issues,
            phase,
            online: mode !== "waiting_online",
            ...(managed
              ? {
                  line: {
                    customConfigured: false,
                    route: "free",
                    enabled: mode === "trial",
                    phase: mode === "trial" ? "online" : "off",
                    refreshing: false,
                    canStartTrial: mode === "subscription_required",
                    account:
                      mode === "trial"
                        ? "trial"
                        : mode === "login_required"
                          ? "signed-out"
                          : mode === "subscription_expired"
                            ? "expired"
                            : "none",
                    ...(mode === "trial" ? { endsAt: 1798707600000 } : {}),
                  },
                }
              : {}),
          },
        ],
        links: [{ ...link, issues, phase, route: managed ? "vibeboss" : null }],
      };
    }
  }
}

const joinError = new SyncDeviceLimitError({
  count: SYNC_DEVICE_LIMIT,
  limit: SYNC_DEVICE_LIMIT,
  requestedCount: SYNC_DEVICE_LIMIT + 1,
});

export const syncExamples = { state, scenario, catalog, history, diff, joinError };
