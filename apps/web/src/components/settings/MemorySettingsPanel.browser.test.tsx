import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import type { TasteEntry } from "@t3tools/contracts/vibebossTaste";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import "../../index.css";

const ENV = EnvironmentId.make("env");
const OTHER = EnvironmentId.make("other-box");

/** One server for the page: its settings, taste memory and rules config, with what was saved. */
const server = vi.hoisted(() => ({
  listeners: new Set<() => void>(),
  settings: {} as Record<string, unknown>,
  settingsPatches: [] as Array<Record<string, unknown>>,
  scopedPatches: [] as Array<Record<string, unknown>>,
  taste: [] as Array<TasteEntry>,
  tasteUpdates: [] as Array<unknown>,
  /** Relations and the like each entry's details add to what the list has. */
  details: {} as Record<string, Record<string, unknown>>,
  /** Every command the page sent, with the environment it went to. */
  commands: [] as Array<{ label: string; environmentId: unknown; input: unknown }>,
  /** The environment the settings page is on. */
  environmentId: "env" as string,
  configVersion: 1,
  config: {} as Record<string, unknown>,
  cachedPreview: false,
  projects: [] as Array<unknown>,
  memory: null as unknown,
  /**
   * Readers of each project's memory query. The query refetches when its first reader mounts and
   * keeps its result while one is still reading, so `memoryFetches` counts what reaches the server.
   */
  memoryReaders: new Map<string, number>(),
  memoryFetches: 0,
  version: 0,
}));

const notify = () => {
  server.version += 1;
  for (const listener of server.listeners) listener();
};
const useServer = () =>
  useSyncExternalStore(
    (listener) => {
      server.listeners.add(listener);
      return () => server.listeners.delete(listener);
    },
    () => server.version,
  );
const currentSettings = () => ({ ...DEFAULT_UNIFIED_SETTINGS, ...server.settings }) as never;

