import { superAgentProjectId, superAgentThreadId } from "@t3tools/contracts/vibebossSuperAgent";
import * as Organization from "./RuleOrganization.ts";
import * as Generation from "./RuleGeneration.ts";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as Delivery from "./RuleDelivery.ts";
import * as Guide from "./RulesGuide.ts";
import * as RuleFileStartup from "./RuleFileStartup.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { VibeBossConfig } from "@t3tools/contracts/vibeboss";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Config from "../config.ts";
import * as Providers from "../provider/ProviderRegistry.ts";
import * as Settings from "../serverSettings.ts";
import * as Team from "./OnboardingTeam.ts";
import * as PersonalMemory from "./PersonalMemory.ts";
import * as Versions from "./RulesVersions.ts";
import * as Rules from "./VibeBoss.ts";

import { migrateLegacyConfig, renderRuleFile, reviewModelSelection } from "./VibeBoss.ts";

const provider = (instanceId: string, driver: string, extra: Partial<ServerProvider> = {}) =>
  ({ instanceId, driver, enabled: true, ...extra }) as unknown as ServerProvider;

const providers = [
  provider("claudeAgent", "claudeAgent"),
  provider("codex", "codex"),
  provider("antigravity", "antigravity", { enabled: false }),
  provider("hermes-agent", "acpRegistry", { displayName: "Hermes" } as Partial<ServerProvider>),
  provider("other-acp", "acpRegistry"),
];

const config: VibeBossConfig = {
  version: 2,
  leadRules: "- 写后端交给 @worker",
  perAgent: { claude: "# 原来的 CLAUDE.md\n\n- 改全再说做完", codex: "- 汇报先写结论" },
  lead: { providerInstanceId: "claudeAgent", note: "和用户对话" },
  members: [
    {
      id: "w",
      name: "worker",
      providerInstanceId: "codex",
      model: "GPT-6.2 Astra",
      effort: "xhigh",
      note: "维护订单服务",
    },
  ],
};

it("writes lead rules only into the lead's file and keeps each agent's own rules verbatim", () => {
  const claude = renderRuleFile(config, "claude", true, providers);
  const codex = renderRuleFile(config, "codex", false, providers);
  assert.include(claude, "# 原来的 CLAUDE.md\n\n- 改全再说做完");
  assert.include(claude, "## 主控规则");
  assert.include(claude, "派活一律调用 delegate_task 工具");
  assert.include(claude, "在普通终端里忽略这一节");
  assert.notInclude(codex, "## 主控规则");
  assert.include(codex, "收到主控派来的任务时");
  assert.include(claude, "职责：维护订单服务");
  assert.notInclude(codex, "维护订单服务");
});

it("writes shared rules once into every agent's file, ahead of that agent's own rules", () => {
  const shared = { ...config, sharedRules: "- 回复用中文" };
  for (const [target, isLead] of [
    ["claude", true],
    ["codex", false],
  ] as const) {
    const text = renderRuleFile(shared, target, isLead, providers);
    assert.include(text, "- 回复用中文");
    assert.isBelow(text.indexOf("- 回复用中文"), text.indexOf(shared.perAgent[target]!));
  }
});

it("expands @member to its current agent and delegate call, so swapping agents needs no edit", () => {
  const claude = renderRuleFile(
    { ...config, members: [...config.members, { ...config.members[0]!, id: "r", name: "review" }] },
    "claude",
    true,
    providers,
  );
  assert.include(claude, "@worker（派给 Codex）");
  assert.include(claude, "title 写成“@worker：职责 · 哪一块”");
  assert.include(claude, "title 写成“@review：职责 · 哪一块”");
  assert.lengthOf(claude.match(/标题写「职责 · 哪一块」/g) ?? [], 1);
  assert.lengthOf(claude.match(/`t3_thread_send`/g) ?? [], 1);
  assert.include(claude, "每次派活和追发都传 `brief`");
  assert.include(claude, '"providerInstanceId":"codex"');
  const swapped = renderRuleFile(
    { ...config, members: [{ ...config.members[0]!, providerInstanceId: "claudeAgent" }] },
    "claude",
    true,
    providers,
  );
  assert.include(swapped, "@worker（派给 Claude）");
  assert.include(swapped, '"providerInstanceId":"claudeAgent"');
});

it("migrates the first config version without losing an agent's own rules", () => {
  const migrated = migrateLegacyConfig({
    shared: "",
    coop: "- 收到别人派来的任务时，只做这件事，不再往下派。",
    perAgent: { claude: "原样保留" },
    lead: { id: "lead", kind: "claude", model: "", effort: "", use: "对话" },
    helpers: [{ id: "codex-backend", kind: "codex", model: "m", effort: "xhigh", use: "后端" }],
  });
  assert.strictEqual(migrated.perAgent.claude, "原样保留");
  assert.strictEqual(migrated.lead.providerInstanceId, "claudeAgent");
  assert.strictEqual(migrated.members[0]?.name, "backend");
  assert.include(renderRuleFile(migrated, "claude", true, providers), "@backend");
});

it("marks the file as generated so a later import does not treat it as hand-written", () => {
  assert.isTrue(
    renderRuleFile(config, "codex", false, providers).startsWith("<!-- 由 VibeBoss 生成"),
  );
});

