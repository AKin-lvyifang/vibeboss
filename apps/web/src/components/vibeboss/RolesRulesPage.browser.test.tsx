import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  VibeBossError,
  type OrganizeResult,
  type VibeBossRuleFile,
  type VibeBossConfig,
  type VibeBossSaveConfigInput,
  type VibeBossState,
} from "@t3tools/contracts/vibeboss";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useSyncExternalStore, type ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { setRulesFlow } from "../../vibebossRulesFlow";
import { setRulesPage, useRulesPageStore } from "../../vibebossRuleReviewStore";
import { toastManager } from "../ui/toast";

const ENV = EnvironmentId.make("env");

/** A server that applies each save when it arrives and answers only when the test lets it. */
const server = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = {
    config: null as unknown as VibeBossConfig,
    version: 1,
    snapshot: null as unknown,
    /** While set, the page's reads wait here until the test lets them land. */
    heldReloads: null as Array<() => void> | null,
    saves: [] as Array<{ readonly input: VibeBossSaveConfigInput; readonly release: () => void }>,
    /** What a file looks like on disk when it is not simply in sync. */
    files: {} as Record<string, Partial<VibeBossRuleFile>>,
    /** Answers of the other rule commands, by name. */
    commands: {} as Record<
      string,
      (input: never, signal: AbortSignal | undefined) => Promise<unknown>
    >,
  };
  return { listeners, state };
});

function toState(): VibeBossState {
  const file = (targetId: string, label: string, isLead: boolean) => ({
    targetId,
    fileId: targetId,
    fileVersion: "1",
    status: "synced" as const,
    current: "",
    generated: "",
    label,
    driver: targetId === "claude" ? "claudeAgent" : "codex",
    providerInstanceIds: [targetId],
    agentPath: `/home/me/.${targetId}/RULES.md`,
    path: `/home/me/.${targetId}/RULES.md`,
    isLead,
    exists: true,
    inSync: true,
    ...server.state.files[targetId],
  });
  const files = [file("claude", "Claude", true), file("codex", "Codex", false)];
  return {
    config: server.state.config,
    configVersion: `v${server.state.version}`,
    files,
    targets: files.map(({ targetId, driver, label, isLead, providerInstanceIds }) => ({
      id: targetId,
      driver,
      label,
      isLead,
      providerInstanceIds,
      delivery: "file",
    })),
    leadTargetId: "claude",
    previewOnly: false,
    configPath: "/home/me/config.json",
  };
}

/** Another window saving: the page does not see it until it reads again. */
function saveElsewhere(change: Partial<VibeBossConfig>) {
  server.state.config = { ...server.state.config, ...change };
  server.state.version += 1;
}

let lastReadAt = 0;

/** Each read lands with its own time, as a query's `dataUpdatedAt` does, even for the same data. */
function reload() {
  lastReadAt += 1;
  server.state.snapshot = { data: toState(), at: lastReadAt };
  for (const listener of server.listeners) listener();
}

function requestReload() {
  if (server.state.heldReloads === null) reload();
  else server.state.heldReloads.push(reload);
}

function receiveSave(input: VibeBossSaveConfigInput) {
  const conflict = input.expectedVersion !== `v${server.state.version}`;
  if (!conflict) {
    const { perAgent, ...rest } = input.patch;
    const merged = { ...server.state.config.perAgent };
    for (const [agent, text] of Object.entries(perAgent ?? {})) {
      if (text === null) delete merged[agent];
      else merged[agent] = text;
    }
    server.state.config = {
      ...server.state.config,
      ...Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== null)),
      perAgent: merged,
    } as VibeBossConfig;
    server.state.version += 1;
  }
  const answer = conflict
    ? AsyncResult.failure(
        Cause.fail(new VibeBossError({ code: "config_conflict", detail: "changed" })),
      )
    : AsyncResult.success({ state: toState(), backups: [], pendingFiles: [], externalFiles: [] });
  return new Promise((resolve) => {
    server.state.saves.push({ input, release: () => resolve(answer) });
  });
}