vi.mock(import("../../state/vibeboss"), async () => {
  const { Atom } = await import("effect/reactivity");
  const allowed = Atom.make(true);
  return {
    vibeBossEnvironment: new Proxy(
      {},
      {
        get: (_target, key: string) =>
          Object.assign(
            (target?: { input?: { projectId?: string; filter?: string; id?: string } }) =>
              key === "memory"
                ? `memory:${target?.input?.projectId ?? ""}`
                : key === "tasteList" && target?.input?.filter === "superseded"
                  ? "tasteList:superseded"
                  : key === "tasteDetail"
                    ? `tasteDetail:${target?.input?.id ?? ""}`
                    : key,
            { label: key, permissionAtom: () => allowed },
          ),
      },
    ) as never,
  };
});
vi.mock(import("../../vibebossTasteReload"), () => ({
  useTasteReload: () => () => notify(),
}));
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((key: unknown) => {
    useServer();
    const memoryKey = typeof key === "string" && key.startsWith("memory:") ? key : null;
    useEffect(() => {
      if (memoryKey === null) return;
      const readers = server.memoryReaders.get(memoryKey) ?? 0;
      if (readers === 0) server.memoryFetches += 1;
      server.memoryReaders.set(memoryKey, readers + 1);
      return () => {
        server.memoryReaders.set(memoryKey, (server.memoryReaders.get(memoryKey) ?? 1) - 1);
      };
    }, [memoryKey]);
    const detailId =
      typeof key === "string" && key.startsWith("tasteDetail:") ? key.slice(12) : null;
    const detailEntry =
      detailId === null ? undefined : server.taste.find((entry) => entry.id === detailId);
    const data =
      key === "tasteList"
        ? { enabled: true, entries: server.taste.filter((e) => !e.supersededBy), scenes: [] }
        : key === "tasteList:superseded"
          ? { enabled: true, entries: server.taste.filter((e) => e.supersededBy), scenes: [] }
          : detailId !== null
            ? detailEntry === undefined
              ? null
              : {
                  entry: detailEntry,
                  replacement: null,
                  replaces: [],
                  relations: [],
                  restoreId: null,
                  ...server.details[detailId],
                }
            : key === "personalMemory"
              ? {
                  running: null,
                  lastTidyAt: null,
                  log: [],
                  preview: server.cachedPreview
                    ? { id: "p1", baseRevision: "r1", count: 1, text: "- Weekly birdwatching" }
                    : undefined,
                }
              : memoryKey !== null
                ? server.memory
                : null;
    return {
      data,
      dataUpdatedAt: 0,
      error: null,
      failure: null,
      isPending: false,
      isSuccess: data !== null,
      refresh: () => {
        if (
          key === "personalMemory" &&
          server.cachedPreview &&
          server.config.personalMemoryWriteMode === "manual"
        ) {
          server.cachedPreview = false;
          notify();
        }
      },
    };
  }) as never,
}));
vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: ((command: { label: string }) =>
    async (request: { environmentId: unknown; input: unknown }) => {
      server.commands.push({
        label: command.label,
        environmentId: request.environmentId,
        input: request.input,
      });
      if (command.label === "saveConfig") {
        const { patch } = request.input as { patch: Record<string, unknown> };
        server.config = { ...server.config, ...patch };
        server.configVersion += 1;
        notify();
        return AsyncResult.success({
          state: {
            config: server.config,
            configVersion: `v${server.configVersion}`,
            files: [],
            targets: [],
          },
          backups: [],
          pendingFiles: [],
          externalFiles: [],
        });
      }
      if (command.label === "tasteUpdate") {
        const { id, fields } = request.input as { id: string; fields: Partial<TasteEntry> };
        server.tasteUpdates.push(request.input);
        server.taste = server.taste.map((entry) =>
          entry.id === id ? { ...entry, ...fields, version: entry.version + 1 } : entry,
        );
        notify();
      }
      return AsyncResult.success({});
    }) as never,
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: ((_id: unknown, select?: (settings: unknown) => unknown) => {
    useServer();
    const settings = currentSettings();
    return select ? select(settings) : settings;
  }) as never,
  useUpdateEnvironmentSettings: (() => (patch: Record<string, unknown>) => {
    server.settingsPatches.push(patch);
    server.settings = { ...server.settings, ...patch };
    notify();
  }) as never,
}));
vi.mock(import("./useScopedSettings"), async (original) => ({
  ...(await original()),
  useScopedSettings: (() => {
    useServer();
    return currentSettings();
  }) as never,
  useUpdateScopedSettings: (() => (patch: Record<string, unknown>) => {
    server.scopedPatches.push(patch);
    server.settings = { ...server.settings, ...patch };
    notify();
  }) as never,
}));
vi.mock(import("./SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useSettingsScope: (() => ({
    environment: { environmentId: server.environmentId, label: "Mac", serverConfig: null },
    scope: { kind: "environment", label: "Mac", environmentIds: [server.environmentId] },
    connectedEnvironments: [{ environmentId: server.environmentId, serverConfig: null }],
    targets: [],
  })) as never,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: () => ENV,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => server.projects) as never,
  useThreadShells: () => [],
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
}));
vi.mock(import("../../textGenerators"), async (original) => ({
  ...(await original()),
  // The personal memory picker lists text generators; the memory model lists agents.
  useTextGenerationTargets: ((input: { selections: ReadonlyArray<unknown> }) =>
    input.selections.length < 2
      ? {
          entries: [],
          providers: [
            {
              instanceId: "deepseek",
              driver: "codex",
              displayName: "DeepSeek API",
              enabled: true,
              models: [{ slug: "deepseek-chat", name: "deepseek-chat" }],
            },
          ],
        }
      : {
          entries: [
            {
              instanceId: "codex",
              driverKind: "codex",
              enabled: true,
              isAvailable: true,
              models: [{ slug: "gpt-5", name: "GPT-5" }],
            },
          ],
          providers: [],
        }) as never,
}));
vi.mock(import("./settingsLayout"), async (original) => ({
  ...(await original()),
  SettingsPageContainer: (({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  )) as never,
  SettingsSection: (({ title, children }: { title: string; children: ReactNode }) => (
    <section aria-label={title}>{children}</section>
  )) as never,
  SettingsRow: (({
    id,
    title,
    control,
    children,
  }: {
    id?: string;
    title: ReactNode;
    control?: ReactNode;
    children?: ReactNode;
  }) => (
    <div id={id}>
      <div>{title}</div>
      {control}
      {children}
    </div>
  )) as never,
}));
vi.mock(import("../vibeboss/VibeBossShared"), async (original) => ({
  ...(await original()),
  useVibeBossStateFor: ((environmentId: unknown) => {
    useServer();
    return {
      environmentId,
      data: { config: server.config, configVersion: `v${server.configVersion}`, files: [] },
      dataUpdatedAt: server.configVersion,
      error: null,
      refresh: () => {},
    };
  }) as never,
}));

const { MemorySettingsPanel } = await import("./MemorySettingsPanel");
const { useRulesPageStore } = await import("../../vibebossRuleReviewStore");

function tasteEntry(id: string, title: string, change: Partial<TasteEntry>): TasteEntry {
  return {
    id,
    title,
    scene: "ui",
    avoid: "避开",
    want: "想要",
    recallWhen: "做页面时",
    version: 3,
    status: "watch",
    selectionProblem: false,
    scriptable: null,
    revisions: 0,
    author: "user",
    editedByUser: false,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    sources: [],
    weeklyHits: [
      { week: "2026-W48", tasks: 2, injections: 2, corrections: 1 },
      { week: "2026-W49", tasks: 2, injections: 2, corrections: 0 },
    ],
    ...change,
  };
}

/** A fresh server with taste memory on: one entry per category given and one unclassified. */
function freshServer() {
  server.settings = { tasteMemoryEnabled: true, judgeModel: null, memoryModelSelection: null };
  server.environmentId = ENV;
  server.commands = [];
  server.configVersion = 1;
  server.cachedPreview = false;
  server.config = { sharedRules: "# 关于我\n\n- 先给结论", perAgent: {}, members: [] };
  server.projects = [];
  server.memory = null;
  server.memoryReaders = new Map();
  server.memoryFetches = 0;
  useRulesPageStore.setState({
    drafts: {},
    memoryPageKeys: [],
    landed: null,
    awaitingReload: null,
  });
  server.settingsPatches = [];
  server.scopedPatches = [];
  server.tasteUpdates = [];
  server.details = {};
  server.taste = [
    tasteEntry("a", "详情放右面板", { scene: "ui", status: "ok" }),
    tasteEntry("b", "泳道图竖着画", { scene: "diagram" }),
    tasteEntry("c", "流程图节点文字要短", { scene: null }),
  ];
  notify();
}

const tab = (name: string) =>
  page.getByRole("group", { name: "Memory" }).getByRole("button", { name, exact: true });
const filters = () => page.getByRole("group", { name: "Category" });
const row = (title: string) => page.getByRole("button", { name: new RegExp(title) });

describe("Memory settings page", () => {
  it("switches between its four tabs", async () => {
    freshServer();
    await using _screen = await render(<MemorySettingsPanel tab={undefined} entry={undefined} />);

    await expect.element(page.getByRole("region", { name: "All memory" })).toBeVisible();
    await userEvent.click(tab("Personal memory"));
    await expect.element(page.getByRole("textbox", { name: "Personal memory" })).toBeVisible();
    await userEvent.click(tab("Pitfall memory"));
    await expect.element(row("泳道图竖着画")).toBeVisible();
    await userEvent.click(tab("Project memory"));
    await expect.element(page.getByText("No projects yet")).toBeVisible();
    await userEvent.click(tab("Overview"));
    await expect.element(page.getByRole("region", { name: "All memory" })).toBeVisible();
  });

  it("opens a model from the overview in the side panel", async () => {
    freshServer();
    await using _screen = await render(<MemorySettingsPanel tab={undefined} entry={undefined} />);

    await userEvent.click(page.getByRole("button", { name: "Pick · Matched by keywords" }));
    const aside = page.getByRole("complementary");
    await expect.element(aside.getByRole("group", { name: "Judge model protocol" })).toBeVisible();
    // Opened to set one up, it starts on the recommended SystemOne with the sign-up offer.
    await expect
      .element(aside.getByRole("button", { name: "SystemOne" }))
      .toHaveAttribute("aria-pressed", "true");
    await expect.element(aside.getByRole("button", { name: "Sign up" })).toBeVisible();
    await userEvent.click(aside.getByRole("button", { name: "Close" }));
    await expect.element(aside).not.toBeInTheDocument();
  });

  it("saves the memory model, judge model and taste memory switch", async () => {
    freshServer();
    await using _screen = await render(<MemorySettingsPanel tab={undefined} entry={undefined} />);

    await userEvent.click(
      page.getByRole("switch", { name: "Use a separate memory model" }).first(),
    );
    expect(server.scopedPatches.at(-1)?.memoryModelSelection).not.toBeNull();

    await userEvent.click(page.getByRole("switch", { name: "Pitfall memory" }));
    expect(server.settingsPatches.at(-1)).toEqual({ tasteMemoryEnabled: false });
    await expect
      .element(page.getByRole("region", { name: "All memory" }).getByText("Off", { exact: true }))
      .toBeVisible();

    const judge = page.getByRole("region", { name: "Judge model" });
    await userEvent.click(judge.getByRole("button", { name: "SystemOne" }));
    await userEvent.fill(judge.getByRole("textbox", { name: "API Key" }), "sk-test");
    await userEvent.click(judge.getByRole("button", { name: "Save" }));
    await vi.waitFor(() =>
      expect(server.settingsPatches.at(-1)).toEqual({
        judgeModel: {
          protocol: "systemone",
          baseUrl: "https://console.nace.ai",
          model: "drex-max-v1.2",
          apiKey: "sk-test",
        },
      }),
    );
    await expect
      .element(page.getByRole("button", { name: "Pick · drex-max-v1.2" }).first())
      .toBeVisible();
  });

  it("tells when taste memory is off and turns it back on from the tab", async () => {
    freshServer();
    server.settings = { ...server.settings, tasteMemoryEnabled: false };
    await using _screen = await render(<MemorySettingsPanel tab="taste" entry={undefined} />);

    await expect
      .element(page.getByText("Pitfall memory is off. It no longer learns or brings entries in."))
      .toBeVisible();
    await expect.element(row("泳道图竖着画")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Turn on" }));
    expect(server.settingsPatches.at(-1)).toEqual({ tasteMemoryEnabled: true });
  });

  it("opens the entry it was sent to, and only the taste tab when that entry is gone", async () => {
    freshServer();
    const first = await render(<MemorySettingsPanel tab="taste" entry="c" />);
    await expect
      .element(page.getByRole("complementary").getByText("流程图节点文字要短"))
      .toBeVisible();
    await first[Symbol.asyncDispose]();

    await using _gone = await render(<MemorySettingsPanel tab="taste" entry="deleted" />);
    await expect.element(row("泳道图竖着画")).toBeVisible();
    await expect.element(page.getByRole("complementary")).not.toBeInTheDocument();
  });
});

describe("Where pitfall memory came from", () => {
  it("names the conversation an entry was saved from and marks the one just saved", async () => {
    freshServer();
    server.taste = [
      tasteEntry("a", "详情放右面板", {
        originThread: {
          threadId: "thread-1" as never,
          title: "记忆页文案调整",
          at: "2026-12-06T08:42:00.000Z",
        },
      }),
      tasteEntry("b", "泳道图竖着画", {
        scene: "diagram",
        originThread: { threadId: "thread-2" as never, title: "旧的一次会话" },
      }),
      tasteEntry("c", "流程图节点文字要短", { scene: "diagram" }),
    ];
    await using _screen = await render(<MemorySettingsPanel tab="taste" entry="a" fresh />);
    await expect.element(row("详情放右面板").getByText(/记忆页文案调整/u)).toBeVisible();
    await expect.element(row("详情放右面板").getByText("Just saved")).toBeVisible();
    // An older entry without a time shows when it was created.
    await expect.element(row("泳道图竖着画").getByText(/旧的一次会话/u)).toBeVisible();
    expect(row("泳道图竖着画").getByText("Just saved").elements()).toHaveLength(0);
    // Entries with no conversation stay as they were.
    expect(
      row("流程图节点文字要短")
        .getByText(/From the conversation/u)
        .elements(),
    ).toHaveLength(0);
  });

  it("names the same conversation in the details, and says by hand only for hand-made entries", async () => {
    freshServer();
    server.taste = [
      tasteEntry("a", "详情放右面板", {
        originThread: {
          threadId: "thread-1" as never,
          title: "记忆页文案调整",
          at: "2026-12-06T08:42:00.000Z",
        },
      }),
      tasteEntry("c", "流程图节点文字要短", { scene: "diagram" }),
    ];
    const first = await render(<MemorySettingsPanel tab="taste" entry="a" fresh />);
    const details = page.getByRole("complementary");
    await expect.element(details.getByText(/记忆页文案调整/u)).toBeVisible();
    expect(details.getByText("Added by hand").elements()).toHaveLength(0);
    await first[Symbol.asyncDispose]();

    await using _hand = await render(<MemorySettingsPanel tab="taste" entry="c" />);
    await expect.element(page.getByRole("complementary").getByText("Added by hand")).toBeVisible();
  });
});

describe("Taste memory categories", () => {
  it("offers only the categories that have entries, plus the unclassified ones", async () => {
    freshServer();
    await using _screen = await render(<MemorySettingsPanel tab="taste" entry={undefined} />);

    await expect.element(filters().getByRole("button", { name: "All" })).toBeVisible();
    await expect.element(filters().getByRole("button", { name: "UI & prototypes" })).toBeVisible();
    await expect.element(filters().getByRole("button", { name: "Diagrams" })).toBeVisible();
    await expect.element(filters().getByRole("button", { name: "1 unclassified" })).toBeVisible();
    expect(filters().getByRole("button").elements()).toHaveLength(4);
  });

  it("shows an unclassified entry as not active, with no trend", async () => {
    freshServer();
    await using _screen = await render(<MemorySettingsPanel tab="taste" entry={undefined} />);

    const unclassified = row("流程图节点文字要短");
    await expect.element(unclassified).toBeVisible();
    expect(unclassified.element().textContent).toContain("Unclassified");
    expect(unclassified.element().textContent).toContain("Not active");
    expect(unclassified.element().querySelector("svg")).toBeNull();
    expect(row("详情放右面板").element().textContent).toContain("UI & prototypes");
    expect(row("详情放右面板").element().textContent).toContain("Effective");
    expect(row("泳道图竖着画").element().querySelector("svg")).not.toBeNull();
  });

  it("lists superseded entries apart, read-only, with a restore", async () => {
    freshServer();
    server.taste = [
      tasteEntry("a", "详情放右面板", { scene: "ui", status: "ok" }),
      tasteEntry("old", "详情用弹窗", { scene: "ui", supersededBy: "a" }),
    ];
    server.details = {
      old: { replacement: { id: "a", title: "详情放右面板", version: 3 }, restoreId: "r1" },
    };
    await using _screen = await render(<MemorySettingsPanel tab="taste" entry={undefined} />);

    await expect.element(row("详情放右面板")).toBeVisible();
    expect(row("详情用弹窗").elements()).toHaveLength(0);
    await userEvent.click(filters().getByRole("button", { name: "Superseded 1" }));
    await userEvent.click(row("详情用弹窗"));
    const aside = page.getByRole("complementary");
    await expect.element(aside.getByRole("textbox", { name: "Avoid" })).toHaveAttribute("readonly");
    await expect.element(aside.getByRole("button", { name: "Delete" })).not.toBeInTheDocument();
    await expect.element(aside.getByText("Superseded by")).toBeVisible();
    await userEvent.click(aside.getByRole("button", { name: "Restore" }));

    await vi.waitFor(() =>
      expect(server.commands.find((c) => c.label === "tasteRestore")?.input).toMatchObject({
        id: "old",
        expectedVersion: 3,
        restoreId: "r1",
      }),
    );
  });

  it("links a related entry and disconnects one", async () => {
    freshServer();
    server.details = {
      a: {
        relations: [
          { id: "b", title: "泳道图竖着画", version: 3, origin: "automatic", reason: "同一产出" },
        ],
      },
    };
    await using _screen = await render(<MemorySettingsPanel tab="taste" entry="a" />);

    const aside = page.getByRole("complementary");
    await userEvent.click(aside.getByRole("button", { name: "Disconnect 泳道图竖着画" }));
    await vi.waitFor(() =>
      expect(server.commands.find((c) => c.label === "tasteSetRelation")?.input).toEqual({
        id: "a",
        expectedVersion: 3,
        relatedId: "b",
        expectedRelatedVersion: 3,
        connected: false,
      }),
    );

    await userEvent.click(aside.getByRole("button", { name: "Add related" }));
    await userEvent.click(aside.getByRole("button", { name: "Add", exact: true }));
    await vi.waitFor(() =>
      expect(server.commands.filter((c) => c.label === "tasteSetRelation")[1]?.input).toEqual({
        id: "a",
        expectedVersion: 3,
        relatedId: "c",
        expectedRelatedVersion: 3,
        connected: true,
      }),
    );
  });

  it("shows an entry's exception and saves it cleared", async () => {
    freshServer();
    server.taste = [
      tasteEntry("a", "详情放右面板", { scene: "ui", status: "ok", exception: "设置页除外" }),
    ];
    await using _screen = await render(<MemorySettingsPanel tab="taste" entry={undefined} />);

    await userEvent.click(row("详情放右面板"));
    const aside = page.getByRole("complementary");
    const exception = aside.getByRole("textbox", { name: "Exception" });
    await expect.element(exception).toHaveValue("设置页除外");
    await userEvent.clear(exception);
    await userEvent.click(aside.getByRole("button", { name: "Save", exact: true }));

    await vi.waitFor(() => expect(server.tasteUpdates).toHaveLength(1));
    expect(server.tasteUpdates[0]).toMatchObject({ fields: { exception: "" } });
  });

  it("saves a category chosen for an unclassified entry and follows it in the filter", async () => {
    freshServer();
    await using _screen = await render(<MemorySettingsPanel tab="taste" entry={undefined} />);

    await userEvent.click(filters().getByRole("button", { name: "1 unclassified" }));
    await userEvent.click(row("流程图节点文字要短"));
    const aside = page.getByRole("complementary");
    const save = aside.getByRole("button", { name: "Save", exact: true });
    await expect
      .element(aside.getByRole("combobox", { name: "Category" }))
      .toHaveTextContent("Choose a category");
    await expect.element(save).toBeDisabled();

    await userEvent.click(aside.getByRole("combobox", { name: "Category" }));
    await userEvent.click(page.getByRole("option", { name: "Diagrams" }));
    await expect.element(save).toBeEnabled();
    await userEvent.click(save);

    await vi.waitFor(() => expect(server.tasteUpdates).toHaveLength(1));
    expect(server.tasteUpdates[0]).toEqual({
      id: "c",
      expectedVersion: 3,
      fields: {
        scene: "diagram",
        title: "流程图节点文字要短",
        avoid: "避开",
        want: "想要",
        recallWhen: "做页面时",
        exception: "",
      },
    });
    await expect
      .element(filters().getByRole("button", { name: "Diagrams" }))
      .toHaveAttribute("aria-pressed", "true");
    await expect.element(row("流程图节点文字要短")).toBeVisible();
    await expect.element(row("泳道图竖着画")).toBeVisible();
    expect(
      filters()
        .getByRole("button", { name: /unclassified/ })
        .elements(),
    ).toHaveLength(0);
  });
});

const writes = () =>
  server.commands.filter(
    (command) => command.label === "saveConfig" || command.label === "syncRules",
  );

describe("Memory settings page fixes", () => {
  it("clears a pending preview when saving the confirmation mode changes its revision", async () => {
    freshServer();
    const remote = EnvironmentId.make("preview-box");
    server.environmentId = remote;
    server.cachedPreview = true;
    await using _screen = await render(<MemorySettingsPanel tab="personal" entry={undefined} />);
    const apply = page.getByRole("button", { name: "Write to memory" });
    await expect.element(apply).toBeVisible();
    await userEvent.click(page.getByRole("switch", { name: "Confirm memory changes" }));
    await expect.element(page.getByRole("textbox", { name: "Personal memory" })).toBeVisible();
    await expect.element(apply).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Discard" })).not.toBeInTheDocument();
    await expect.element(page.getByText("- Weekly birdwatching")).not.toBeInTheDocument();
    expect(writes()).toMatchObject([
      { environmentId: remote, input: { patch: { personalMemoryWriteMode: "manual" } } },
    ]);
    expect(server.commands.some(({ label }) => label === "resolvePersonalMemoryPreview")).toBe(
      false,
    );
  });

  it("reads and saves personal memory on the environment the page is on", async () => {
    freshServer();
    server.environmentId = OTHER;
    await using _screen = await render(<MemorySettingsPanel tab="personal" entry={undefined} />);

    await userEvent.fill(page.getByRole("textbox", { name: "Personal memory" }), "# 另一台");
    await userEvent.click(page.getByRole("button", { name: "Save", exact: true }));
    await vi.waitFor(() =>
      expect(writes().map((command) => command.label)).toEqual(["saveConfig"]),
    );
    expect(writes().every((command) => command.environmentId === OTHER)).toBe(true);
    expect(server.commands.find((command) => command.label === "saveConfig")?.input).toEqual({
      expectedVersion: "v1",
      patch: { sharedRules: "# 另一台" },
    });

    await userEvent.click(page.getByRole("switch", { name: "Confirm memory changes" }));
    await vi.waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1]?.environmentId).toBe(OTHER);
  });

  it("opening the overview saves nothing, not even a first personal memory model", async () => {
    freshServer();
    server.config = { ...server.config, memoryApi: undefined };
    await using _screen = await render(<MemorySettingsPanel tab={undefined} entry={undefined} />);

    await expect.element(page.getByRole("region", { name: "Personal memory" })).toBeVisible();
    // A save starts with a draft, synchronously, so a picker that saved on mount left one.
    expect(useRulesPageStore.getState().drafts).toEqual({});
    expect(writes()).toEqual([]);
    expect(server.settingsPatches).toEqual([]);
    expect(server.scopedPatches).toEqual([]);
  });

  it("shows the judge model saved in the side panel in the overview, with nothing left to save", async () => {
    freshServer();
    await using _screen = await render(<MemorySettingsPanel tab={undefined} entry={undefined} />);

    await userEvent.click(page.getByRole("button", { name: "Pick · Matched by keywords" }));
    const aside = page.getByRole("complementary");
    await userEvent.click(aside.getByRole("button", { name: "SystemOne" }));
    await userEvent.fill(aside.getByRole("textbox", { name: "API Key" }), "sk-test");
    await userEvent.click(aside.getByRole("button", { name: "Save" }));
    await vi.waitFor(() =>
      expect(server.settings.judgeModel).toMatchObject({ protocol: "systemone" }),
    );
    await userEvent.click(aside.getByRole("button", { name: "Close" }));

    const judge = page.getByRole("region", { name: "Judge model" });
    await expect
      .element(judge.getByRole("button", { name: "SystemOne" }))
      .toHaveAttribute("aria-pressed", "true");
    expect(judge.getByRole("button", { name: "Save" }).elements()).toHaveLength(0);
  });

  it("moves to the overview when a search result lands there from another tab", async () => {
    freshServer();
    await using screen = await render(<MemorySettingsPanel tab="taste" entry={undefined} />);

    await expect.element(row("泳道图竖着画")).toBeVisible();
    await screen.router?.navigate({ to: "/", hash: "judge-model" });
    await expect.element(page.getByRole("region", { name: "All memory" })).toBeVisible();
  });

  it("sums up every kind of memory in the overview", async () => {
    freshServer();
    server.projects = [{ id: "p1", environmentId: ENV, title: "VibeBoss", workspaceRoot: "/vb" }];
    server.memory = {
      available: true,
      exists: true,
      folder: "/vb/.vibeboss-memory",
      legacy: false,
      files: [
        {
          path: "current.md",
          kind: "current",
          title: "current",
          modifiedAt: "2026-12-04T01:00:00.000Z",
          size: 10,
        },
        {
          path: "decisions.md",
          kind: "decisions",
          title: "decisions",
          modifiedAt: "2026-12-04T01:00:00.000Z",
          size: 10,
        },
      ],
      recent: [],
      logCount: 0,
    };
    await using _screen = await render(<MemorySettingsPanel tab={undefined} entry={undefined} />);

    const all = page.getByRole("region", { name: "All memory" });
    await expect.element(all.getByText("3 entries · 1 effective · 1 unclassified")).toBeVisible();
    await expect.element(all.getByText("1 projects · 2 files")).toBeVisible();
    await expect.element(all.getByText(/characters/)).toBeVisible();
  });

  it("lists a project's memory files with their kinds, names opening in the side panel", async () => {
    freshServer();
    server.projects = [{ id: "p1", environmentId: ENV, title: "VibeBoss", workspaceRoot: "/vb" }];
    server.memory = {
      available: true,
      exists: true,
      folder: "/vb/.vibeboss-memory",
      legacy: false,
      files: [
        {
          path: "current.md",
          kind: "current",
          title: "current",
          modifiedAt: "2026-12-04T01:00:00.000Z",
          size: 10,
        },
      ],
      recent: [],
      logCount: 0,
    };
    await using _screen = await render(<MemorySettingsPanel tab="project" entry={undefined} />);

    const project = page.getByRole("button", { name: "VibeBoss", exact: true });
    await expect.element(project).toHaveAttribute("data-slot", "inline-button");
    const files = page.getByRole("region", { name: "VibeBoss · memory files" });
    await expect.element(files.getByText("Current state")).toBeVisible();
    const file = files.getByRole("button", { name: "current.md" });
    await expect.element(file).toHaveAttribute("data-slot", "inline-button");
  });
});