it("passes the member's model slug and effort option straight into delegate_task", () => {
  const withModels = providers.map((item) =>
    item.instanceId === "codex"
      ? ({
          ...item,
          models: [
            {
              slug: "gpt-6.2-astra",
              name: "GPT-6.2 Astra",
              isCustom: false,
              capabilities: {
                optionDescriptors: [
                  {
                    id: "reasoningEffort",
                    label: "Reasoning",
                    type: "select",
                    options: [
                      { id: "high", label: "High" },
                      { id: "xhigh", label: "Extra high" },
                    ],
                  },
                ],
              },
            },
          ],
        } as unknown as ServerProvider)
      : item,
  );
  const claude = renderRuleFile(config, "claude", true, withModels);
  assert.include(
    claude,
    '{"providerInstanceId":"codex","model":"gpt-6.2-astra","options":[{"id":"reasoningEffort","value":"xhigh"}]}',
  );
  assert.notInclude(claude, "按 orchestrator_capabilities");
});

it("passes a member's fast speed as the model's own speed option", () => {
  const reasoning = {
    id: "reasoningEffort",
    label: "Reasoning",
    type: "select",
    options: [{ id: "xhigh", label: "Extra high" }],
  };
  const withModels = [
    provider("codex", "codex", {
      models: [
        {
          slug: "gpt-6.2-sol",
          name: "GPT-6.2 Sol",
          isCustom: false,
          capabilities: {
            optionDescriptors: [
              reasoning,
              {
                id: "serviceTier",
                label: "Service Tier",
                type: "select",
                options: [
                  { id: "default", label: "Standard" },
                  { id: "priority", label: "Fast" },
                ],
              },
            ],
          },
        },
      ],
    } as unknown as Partial<ServerProvider>),
    provider("claudeAgent", "claudeAgent", {
      models: [
        {
          slug: "claude-opus-5-5",
          name: "Claude Opus 5.5",
          isCustom: false,
          capabilities: {
            optionDescriptors: [{ id: "fastMode", label: "Fast Mode", type: "boolean" }],
          },
        },
      ],
    } as unknown as Partial<ServerProvider>),
  ];
  const member = config.members[0]!;
  const rules = renderRuleFile(
    {
      ...config,
      leadRules: "- @qa 验收，@ui 写页面，@plain 不开快速，@calm 也不开",
      members: [
        { ...member, name: "qa", model: "GPT-6.2 Sol", speed: "fast" },
        {
          ...member,
          id: "u",
          name: "ui",
          providerInstanceId: "claudeAgent",
          model: "claude-opus-5-5",
          effort: "",
          speed: "fast",
        },
        { ...member, id: "p", name: "plain", model: "GPT-6.2 Sol" },
        {
          ...member,
          id: "c",
          name: "calm",
          providerInstanceId: "claudeAgent",
          model: "claude-opus-5-5",
          effort: "",
        },
      ],
    },
    "claude",
    true,
    withModels,
  );
  assert.include(
    rules,
    '{"providerInstanceId":"codex","model":"gpt-6.2-sol","options":[{"id":"reasoningEffort","value":"xhigh"},{"id":"serviceTier","value":"priority"}]}',
  );
  assert.include(
    rules,
    '{"providerInstanceId":"claudeAgent","model":"claude-opus-5-5","options":[{"id":"fastMode","value":true}]}',
  );
  assert.include(
    rules,
    '{"providerInstanceId":"codex","model":"gpt-6.2-sol","options":[{"id":"reasoningEffort","value":"xhigh"},{"id":"serviceTier","value":"default"}]}',
  );
  // Standard is explicit, so a child on the lead's model does not inherit the lead's fast mode.
  assert.include(
    rules,
    '{"providerInstanceId":"claudeAgent","model":"claude-opus-5-5","options":[{"id":"fastMode","value":false}]}',
  );
});

it("resolves a saved model at low effort unless a level is picked", () => {
  const haiku = provider("claudeAgent", "claudeAgent", {
    models: [
      {
        slug: "claude-haiku-5-5",
        name: "Haiku 5.5",
        isCustom: false,
        capabilities: {
          optionDescriptors: [
            {
              id: "effort",
              label: "Effort",
              type: "select",
              options: [
                { id: "low", label: "Low" },
                { id: "high", label: "High" },
              ],
            },
            // Text tasks keep the agent's own speed; only delegated children pin standard.
            { id: "fastMode", label: "Fast Mode", type: "boolean" },
          ],
        },
      },
    ],
  } as unknown as Partial<ServerProvider>);
  const fallback = {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    model: "claude-haiku-5-5",
  };
  assert.deepStrictEqual(reviewModelSelection(undefined, [haiku], fallback), {
    ...fallback,
    options: [{ id: "effort", value: "low" }],
  });
  assert.deepStrictEqual(
    reviewModelSelection(
      { providerInstanceId: "claudeAgent", model: "claude-haiku-5-5", effort: "high" },
      [haiku],
      fallback,
    ),
    { ...fallback, options: [{ id: "effort", value: "high" }] },
  );
  // "Default" model on another agent still gets its small model at low effort.
  assert.deepStrictEqual(
    reviewModelSelection({ providerInstanceId: "claudeAgent", model: "", effort: "" }, [haiku], {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-6-luna",
    }),
    { ...fallback, options: [{ id: "effort", value: "low" }] },
  );
});

