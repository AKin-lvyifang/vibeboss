import "@fontsource-variable/inter";
import "../src/index.css";
import "../src/i18n/initializeI18n";
import {
  addDemoPosition,
  demoDecision,
  type DemoPosition,
  demoLabelFor,
  demoSelection,
  placeDemoPosition,
  removeDemoPosition,
} from "@t3tools/client-runtime/vibeboss-demo-panel";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { type DemoAdoption, type DemoSlot, parseDemoStatus } from "@t3tools/contracts/vibebossDemo";
import type { TaskCardAsk, TaskCardSize } from "@t3tools/contracts/vibebossTaskCards";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { GTProvider, setLocale } from "gt-react";
import { useState } from "react";
import { createRoot } from "react-dom/client";

import { ToastProvider, toastManager } from "../src/components/ui/toast";
import { type DemoNote, DemoPageFrame } from "../src/components/vibeboss/DemoPageStage";
import { canCaptureDemo, captureDemo } from "../src/components/vibeboss/demoScreenshot";
import { DemoPanelView } from "../src/components/vibeboss/DemoPanelView";
import { DemoVersionsToggle } from "../src/components/vibeboss/DemoVersionsButton";
import type { DemoLibraryEntry } from "../src/components/vibeboss/DemoVersionLibrary";
import { useDemoPanelState } from "../src/components/vibeboss/VibeBossDemoPanelState";
import {
  type DemoDraft,
  type DemoSource,
  DemoThumbnail,
} from "../src/components/vibeboss/VibeBossDemoSlots";

/**
 * Query: state (see STATES), width, scheme=dark, library=1, pins=2 (two notes on the first draft),
 * adopted=<draft>, done=1 (tasks finished), failing=1 (nothing gets sent), empty=1 (no versions),
 * hidden=1 (the panel is not on screen).
 */
const query = new URLSearchParams(location.search);

interface Card {
  readonly id: string;
  readonly title: string;
  readonly project: string;
  readonly size: TaskCardSize;
  readonly ask: TaskCardAsk;
}

const asking = (
  gate: "pick" | "ship",
  question: string,
  labels: Record<string, string> = {},
): TaskCardAsk => ({
  id: "ask",
  gate,
  question,
  options: [],
  demoVersions: Object.entries(labels).map(([versionId, label]) => ({
    threadId: ThreadId.make("designer"),
    versionId,
    label,
  })),
  askedAt: "2027-01-01T00:00:00.000Z",
});

const CARDS: Record<string, Card> = {
  skill: {
    id: "skill",
    title: "技能页重做，按用途找",
    project: "VibeBoss",
    size: "large",
    ask: asking("pick", "技能页采用哪一稿？"),
  },
  trip: {
    id: "trip",
    title: "行程首页重做",
    project: "Tripplanner",
    size: "medium",
    ask: asking("pick", "首页采用哪一版？", { "trip:A": "A 版", "trip:B": "B 版" }),
  },
  web2: {
    id: "web2",
    title: "页脚加上 EchoInk 入口",
    project: "VibeBoss 官网",
    size: "small",
    ask: asking("ship", "页脚效果是否可以上线？"),
  },
};

interface Version {
  readonly task?: string;
  readonly from?: string;
  readonly project?: string;
  readonly draft: number;
  readonly title: string;
  readonly agent: "claude" | "codex" | "antigravity";
  readonly seq: number;
  readonly old?: boolean;
  readonly mobile?: boolean;
  /** The screenshot failed. */
  readonly bare?: boolean;
}

const site = { from: "个人说明页替换项目卡片", project: "EchoInk 官网" };
const list = { from: "会话列表吸底", project: "VibeBoss" };
const VERSIONS: Record<string, Version> = {
  "skill:1": { task: "skill", draft: 1, title: "按用途分组", agent: "claude", seq: 2 },
  "skill:2": { task: "skill", draft: 2, title: "先搜再看", agent: "codex", seq: 2 },
  "skill:3": { task: "skill", draft: 3, title: "常用的放最前", agent: "antigravity", seq: 1 },
  "skill:2a": { task: "skill", draft: 2, title: "只有搜索框", agent: "codex", seq: 1, old: true },
  "trip:A": { task: "trip", draft: 1, title: "按天排", agent: "antigravity", seq: 1, mobile: true },
  "trip:B": { task: "trip", draft: 2, title: "先看下一段", agent: "codex", seq: 1, mobile: true },
  "web2:1": { task: "web2", draft: 1, title: "页脚入口", agent: "claude", seq: 1 },
  o1: { ...site, draft: 1, title: "项目卡片", agent: "claude", seq: 4 },
  o1a: { ...site, draft: 1, title: "文字列表", agent: "claude", seq: 3, old: true, bare: true },
  o2: { ...list, draft: 1, title: "会话列表", agent: "claude", seq: 2 },
  o2a: { ...list, draft: 1, title: "按项目分组", agent: "claude", seq: 1, old: true },
};