vi.mock(import("../../state/vibeboss"), async () => {
  const { Atom } = await import("effect/reactivity");
  const allowed = Atom.make(true);
  return {
    vibeBossEnvironment: new Proxy(
      {},
      {
        get: (_target, key: string) =>
          Object.assign(() => key, { label: key, permissionAtom: () => allowed }),
      },
    ) as never,
  };
});
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: null,
    dataUpdatedAt: 0,
    error: null,
    failure: null,
    isPending: false,
    isSuccess: false,
    refresh: () => {},
  })) as never,
}));
vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: ((command: { label: string }) =>
    async (request: { input: unknown }, call?: { signal?: AbortSignal }) => {
      if (command.label === "saveConfig") {
        return receiveSave(request.input as VibeBossSaveConfigInput);
      }
      const answer = server.state.commands[command.label];
      if (answer !== undefined) return answer(request.input as never, call?.signal);
      return AsyncResult.success({});
    }) as never,
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: ((_id: unknown, select?: (settings: unknown) => unknown) => {
    const settings = {
      tasteMemoryEnabled: false,
      textGenerators: {},
      providerInstances: {},
      projectSettingsOverrides: {},
      textGenerationModelSelection: { instanceId: "codex", model: "" },
    };
    return select ? select(settings) : settings;
  }) as never,
}));
function useServerState() {
  const data = useSyncExternalStore(
    (listener) => {
      server.listeners.add(listener);
      return () => server.listeners.delete(listener);
    },
    () => server.state.snapshot as { data: VibeBossState; at: number },
  );
  return {
    environmentId: ENV,
    data: data.data,
    dataUpdatedAt: data.at,
    error: null,
    refresh: requestReload,
  } as never;
}

vi.mock(import("./VibeBossShared"), async (original) => ({
  ...(await original()),
  useVibeBossStateFor: () => useServerState(),
  useVibeBossState: () => {
    const data = useSyncExternalStore(
      (listener) => {
        server.listeners.add(listener);
        return () => server.listeners.delete(listener);
      },
      () => server.state.snapshot as { data: VibeBossState; at: number },
    );
    return {
      environmentId: ENV,
      data: data.data,
      dataUpdatedAt: data.at,
      error: null,
      refresh: requestReload,
    } as never;
  },
  useEnabledProviders: () =>
    [
      {
        instanceId: "claude",
        driver: "claudeAgent",
        displayName: "Claude",
        enabled: true,
        models: [],
      },
      { instanceId: "codex", driver: "codex", displayName: "Codex", enabled: true, models: [] },
      {
        instanceId: "agy",
        driver: "antigravity",
        displayName: "Antigravity",
        enabled: true,
        models: [],
      },
    ] as never,
  VibeBossPage: (props: { actions?: ReactNode; children: ReactNode; aside?: ReactNode }) => (
    <div>
      {props.actions}
      {props.children}
      {props.aside}
    </div>
  ),
}));

const { RolesRulesPage } = await import("./RolesRulesPage");
const { useRulesConfig } = await import("./useRulesConfig");

/** Personal memory as the Memory page edits it: its own field, its own save. */
function PersonalMemoryEditor() {
  const rules = useRulesConfig(null, "memory");
  return (
    <div>
      <textarea
        aria-label="Personal memory draft"
        value={rules.config?.sharedRules ?? ""}
        onChange={(event) => rules.edit({ sharedRules: event.target.value })}
      />
      <button type="button" onClick={() => void rules.saveDrafts("page")}>
        Save personal memory
      </button>
    </div>
  );
}

// Exercise the shared save queue independently of where the model picker is mounted.
const { ReviewModelFields } = await import("./ReviewModelFields");
function RulesAndModel() {
  const rules = useRulesConfig(null, "rules");
  return (
    <>
      <RolesRulesPage />
      <section aria-label="Model preference">
        <ReviewModelFields
          environmentId={ENV}
          value={rules.config?.reviewModel}
          onChange={(reviewModel) => void rules.saveSettings({ reviewModel })}
        />
      </section>
    </>
  );
}
const modelPicker = () =>
  page.getByRole("region", { name: "Model preference" }).getByRole("combobox", { name: "Agent" });

/** Lets the oldest held save answer; callers wait for what the page does with it. */
function answerNextSave() {
  const save = server.state.saves.shift();
  if (!save) throw new Error("no save in flight");
  save.release();
}

const pageVersion = () => (server.state.snapshot as { data: VibeBossState }).data.configVersion;