const withTeam = <A, E, R>(test: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const server = yield* Config.ServerConfig.pipe(Effect.provide(Config.layerTest(root, root)));
    const empty = yield* Providers.ProviderRegistry.pipe(Effect.provide(Providers.layerEmpty));
    const installed = (id: string, driver: string) =>
      provider(id, driver, {
        installed: true,
        models:
          driver === "codex"
            ? [
                { slug: "other", name: "Other", isCustom: false, capabilities: null },
                {
                  slug: "chosen",
                  name: "Chosen",
                  isCustom: false,
                  isDefault: true,
                  capabilities: null,
                },
              ]
            : [],
      });
    const available = [
      installed("devReplay", "acpRegistry"),
      installed("discovered", "acpRegistry"),
      installed("doubao", "acpRegistry"),
      installed("deepseek", "acpRegistry"),
      provider("antigravity", "antigravity", { installed: false }),
      provider("disabled", "claudeAgent", { enabled: false, installed: true }),
    ];
    const registry = Providers.ProviderRegistry.of({
      ...empty,
      getProviders: Effect.succeed(available),
      refreshInstance: (id) =>
        Effect.sync(() => {
          available.push(installed(id, id === "coding" ? "codex" : "claudeAgent"));
          return available;
        }),
    });
    return yield* test.pipe(
      Effect.provideService(Config.ServerConfig, {
        ...server,
        devUrl: new URL("http://localhost"),
      }),
      Effect.provideService(Providers.ProviderRegistry, registry),
      Effect.provide(
        Settings.layerTest({
          vibebossAgentDiscovery: { opencode: ProviderInstanceId.make("discovered") },
          providerInstances: {
            [ProviderInstanceId.make("planning")]: {
              driver: ProviderDriverKind.make("claudeAgent"),
              enabled: true,
            },
            [ProviderInstanceId.make("coding")]: {
              driver: ProviderDriverKind.make("codex"),
              enabled: true,
            },
          },
        }),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect(
  "saves and clears common rules in all four files without changing declarations or lead history",
  () =>
    withTeam(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const paths = yield* Rules.resolvePaths;
        assert.isTrue(paths.previewOnly);
        const perAgent: VibeBossConfig["perAgent"] = {
          ...config.perAgent,
          agy: "Antigravity only",
          hermes: "Hermes only",
        };
        const initial = { ...config, sharedRules: "Personal detail", perAgent };
        yield* Versions.atomic(paths.configPath, JSON.stringify(initial));
        const available = [
          ...providers.filter((p) => p.enabled),
          provider("antigravity", "antigravity"),
          provider("d", "acpRegistry", { displayName: "Not Hermes" }),
          provider("c", "acpRegistry", { displayName: "Custom" }),
          provider("second", "acpRegistry"),
          provider("disabled", "acpRegistry"),
          provider("devReplay", "acpRegistry"),
        ];
        const first = yield* Rules.getState(available);
        assert.deepStrictEqual(
          first.files.map((file) => file.targetId),
          ["claude", "codex", "hermes", "agy"],
        );
        assert.deepStrictEqual(
          first.targets
            .filter((t) => t.delivery === "firstMessage")
            .map((t) => [t.id, t.label, t.providerInstanceIds]),
          [
            ["acp:other-acp", "other-acp", ["other-acp"]],
            ["deepseek", "DeepSeek Harness", ["d", "second"]],
            ["cxb", "程小帮", ["c"]],
          ],
        );
        const renamed = available.map((p) => ({ ...p, displayName: "Renamed" }));
        const common = "Always show the total";
        const saved = yield* PersonalMemory.saveUserConfig(
          {
            expectedVersion: first.configVersion,
            patch: { commonRules: common },
          },
          renamed,
        );
        assert.deepEqual(
          saved.state.targets.map((t) => t.id),
          first.targets.map((t) => t.id),
        );
        assert.notEqual(saved.state.configVersion, first.configVersion);
        assert.deepEqual(saved.pendingFiles, []);
        assert.deepEqual(saved.externalFiles, []);
        for (const file of saved.state.files) {
          const text = yield* fs.readFileString(file.path);
          assert.include(
            text,
            [initial.sharedRules, common, perAgent[file.targetId]!].join("\n\n"),
          );
          assert.equal(file.status, "synced");
        }
        const cleared = yield* PersonalMemory.saveUserConfig(
          {
            expectedVersion: saved.state.configVersion,
            patch: { commonRules: null },
          },
          renamed,
        );
        assert.equal(cleared.backups.length, 4);
        assert.deepEqual(cleared.state.config.perAgent, perAgent);
        assert.equal(cleared.state.configVersion, first.configVersion);
        assert.isEmpty((yield* Versions.history(paths.dir, cleared.state.config)).versions);
        for (const file of cleared.state.files) {
          const text = yield* fs.readFileString(file.path);
          assert.notInclude(text, common);
          assert.include(text, perAgent[file.targetId]!);
        }
      }).pipe(
        Effect.provide(
          Settings.layerTest({
            providerInstances: Object.fromEntries(
              Object.entries({
                "hermes-agent": { agentId: "hermes-agent" },
                "other-acp": { source: "local", commandPath: "custom" },
                d: { source: "local", commandPath: "/tools/dsh" },
                [ProviderInstanceId.make("c")]: { source: "local", commandPath: "cxb" },
                second: { source: "local", commandPath: "C:\\cli\\DSH.cmd" },
                disabled: { source: "local", commandPath: "doubao" },
                devReplay: { source: "local", commandPath: "node" },
              }).map(([id, value]) => [
                id,
                {
                  driver: ProviderDriverKind.make("acpRegistry"),
                  enabled: id !== "disabled",
                  config: value,
                },
              ]),
            ),
          }),
        ),
      ),
    ),
);

it.effect(
  "returns the saved config after a partial write and retries without losing the other files",
  () =>
    withTeam(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const paths = yield* Rules.resolvePaths;
        assert.isTrue(paths.previewOnly);
        yield* Versions.atomic(paths.configPath, JSON.stringify(config));
        const blocked = paths.target("codex");
        yield* fs.makeDirectory(blocked, { recursive: true });
        const result = yield* PersonalMemory.saveUserConfig(
          {
            expectedVersion: Versions.configVersion(config),
            patch: { commonRules: "Use metric units" },
          },
          providers,
        );
        assert.deepEqual(result.pendingFiles, [blocked]);
        assert.equal(result.state.config.commonRules, "Use metric units");
        assert.deepEqual(
          result.state.files.map((file) => file.status),
          ["synced", "error"],
        );
        yield* fs.remove(blocked, { recursive: true });
        const retry = yield* Rules.syncRules(providers);
        assert.isEmpty(retry.pendingFiles);
        assert.isEmpty(retry.backups);
        assert.include(yield* fs.readFileString(blocked), "Use metric units");
      }),
    ),
);

