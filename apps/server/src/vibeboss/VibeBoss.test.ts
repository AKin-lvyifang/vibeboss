import { ProviderInstanceId, type ServerProvider, type VibeBossConfig } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";

import {
  enabledRuleTargets,
  migrateLegacyConfig,
  renderRuleFile,
  reviewModelSelection,
} from "./VibeBoss.ts";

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

it("lists a rule file for each enabled agent whose file is known, Hermes included", () => {
  assert.deepStrictEqual(
    enabledRuleTargets(providers).map((target) => target.id),
    ["claude", "codex", "hermes"],
  );
});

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
  const claude = renderRuleFile(config, "claude", true, providers);
  assert.include(claude, "@worker（派给 Codex）");
  assert.include(claude, "title 写成“@worker：任务名”");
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

it("runs the rules check at low effort unless a level is picked", () => {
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