const memoryFiles = (count: number) => ({
  available: true,
  exists: true,
  folder: "/vb/.vibeboss-memory",
  legacy: false,
  files: Array.from({ length: count }, (_, index) => ({
    path: `spec/规范${index}.md`,
    kind: "spec",
    title: `规范${index}`,
    modifiedAt: "2026-12-04T01:00:00.000Z",
    size: 10,
  })),
  recent: [],
  logCount: 0,
});

describe("Memory settings page, second review", () => {
  it("reads each project's memory once while the page stays open, whichever tabs are shown", async () => {
    freshServer();
    server.projects = [
      { id: "p1", environmentId: ENV, title: "VibeBoss", workspaceRoot: "/vb" },
      { id: "p2", environmentId: ENV, title: "EchoInk", workspaceRoot: "/ei" },
    ];
    server.memory = memoryFiles(2);
    await using _screen = await render(<MemorySettingsPanel tab={undefined} entry={undefined} />);

    await expect
      .element(page.getByRole("region", { name: "All memory" }).getByText("2 projects · 4 files"))
      .toBeVisible();
    expect(server.memoryFetches).toBe(2);
    await userEvent.click(tab("Pitfall memory"));
    await expect.element(row("泳道图竖着画")).toBeVisible();
    await userEvent.click(tab("Overview"));
    await userEvent.click(tab("Project memory"));
    await expect.element(page.getByRole("button", { name: "EchoInk", exact: true })).toBeVisible();
    expect(server.memoryFetches).toBe(2);
  });

  it("keeps saying how many taste memories work, even none", async () => {
    freshServer();
    server.taste = server.taste.map((entry) => ({ ...entry, status: "watch" as const }));
    await using _screen = await render(<MemorySettingsPanel tab={undefined} entry={undefined} />);

    await expect
      .element(
        page
          .getByRole("region", { name: "All memory" })
          .getByText("3 entries · 0 effective · 1 unclassified"),
      )
      .toBeVisible();
  });

  it("shows a personal memory draft left from before and lets it be discarded", async () => {
    freshServer();
    useRulesPageStore.setState({
      drafts: { sharedRules: { value: "# 旧草稿", base: server.config.sharedRules, rev: 1 } },
      memoryPageKeys: ["sharedRules"],
    });
    await using _screen = await render(<MemorySettingsPanel tab="personal" entry={undefined} />);

    const text = page.getByRole("textbox", { name: "Personal memory" });
    await expect.element(text).toHaveValue("# 旧草稿");
    await userEvent.click(page.getByRole("button", { name: "Discard" }));
    await expect.element(text).toHaveValue("# 关于我\n\n- 先给结论");
    expect(useRulesPageStore.getState().drafts).toEqual({});
    expect(writes()).toEqual([]);
  });
});