const installedInstanceIds = [
  ProviderInstanceId.make("coding"),
  ProviderInstanceId.make("planning"),
];

it.effect("keeps a fresh team pending until a real lead is installed and skips only once", () =>
  withTeam(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const paths = yield* Rules.resolvePaths;
      const first = yield* Team.getOnboardingTeam({});
      assert.equal(first.status, "needsLead");
      assert.deepEqual(
        first.providers.map((p) => p.instanceId),
        ["doubao", "deepseek"],
      );
      assert.include(yield* fs.readFileString(paths.configPath), '"onboardingPending":true');
      const skip = { mode: "skip" as const, expectedVersion: first.configVersion };
      assert.equal((yield* Team.applyOnboardingTeam(skip)).status, "needsLead");
      const team = yield* Team.getOnboardingTeam({ installedInstanceIds });
      assert.equal(team.leadInstanceId, "planning");
      const saved = yield* Team.applyOnboardingTeam(skip);
      assert.equal(saved.status, "success");
      assert.notInclude(yield* fs.readFileString(paths.target("claude")), "## 主控规则");
      const lead = Rules.renderLeadRules(yield* Rules.readConfig(), providers);
      assert.include(lead, "@coding");
      assert.notInclude(lead, "@discovered");
      assert.notInclude(yield* fs.readFileString(paths.configPath), "discovered");
      assert.include(lead, '"providerInstanceId":"coding","model":"chosen"');
      assert.include(lead, "职责：代码");
      assert.include(lead, "worktree");
      assert.match(lead, /小档[^]*Fdesign-demo[^]*大档[^]*Fdesign-prd/);
      assert.notMatch(lead, /@(reviewer|frontend|backend)\b/);
      assert.isFalse(yield* fs.exists(paths.target("agy")));
      assert.notInclude(yield* fs.readFileString(paths.configPath), "onboardingPending");
      assert.equal((yield* Team.applyOnboardingTeam(skip)).status, "conflict");
      assert.equal(
        (yield* Team.applyOnboardingTeam({ ...skip, expectedVersion: saved.configVersion })).status,
        "unchanged",
      );
    }),
  ),
);

it.effect("keeps migrated, existing and manually saved teams, and preserves invalid files", () =>
  withTeam(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const paths = yield* Rules.resolvePaths;
      const entry = { id: "test", kind: "codex", model: "", effort: "", use: "维护订单" };
      const legacy = { shared: "", coop: "自定义", perAgent: {}, lead: entry, helpers: [entry] };
      yield* Team.getOnboardingTeam({ installedInstanceIds });
      yield* Rules.saveConfig({ ...config, members: [] }, []);
      assert.notInclude(yield* fs.readFileString(paths.configPath), "onboardingPending");
      for (const original of [config, legacy]) {
        yield* Versions.atomic(paths.configPath, JSON.stringify(original));
        const existing = yield* Team.getOnboardingTeam({});
        assert.equal(existing.status, "unchanged");
        const before = yield* fs.readFileString(paths.configPath);
        const skipped = yield* Team.applyOnboardingTeam({
          mode: "skip",
          expectedVersion: existing.configVersion,
        });
        assert.equal(skipped.status, "unchanged");
        assert.equal(yield* fs.readFileString(paths.configPath), before);
        assert.equal(
          (yield* Rules.readConfig()).members[0]?.id,
          original === config ? "w" : "test",
        );
      }
      yield* Versions.atomic(paths.configPath, "{broken");
      assert.equal(
        (yield* Effect.result(Team.applyOnboardingTeam({ mode: "skip", expectedVersion: "old" })))
          ._tag,
        "Failure",
      );
      assert.equal(yield* fs.readFileString(paths.configPath), "{broken");
      assert.isFalse(yield* fs.exists(paths.target("claude")));
    }),
  ),
);

