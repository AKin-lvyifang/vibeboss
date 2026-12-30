import type { ProviderMentionSkill } from "@t3tools/client-runtime/providerSkills";
import {
  OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { DemoLayout, SlotStatus, VibeBossDemoVersion } from "@t3tools/contracts/vibebossDemo";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";

import type { TurnItemSource } from "../../chat/timelineRowContext";

/**
 * The sidebar's sample project: five finished threads bundled with the app as static thread
 * projections and drawn by the read-only timeline. Nothing here reaches an environment.
 */

const ASSET_ROOT = "/onboarding/sample-project";

export const SAMPLE_THREAD_SLUGS = ["dispatch", "demo", "rules", "memory", "prd"] as const;
export type SampleThreadSlug = (typeof SAMPLE_THREAD_SLUGS)[number];

export const isSampleThreadSlug = (value: string): value is SampleThreadSlug =>
  (SAMPLE_THREAD_SLUGS as ReadonlyArray<string>).includes(value);

/** The threads' titles, as their projections hold them, so the sidebar lists them before any load. */
export const SAMPLE_THREAD_TITLES: Readonly<Record<SampleThreadSlug, string>> = {
  dispatch: "1. 一句话派活给团队",
  demo: "2. Demo 面板三方比稿",
  rules: "3. 用规则固定团队习惯",
  memory: "4. 把偏好和结论存进记忆",
  prd: "5. 用写作技能写一份 PRD",
};

/** What a sample thread shows beside its timeline. */
export const SAMPLE_THREAD_PANELS: Readonly<
  Record<SampleThreadSlug, { readonly demo: boolean; readonly file: string | null }>
> = {
  dispatch: { demo: false, file: null },
  demo: { demo: true, file: null },
  rules: { demo: false, file: null },
  memory: { demo: false, file: null },
  prd: { demo: false, file: "docs/秋季新品报名页-PRD.md" },
};

const SampleThreadFile = Schema.Struct({
  projection: OrchestrationV2ThreadProjection,
  /** The threads its subagents ran in. */
  children: Schema.Array(OrchestrationV2ThreadProjection),
});
export type SampleThreadFile = typeof SampleThreadFile.Type;

const decodeSampleThreadFile = Schema.decodeUnknownSync(Schema.toCodecJson(SampleThreadFile));

/** Every loaded sample item by id, where expanded rows read an item's full body. */
const sampleItems = new Map<string, OrchestrationV2TurnItem>();

// Bundled with the code, split into a chunk each, so a sample loads only once opened.
const SAMPLE_THREAD_LOADERS: Readonly<Record<SampleThreadSlug, () => Promise<unknown>>> = {
  dispatch: () =>
    import("./data/threads/dispatch.json?raw").then((module) => JSON.parse(module.default)),
  demo: () => import("./data/threads/demo.json?raw").then((module) => JSON.parse(module.default)),
  rules: () => import("./data/threads/rules.json?raw").then((module) => JSON.parse(module.default)),
  memory: () =>
    import("./data/threads/memory.json?raw").then((module) => JSON.parse(module.default)),
  prd: () => import("./data/threads/prd.json?raw").then((module) => JSON.parse(module.default)),
};

export const sampleThreadAtom = Atom.family((slug: SampleThreadSlug) =>
  Atom.make(
    Effect.promise(SAMPLE_THREAD_LOADERS[slug]).pipe(
      Effect.map((json) => {
        const file = decodeSampleThreadFile(json);
        for (const projection of [file.projection, ...file.children]) {
          for (const item of projection.turnItems) sampleItems.set(item.id, item);
        }
        return file;
      }),
    ),
  ).pipe(Atom.keepAlive),
);

const sampleItemDetailAtom = Atom.family((itemId: string) =>
  Atom.make(Effect.sync(() => ({ item: sampleItems.get(itemId) ?? null }))),
);

/** A bundled thread already holds every item's full body. */
export const SAMPLE_TURN_ITEM_SOURCE: TurnItemSource = {
  detail: ({ itemId }) => sampleItemDetailAtom(itemId),
};

export const sampleVisualUrl = (name: string) => `${ASSET_ROOT}/visuals/${name}.html`;
export const sampleDemoPageUrl = (versionId: string) =>
  `${ASSET_ROOT}/demos/${SAMPLE_DEMO_PAGES[versionId] ?? ""}.html`;

/** The files the samples wrote, by their path in the sample project. */
const SAMPLE_FILE_LOADERS: Readonly<Record<string, () => Promise<string>>> = {
  "docs/秋季新品报名页-PRD.md": () => import("./data/prd.md?raw").then((module) => module.default),
};

export const sampleFileTextAtom = Atom.family((relativePath: string) =>
  Atom.make(Effect.promise(SAMPLE_FILE_LOADERS[relativePath] ?? (async () => ""))).pipe(
    Atom.keepAlive,
  ),
);

export const SAMPLE_SKILLS: ReadonlyArray<ProviderMentionSkill> = [
  {
    name: "human-doc-writing",
    displayName: "human-doc-writing",
    // oxlint-disable-next-line t3code/no-untranslated-copy -- the skill's own description, as its file states it
    description: "写作或修改中文文章、文档、PRD、README、教程、发布说明和业务复盘。",
  },
];

const VERSION_IDS = {
  agyV2: "6d0c2f9e-5b1a-4c4e-9f3a-2a7f1c0b9e01",
  codexV1: "6d0c2f9e-5b1a-4c4e-9f3a-2a7f1c0b9e02",
  claudeV1: "6d0c2f9e-5b1a-4c4e-9f3a-2a7f1c0b9e03",
  agyV1: "6d0c2f9e-5b1a-4c4e-9f3a-2a7f1c0b9e04",
} as const;

const SAMPLE_DEMO_PAGES: Readonly<Record<string, string>> = {
  [VERSION_IDS.agyV2]: "agy-v2",
  [VERSION_IDS.codexV1]: "codex-v1",
  [VERSION_IDS.claudeV1]: "claude-v1",
  [VERSION_IDS.agyV1]: "agy-v1",
};

/** Today at a wall-clock time, so the library files the versions under "Today" as the demo does. */
const todayAt = (hours: number, minutes: number) => {
  const date = new Date();
  date.setHours(hours, minutes, 0, 0);
  return date.toISOString();
};

const DEMO_TITLES = {
  editorial: "编辑杂志风报名页",
  schedule: "日程卡片风报名页",
  minimal: "极简表单风报名页",
} as const;

/** Newest first, as the library lists them. */
export function sampleDemoVersions(): ReadonlyArray<VibeBossDemoVersion> {
  return [
    {
      id: VERSION_IDS.agyV2,
      authorId: null,
      agent: "Antigravity",
      agentKind: "antigravity",
      title: DEMO_TITLES.minimal,
      seq: 2,
      submittedAt: todayAt(14, 26),
    },
    {
      id: VERSION_IDS.codexV1,
      authorId: null,
      agent: "Codex",
      agentKind: "codex",
      title: DEMO_TITLES.schedule,
      seq: 1,
      submittedAt: todayAt(14, 19),
    },
    {
      id: VERSION_IDS.claudeV1,
      authorId: null,
      agent: "Claude",
      agentKind: "claude",
      title: DEMO_TITLES.editorial,
      seq: 1,
      submittedAt: todayAt(14, 18),
    },
    {
      id: VERSION_IDS.agyV1,
      authorId: null,
      agent: "Antigravity",
      agentKind: "antigravity",
      title: DEMO_TITLES.minimal,
      seq: 1,
      submittedAt: todayAt(14, 17),
    },
  ];
}

export const SAMPLE_DEMO_LAYOUT: DemoLayout = [
  VERSION_IDS.claudeV1,
  VERSION_IDS.codexV1,
  VERSION_IDS.agyV2,
];

export function sampleSlotStatuses(
  versions: ReadonlyArray<VibeBossDemoVersion>,
  layout: DemoLayout,
): ReadonlyArray<SlotStatus> {
  return layout.flatMap((versionId, index) => {
    const version = versions.find((candidate) => candidate.id === versionId);
    if (version === undefined) return [];
    const slot = (index + 1) as SlotStatus["slot"];
    return [
      {
        slot,
        versionId: version.id,
        seq: version.seq,
        status: {
          agent: version.agent,
          agentKind: version.agentKind,
          progress: 100,
          waiting: false,
          failed: false,
          title: version.title,
          version: version.id,
        },
      },
    ];
  });
}