/** A fresh server and an empty page store for one test, put back when the test ends. */
function freshServer() {
  server.state.config = {
    version: 2,
    sharedRules: "",
    leadRules: "先给结论",
    perAgent: { claude: "Claude 原文", codex: "A" },
    lead: { providerInstanceId: "claude", note: "" },
    members: [],
    reviewModel: { providerInstanceId: "codex", model: "", effort: "" },
  } as unknown as VibeBossConfig;
  server.state.version = 1;
  server.state.saves = [];
  server.state.files = {};
  server.state.commands = {};
  setRulesFlow(ENV, { step: null, undo: null });
  server.state.heldReloads = null;
  reload();
  setRulesPage({
    drafts: {},
    landed: null,
    awaitingReload: null,
    inFlight: {},
    tab: "codex",
  });
  return {
    [Symbol.dispose]: () => setRulesPage({ drafts: {}, landed: null, awaitingReload: null }),
  };
}

describe("Rules page saves", () => {
  it.each(["refresh", "memory save conflict"])(
    "keeps a common rules draft until a second save confirms replacing a synced change after %s",
    async (trigger) => {
      using _server = freshServer();
      using toast = vi.spyOn(toastManager, "add");
      setRulesPage({ tab: "common-rules" });
      await using _screen = await render(
        <>
          <PersonalMemoryEditor />
          <RolesRulesPage />
        </>,
      );
      const text = page.getByRole("textbox", { name: "Common rules" });
      const save = page.getByRole("button", { name: "Save", exact: true });
      await userEvent.click(page.getByRole("button", { name: "Write manually" }));
      await userEvent.fill(text, "my draft");
      saveElsewhere({ commonRules: "from another computer" });
      if (trigger === "memory save conflict") {
        await userEvent.fill(
          page.getByRole("textbox", { name: "Personal memory draft" }),
          "memory",
        );
        await userEvent.click(page.getByRole("button", { name: "Save personal memory" }));
        await vi.waitFor(() => expect(server.state.saves).toHaveLength(1));
        answerNextSave();
      } else {
        reload();
      }
      await vi.waitFor(() =>
        expect(useRulesPageStore.getState().dataConfig?.commonRules).toBe("from another computer"),
      );

      toast.mockClear();
      await userEvent.click(save);
      await vi.waitFor(() =>
        expect(toast).toHaveBeenCalledWith(
          expect.objectContaining({
            type: "warning",
            title: expect.stringContaining("updated elsewhere"),
          }),
        ),
      );
      expect(server.state.saves).toHaveLength(0);
      expect(server.state.config.commonRules).toBe("from another computer");
      await expect.element(text).toHaveValue("my draft");

      await userEvent.click(save);
      await vi.waitFor(() => expect(server.state.saves).toHaveLength(1));
      expect(server.state.saves[0]?.input).toEqual({
        expectedVersion: pageVersion(),
        patch: { commonRules: "my draft" },
      });
      answerNextSave();
      await vi.waitFor(() =>
        expect(useRulesPageStore.getState().drafts.commonRules).toBeUndefined(),
      );
      if (trigger === "memory save conflict") {
        expect(useRulesPageStore.getState().drafts.sharedRules?.value).toBe("memory");
      }
      expect(server.state.config.commonRules).toBe("my draft");
    },
  );

  it("keeps the newer model selection after the first choice hit a conflict", async () => {
    using _server = freshServer();
    await using _screen = await render(<RulesAndModel />);
    saveElsewhere({ leadRules: "另一个窗口改的" });

    await userEvent.click(modelPicker());
    await userEvent.click(page.getByRole("option", { name: "Claude" }));
    await vi.waitFor(() => expect(server.state.saves).toHaveLength(1));
    answerNextSave();
    await vi.waitFor(() => expect(pageVersion()).toBe("v2"));

    await userEvent.click(modelPicker());
    await userEvent.click(page.getByRole("option", { name: "Antigravity" }));
    await vi.waitFor(() => expect(server.state.saves).toHaveLength(1));
    expect(server.state.saves[0]?.input.patch).toEqual({
      reviewModel: { providerInstanceId: "agy", model: "", effort: "" },
    });
    answerNextSave();

    expect(server.state.config.reviewModel?.providerInstanceId).toBe("agy");
    await vi.waitFor(() => expect(useRulesPageStore.getState().drafts).toEqual({}));
    await expect.element(modelPicker()).toHaveTextContent("Antigravity");
    await userEvent.keyboard("{Escape}");
    // Nothing is left to save, so there is no save that could carry Claude back.
    await expect.element(page.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(server.state.saves).toHaveLength(0);
    expect(server.state.config.reviewModel?.providerInstanceId).toBe("agy");
  });

  it("keeps an edit made while its save was in flight, even when it is back to the old value", async () => {
    using _server = freshServer();
    await using _screen = await render(<RolesRulesPage />);
    const codex = page.getByRole("textbox", { name: "Global rules for Codex" });

    await userEvent.fill(codex, "B");
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    await vi.waitFor(() => expect(server.state.saves).toHaveLength(1));
    expect(server.state.saves[0]?.input.patch).toEqual({ perAgent: { codex: "B" } });

    await userEvent.fill(codex, "A");
    await userEvent.click(page.getByRole("button", { name: "Claude" }));
    await userEvent.fill(
      page.getByRole("textbox", { name: "Global rules for Claude" }),
      "Claude 新写的",
    );
    answerNextSave();
    expect(server.state.config.perAgent.codex).toBe("B");
    await vi.waitFor(() => expect(useRulesPageStore.getState().landed).not.toBeNull());

    await userEvent.click(page.getByRole("button", { name: "Codex" }));
    await expect
      .element(page.getByRole("textbox", { name: "Global rules for Codex" }))
      .toHaveValue("A");
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    await vi.waitFor(() => expect(server.state.saves).toHaveLength(1));
    expect(server.state.saves[0]?.input.patch).toEqual({
      perAgent: { codex: "A", claude: "Claude 新写的" },
    });
    answerNextSave();
    expect(server.state.config.perAgent).toEqual({ claude: "Claude 新写的", codex: "A" });
    await vi.waitFor(() => expect(useRulesPageStore.getState().drafts).toEqual({}));
  });

  it("lets another window's save show through a field typed back to where it started", async () => {
    using _server = freshServer();
    await using _screen = await render(<RolesRulesPage />);
    const codex = page.getByRole("textbox", { name: "Global rules for Codex" });

    await userEvent.fill(codex, "B");
    await userEvent.fill(codex, "A");
    await userEvent.click(page.getByRole("button", { name: "Claude" }));
    await userEvent.fill(
      page.getByRole("textbox", { name: "Global rules for Claude" }),
      "Claude 新写的",
    );
    saveElsewhere({ perAgent: { claude: "Claude 原文", codex: "C" } });

    await userEvent.click(page.getByRole("button", { name: "Save" }));
    await vi.waitFor(() => expect(server.state.saves).toHaveLength(1));
    expect(server.state.saves[0]?.input.patch).toEqual({ perAgent: { claude: "Claude 新写的" } });
    answerNextSave();
    await vi.waitFor(() => expect(pageVersion()).toBe("v2"));

    await userEvent.click(page.getByRole("button", { name: "Codex" }));
    await expect
      .element(page.getByRole("textbox", { name: "Global rules for Codex" }))
      .toHaveValue("C");
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    await vi.waitFor(() => expect(server.state.saves).toHaveLength(1));
    expect(server.state.saves[0]?.input.patch).toEqual({ perAgent: { claude: "Claude 新写的" } });
    answerNextSave();
    await vi.waitFor(() => expect(useRulesPageStore.getState().landed).not.toBeNull());
    expect(server.state.config.perAgent).toEqual({ claude: "Claude 新写的", codex: "C" });
  });

  it("holds saves queued behind a conflict until the newer version is read", async () => {
    using _server = freshServer();
    await using _screen = await render(<RulesAndModel />);
    saveElsewhere({ leadRules: "另一个窗口改的" });
    server.state.heldReloads = [];

    await userEvent.fill(page.getByRole("textbox", { name: "Global rules for Codex" }), "B");
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    await vi.waitFor(() => expect(server.state.saves).toHaveLength(1));
    await userEvent.click(modelPicker());
    await userEvent.click(page.getByRole("option", { name: "Claude" }));

    answerNextSave();
    await vi.waitFor(() => expect(useRulesPageStore.getState().awaitingReload).not.toBeNull());
    expect(server.state.saves).toHaveLength(0);

    for (const land of server.state.heldReloads.splice(0)) land();
    await vi.waitFor(() => expect(server.state.saves).toHaveLength(1));
    expect(server.state.saves[0]?.input.expectedVersion).toBe("v2");
    expect(server.state.saves[0]?.input.patch).toEqual({
      reviewModel: { providerInstanceId: "claude", model: "", effort: "" },
    });
    server.state.heldReloads = null;
    answerNextSave();
    await vi.waitFor(() => expect(useRulesPageStore.getState().landed).not.toBeNull());
    expect(server.state.config.reviewModel?.providerInstanceId).toBe("claude");
  });

  it("an answer that comes back after leaving the page clears only the edit it carried", async () => {
    using _server = freshServer();
    const first = await render(<RolesRulesPage />);
    const codex = () => page.getByRole("textbox", { name: "Global rules for Codex" });

    await userEvent.fill(codex(), "B");
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    await vi.waitFor(() => expect(server.state.saves).toHaveLength(1));
    await userEvent.fill(codex(), "A");
    await first[Symbol.asyncDispose]();

    await using _again = await render(<RolesRulesPage />);
    await expect.element(codex()).toHaveValue("A");
    await userEvent.fill(codex(), "C");
    answerNextSave();
    await vi.waitFor(() => expect(useRulesPageStore.getState().landed).not.toBeNull());
    expect(server.state.config.perAgent.codex).toBe("B");

    await expect.element(codex()).toHaveValue("C");
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    await vi.waitFor(() => expect(server.state.saves).toHaveLength(1));
    expect(server.state.saves[0]?.input.patch).toEqual({ perAgent: { codex: "C" } });
    answerNextSave();
    await vi.waitFor(() => expect(server.state.config.perAgent.codex).toBe("C"));
  });

  it("resumes queued saves once the read after a conflict lands, even with no newer version", async () => {
    using _server = freshServer();
    await using _screen = await render(<RulesAndModel />);
    saveElsewhere({ leadRules: "另一个窗口改的" });

    await userEvent.fill(page.getByRole("textbox", { name: "Global rules for Codex" }), "B");
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    await vi.waitFor(() => expect(server.state.saves).toHaveLength(1));
    await userEvent.click(modelPicker());
    await userEvent.click(page.getByRole("option", { name: "Claude" }));
    reload();
    await vi.waitFor(() => expect(pageVersion()).toBe("v2"));

    answerNextSave();
    await vi.waitFor(() => expect(server.state.saves).toHaveLength(1));
    expect(pageVersion()).toBe("v2");
    expect(server.state.saves[0]?.input.expectedVersion).toBe("v2");
    expect(server.state.saves[0]?.input.patch).toEqual({
      reviewModel: { providerInstanceId: "claude", model: "", effort: "" },
    });
    answerNextSave();
    await vi.waitFor(() =>
      expect(server.state.config.reviewModel?.providerInstanceId).toBe("claude"),
    );
  });
});

describe("Rules page without memory", () => {
  it("opens on the lead rules and keeps no personal or taste memory section", async () => {
    using _server = freshServer();
    setRulesPage({ tab: null });
    await using _screen = await render(<RolesRulesPage />);

    await expect.element(page.getByRole("textbox", { name: "Lead rules" })).toBeVisible();
    expect(
      page.getByRole("button", { name: "Personal memory", exact: true }).elements(),
    ).toHaveLength(0);
    expect(
      page.getByRole("button", { name: "Pitfall memory", exact: true }).elements(),
    ).toHaveLength(0);
  });

  it("keeps personal memory folded above an agent's rules, with a way to edit it on the Memory page", async () => {
    using _server = freshServer();
    server.state.config = { ...server.state.config, sharedRules: "# 关于我" };
    reload();
    await using _screen = await render(<RolesRulesPage />);

    expect(page.getByText("# 关于我").elements()).toHaveLength(0);
    await userEvent.click(page.getByRole("button", { name: /Personal memory/ }));
    await expect.element(page.getByText("# 关于我")).toBeVisible();
    await expect
      .element(page.getByRole("link", { name: "Edit on the Memory page" }))
      .toHaveAttribute("href", "/settings/memory?tab=personal");
  });
});

describe("Rules page and Memory page together", () => {
  it("saves only the rules page's edits and keeps a personal memory draft left on the Memory page", async () => {
    using _server = freshServer();
    const memory = await render(<PersonalMemoryEditor />);
    await userEvent.fill(page.getByRole("textbox", { name: "Personal memory draft" }), "# 草稿");
    await memory[Symbol.asyncDispose]();

    await using _screen = await render(<RolesRulesPage />);
    await userEvent.fill(page.getByRole("textbox", { name: "Global rules for Codex" }), "B");
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    await vi.waitFor(() => expect(server.state.saves).toHaveLength(1));
    expect(server.state.saves[0]?.input.patch).toEqual({ perAgent: { codex: "B" } });
    answerNextSave();
    await vi.waitFor(() => expect(server.state.config.perAgent.codex).toBe("B"));
    expect(server.state.config.sharedRules).toBe("");
    expect(useRulesPageStore.getState().drafts.sharedRules?.value).toBe("# 草稿");
  });

  it("queues a save from one page behind the other's, so neither conflicts", async () => {
    using _server = freshServer();
    await using _screen = await render(
      <>
        <PersonalMemoryEditor />
        <RolesRulesPage />
      </>,
    );
    await userEvent.fill(page.getByRole("textbox", { name: "Personal memory draft" }), "# 新的");
    await userEvent.click(page.getByRole("button", { name: "Save personal memory" }));
    await vi.waitFor(() => expect(server.state.saves).toHaveLength(1));

    await userEvent.fill(page.getByRole("textbox", { name: "Global rules for Codex" }), "B");
    await userEvent.click(page.getByRole("button", { name: "Save", exact: true }));
    answerNextSave();
    await vi.waitFor(() => expect(server.state.saves).toHaveLength(1));
    expect(server.state.saves[0]?.input.expectedVersion).toBe("v2");
    expect(server.state.saves[0]?.input.patch).toEqual({ perAgent: { codex: "B" } });
    answerNextSave();
    await vi.waitFor(() => expect(server.state.config.perAgent.codex).toBe("B"));
    expect(server.state.config.sharedRules).toBe("# 新的");
  });
});

/** A read of `version` landing now, as an answer to a read sent before the latest saves. */
function landRead(version: number) {
  lastReadAt += 1;
  server.state.snapshot = {
    data: { ...toState(), configVersion: `v${version}` },
    at: lastReadAt,
  };
  for (const listener of server.listeners) listener();
}

describe("Rules page drafts from before the Memory page", () => {
  it.each([0, 1])(
    "preserves v%i drafts and keeps personal memory on its own page",
    async (version) => {
      using _server = freshServer();
      // Before v1, a personal memory draft had no record of the page it belonged to.
      window.localStorage.setItem(
        "vibeboss:rules-page:v4",
        JSON.stringify({
          state: {
            drafts: {
              sharedRules: { value: "# 旧草稿", base: "", rev: 1 },
              "perAgent:claude": { value: "Claude 旧改动", base: "Claude 原文", rev: 2 },
            },
            nextRev: 3,
            ...(version === 1 ? { memoryPageKeys: ["sharedRules"] } : {}),
            review: { suggestions: [] },
            handled: [],
            applied: 0,
            lastModelMs: null,
          },
          version,
        }),
      );
      await useRulesPageStore.persist.rehydrate();
      expect(useRulesPageStore.getState().memoryPageKeys).toEqual(["sharedRules"]);
      expect(useRulesPageStore.getState().nextRev).toBe(3);
      expect(useRulesPageStore.getState()).not.toHaveProperty("review");
      await using _screen = await render(<RolesRulesPage />);

      await userEvent.fill(page.getByRole("textbox", { name: "Global rules for Codex" }), "B");
      await userEvent.click(page.getByRole("button", { name: "Save" }));
      await vi.waitFor(() => expect(server.state.saves).toHaveLength(1));
      expect(server.state.saves[0]?.input.patch).toEqual({
        perAgent: { codex: "B", claude: "Claude 旧改动" },
      });
      answerNextSave();
      await vi.waitFor(() => expect(server.state.config.perAgent.codex).toBe("B"));
      expect(server.state.config.sharedRules).toBe("");
      expect(useRulesPageStore.getState().drafts.sharedRules?.value).toBe("# 旧草稿");
      window.localStorage.removeItem("vibeboss:rules-page:v4");
    },
  );
});

describe("Saves queued across both pages", () => {
  it("sends the third save against the second one's answer, not a read that landed meanwhile", async () => {
    using _server = freshServer();
    await using _screen = await render(
      <>
        <PersonalMemoryEditor />
        <RolesRulesPage />
      </>,
    );
    server.state.heldReloads = [];
    const memory = page.getByRole("textbox", { name: "Personal memory draft" });

    await userEvent.fill(memory, "# 一");
    await userEvent.click(page.getByRole("button", { name: "Save personal memory" }));
    await vi.waitFor(() => expect(server.state.saves).toHaveLength(1));
    answerNextSave();

    await userEvent.fill(page.getByRole("textbox", { name: "Global rules for Codex" }), "B");
    await userEvent.click(page.getByRole("button", { name: "Save", exact: true }));
    await vi.waitFor(() => expect(server.state.saves).toHaveLength(1));
    expect(server.state.saves[0]?.input.expectedVersion).toBe("v2");
    // The read sent after the first save lands while the second is out.
    landRead(2);
    answerNextSave();
    await vi.waitFor(() => expect(server.state.config.perAgent.codex).toBe("B"));

    await userEvent.fill(memory, "# 二");
    await userEvent.click(page.getByRole("button", { name: "Save personal memory" }));
    await vi.waitFor(() => expect(server.state.saves).toHaveLength(1));
    expect(server.state.saves[0]?.input.expectedVersion).toBe("v3");
    answerNextSave();
    await vi.waitFor(() => expect(server.state.config.sharedRules).toBe("# 二"));
    server.state.heldReloads = null;
  });
});

const proposal: OrganizeResult = {
  previewId: "p1",
  baseVersion: "v2",
  common: "- 先给结论",
  changes: [
    { targetId: "claude", remove: [1], remaining: "" },
    { targetId: "codex", remove: [2], remaining: "- 只给 Codex" },
  ],
  merged: [
    {
      text: "- 先给结论",
      from: [
        { id: "claude", line: 1, text: "- 结论写在最前" },
        { id: "codex", line: 2, text: "- 回答先说结论" },
      ],
    },
  ],
  conflicts: [
    {
      reason: "",
      from: [
        { id: "codex", line: 1, text: "- 每次都跑全部测试" },
        { id: "lead", line: 1, text: "- 只跑受影响的测试" },
      ],
    },
  ],
};

/** The server's answer to a command that wrote the rules, after `change` landed. */
function written(change: Partial<VibeBossConfig>, extra: object = {}) {
  saveElsewhere(change);
  return AsyncResult.success({
    state: toState(),
    backups: [],
    pendingFiles: [],
    externalFiles: [],
    ...extra,
  });
}

const button = (name: string | RegExp) => page.getByRole("button", { name });

describe("Organizing into the common rules", () => {
  it("saves unsaved edits first, then writes the edited proposal and can take it back", async () => {
    using _server = freshServer();
    const before = { claude: "- 结论写在最前", codex: "- 只给 Codex\n- 回答先说结论" };
    server.state.config = { ...server.state.config, perAgent: { ...before, codex: "A" } };
    reload();
    setRulesPage({ tab: "codex" });
    const seen: Array<unknown> = [];
    server.state.commands = {
      rulesOrganize: async (input) => {
        seen.push(input);
        return AsyncResult.success(proposal);
      },
      rulesApplyOrganization: async (input: { common: string }) => {
        seen.push(input);
        return written(
          { commonRules: input.common, perAgent: { claude: "", codex: "- 只给 Codex" } },
          { undoId: "u1" },
        );
      },
      rulesUndoOrganization: async (input) => {
        seen.push(input);
        return written({ commonRules: "", perAgent: before });
      },
    };
    await using _screen = await render(<RolesRulesPage />);
    await userEvent.fill(
      page.getByRole("textbox", { name: "Global rules for Codex" }),
      before.codex,
    );
    await userEvent.click(button("Common"));
    await userEvent.click(button("Organize into common"));
    await vi.waitFor(() => expect(server.state.saves).toHaveLength(1));
    expect(seen).toEqual([]);
    answerNextSave();

    const proposed = page.getByRole("textbox", { name: "New common rules" });
    await expect.element(proposed).toHaveValue("- 先给结论");
    expect(seen).toEqual([{ expectedVersion: "v2" }]);
    await expect.element(page.getByText("回答先说结论", { exact: true })).toBeVisible();
    await expect.element(page.getByText("只跑受影响的测试", { exact: true })).toBeVisible();
    await userEvent.click(button(/Codex\s*1 line deleted, 1 kept/));
    await expect.element(page.getByText("- 回答先说结论", { exact: true })).toBeVisible();

    await userEvent.fill(proposed, "- 先给结论，再给依据");
    await userEvent.click(button("Write to common and delete the old text"));
    await expect
      .element(page.getByRole("textbox", { name: "Common rules" }))
      .toHaveValue("- 先给结论，再给依据");
    expect(seen[1]).toEqual({
      previewId: "p1",
      expectedVersion: "v2",
      common: "- 先给结论，再给依据",
    });

    await userEvent.click(button("Undo"));
    await expect.element(page.getByText("2 agents each have their own global rules")).toBeVisible();
    expect(seen[2]).toEqual({ undoId: "u1", expectedVersion: "v3" });
    expect(server.state.config.perAgent).toEqual(before);
  });

  it("stops the model on cancel and ignores its late answer", async () => {
    using _server = freshServer();
    setRulesPage({ tab: "common-rules" });
    let signal: AbortSignal | undefined;
    let answer = (_result: unknown) => {};
    server.state.commands.rulesOrganize = (_input, given) => {
      signal = given;
      return new Promise((resolve) => (answer = resolve));
    };
    await using _screen = await render(<RolesRulesPage />);
    await userEvent.click(button("Organize into common"));
    await expect
      .element(page.getByText(/is reading the global rules of Claude、Codex/))
      .toBeVisible();
    await vi.waitFor(() => expect(signal).toBeDefined());
    await userEvent.click(button("Cancel"));
    expect(signal?.aborted).toBe(true);
    answer(AsyncResult.success(proposal));
    await expect.element(page.getByText("2 agents each have their own global rules")).toBeVisible();
    expect(page.getByRole("textbox", { name: "New common rules" }).elements()).toHaveLength(0);
  });

  it("says why it failed, and a retry with nothing to merge still lists contradictions", async () => {
    using _server = freshServer();
    setRulesPage({ tab: "common-rules" });
    const answers: Array<unknown> = [
      AsyncResult.failure(Cause.fail(new VibeBossError({ detail: "这个模型没有额度。" }))),
      AsyncResult.success({ ...proposal, changes: [], merged: [], common: "" }),
    ];
    server.state.commands.rulesOrganize = async () => answers.shift();
    await using _screen = await render(<RolesRulesPage />);
    await userEvent.click(button("Organize into common"));
    await expect.element(page.getByText("这个模型没有额度。")).toBeVisible();
    await userEvent.click(button("Retry"));
    await expect.element(page.getByText("Nothing with the same meaning was found")).toBeVisible();
    await expect.element(page.getByText("每次都跑全部测试")).toBeVisible();
  });

  it("refuses to write over rules edited while the proposal was open", async () => {
    using _server = freshServer();
    setRulesPage({ tab: "common-rules" });
    const apply = vi.fn();
    server.state.commands = {
      rulesOrganize: async () => AsyncResult.success(proposal),
      rulesApplyOrganization: apply,
    };
    await using _screen = await render(<RolesRulesPage />);
    await userEvent.click(button("Organize into common"));
    await expect.element(page.getByRole("textbox", { name: "New common rules" })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Codex", exact: true }));
    await userEvent.fill(page.getByRole("textbox", { name: "Global rules for Codex" }), "新写的");
    await userEvent.click(button("Common"));
    await userEvent.click(button("Write to common and delete the old text"));
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("The rules changed in the meantime. Organize again.");
    expect(apply).not.toHaveBeenCalled();
    expect(useRulesPageStore.getState().drafts["perAgent:codex"]?.value).toBe("新写的");
  });
});

describe("Rule files that need the user", () => {
  it("shows what changed elsewhere and overwrites that exact version of the file", async () => {
    using _server = freshServer();
    server.state.files.codex = {
      status: "external",
      inSync: false,
      fileVersion: "f7",
      generated: "一\n二\n三\n四",
      current: "一\n二改\n三\n四\n五",
    };
    reload();
    const overwrite = vi.fn(async () => {
      server.state.files = {};
      return written({});
    });
    server.state.commands.rulesOverwriteFile = overwrite;
    await using _screen = await render(<RolesRulesPage />);
    await userEvent.click(button(/Where the file differs/));
    await expect.element(page.getByText("二改", { exact: true })).toBeVisible();
    await expect.element(page.getByText("二", { exact: true })).toBeVisible();
    await userEvent.click(button("Overwrite with what is here"));
    expect(overwrite).toHaveBeenCalledWith(
      { fileId: "codex", expectedVersion: "v1", expectedFileVersion: "f7" },
      undefined,
    );
    await vi.waitFor(() =>
      expect(button("Overwrite with what is here").elements()).toHaveLength(0),
    );
  });

  it("names the agent whose file failed and retries it", async () => {
    using _server = freshServer();
    server.state.files.codex = { status: "outdated", inSync: false };
    reload();
    server.state.commands.syncRules = async () => {
      server.state.files = {};
      return written({});
    };
    await using _screen = await render(<RolesRulesPage />);
    await expect.element(page.getByText(/Codex's file was not written/)).toBeVisible();
    await userEvent.click(button("Retry"));
    await vi.waitFor(() =>
      expect(page.getByText(/file was not written/).elements()).toHaveLength(0),
    );
  });
});