it.effect("reports failed files and retries only the saved selection after a partial sync", () =>
  withTeam(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const paths = yield* Rules.resolvePaths;
      const team = yield* Team.getOnboardingTeam({ installedInstanceIds });
      for (const target of ["claude", "codex"] as const)
        yield* fs.makeDirectory(paths.target(target), { recursive: true });
      const saved = yield* Team.applyOnboardingTeam({
        mode: "confirm",
        expectedVersion: team.configVersion,
        leadInstanceId: ProviderInstanceId.make("coding"),
        members: [{ instanceId: ProviderInstanceId.make("planning"), role: "设计" }],
      });
      assert.equal(saved.status, "syncFailed");
      const retry = { mode: "retry" as const, expectedVersion: saved.configVersion };
      yield* fs.remove(paths.target("codex"), { recursive: true });
      const partial = yield* Team.applyOnboardingTeam(retry);
      assert.equal(partial.status, "partial");
      assert.deepEqual(partial.pendingFiles, [paths.target("claude")]);
      assert.notInclude(yield* fs.readFileString(paths.target("codex")), "职责：设计");
      assert.include(Rules.renderLeadRules(yield* Rules.readConfig(), providers), "职责：设计");
      yield* fs.remove(paths.target("claude"), { recursive: true });
      assert.equal((yield* Team.applyOnboardingTeam(retry)).status, "success");
      assert.equal((yield* Rules.readConfig()).members.length, 1);
    }),
  ),
);

it.effect("keeps onboardingPending when saving memory-only config before team initialization", () =>
  withTeam(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const paths = yield* Rules.resolvePaths;
      const initial = yield* Team.getOnboardingTeam({});
      assert.equal(initial.status, "needsLead");
      yield* PersonalMemory.saveUserConfig(
        {
          expectedVersion: initial.configVersion,
          patch: {
            memoryApi: { generatorId: ProviderInstanceId.make("custom"), model: "" },
          },
        },
        [],
      );
      assert.include(yield* fs.readFileString(paths.configPath), '"onboardingPending":true');
      const ready = yield* Team.getOnboardingTeam({ installedInstanceIds });
      assert.equal(ready.status, "ready");
      const applied = yield* Team.applyOnboardingTeam({
        mode: "skip",
        expectedVersion: ready.configVersion,
      });
      assert.equal(applied.status, "success");
      const saved = yield* Rules.readConfig();
      assert.equal(saved.lead.providerInstanceId, "planning");
      assert.deepEqual(
        saved.members.map((member) => member.providerInstanceId),
        ["doubao", "deepseek", "coding"],
      );
      assert.deepEqual(saved.memoryApi, {
        generatorId: ProviderInstanceId.make("custom"),
        model: "",
      });
      assert.isTrue(yield* fs.exists(paths.target("claude")));
      assert.isTrue(yield* fs.exists(paths.target("codex")));
    }),
  ),
);

it("keeps the complete lead section together, including the personal memory instructions", () => {
  const section = Rules.renderLeadRules(config, providers);
  assert.include(section, "派活一律调用 delegate_task");
  assert.include(section, "@worker（派给 Codex）");
  assert.include(section, "职责：维护订单服务");
  assert.include(section, Rules.PERSONAL_MEMORY_RULE);
  assert.equal(renderRuleFile(config, "claude", true, providers).split(section).length, 2);
  assert.equal(
    Rules.renderLeadRules({ ...config, leadRules: "" }, providers),
    Rules.PERSONAL_MEMORY_RULE,
  );
});

it.effect(
  "migrates managed lead files at startup only when enabled and leaves external edits for confirmation",
  () =>
    withTeam(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const paths = yield* Rules.resolvePaths;
        assert.isTrue(paths.previewOnly);
        const registry = yield* Providers.ProviderRegistry;
        const agents = [providers[0]!, providers[1]!];
        const start = () =>
          RuleFileStartup.start().pipe(
            Effect.provideService(Providers.ProviderRegistry, {
              ...registry,
              getProviders: Effect.succeed(agents),
            }),
            Effect.scoped,
          );
        yield* Rules.saveConfig(
          { ...config, sharedRules: "Personal fact", commonRules: "Show the total" },
          agents,
        ).pipe(Effect.provideService(Rules.LeadRulesBySession, false));
        const file = paths.target("claude");
        const other = paths.target("codex");
        const edited = (yield* fs.readFileString(other)) + "User edit";
        yield* fs.writeFileString(other, edited);
        yield* start().pipe(Effect.provideService(Rules.LeadRulesBySession, false));
        assert.include(yield* fs.readFileString(file), "## 主控规则");
        yield* start();
        const text = yield* fs.readFileString(file);
        assert.include(text, "Personal fact\n\nShow the total");
        assert.include(text, config.perAgent.claude!);
        assert.include(text, "## 被派活时");
        assert.notInclude(text, "## 主控规则");
        assert.notInclude(text, "personal_memory_update");
        assert.notInclude(text, "@worker");
        assert.equal(yield* fs.readFileString(other), edited);
        const state = yield* Rules.getState(agents);
        assert.deepEqual(
          state.files.map((entry) => entry.status),
          ["synced", "external"],
        );
        assert.isEmpty((yield* Rules.syncRules(agents)).backups);
      }),
    ),
);