const STATES: Record<string, ReadonlyArray<string | null>> = {
  three: ["skill:1", "skill:2", "skill:3"],
  one: ["skill:1", null, null],
  blank: [null, null, null],
  four: ["skill:1", "skill:2", "skill:3", "o1"],
  five: ["skill:1", "skill:2", "skill:3", "o1", "o2"],
  ten: ["skill:1", "skill:2", "skill:3", "trip:A", "trip:B", "o1", "o1a", "o2", "o2a", "skill:2a"],
  mixed: ["skill:1", "trip:A", "o1"],
  old: ["skill:2a", "o1a", null],
  trip: ["trip:A", "trip:B", "skill:1"],
  ship: ["web2:1", "skill:1", "skill:2"],
  plain: ["o1", null, null],
  working: ["skill:1", "making", "waiting", "failed"],
};

const PROGRESS: Record<string, string> = {
  making: '{"agent":"codex","progress":42}',
  waiting: '{"agent":"claude","progress":0,"waiting":true}',
  failed: '{"agent":"antigravity","progress":0,"failed":true}',
};

const HUES: Record<string, string> = {
  VibeBoss: "#18181b",
  "EchoInk 官网": "#7c3aed",
  Tripplanner: "#0ea5e9",
  "VibeBoss 官网": "#16a34a",
};

/** Stands in for a project's own icon. */
const ProjectMark = ({ project }: { readonly project: string }) => (
  <svg viewBox="0 0 16 16">
    <rect width="16" height="16" rx="4" fill={HUES[project] ?? "#888"} />
    <text x="8" y="11.5" textAnchor="middle" fontSize="9" fontWeight="600" fill="#fff">
      {project.slice(0, 1)}
    </text>
  </svg>
);

const cardOf = (version: Version) =>
  version.task === undefined ? null : (CARDS[version.task] ?? null);

const sourceOf = (version: Version): DemoSource => {
  const card = cardOf(version);
  return {
    key: card?.id ?? version.from ?? "",
    title: card?.title ?? version.from ?? "",
    icon: <ProjectMark project={card?.project ?? version.project ?? ""} />,
    size: card?.size ?? null,
  };
};

const adoptionOf = (versionId: string, index: number, text: string): DemoAdoption => ({
  versionId,
  requestId: versionId,
  slot: (index + 1) as DemoSlot,
  text,
  adoptedAt: "2027-01-01T00:00:00.000Z",
  rejectedVersionIds: [],
});

const scheme = query.get("scheme") === "dark" ? "dark" : "light";
const NOTHING_FRESH: ReadonlySet<string> = new Set();
const SAMPLE_NOTES: ReadonlyArray<DemoNote> = [
  { x: 30, y: 18, text: "这行再大一点" },
  { x: 60, y: 39, text: "这里留白多一点" },
];