it.effect(
  "protects external edits through save, personal memory and rule confirmation until a versioned overwrite",
  () =>
    withTeam(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const paths = yield* Rules.resolvePaths;
        yield* Rules.saveConfig(config, providers);
        const file = paths.target("codex");
        const original = yield* fs.readFileString(file);
        yield* fs.writeFileString(file, original + "external\n");
        const saved = yield* PersonalMemory.saveUserConfig(
          { expectedVersion: Versions.configVersion(config), patch: { commonRules: "shared" } },
          providers,
        );
        assert.deepEqual(saved.externalFiles, [file]);
        assert.isEmpty(saved.pendingFiles);
        const memory = yield* PersonalMemory.update(
          { add: ["Likes numbers."] },
          { author: "agent", source: "thread", threadId: "t" },
          providers,
        );
        assert.deepEqual("externalFiles" in memory && memory.externalFiles, [file]);
        const id = "rules-test";
        yield* Guide.read(id);
        const draft = yield* Guide.propose(id, { leadRules: "Updated", members: [] });
        const receipt = yield* Guide.confirm(id, draft.draftId, providers);
        assert.deepEqual(receipt.externalFiles, [file]);
        assert.isEmpty(receipt.pendingFiles);
        assert.equal(yield* fs.readFileString(file), original + "external\n");
        const state = yield* Rules.getState(providers);
        const entry = state.files.find((f) => f.status === "external")!;
        const input = {
          fileId: entry.fileId,
          expectedVersion: state.configVersion,
          expectedFileVersion: entry.fileVersion,
        };
        yield* fs.writeFileString(file, "edited again");
        assert.equal((yield* Effect.result(Rules.syncRules(providers, input)))._tag, "Failure");
        const current = (yield* Rules.getState(providers)).files.find(
          (f) => f.fileId === entry.fileId,
        )!;
        const result = yield* Rules.syncRules(providers, {
          ...input,
          expectedFileVersion: current.fileVersion,
        });
        assert.equal(yield* fs.readFileString(result.backups[0]!), "edited again");
        assert.equal(yield* fs.readFileString(file), current.generated);
        assert.isEmpty(result.externalFiles);
      }),
    ),
);

it.effect(
  "imports a newly enabled family once, resolves account aliases and protects distinct account files",
  () =>
    withTeam(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const paths = yield* Rules.resolvePaths;
        const a = paths.dir + "/main",
          b = paths.dir + "/shadow",
          c = paths.dir + "/other";
        const instances = [provider("a", "codex"), provider("b", "codex"), provider("c", "codex")];
        const server = yield* Config.ServerConfig;
        const { devUrl: _, ...local } = server;
        yield* Effect.gen(function* () {
          yield* Versions.atomic(
            paths.configPath,
            JSON.stringify({ ...config, perAgent: { claude: "Keep me" } }),
          );
          yield* Versions.atomic(a + "/AGENTS.md", "Original declaration\n");
          yield* fs.makeDirectory(b);
          yield* fs.symlink("../main/AGENTS.md", b + "/AGENTS.md");
          yield* Versions.atomic(c + "/AGENTS.md", "Different");
          const registry = yield* Providers.ProviderRegistry;
          yield* RuleFileStartup.start().pipe(
            Effect.provideService(Providers.ProviderRegistry, {
              ...registry,
              getProviders: Effect.succeed(instances),
            }),
            Effect.scoped,
          );
          assert.equal((yield* Rules.readConfig()).perAgent.codex, "Original declaration\n");
          const result = yield* Rules.syncRules(instances);
          assert.deepEqual(result.state.config.perAgent, {
            claude: "Keep me",
            codex: "Original declaration\n",
          });
          assert.lengthOf(result.state.files, 2);
          assert.deepEqual(result.state.files[0]?.providerInstanceIds, ["a", "b"]);
          assert.equal(yield* fs.readLink(b + "/AGENTS.md"), "../main/AGENTS.md");
          assert.equal(
            yield* fs.readFileString(a + "/AGENTS.md"),
            yield* fs.readFileString(b + "/AGENTS.md"),
          );
          assert.deepEqual(result.externalFiles, [c + "/AGENTS.md"]);
          assert.equal(yield* fs.readFileString(c + "/AGENTS.md"), "Different");
          const cleared = yield* PersonalMemory.saveUserConfig(
            { expectedVersion: result.state.configVersion, patch: { perAgent: { codex: null } } },
            instances,
          );
          assert.equal(cleared.state.config.perAgent.codex, "");
          yield* fs.writeFileString(a + "/AGENTS.md", "Later external edit");
          const restart = yield* Rules.syncRules(instances);
          assert.equal(restart.state.config.perAgent.codex, "");
          assert.equal(yield* fs.readFileString(a + "/AGENTS.md"), "Later external edit");
        }).pipe(
          Effect.provideService(Config.ServerConfig, local),
          Effect.provide(
            Settings.layerTest({
              providerInstances: {
                [ProviderInstanceId.make("a")]: {
                  driver: ProviderDriverKind.make("codex"),
                  config: { homePath: a },
                },
                [ProviderInstanceId.make("b")]: {
                  driver: ProviderDriverKind.make("codex"),
                  config: { homePath: a, shadowHomePath: b },
                },
                [ProviderInstanceId.make("c")]: {
                  driver: ProviderDriverKind.make("codex"),
                  environment: [{ name: "CODEX_HOME", value: c, sensitive: false }],
                },
              },
            }),
          ),
        );
      }),
    ),
);

it.effect(
  "only the exact lead instance gets the Hermes message, never another account or fork",
  () =>
    withTeam(
      Effect.gen(function* () {
        const agents = [provider("primary", "acpRegistry"), provider("secondary", "acpRegistry")];
        const settings = yield* Settings.ServerSettingsService;
        yield* Rules.saveConfig(
          {
            ...config,
            sharedRules: "Personal fact",
            lead: { ...config.lead, providerInstanceId: "primary" },
          },
          agents,
        );
        const thread = {
          id: ThreadId.make("main"),
          projectId: ProjectId.make("project"),
          lineage: {
            parentThreadId: null,
            relationshipToParent: null,
            rootThreadId: ThreadId.make("main"),
          },
        };
        const lead = yield* Delivery.forInstance("primary", agents, settings, thread);
        if (!lead?.inline || !("lead" in lead.inline))
          return assert.fail("Missing Hermes lead rules");
        assert.include(lead.inline.lead, "@worker");
        assert.equal(lead.inline.common, "");
        assert.isUndefined(yield* Delivery.forInstance("secondary", agents, settings, thread));
        assert.isUndefined(
          yield* Delivery.forInstance("primary", agents, settings, {
            ...thread,
            id: ThreadId.make("fork"),
            lineage: { ...thread.lineage, parentThreadId: thread.id, relationshipToParent: "fork" },
          }),
        );
      }).pipe(
        Effect.provideService(Rules.LeadRulesBySession, true),
        Effect.provide(
          Settings.layerTest({
            providerInstances: Object.fromEntries(
              ["primary", "secondary"].map((id) => [
                id,
                {
                  driver: ProviderDriverKind.make("acpRegistry"),
                  enabled: true,
                  config: { agentId: "hermes-agent" },
                },
              ]),
            ),
          }),
        ),
      ),
    ),
);

it.effect(
  "binds late native IDs, distinguishes rebuilt and forked sessions, and keeps switch-back receipts",
  () =>
    withTeam(
      Effect.gen(function* () {
        const target = {
          id: "opencode",
          driver: "opencode",
          providerInstanceIds: ["p"],
          isLead: false,
          delivery: "firstMessage" as const,
          label: "OpenCode",
        };
        const destination = { threadId: "t", instanceId: "p", providerThreadId: "pt" };
        const prepare = (
          nativeThreadId: string | null,
          providerThreadId = "pt",
          recovered = false,
        ) =>
          Delivery.prepare(
            { target, providers },
            { ...destination, providerThreadId },
            {
              providerThreadId,
              nativeThreadId,
              compactionId: null,
              resetRunId: null,
              attemptId: "a",
              runId: "r",
            },
            recovered,
          );
        const first = yield* prepare(null);
        assert.isDefined(first);
        yield* first!.accepted;
        assert.isUndefined(yield* prepare("native"));
        assert.isDefined(yield* prepare("native", "pt", true));
        const other = yield* prepare("native", "other");
        assert.isDefined(other);
        yield* other!.accepted;
        assert.isUndefined(yield* prepare("native"));
        assert.isDefined(yield* prepare("new"));
      }),
    ),
);

it.effect(
  "organizes only eligible numbered lines, preserves remaining bytes, checks all revisions and undoes once",
  () =>
    withTeam(
      Effect.gen(function* () {
        const initial = {
          ...config,
          sharedRules: "Personal",
          commonRules: "Original",
          perAgent: {
            claude: "Merge\r\n\r\n  Keep spaces  \r\nConflict\r\n",
            codex: "Also merge\n\nLast line",
            hidden: "Not enabled",
          },
        };
        const first = yield* Rules.saveConfig(initial, providers);
        const fs = yield* FileSystem.FileSystem;
        const agents = Effect.succeed(providers);
        const expectedVersion = first.state.configVersion;
        const body = {
          common: "Combined",
          remove: { codex: [1], claude: [1, 3], personal: [1], lead: [1] },
          merged: [
            {
              text: "Combined",
              from: [
                { id: "claude", line: 1 },
                { id: "codex", line: 1 },
              ],
            },
          ],
          conflicts: [
            {
              reason: "Different",
              from: [
                { id: "claude", line: 3 },
                { id: "personal", line: 1 },
              ],
            },
          ],
        };
        const organize = Organization.organize({ expectedVersion }, agents, (prompt) => {
          assert.include(prompt, "1| Merge\n2|   Keep spaces  \n3| Conflict");
          assert.include(prompt, "1| Personal");
          assert.notInclude(prompt, "Not enabled");
          return Effect.succeed(JSON.stringify(body));
        });
        const result = yield* organize;
        assert.equal(result.conflicts[0]?.from[0]?.text, "Conflict");
        assert.deepEqual(result.changes.find((c) => c.targetId === "claude")?.remove, [1]);
        assert.deepEqual((yield* Rules.readConfig()).perAgent, initial.perAgent);
        const apply = (previewId: string, common = "Edited common", current = agents) =>
          Organization.applyOrganization({ previewId, expectedVersion, common }, current);
        assert.equal((yield* Effect.result(apply(result.previewId, "")))._tag, "Failure");
        assert.equal(
          (yield* Effect.result(
            apply(result.previewId, "Edited", Effect.succeed(providers.slice(1))),
          ))._tag,
          "Failure",
        );
        const file = first.state.files[0]!;
        yield* fs.writeFileString(file.path, "Other edit");
        assert.equal((yield* Effect.result(apply(result.previewId)))._tag, "Failure");
        yield* fs.writeFileString(file.path, file.generated);
        yield* Rules.saveConfig({ ...initial, commonRules: "Updated elsewhere" }, providers);
        assert.equal((yield* Effect.result(apply(result.previewId)))._tag, "Failure");
        yield* Rules.saveConfig(initial, providers);
        const saved = yield* apply((yield* organize).previewId);
        assert.deepEqual(saved.state.config, {
          ...initial,
          commonRules: "Edited common",
          perAgent: {
            claude: "\r\n  Keep spaces  \r\nConflict\r\n",
            codex: "\nLast line",
            hidden: "Not enabled",
          },
        });
        const undo = Organization.undoOrganization(
          { undoId: saved.undoId, expectedVersion: saved.state.configVersion },
          agents,
        );
        const restored = yield* undo;
        assert.deepEqual(restored.state.config, initial);
        assert.equal(yield* fs.readFileString(file.path), file.generated);
        assert.equal((yield* Effect.result(undo))._tag, "Failure");
        const blocked = first.state.files[1]!;
        const folder = blocked.path.slice(0, blocked.path.lastIndexOf("/"));
        yield* fs.chmod(folder, 0o500);
        const kept = yield* apply((yield* organize).previewId);
        assert.include(kept.pendingFiles, blocked.path);
        const undone = yield* Organization.undoOrganization(
          { undoId: kept.undoId, expectedVersion: kept.state.configVersion },
          agents,
        );
        yield* fs.chmod(folder, 0o700);
        assert.deepEqual(undone.state.config, initial);
        const escaped = JSON.stringify(JSON.stringify(body)).slice(1, -1);
        const replay = yield* Organization.organize({ expectedVersion }, agents, () =>
          Effect.succeed(escaped),
        );
        assert.deepEqual(replay.changes, result.changes);
        assert.equal(replay.common, body.common);
        for (const bad of [
          "not json",
          escaped.slice(0, -1),
          JSON.stringify({ ...body, common: "" }),
          JSON.stringify({ ...body, remove: { codex: [3] } }),
          JSON.stringify({ ...body, remove: { hidden: [1] } }),
          JSON.stringify({ ...body, merged: [{ text: "x", from: [{ id: "lead", line: 99 }] }] }),
        ]) {
          const attempted = yield* Effect.result(
            Organization.organize({ expectedVersion }, agents, () => Effect.succeed(bad)),
          );
          assert.equal(attempted._tag, "Failure");
        }
        assert.deepEqual(yield* Rules.readConfig(), initial);
      }),
    ),
);