function DemoPanelComparison() {
  const [positions, setPositions] = useState<ReadonlyArray<DemoPosition>>(() =>
    (STATES[query.get("state") ?? "three"] ?? []).map((versionId) =>
      versionId === null ? null : { versionId },
    ),
  );
  const [libraryOpen, setLibraryOpen] = useState(query.has("library"));
  const [adoptions, setAdoptions] = useState<Readonly<Record<string, DemoAdoption>>>(() => {
    const versionId = query.get("adopted") ?? "";
    const version = VERSIONS[versionId];
    return version === undefined
      ? {}
      : { [sourceOf(version).key]: adoptionOf(versionId, 0, query.get("note") ?? "") };
  });
  const [notes, setNotes] = useState<Readonly<Record<string, ReadonlyArray<DemoNote>>>>(
    query.has("pins") ? { [positions[0]?.versionId ?? ""]: SAMPLE_NOTES } : {},
  );

  const draftOf = (id: string): DemoDraft => {
    const version = VERSIONS[id];
    if (version === undefined) {
      const status = parseDemoStatus(PROGRESS[id] ?? "{}");
      return {
        key: id,
        author: status ?? { agent: "", agentKind: "other" },
        title: null,
        draftNumber: 2,
        label: null,
        seq: null,
        old: false,
        mobile: false,
        pending: status,
        source: {
          key: "skill",
          title: "技能页重做，按用途找",
          icon: <ProjectMark project="VibeBoss" />,
          size: "large",
        },
        decision: { kind: "none" },
        pins: [],
        movable: false,
        removable: true,
        feedback: false,
      };
    }
    const source = sourceOf(version);
    const card = cardOf(version);
    const adoption = adoptions[source.key] ?? null;
    // An answered pick is no longer asked. A release stays open here, to show its receipt.
    const answered = query.has("done") || (adoption !== null && card?.ask.gate === "pick");
    return {
      key: id,
      author: { agent: version.agent, agentKind: version.agent },
      title: version.title,
      draftNumber: version.draft,
      label: demoLabelFor(card, id),
      seq: version.seq,
      old: version.old === true,
      mobile: version.mobile === true,
      pending: null,
      source,
      decision: demoDecision({
        versionId: id,
        adoption,
        card: card && {
          status: query.has("done") ? "done" : "confirm",
          ask: answered ? null : card.ask,
        },
      }),
      pins: notes[id] ?? [],
      movable: true,
      removable: true,
      feedback: true,
    };
  };

  const drafts = positions.map((position) => (position ? draftOf(position.versionId) : null));
  const filled = drafts.map((draft) => draft !== null);
  const panel = useDemoPanelState("comparison", filled);
  const entries = query.has("empty") ? [] : Object.keys(VERSIONS).map(draftOf);
  const groups = [...new Map(entries.map(({ source }) => [source.key, source])).values()].map(
    (source) => ({
      source,
      entries: entries
        .filter((entry) => entry.source.key === source.key)
        .sort(
          (left, right) =>
            (left.draftNumber ?? 0) - (right.draftNumber ?? 0) ||
            (right.seq ?? 0) - (left.seq ?? 0),
        ),
    }),
  );
  const say = (title: string) => toastManager.add({ type: "success", title, timeout: 5000 });
  const refuse = () => {
    toastManager.add({ type: "error", title: "没有发出去", description: "网络断开了" });
    return false;
  };

  return (
    <div
      id="panel"
      className="flex h-dvh flex-col border-l bg-background"
      style={{ width: query.has("width") ? `${query.get("width")}px` : "100%" }}
    >
      <div className="flex h-13 shrink-0 items-center justify-end border-b px-2.5">
        <DemoVersionsToggle
          count={entries.length}
          open={libraryOpen}
          unseen={query.has("unseen")}
          onToggle={() => setLibraryOpen(!libraryOpen)}
        />
      </div>
      <div className="min-h-0 flex-1">
        <DemoPanelView
          drafts={drafts}
          selected={panel.selected}
          onSelect={panel.select}
          arrangeable
          canAdd
          onAdd={() => {
            setPositions(addDemoPosition(positions));
            panel.select(positions.length, true);
          }}
          onRemove={(removed) => {
            const next = removeDemoPosition(positions, removed);
            const shrinks = next.length < positions.length;
            setPositions(next);
            panel.select(
              demoSelection.afterRemoval({ selected: panel.selected, removed, filled, shrinks }),
            );
          }}
          onPlace={(versionId, index) => {
            setPositions(placeDemoPosition(positions, { versionId }, index));
            panel.select(panel.selected);
            setLibraryOpen(false);
          }}
          library={{
            open: libraryOpen,
            groups,
            freshKeys: NOTHING_FRESH,
            onClose: () => setLibraryOpen(false),
          }}
          running={!query.has("hidden")}
          renderPage={(draft) => (
            <DemoPageFrame
              url={`./demo-panel-draft.html?draft=${draft.key}&scheme=${scheme}`}
              title={draft.title ?? ""}
            />
          )}
          renderThumbnail={(entry: DemoLibraryEntry) => (
            <DemoThumbnail
              key={entry.key}
              url={
                VERSIONS[entry.key]?.bare
                  ? null
                  : `./demo-panel-thumbnails/${entry.key.replace(":", "-")}.webp`
              }
              author={entry.author}
              title={entry.title}
            />
          )}
          onOpenSource={(draft) => say(`打开：${draft.source.title}`)}
          captureBlocked={() => null}
          onCapture={() => say("已截图，放进输入框")}
          capture={canCaptureDemo() ? captureDemo : undefined}
          note={panel.note}
          onNoteChange={panel.setNote}
          onAdopt={async (draft, index, text) => {
            if (query.has("failing")) return refuse();
            setAdoptions({ ...adoptions, [draft.source.key]: adoptionOf(draft.key, index, text) });
            say(`已发给「${draft.source.title}」`);
            return true;
          }}
          onAnnotate={async (draft, _index, note) => {
            if (query.has("failing")) return refuse();
            setNotes({ ...notes, [draft.key]: [...(notes[draft.key] ?? []), note] });
            say(draft.source.size === null ? "已发给做这一稿的会话" : "已发给 VibeBoss 项目主控");
            return true;
          }}
        />
      </div>
    </div>
  );
}

await setLocale("zh");
const root = document.getElementById("root");
if (root !== null) {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <ToastProvider>
          <DemoPanelComparison />
        </ToastProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  createRoot(root).render(
    <GTProvider>
      <RouterProvider router={router} />
    </GTProvider>,
  );
}