it.effect("never sends organization to a substitute for the selected model", () =>
  Effect.gen(function* () {
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      textGenerationModelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "other",
      },
    };
    const selection = { providerInstanceId: "claudeAgent", model: "choose-this", effort: "low" };
    const enabled = provider("claudeAgent", "claudeAgent", {
      installed: true,
      auth: { status: "authenticated" },
      models: [{ slug: "choose-this", name: "Chosen", isCustom: false, capabilities: null }],
    });
    for (const roster of [
      [],
      [{ ...enabled, models: [{ ...enabled.models[0]!, slug: "available-default" }] }],
      [{ ...enabled, enabled: false }],
      [{ ...enabled, supportsTextGeneration: false }],
    ]) {
      assert.equal(
        (yield* Effect.result(Generation.select(selection, roster, settings)))._tag,
        "Failure",
      );
    }
    const picked = yield* Generation.select(selection, [enabled], settings);
    const output = yield* Generation.generate(
      {
        generateTranscriptionPostProcessing: (input) => {
          assert.equal(input.modelSelection.instanceId, "claudeAgent");
          assert.equal(input.modelSelection.model, selection.model);
          assert.equal(input.responseTimeout, "10 minutes");
          assert.include(input.prompt, '{"transcription":');
          return Effect.succeed({ transcription: "answer" });
        },
      },
      picked,
      "/tmp",
      "rules",
    );
    assert.equal(output, "answer");
  }),
);

it.effect(
  "separates Super Agent instructions from all four global files, preserving worker and review instructions",
  () =>
    withTeam(
      Effect.gen(function* () {
        const agents = [
          ...providers.filter((p) => p.enabled),
          provider("antigravity", "antigravity"),
        ];
        const fs = yield* FileSystem.FileSystem;
        const settings = yield* Settings.ServerSettingsService;
        const paths = yield* Rules.resolvePaths;
        assert.isTrue(paths.previewOnly);
        const thread = {
          id: superAgentThreadId,
          projectId: superAgentProjectId,
          lineage: {
            parentThreadId: null,
            relationshipToParent: null,
            rootThreadId: superAgentThreadId,
          },
        };
        for (const [instance, target] of [
          ["claudeAgent", "claude"],
          ["codex", "codex"],
          ["antigravity", "agy"],
          ["hermes-agent", "hermes"],
        ] as const) {
          yield* Rules.saveConfig(
            {
              ...config,
              lead: { ...config.lead, providerInstanceId: instance },
              sharedRules: "User fact",
              commonRules: "General",
            },
            agents,
          );
          const text = yield* fs.readFileString(paths.target(target));
          for (const expected of [
            "User fact",
            "General",
            Rules.MEMORY_PROPOSAL_RULE,
            "## 被派活时",
          ])
            assert.include(text, expected);
          for (const hidden of [
            "@worker",
            "## 主控规则",
            "派活一律调用",
            Rules.PERSONAL_MEMORY_RULE,
          ])
            assert.notInclude(text, hidden);
          assert.isUndefined(yield* Delivery.forInstance(instance, agents, settings, thread));
        }
      }).pipe(
        Effect.provideService(Rules.LeadRulesBySession, true),
        Effect.provide(
          Settings.layerTest({
            providerInstances: {
              [ProviderInstanceId.make("hermes-agent")]: {
                driver: ProviderDriverKind.make("acpRegistry"),
                enabled: true,
                config: { agentId: "hermes-agent" },
              },
            },
          }),
        ),
      ),
    ),
);
